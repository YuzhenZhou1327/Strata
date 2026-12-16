import { API_BASE } from '@/lib/apiRepository'
import type {
  AIModelCapabilities,
  AISettings,
  AIModelTestResult,
  AISettingsInput,
  AppSettings,
  BudgetStatus,
  CollectorSettings,
  ProviderProtocol,
} from '@/types'

/** 设置接口错误：400 时后端会在 detail 里给出逐条字段校验信息。 */
export class SettingsApiError extends Error {
  readonly detail: string[]

  constructor(message: string, detail: string[] = []) {
    super(message)
    this.name = 'SettingsApiError'
    this.detail = detail
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${API_BASE}${path}`, init)
  const payload: unknown = await response.json().catch(() => null)
  if (!response.ok) {
    const body = payload as { error?: unknown; detail?: unknown } | null
    const detail = Array.isArray(body?.detail) ? body.detail.map((item) => String(item)) : []
    throw new SettingsApiError(
      typeof body?.error === 'string' ? body.error : `请求失败（${response.status}）`,
      detail,
    )
  }
  return payload as T
}

function write(method: 'POST' | 'PUT', body: unknown): RequestInit {
  return {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }
}

/** 设置中心全量读取（AI + 采集）。 */
export function getAppSettings(): Promise<AppSettings> {
  return request<AppSettings>('/settings')
}

/** 整体保存 AI 配置；apiKey 传掩码或空串 = 保留服务器已存密钥。 */
export function saveAISettings(ai: AISettingsInput): Promise<{ ai: AISettingsInput }> {
  return request<{ ai: AISettingsInput }>('/settings/ai', write('PUT', ai))
}

/** 保存岗位采集参数。 */
export function saveCollectorSettings(
  collector: CollectorSettings,
): Promise<{ collector: CollectorSettings }> {
  return request<{ collector: CollectorSettings }>('/settings/collector', write('PUT', collector))
}

/**
 * 连通性测试。未保存的表单值用 protocol/baseUrl/apiKey；
 * 已保存条目只给 providerId（可选 model 指定测哪个上游模型），服务端用库内真实密钥与固定头。
 */
export function testModelConnection(input: {
  providerId?: string
  modelId?: string
  protocol?: ProviderProtocol
  baseUrl?: string
  apiKey?: string
  /** 当前草稿里选中的真实上游模型名，不再发送假的 'test' */
  model?: string
  /** 所选模型的能力（服务端据此组装测试请求的 token 字段等） */
  capabilities?: AIModelCapabilities
  /** 所选模型的最大输出 token（服务端据此确定测试请求的 max tokens 上限） */
  maxCompletionTokens?: number
  /** 预设固定头（OpenCode Go 的 x-opencode-session 等） */
  defaultHeaders?: Record<string, string>
}): Promise<AIModelTestResult> {
  return request<AIModelTestResult>('/settings/ai/test', write('POST', input))
}

/** 上游一条模型：能拿到上下文/输出上限时一并返回，用于自动填模型卡片。 */
export interface ProviderModelInfo {
  id: string
  label?: string
  contextWindow?: number
  maxOutputTokens?: number
}

/**
 * 拉取上游 /models 列表。
 * 密钥可以不给：传 providerId 时服务端会用库里已保存的真实密钥（前端只拿得到掩码）。
 */
export function fetchProviderModels(input: {
  protocol: ProviderProtocol
  baseUrl: string
  apiKey?: string
  providerId?: string
  /** 预设带来的固定请求头（如 OpenCode Go 的 x-opencode-session 占位符），api 端展开 */
  defaultHeaders?: Record<string, string>
}): Promise<{ models: ProviderModelInfo[] }> {
  return request<{ models: ProviderModelInfo[] }>('/settings/ai/models', write('POST', input))
}

/** 当日预算用量，取自 GET /api/ai/config 的 budget 字段。 */
export async function getBudgetStatus(): Promise<BudgetStatus> {
  const config = await request<AISettings>('/ai/config')
  return config.budget
}
