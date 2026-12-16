// Anthropic /v1/messages 适配层。
// 请求侧把 system 消息提出为顶层 system；响应/流事件统一归一化为 openai 侧同构的
// content / reasoning / finishReason / TokenUsage。JSON 输出依赖 prompt 约束（无 response_format）。
import type { TokenUsage } from '../pricing'
import { sseDataChunks } from './sse'
import {
  resolveDynamicHeaders,
  toModelInfo,
  trimSlash,
  type ChatRequest,
  type CompletionOutcome,
  type ListModelsInput,
  type ProviderAdapter,
  type ProviderModelInfo,
  type ProviderMessage,
} from './types'

const ANTHROPIC_VERSION = '2023-06-01'
const LIST_MODELS_TIMEOUT_MS = 20_000

function anthropicBase(baseUrl: string): string {
  const trimmed = trimSlash(baseUrl)
  return /\/v\d+$/.test(trimmed) ? trimmed : `${trimmed}/v1`
}

function headers(entry: ChatRequest['entry'], input?: { apiKey?: string; sessionKey?: string }) {
  return {
    'Content-Type': 'application/json',
    'x-api-key': input?.apiKey ?? entry.apiKey,
    'anthropic-version': ANTHROPIC_VERSION,
    ...resolveDynamicHeaders(entry.defaultHeaders, input?.sessionKey),
  }
}

interface AnthropicMessages {
  system?: string
  messages: { role: 'user' | 'assistant'; content: string }[]
}

function toAnthropicMessages(messages: ProviderMessage[]): AnthropicMessages {
  const systemParts: string[] = []
  const out: AnthropicMessages['messages'] = []
  for (const message of messages) {
    if (message.role === 'system') {
      systemParts.push(message.content)
      continue
    }
    out.push({ role: message.role === 'assistant' ? 'assistant' : 'user', content: message.content })
  }
  return systemParts.length ? { system: systemParts.join('\n\n'), messages: out } : { messages: out }
}

interface AnthropicUsage {
  input_tokens?: number
  output_tokens?: number
  cache_read_input_tokens?: number
  cache_creation_input_tokens?: number
  cache_creation?: {
    ephemeral_5m_input_tokens?: number
    ephemeral_1h_input_tokens?: number
  }
}

function mapUsage(usage: AnthropicUsage | undefined, outputTokens: number | undefined): TokenUsage | null {
  if (!usage) return null
  const cacheHit = usage.cache_read_input_tokens ?? 0
  const write5m = usage.cache_creation?.ephemeral_5m_input_tokens ?? 0
  const write1h = usage.cache_creation?.ephemeral_1h_input_tokens ?? 0
  const cacheWrite = usage.cache_creation_input_tokens ?? (write5m + write1h)
  return {
    // Anthropic 的 input_tokens 本身不含缓存读写（缓存命中/写入是单列字段），不能再相减。
    inputTokens: usage.input_tokens ?? 0,
    cacheHitTokens: cacheHit,
    cacheWriteTokens: cacheWrite,
    outputTokens: outputTokens ?? usage.output_tokens ?? 0,
    // TokenUsage 只有单一 cacheTtl：1h 写入存在时按 1h 计价（混合 5m+1h 时属于保守高估）。
    cacheTtl: write1h > 0 ? '1h' : '5m',
  }
}

function mapStopReason(stopReason: string | null | undefined): string | null {
  if (stopReason === 'max_tokens') return 'length'
  if (!stopReason) return null
  return 'stop'
}

export const anthropicAdapter: ProviderAdapter = {
  protocol: 'anthropic-messages',

  async *streamChat(req: ChatRequest): AsyncGenerator<import('./types').StreamChunk> {
    const body = {
      model: req.entry.model,
      max_tokens: req.maxCompletionTokens ?? req.entry.maxCompletionTokens,
      ...toAnthropicMessages(req.messages),
      stream: true,
    }
    const resp = await fetch(`${anthropicBase(req.entry.baseUrl)}/messages`, {
      method: 'POST',
      headers: headers(req.entry, { sessionKey: req.sessionKey }),
      body: JSON.stringify(body),
      ...(req.signal ? { signal: req.signal } : {}),
    })
    if (!resp.ok) {
      const text = await resp.text().catch(() => '')
      throw new Error(`HTTP_${resp.status}: ${text.slice(0, 200)}`)
    }
    if (!resp.body) throw new Error('UPSTREAM_EMPTY_STREAM')
    let startUsage: AnthropicUsage | undefined
    let outputTokens: number | undefined
    let finishReason: string | null = null
    for await (const raw of sseDataChunks(resp.body)) {
      let event: {
        type?: string
        delta?: { type?: string; text?: string; thinking?: string; stop_reason?: string }
        message?: { usage?: AnthropicUsage }
        usage?: AnthropicUsage
      }
      try {
        event = JSON.parse(raw)
      } catch {
        continue
      }
      if (event.type === 'message_start' && event.message?.usage) startUsage = event.message.usage
      else if (event.type === 'content_block_delta') {
        if (event.delta?.type === 'text_delta' && event.delta.text) yield { deltaContent: event.delta.text }
        else if (event.delta?.type === 'thinking_delta' && event.delta.thinking) yield { deltaReasoning: event.delta.thinking }
      } else if (event.type === 'message_delta') {
        if (event.delta?.stop_reason) finishReason = mapStopReason(event.delta.stop_reason)
        if (event.usage?.output_tokens !== undefined) outputTokens = event.usage.output_tokens
      } else if (event.type === 'message_stop') {
        yield { finishReason, usage: mapUsage(startUsage, outputTokens) }
      }
    }
  },

  async completeChat(req: ChatRequest): Promise<CompletionOutcome> {
    const body = {
      model: req.entry.model,
      max_tokens: req.maxCompletionTokens ?? req.entry.maxCompletionTokens,
      ...toAnthropicMessages(req.messages),
    }
    const resp = await fetch(`${anthropicBase(req.entry.baseUrl)}/messages`, {
      method: 'POST',
      headers: headers(req.entry, { sessionKey: req.sessionKey }),
      body: JSON.stringify(body),
      ...(req.signal ? { signal: req.signal } : {}),
    })
    const bodyText = await resp.text()
    if (!resp.ok) return { ok: false, status: resp.status, bodySnippet: bodyText.slice(0, 200) }
    let payload: { content?: unknown; stop_reason?: string; usage?: AnthropicUsage; error?: unknown; type?: string }
    try {
      const parsed: unknown = JSON.parse(bodyText)
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { ok: false, status: resp.status, bodySnippet: `响应不是 JSON 对象: ${bodyText.slice(0, 180)}` }
      }
      payload = parsed as typeof payload
    } catch {
      return { ok: false, status: resp.status, bodySnippet: `HTTP 200 响应不是有效 JSON: ${bodyText.slice(0, 180)}` }
    }
    if (payload.error || payload.type === 'error') {
      return { ok: false, status: resp.status, bodySnippet: `上游返回 error: ${bodyText.slice(0, 180)}` }
    }
    if (!Array.isArray(payload.content)) {
      return { ok: false, status: resp.status, bodySnippet: `响应缺少 content 数组: ${bodyText.slice(0, 180)}` }
    }
    const content = payload.content
      .filter((block): block is { type?: string; text?: string } => Boolean(block) && typeof block === 'object')
      .filter((block) => block.type === 'text')
      .map((block) => block.text ?? '')
      .join('')
    if (!content.trim()) {
      return { ok: false, status: resp.status, bodySnippet: `响应缺少有效内容: ${bodyText.slice(0, 180)}` }
    }
    return {
      ok: true,
      result: {
        content,
        reasoning: '',
        finishReason: mapStopReason(payload.stop_reason),
        usage: mapUsage(payload.usage, undefined),
      },
    }
  },

  async listModels(input: ListModelsInput) {
    const headers = { 'x-api-key': input.apiKey, 'anthropic-version': ANTHROPIC_VERSION, ...resolveDynamicHeaders(input.defaultHeaders, undefined) }
    const signal = input.signal ?? AbortSignal.timeout(LIST_MODELS_TIMEOUT_MS)
    const models: ProviderModelInfo[] = []
    const seen = new Set<string>()
    let afterId: string | undefined
    for (let page = 0; page < 50; page++) {
      const query = afterId ? `?after_id=${encodeURIComponent(afterId)}&limit=1000` : ''
      const resp = await fetch(`${anthropicBase(input.baseUrl)}/models${query}`, { headers, signal })
      if (!resp.ok) throw new Error(`HTTP_${resp.status}: ${(await resp.text().catch(() => '')).slice(0, 200)}`)
      const bodyText = await resp.text()
      let parsed: unknown
      try {
        parsed = JSON.parse(bodyText)
      } catch {
        throw new Error(`模型列表响应不是有效 JSON: ${bodyText.slice(0, 160)}`)
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('模型列表响应不是 JSON 对象')
      const body = parsed as { data?: unknown; has_more?: unknown; last_id?: unknown; error?: unknown }
      if (body.error) throw new Error(`上游返回 error: ${JSON.stringify(body.error).slice(0, 160)}`)
      if (!Array.isArray(body.data)) throw new Error('模型列表响应缺少 data 数组')
      for (const raw of body.data) {
        const info = toModelInfo(raw)
        if (info && !seen.has(info.id)) {
          seen.add(info.id)
          models.push(info)
        }
      }
      if (body.has_more !== true) return models
      const lastId = typeof body.last_id === 'string' ? body.last_id : ''
      if (!lastId || lastId === afterId) throw new Error('模型列表分页缺少有效的 last_id')
      afterId = lastId
    }
    throw new Error('模型列表分页超过 50 页上限')
  },
}
