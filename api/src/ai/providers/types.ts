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

export interface ListModelsInput {
  baseUrl: string
  apiKey: string
  defaultHeaders?: Record<string, string>
}

export interface ProviderAdapter {
  protocol: Protocol
  streamChat(request: ChatRequest): AsyncGenerator<StreamChunk>
  completeChat(request: ChatRequest): Promise<CompletionOutcome>
  listModels(input: ListModelsInput): Promise<string[]>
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
