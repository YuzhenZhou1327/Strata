import type { BossBrowser, CollectorSettings } from '@/types'

/** BOSS 直聘浏览器选项：auto 由采集器自动探测本机 Edge / Chrome。 */
export const BOSS_BROWSER_OPTIONS: { value: BossBrowser; label: string }[] = [
  { value: 'auto', label: '自动（优先 Edge）' },
  { value: 'edge', label: 'Microsoft Edge' },
  { value: 'chrome', label: 'Google Chrome' },
]

export function isBossBrowser(value: unknown): value is BossBrowser {
  return value === 'auto' || value === 'edge' || value === 'chrome'
}

export function bossBrowserLabel(value: string | null | undefined): string {
  return BOSS_BROWSER_OPTIONS.find((option) => option.value === value)?.label ?? value ?? ''
}

/** 逗号（含中文逗号）分隔的输入拆成去空白、去重后的数组。 */
export function parseCityList(input: string): string[] {
  const seen = new Set<string>()
  const cities: string[] = []
  for (const raw of input.split(/[,，]/)) {
    const city = raw.trim()
    if (!city || seen.has(city)) continue
    seen.add(city)
    cities.push(city)
  }
  return cities
}

/** BOSS 城市：中文名（至少 2 个汉字/间隔号）或 9 位数字城市码（如 101020100 = 上海）；「远程」不是城市。 */
export function isValidBossCity(city: string): boolean {
  const value = city.trim()
  if (!value) return false
  if (value === '远程' || value.toLowerCase() === 'remote') return false
  return /^\d+$/.test(value) ? /^\d{9}$/.test(value) : /^[\u4e00-\u9fff·]{2,}$/.test(value)
}

/** 采集设置草稿：数字/城市在表单里是字符串，保存时再解析校验。 */
export interface CollectorDraft {
  /** 猎聘启用开关 */
  enabled: boolean
  /** 猎聘备用城市码，逗号分隔 */
  cities: string
  pageSize: string
  maxPagesPerKeyword: string
  searchIntervalSec: string
  detailIntervalSec: string
  detailCapPerRun: string
  bossEnabled: boolean
  bossBrowser: BossBrowser
  /** BOSS 备用城市（中文名或 9 位城市码），逗号分隔 */
  bossCities: string
  bossMaxPagesPerKeyword: string
  bossDetailCapPerRun: string
}

export type CollectorNumberField =
  | 'pageSize'
  | 'maxPagesPerKeyword'
  | 'searchIntervalSec'
  | 'detailIntervalSec'
  | 'detailCapPerRun'
  | 'bossMaxPagesPerKeyword'
  | 'bossDetailCapPerRun'

export const COLLECTOR_NUMBER_LIMITS: Record<CollectorNumberField, { min: number; max: number; hint: string; errorLabel: string }> = {
  pageSize: { min: 1, max: 100, hint: '1–100', errorLabel: '每页条数' },
  maxPagesPerKeyword: { min: 1, max: 10, hint: '1–10', errorLabel: '每个关键词最多翻页' },
  searchIntervalSec: { min: 1, max: 60, hint: '1–60，间隔太短容易被风控', errorLabel: '搜索间隔（秒）' },
  detailIntervalSec: { min: 1, max: 60, hint: '1–60', errorLabel: '详情间隔（秒）' },
  detailCapPerRun: { min: 1, max: 500, hint: '1–500', errorLabel: '单次运行详情上限' },
  bossMaxPagesPerKeyword: { min: 1, max: 10, hint: '1–10', errorLabel: 'BOSS 每个关键词最多翻页' },
  bossDetailCapPerRun: { min: 1, max: 200, hint: '1–200', errorLabel: 'BOSS 单轮详情配额' },
}

export function collectorToDraft(collector: CollectorSettings): CollectorDraft {
  // 旧后端/旧 Demo 存档可能还没有 BOSS 字段：缺省时按默认值回填，避免整块设置读取失败。
  const bossCities = Array.isArray(collector.bossCities) && collector.bossCities.length
    ? collector.bossCities
    : DEFAULT_BOSS_SETTINGS.bossCities
  return {
    enabled: collector.enabled,
    cities: (collector.cities ?? []).join(', '),
    pageSize: String(collector.pageSize),
    maxPagesPerKeyword: String(collector.maxPagesPerKeyword),
    searchIntervalSec: String(collector.searchIntervalSec),
    detailIntervalSec: String(collector.detailIntervalSec),
    detailCapPerRun: String(collector.detailCapPerRun),
    bossEnabled: collector.bossEnabled ?? DEFAULT_BOSS_SETTINGS.bossEnabled,
    bossBrowser: isBossBrowser(collector.bossBrowser) ? collector.bossBrowser : DEFAULT_BOSS_SETTINGS.bossBrowser,
    bossCities: bossCities.join(', '),
    bossMaxPagesPerKeyword: String(collector.bossMaxPagesPerKeyword ?? DEFAULT_BOSS_SETTINGS.bossMaxPagesPerKeyword),
    bossDetailCapPerRun: String(collector.bossDetailCapPerRun ?? DEFAULT_BOSS_SETTINGS.bossDetailCapPerRun),
  }
}

/**
 * 表单草稿 → 保存 payload + 逐条校验问题。
 * 校验范围与后端 schema 对齐：城市非空、数字字段为范围内整数；BOSS 关闭时也校验（值保留，避免保存后再启用时才发现无效）。
 */
export function collectorDraftToPayload(draft: CollectorDraft): { payload: CollectorSettings; problems: string[] } {
  const problems: string[] = []
  const cities = parseCityList(draft.cities)
  if (!cities.length) problems.push('猎聘城市至少选 1 个（点上方城市名，或填写猎聘城市码）。')
  const bossCities = parseCityList(draft.bossCities)
  if (!bossCities.length) problems.push('BOSS 备用搜索城市至少填 1 个（中文城市名或 9 位城市码，如：上海）。')
  const badBossCity = bossCities.find((city) => !isValidBossCity(city))
  if (badBossCity) problems.push(`BOSS 城市「${badBossCity}」无效：请填中文城市名（如 上海）或 9 位数字城市码（如 101020100）。`)

  const numbers = {} as Record<CollectorNumberField, number>
  for (const field of Object.keys(COLLECTOR_NUMBER_LIMITS) as CollectorNumberField[]) {
    const limits = COLLECTOR_NUMBER_LIMITS[field]
    const raw = draft[field].trim()
    const value = Number(raw)
    if (raw === '' || !Number.isInteger(value) || value < limits.min || value > limits.max) {
      problems.push(`${limits.errorLabel}需为 ${limits.hint} 的整数。`)
    }
    numbers[field] = value
  }
  return {
    payload: {
      enabled: draft.enabled,
      cities,
      pageSize: numbers.pageSize,
      maxPagesPerKeyword: numbers.maxPagesPerKeyword,
      searchIntervalSec: numbers.searchIntervalSec,
      detailIntervalSec: numbers.detailIntervalSec,
      detailCapPerRun: numbers.detailCapPerRun,
      bossEnabled: draft.bossEnabled,
      bossBrowser: draft.bossBrowser,
      bossCities,
      bossMaxPagesPerKeyword: numbers.bossMaxPagesPerKeyword,
      bossDetailCapPerRun: numbers.bossDetailCapPerRun,
    },
    problems,
  }
}

/**
 * 公开 Demo 的保存校验（字段名 + 说明），与后端 PUT /api/settings/collector 的约束一致。
 * 真实后端由 api 侧 Zod schema 校验；Demo 在本地用同一份规则兜底。
 */
export function validateCollectorSettings(collector: CollectorSettings): string[] {
  const problems: string[] = []
  if (!Array.isArray(collector.cities) || collector.cities.length < 1) problems.push('cities: 至少填 1 个城市码')
  if (!Number.isInteger(collector.pageSize) || collector.pageSize < 1 || collector.pageSize > 100) problems.push('pageSize: 需为 1–100 的整数')
  if (!Number.isInteger(collector.detailCapPerRun) || collector.detailCapPerRun < 1 || collector.detailCapPerRun > 500) problems.push('detailCapPerRun: 需为 1–500 的整数')
  if (typeof collector.bossEnabled !== 'boolean') problems.push('bossEnabled: 需为布尔值')
  if (!isBossBrowser(collector.bossBrowser)) problems.push('bossBrowser: 需为 auto、edge 或 chrome')
  if (
    !Array.isArray(collector.bossCities)
    || collector.bossCities.length < 1
    || collector.bossCities.some((city) => typeof city !== 'string' || !city.trim() || !isValidBossCity(city))
  ) {
    problems.push('bossCities: 至少填 1 个城市，每项为中文城市名或 9 位数字城市码')
  }
  if (!Number.isInteger(collector.bossMaxPagesPerKeyword) || collector.bossMaxPagesPerKeyword < 1 || collector.bossMaxPagesPerKeyword > 10) problems.push('bossMaxPagesPerKeyword: 需为 1–10 的整数')
  if (!Number.isInteger(collector.bossDetailCapPerRun) || collector.bossDetailCapPerRun < 1 || collector.bossDetailCapPerRun > 200) problems.push('bossDetailCapPerRun: 需为 1–200 的整数')
  return problems
}

/** BOSS 设置默认值（与 API schema 默认一致；Demo 默认配置也复用它）。 */
export const DEFAULT_BOSS_SETTINGS: Pick<CollectorSettings, 'bossEnabled' | 'bossBrowser' | 'bossCities' | 'bossMaxPagesPerKeyword' | 'bossDetailCapPerRun'> = {
  bossEnabled: true,
  bossBrowser: 'auto',
  bossCities: ['上海'],
  bossMaxPagesPerKeyword: 3,
  bossDetailCapPerRun: 15,
}
