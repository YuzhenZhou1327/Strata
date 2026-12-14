// 设置中心存取：app_settings 表 + 进程内快照。
// 服务器运行期以 loadSettings() 装载快照；快照未装载（测试、脚本）时回退到 env 引导视图，
// 且 env 视图每次现算，保证测试中途改 env 仍然生效。
import { db } from '../db'
import { appSettings } from '../../../db/schema'
import {
  aiSettingsSchema,
  appSettingsFromEnv,
  collectorSettingsDefaults,
  collectorSettingsSchema,
  type AiSettings,
  type AppSettings,
  type CollectorSettings,
} from './schema'

const KEY_AI = 'ai'
const KEY_COLLECTOR = 'collector'

let snapshot: AppSettings | null = null

/** env 引导视图（每次现算，不做缓存）。 */
export function settingsFromEnv(): AppSettings {
  return appSettingsFromEnv()
}

/** 当前生效设置。未 loadSettings 时（测试环境）退回 env 视图。 */
export function getSettings(): AppSettings {
  return snapshot ?? settingsFromEnv()
}

export function settingsLoaded(): boolean {
  return snapshot !== null
}

/** 测试辅助：清空进程内快照，回到 env 视图。 */
export function resetSettingsCache(): void {
  snapshot = null
}

function parseOr<T>(schema: { safeParse: (input: unknown) => { success: boolean; data?: T; error?: { message: string } } }, raw: unknown, fallback: T, label: string): T {
  const result = schema.safeParse(raw)
  if (result.success && result.data !== undefined) return result.data
  console.warn(`[settings] ${label} 配置无效，使用默认/env 引导值`)
  return fallback
}

/** 启动时装载：DB 有行用 DB，缺行用 env 引导视图（不写回 DB，首次在设置栏保存时才落盘）。 */
export async function loadSettings(): Promise<AppSettings> {
  const rows = await db.select().from(appSettings)
  const byKey = new Map(rows.map((row) => [row.key, row.value]))
  const fallback = appSettingsFromEnv()
  const ai = byKey.has(KEY_AI)
    ? parseOr(aiSettingsSchema, byKey.get(KEY_AI), fallback.ai, 'ai')
    : fallback.ai
  const collector = byKey.has(KEY_COLLECTOR)
    ? parseOr(collectorSettingsSchema, byKey.get(KEY_COLLECTOR), collectorSettingsDefaults(), 'collector')
    : collectorSettingsDefaults()
  snapshot = { ai, collector }
  return snapshot
}

async function persist(key: string, value: unknown): Promise<void> {
  await db
    .insert(appSettings)
    .values({ key, value })
    .onConflictDoUpdate({ target: appSettings.key, set: { value, updatedAt: new Date() } })
}

export async function updateAiSettings(ai: AiSettings): Promise<AiSettings> {
  const parsed = aiSettingsSchema.parse(ai)
  await persist(KEY_AI, parsed)
  snapshot = { ai: parsed, collector: snapshot?.collector ?? collectorSettingsDefaults() }
  return parsed
}

export async function updateCollectorSettings(collector: CollectorSettings): Promise<CollectorSettings> {
  const parsed = collectorSettingsSchema.parse(collector)
  await persist(KEY_COLLECTOR, parsed)
  snapshot = { ai: snapshot?.ai ?? appSettingsFromEnv().ai, collector: parsed }
  return parsed
}
