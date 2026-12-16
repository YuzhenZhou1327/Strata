import { randomUUID } from 'node:crypto'
import type { ChatModelCatalogEntry } from '../modelCatalog'
import type { TokenUsage } from '../pricing'

export type Protocol = 'openai-completions' | 'anthropic-messages'

export interface ProviderMessage {
  role: string
  content: string
  reasoning_content?: string
  [key: string]: unknown
}

export type ResponseFormat =
  | { type: 'json_object' }
  | { type: 'json_schema'; json_schema: { name: string; strict: true; schema: Record<string, unknown> } }

export interface ChatRequest {
  entry: ChatModelCatalogEntry
  messages: ProviderMessage[]
  maxCompletionTokens?: number
  reasoningEffort?: 'low' | 'medium' | 'high'
  responseFormat?: ResponseFormat
  signal?: AbortSignal
  /** 会话粘性路由标识：defaultHeaders 里 {{conversation}} 占位符替换成它（如 OpenCode Go 的 x-opencode-session）。 */
  sessionKey?: string
}

export interface StreamChunk {
  deltaContent?: string
  deltaReasoning?: string
  finishReason?: string | null
  usage?: TokenUsage | null
}

export interface CompletionResult {
  content: string
  reasoning: string
  finishReason: string | null
  usage: TokenUsage | null
}

/** completeChat 的结果：HTTP 失败不抛异常，交调用方决定预算结算与错误文案。 */
export type CompletionOutcome =
  | { ok: true; result: CompletionResult }
  | { ok: false; status: number; bodySnippet: string }

/** 上游 /models 的一条模型信息：能拿到上下文/输出上限时就一并带回，供设置栏自动填卡。 */
export interface ProviderModelInfo {
  /** 上游模型名（请求时要填的 model） */
  id: string
  /** 人类可读名称（如 Anthropic 的 display_name） */
  label?: string
  /** 上下文窗口（token） */
  contextWindow?: number
  /** 单次最大输出 token */
  maxOutputTokens?: number
}

export interface ListModelsInput {
  baseUrl: string
  apiKey: string
  defaultHeaders?: Record<string, string>
  signal?: AbortSignal
}

export interface ProviderAdapter {
  protocol: Protocol
  streamChat(request: ChatRequest): AsyncGenerator<StreamChunk>
  completeChat(request: ChatRequest): Promise<CompletionOutcome>
  listModels(input: ListModelsInput): Promise<ProviderModelInfo[]>
}

/** 把各家 /models 的条目归一化：只保留有 id 的，数值字段缺失即省略。 */
export function toModelInfo(raw: unknown): ProviderModelInfo | null {
  if (typeof raw === 'string') return raw ? { id: raw } : null
  if (!raw || typeof raw !== 'object') return null
  const item = raw as Record<string, unknown>
  const topProvider = (item.top_provider ?? {}) as Record<string, unknown>
  const id = [item.id, item.name, item.model].find((value) => typeof value === 'string' && value) as string | undefined
  if (!id) return null
  const pick = (...values: unknown[]) => {
    for (const value of values) {
      const parsed = Number(value)
      if (Number.isFinite(parsed) && parsed > 0) return parsed
    }
    return undefined
  }
  const label = [item.display_name, item.displayName, item.name].find((value) => typeof value === 'string' && value) as string | undefined
  return {
    id,
    ...(label && label !== id ? { label } : {}),
    ...(pick(item.context_length, item.context_window, item.max_context_length, topProvider.context_length) !== undefined
      ? { contextWindow: pick(item.context_length, item.context_window, item.max_context_length, topProvider.context_length) }
      : {}),
    ...(pick(item.max_completion_tokens, item.max_output_tokens, topProvider.max_completion_tokens) !== undefined
      ? { maxOutputTokens: pick(item.max_completion_tokens, item.max_output_tokens, topProvider.max_completion_tokens) }
      : {}),
  }
}

export const trimSlash = (value: string) => value.replace(/\/+$/, '')

/**
 * 展开 defaultHeaders 里的 {{conversation}} 占位符。
 * 无会话键时用随机 UUID（如拉取模型列表这类无会话请求，OpenCode Go 也要求该头存在）。
 */
export function resolveDynamicHeaders(
  headers: Record<string, string> | undefined,
  sessionKey: string | undefined,
): Record<string, string> {
  if (!headers) return {}
  const value = sessionKey ?? randomUUID()
  const out: Record<string, string> = {}
  for (const [name, raw] of Object.entries(headers)) {
    out[name] = raw.includes('{{conversation}}') ? raw.replaceAll('{{conversation}}', value) : raw
  }
  return out
}
