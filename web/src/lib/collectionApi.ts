import { API_BASE } from '@/lib/apiRepository'

export type CollectionSource = {
  name: string
  kind: 'liepin'
  status: 'success' | 'empty' | 'partial' | 'failed' | 'unsupported' | 'disabled' | 'config_error'
  extracted?: number
  inserted?: number
  skipped?: number
  filtered?: number
  error?: string | null
}

export type CollectionSearch = {
  keywords: string[]
  /** 没填目标职能/包含关键词时用了内置默认词 */
  keywordFallback?: boolean
  cities: string[]
  cityNames?: string[]
  citySource?: 'preferences' | 'config'
  /** 偏好里填了但未收录城市码、因此没参与搜索的城市名 */
  unmappedLocations?: string[]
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
  if (response.status === 409) return response.json()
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
