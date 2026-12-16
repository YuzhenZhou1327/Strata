import { Hono } from 'hono'
import { z } from 'zod'
import { preferences } from '../../../db/schema'
import { db } from '../db'
import { runScoring } from '../llm/scorer'

/** 偏好单例的固定主键：首启由 GET 幂等创建，避免新装用户拿到 404（前端抽屉会永久"加载中"、采集器读偏好直接失败）。 */
const PREFERENCES_ID = '00000000-0000-4000-8000-000000000001'

const preferencesSchema = z.object({
  id: z.string().uuid(),
  industries: z.array(z.string()),
  roles: z.array(z.string()),
  locations: z.array(z.string()),
  // 数据库列为 integer：小数/超出 32 位范围必须在入口返回 400，不能落库时才 500。
  salaryMin: z.number().int().nonnegative().max(2_147_483_647).nullable(),
  keywordsInclude: z.array(z.string()),
  keywordsExclude: z.array(z.string()),
  experienceMin: z.number().int().nonnegative().max(2_147_483_647).nullable().optional(),
  // M4：个人背景自述；不传则不动该字段（兼容旧客户端全量保存）
  backgroundText: z.string().nullable().optional(),
  updatedAt: z.string(),
})

export const preferencesRoute = new Hono()
  // getPreferences()：单例；首次访问（新装用户）就地创建默认空偏好，永不 404。
  .get('/', async (c) => {
    const [existing] = await db.select().from(preferences).limit(1)
    if (existing) return c.json(existing)
    const [created] = await db
      .insert(preferences)
      .values({
        id: PREFERENCES_ID,
        industries: [],
        roles: [],
        locations: [],
        salaryMin: null,
        keywordsInclude: [],
        keywordsExclude: [],
        experienceMin: null,
        updatedAt: new Date(),
      })
      .onConflictDoNothing()
      .returning()
    if (created) return c.json(created)
    // 并发首访：另一请求已插入，回读即可
    const [row] = await db.select().from(preferences).limit(1)
    return c.json(row)
  })

  // savePreferences(p)：按 id upsert
  .put('/', async (c) => {
    const parsed = preferencesSchema.safeParse(await c.req.json())
    if (!parsed.success) return c.json({ error: parsed.error.issues }, 400)
    const p = parsed.data
    // 修复批项 1.4：先 diff 七字段再决定是否触发重评（修「任何保存都触发」）
    const [before] = await db.select().from(preferences).limit(1)
    const [saved] = await db
      .insert(preferences)
      .values({ ...p, experienceMin: p.experienceMin ?? null, updatedAt: new Date() })
      .onConflictDoUpdate({
        target: preferences.id,
        set: {
          industries: p.industries,
          roles: p.roles,
          locations: p.locations,
          salaryMin: p.salaryMin,
          keywordsInclude: p.keywordsInclude,
          keywordsExclude: p.keywordsExclude,
          // 旧客户端缺省该字段时不动已保存值；显式 null 才清空，0 年有效。
          ...(p.experienceMin !== undefined ? { experienceMin: p.experienceMin } : {}),
          ...(p.backgroundText !== undefined ? { backgroundText: p.backgroundText } : {}),
          updatedAt: new Date(),
        },
      })
      .returning()
    const listEq = (a: string[] | null, b: string[] | null) =>
      (a ?? []).join('') === (b ?? []).join('')
    const changed =
      !before ||
      !listEq(before.industries, saved.industries) ||
      !listEq(before.roles, saved.roles) ||
      !listEq(before.locations, saved.locations) ||
      (before.salaryMin ?? null) !== (saved.salaryMin ?? null) ||
      !listEq(before.keywordsInclude, saved.keywordsInclude) ||
      !listEq(before.keywordsExclude, saved.keywordsExclude) ||
      (before.experienceMin ?? null) !== (saved.experienceMin ?? null) ||
      (before.backgroundText ?? null) !== (saved.backgroundText ?? null)
    if (changed) {
      // M4 重评触发②：偏好/个人背景实际变更 → 异步重评近 60 天岗位（受 60 条/次上限约束）
      void runScoring(
        {
          industries: saved.industries ?? [],
          roles: saved.roles ?? [],
          locations: saved.locations ?? [],
          salaryMin: saved.salaryMin ?? null,
          keywordsInclude: saved.keywordsInclude ?? [],
          keywordsExclude: saved.keywordsExclude ?? [],
          experienceMin: saved.experienceMin ?? null,
          backgroundText: saved.backgroundText ?? null,
        },
        { sinceDays: 60, async: true },
      ).catch((e) => console.error('[llm] 偏好变更重评触发失败:', e))
    } else {
      console.log('[llm] 偏好七字段无实际变化，不触发重评')
    }
    return c.json(saved)
  })
