import { createHash } from 'node:crypto'
import { desc, eq, inArray, isNull, sql } from 'drizzle-orm'
import { Hono } from 'hono'
import { z } from 'zod'
import { feedbackEvents, jobs, preferences } from '../../../db/schema'
import { db } from '../db'
import { addFeedback } from '../feedback'
import { buildScore, feedbackAdjustments, type JobRow, type Prefs } from '../scoring'
import { isJobEligible } from '../jobEligibility'

// M4：不合适必选六选一；感兴趣可选四选；applied 不带 reason
const feedbackSchema = z.object({
  action: z.enum(['interested', 'pass', 'applied']),
  reason: z.string().max(20).nullable().optional(), // 可空：未选预设原因时前端传 null
  comment: z.string().optional(),
})

// M3：采集器入库字段（§5.2 映射），dedup_key 服务端统一计算 md5(source + source_url)
const ingestJobSchema = z.object({
  title: z.string().min(1),
  company: z.string().min(1),
  location: z.string().nullable().optional(),
  salaryMin: z.number().int().nullable().optional(),
  salaryMax: z.number().int().nullable().optional(),
  currency: z.string().default('CNY'),
  source: z.string().min(1),
  sourceUrl: z.string().min(1),
  description: z.string().default(''),
  postedAt: z.string().nullable().optional(),
  minExperienceYears: z.number().int().min(0).max(40).nullable().optional(),
})

const ingestSchema = z.object({
  jobs: z.array(ingestJobSchema).max(500),
})

function ingestErrorCode(error: unknown): string {
  let current: unknown = error
  while (current && typeof current === 'object') {
    const code = (current as { code?: unknown }).code
    if (typeof code === 'string' && code) return code
    current = (current as { cause?: unknown }).cause
  }
  return 'UNKNOWN'
}

export const jobsRoute = new Hono()
  // listJobs(status?, sort?)：状态由最新一条反馈事件派生；M4 起附可解释打分
  // sort=score（默认）：最终排序分降序、同分 posted_at 新→旧、30 天无反馈沉底
  // sort=time：采集时间倒序（全量）
  .get('/', async (c) => {
    const status = c.req.query('status')
    const sort = c.req.query('sort') ?? 'score'
    const allJobs = await db.select().from(jobs).orderBy(desc(jobs.collectedAt))
    // M4.5：派生状态只认有效反馈（撤销的记录 excluded，DB 保留审计）
    const events = await db
      .select()
      .from(feedbackEvents)
      .where(isNull(feedbackEvents.canceledAt))
      .orderBy(desc(feedbackEvents.createdAt))
    const [prefRow] = await db.select().from(preferences).limit(1)
    const prefs: Prefs = {
      industries: prefRow?.industries ?? [],
      roles: prefRow?.roles ?? [],
      locations: prefRow?.locations ?? [],
      salaryMin: prefRow?.salaryMin ?? null,
      keywordsInclude: prefRow?.keywordsInclude ?? [],
      keywordsExclude: prefRow?.keywordsExclude ?? [],
      experienceMin: prefRow?.experienceMin ?? null,
      backgroundText: prefRow?.backgroundText ?? null,
    }

    const latestByJob = new Map<string, (typeof events)[number]>()
    for (const e of events) {
      if (!latestByJob.has(e.jobId)) latestByJob.set(e.jobId, e)
    }

    const now = new Date()
    const adjustments = feedbackAdjustments(allJobs, events, prefs, now)
    let result = allJobs.filter((job) => !job.archivedAt && isJobEligible(job, prefs)).map((job) => {
      const jobEvents = events.filter((e) => e.jobId === job.id)
      return {
        ...job,
        status: (latestByJob.get(job.id)?.action ?? 'new') as string,
        feedbackEvents: jobEvents,
        score: buildScore(job as JobRow, prefs, adjustments.get(job.id), now),
      }
    })
    if (status) result = result.filter((j) => j.status === status)
    if (sort === 'score') {
      const postedTime = (d: string | null) => (d ? new Date(d).getTime() : 0)
      const stale = (j: (typeof result)[number]) =>
        j.status === 'new' && now.getTime() - j.collectedAt.getTime() > 30 * 86400000
      result = [...result].sort((a, b) => {
        const sinkA = stale(a) ? 1 : 0
        const sinkB = stale(b) ? 1 : 0
        if (sinkA !== sinkB) return sinkA - sinkB // 30 天无反馈沉底
        if (b.score.final !== a.score.final) return b.score.final - a.score.final
        return postedTime(b.postedAt) - postedTime(a.postedAt)
      })
    }
    return c.json(result)
  })

  // 列表只展示与当前偏好相符的岗位；被偏好过滤掉的老岗位既不显示也不提示，
  // 用户会以为「采到的岗位丢了」。这里单独给出被隐藏的数量。
  .get('/hidden-count', async (c) => {
    const allJobs = await db.select().from(jobs)
    const [prefRow] = await db.select().from(preferences).limit(1)
    const prefs: Prefs = {
      industries: prefRow?.industries ?? [],
      roles: prefRow?.roles ?? [],
      locations: prefRow?.locations ?? [],
      salaryMin: prefRow?.salaryMin ?? null,
      keywordsInclude: prefRow?.keywordsInclude ?? [],
      keywordsExclude: prefRow?.keywordsExclude ?? [],
      experienceMin: prefRow?.experienceMin ?? null,
      backgroundText: prefRow?.backgroundText ?? null,
    }
    const hidden = allJobs.filter((job) => !job.archivedAt && !isJobEligible(job, prefs)).length
    return c.json({ hidden })
  })
  // getJob(id)：M4 起同样附可解释打分（深链定位卡依赖）
  .get('/:id', async (c) => {
    const id = c.req.param('id')
    const [job] = await db.select().from(jobs).where(eq(jobs.id, id))
    if (!job || job.archivedAt) return c.json({ error: 'job not found' }, 404)
    const events = await db
      .select()
      .from(feedbackEvents)
      .where(eq(feedbackEvents.jobId, id))
      .orderBy(desc(feedbackEvents.createdAt))
    const activeEvents = events.filter((e) => !e.canceledAt) // 派生状态只认有效反馈
    const [prefRow] = await db.select().from(preferences).limit(1)
    const prefs: Prefs = {
      industries: prefRow?.industries ?? [],
      roles: prefRow?.roles ?? [],
      locations: prefRow?.locations ?? [],
      salaryMin: prefRow?.salaryMin ?? null,
      keywordsInclude: prefRow?.keywordsInclude ?? [],
      keywordsExclude: prefRow?.keywordsExclude ?? [],
      experienceMin: prefRow?.experienceMin ?? null,
      backgroundText: prefRow?.backgroundText ?? null,
    }
    const now = new Date()
    const allEvents = await db
      .select()
      .from(feedbackEvents)
      .where(isNull(feedbackEvents.canceledAt))
    const allJobs = (await db.select().from(jobs)) as JobRow[] // 连坐需要全表（事件源岗位关键词）
    const adjustments = feedbackAdjustments(allJobs, allEvents, prefs, now)
    return c.json({
      ...job,
      status: activeEvents[0]?.action ?? 'new',
      feedbackEvents: events, // 展示层给全量（含已撤销，前端可区分）；状态与调整用 activeEvents
      score: buildScore(job as JobRow, prefs, adjustments.get(job.id), now),
    })
  })

  // M3 采集器入库：按 dedup_key 幂等 upsert（仅 compose 内网调用）
  // §5.5：冲突时仅当已存在记录 description 为空且本次携带非空 JD → 仅更新 description（其余字段不动）
  .post('/ingest', async (c) => {
    try {
      const parsed = ingestSchema.safeParse(await c.req.json())
      if (!parsed.success) return c.json({ error: parsed.error.issues }, 400)
      const clean = (value: string) => value.replace(/\0/g, '')
      const seen = new Set<string>()
      const values = parsed.data.jobs
        .map((j) => ({
          ...j,
          title: clean(j.title),
          company: clean(j.company),
          source: clean(j.source),
          sourceUrl: clean(j.sourceUrl),
          description: clean(j.description),
          currency: clean(j.currency),
          location: j.location ? clean(j.location) : null,
          salaryMin: j.salaryMin ?? null,
          salaryMax: j.salaryMax ?? null,
          postedAt: j.postedAt ? clean(j.postedAt) : null,
          minExperienceYears: j.minExperienceYears ?? null,
          dedupKey: createHash('md5').update(clean(j.source) + clean(j.sourceUrl)).digest('hex'),
        }))
        .filter((v) => {
          if (seen.has(v.dedupKey)) return false
          seen.add(v.dedupKey)
          return true
        })
      if (!values.length) return c.json({ inserted: 0, updated: 0, skipped: 0 }, 201)
      // 确定性计数：先查出现有记录，算出「原 JD 为空且本次带非空 JD」的冲突行数 = updated
      const existing = await db
        .select({ dedupKey: jobs.dedupKey, description: jobs.description })
        .from(jobs)
        .where(
          inArray(
            jobs.dedupKey,
            values.map((v) => v.dedupKey),
          ),
        )
      const emptyDesc = new Set(existing.filter((e) => !e.description).map((e) => e.dedupKey))
      const willUpdate = values.filter((v) => emptyDesc.has(v.dedupKey) && v.description).length
      const rows = await db
        .insert(jobs)
        .values(values)
        .onConflictDoUpdate({
          target: jobs.dedupKey,
          set: { description: sql`excluded.description` },
          setWhere: sql`coalesce(${jobs.description}, '') = '' and excluded.description <> ''`,
        })
        .returning({ id: jobs.id })
      // 返回行 = 新插入 + 真实 update（setWhere 未生效的冲突行不返回），updated 取预算口径
      const updated = willUpdate
      const inserted = rows.length - updated
      return c.json({ inserted, updated, skipped: values.length - rows.length }, 201)
    } catch (error) {
      const code = ingestErrorCode(error)
      console.error(`[ingest] 入库失败 code=${code}`)
      return c.json({ error: 'JOB_INGEST_FAILED', code }, 500)
    }
  })

  // addFeedback(jobId, action, reason?, comment?)：追加式反馈事件，不改写历史
  .post('/:id/feedback', async (c) => {
    const id = c.req.param('id')
    const parsed = feedbackSchema.safeParse(await c.req.json())
    if (!parsed.success) return c.json({ error: parsed.error.issues }, 400)
    const { action, reason, comment } = parsed.data
    const result = await addFeedback(id, action, reason, comment)
    if (!result.ok) return c.json({ error: result.error }, result.error === 'job not found' ? 404 : 400)
    return c.json(result.event, 201)
  })
