import { API_BASE } from '@/lib/apiRepository'
import type { BossBrowser } from '@/types'

/** 采集来源：猎聘 + BOSS 直聘。未启用的来源也会出现在 sources 里（status: 'disabled'）。 */
export type CollectionSourceKind = 'liepin' | 'boss'

export type CollectionSourceStatus =
  | 'success'
  | 'empty'
  | 'partial'
  | 'failed'
  | 'unsupported'
  | 'disabled'
  | 'config_error'
  /** BOSS 未登录或需要安全验证：不是普通失败，需要用户打开 BOSS 登录窗口 */
  | 'needs_login'

export type CollectionSource = {
  name: string
  kind: CollectionSourceKind
  status: CollectionSourceStatus
  extracted?: number
  inserted?: number
  skipped?: number
  updated?: number
  filtered?: number
  error?: string | null
  /** 该来源本轮的搜索计划（BOSS 为城市计划；字段与顶层 search 同构，缺字段时按容错处理） */
  search?: CollectionSearch
}

export type CollectionSearch = {
  /**
   * 搜索词：猎聘的搜索计划与合并后的顶层 search 带这两个字段；
   * BOSS 自己的搜索计划（sources[].search）可能只有城市字段，前端按可选容错。
   */
  keywords?: string[]
  /** 没填目标职能/包含关键词时用了内置默认词 */
  keywordFallback?: boolean
  cities?: string[]
  cityNames?: string[]
  citySource?: 'preferences' | 'config'
  /** 偏好里填了但未收录/不支持、因此没参与搜索的城市名（猎聘城市码未收录、BOSS 未收录均走这里） */
  unmappedLocations?: string[]
  /** 若上游提供 BOSS 未支持城市字段，前端一并容错展示 */
  unsupportedCities?: string[]
}

/** POST /api/collection/boss/setup 的返回（HTTP 200 时 ok 也可能为 false，例如用户超时/取消）。 */
export type BossSetupResult = {
  ok: boolean
  message?: string
  browser?: string | null
  profileDir?: string
  copiedLoginState?: boolean
  error?: string
}

/** 采集接口非 2xx 的可读错误；status 供组件区分 409（任务运行中）/502（采集服务不可用）等。 */
export class CollectionApiError extends Error {
  readonly status: number

  constructor(message: string, status: number) {
    super(message)
    this.name = 'CollectionApiError'
    this.status = status
  }
}

export type CollectionRun = {
  id: string
  status: 'running' | 'completed' | 'completed_with_errors' | 'all_disabled' | 'config_error' | 'failed'
  demo?: boolean
  inserted?: number
  skipped?: number
  updated?: number
  filtered?: number
  filterReasons?: Record<string, number>
  /** 搜索命中的候选数（去重前） */
  searched?: number
  /** 已采集过（有 JD）而跳过详情抓取的岗位数 */
  alreadyKnown?: number
  /** 偏好读取是否成功；false 表示本轮未做偏好筛选 */
  preferencesAvailable?: boolean
  /** 本轮触发了上游限流/安全验证而提前停止（目前由 BOSS 来源上报） */
  rateLimited?: boolean
  search?: CollectionSearch
  sources: CollectionSource[]
  scoring?: { status: 'pending' | 'started' | 'busy' | 'failed' | 'skipped'; error?: string }
  error?: string | null
}

async function request(path: string, init?: RequestInit): Promise<Response> {
  const response = await fetch(`${API_BASE}${path}`, init)
  return response
}

async function json(response: Response): Promise<CollectionRun> {
  const body = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(body.error ?? `采集请求失败（${response.status}）`)
  return body as CollectionRun
}

export async function startCollection(): Promise<CollectionRun> {
  const response = await request('/collection/runs', { method: 'POST' })
  if (response.status === 409) {
    const payload = (await response.json().catch(() => null)) as (Partial<CollectionRun> & { error?: unknown; code?: unknown }) | null
    // 已有采集任务在跑：409 返回任务快照（带 id/status），继续交给轮询。
    if (payload && typeof payload.id === 'string' && typeof payload.status === 'string') return payload as CollectionRun
    // 其他 409（例如正在等待 BOSS 登录，code: BOSS_SETUP_IN_PROGRESS）只有 error：抛可读错误给 start() 展示。
    const message = typeof payload?.error === 'string' && payload.error.trim() ? payload.error : '采集启动失败，请稍后重试。'
    throw new CollectionApiError(message, 409)
  }
  return json(response)
}

export async function getCollection(id: string): Promise<CollectionRun> {
  return json(await request(`/collection/runs/${id}`))
}

export async function getLatestCollection(): Promise<CollectionRun | null> {
  const response = await request('/collection/runs/latest')
  if (response.status === 404) return null
  return json(response)
}

function bossSetupFallbackMessage(status: number): string {
  if (status === 409) return '采集任务运行中，请等待本轮采集结束后再打开 BOSS 登录窗口。'
  if (status === 502) return '采集服务不可用，请确认采集服务已启动后重试。'
  if (status === 400) return '请求参数有误，请检查浏览器选择后重试。'
  return `打开 BOSS 登录窗口失败（${status}），请稍后重试。`
}

/**
 * 打开 BOSS 专用登录窗口并等待用户完成登录。
 * 后端会阻塞到用户登录完成/超时（最长约 4 分半钟 / 270 秒），因此这里不设置任何请求超时，
 * 也不要用 AbortController 提前中断；调用方负责禁用按钮、防止重复提交并展示等待态。
 * 非 2xx（400/409/502 等）统一抛出带 status 的 CollectionApiError，消息取响应 JSON 的 error。
 */
export async function setupBossLogin(browser: BossBrowser): Promise<BossSetupResult> {
  const response = await request('/collection/boss/setup', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ browser }),
  })
  const payload = (await response.json().catch(() => null)) as Partial<BossSetupResult> | null
  if (!response.ok) {
    const message = typeof payload?.error === 'string' && payload.error.trim()
      ? payload.error
      : typeof payload?.message === 'string' && payload.message.trim()
        ? payload.message
        : bossSetupFallbackMessage(response.status)
    throw new CollectionApiError(message, response.status)
  }
  const result: BossSetupResult = { ok: payload?.ok === true }
  if (typeof payload?.message === 'string') result.message = payload.message
  if (typeof payload?.browser === 'string' || payload?.browser === null) result.browser = payload.browser
  if (typeof payload?.profileDir === 'string') result.profileDir = payload.profileDir
  if (typeof payload?.copiedLoginState === 'boolean') result.copiedLoginState = payload.copiedLoginState
  if (typeof payload?.error === 'string') result.error = payload.error
  return result
}
