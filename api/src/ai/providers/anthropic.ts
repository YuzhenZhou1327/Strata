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
  type ProviderMessage,
} from './types'

const ANTHROPIC_VERSION = '2023-06-01'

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
}

function mapUsage(usage: AnthropicUsage | undefined, outputTokens: number | undefined): TokenUsage | null {
  if (!usage) return null
  const inputTotal = usage.input_tokens ?? 0
  const cacheHit = usage.cache_read_input_tokens ?? 0
  const cacheWrite = usage.cache_creation_input_tokens ?? 0
  return {
    inputTokens: Math.max(0, inputTotal - cacheHit - cacheWrite),
    cacheHitTokens: cacheHit,
    cacheWriteTokens: cacheWrite,
    outputTokens: outputTokens ?? usage.output_tokens ?? 0,
    cacheTtl: '5m',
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
    let payload: { content?: { type?: string; text?: string }[]; stop_reason?: string; usage?: AnthropicUsage }
    try {
      payload = JSON.parse(bodyText)
    } catch {
      payload = {}
    }
    return {
      ok: true,
      result: {
        content: (payload.content ?? []).filter((block) => block.type === 'text').map((block) => block.text ?? '').join(''),
        reasoning: '',
        finishReason: mapStopReason(payload.stop_reason),
        usage: mapUsage(payload.usage, undefined),
      },
    }
  },

  async listModels(input: ListModelsInput) {
    const resp = await fetch(`${anthropicBase(input.baseUrl)}/models`, {
      headers: { 'x-api-key': input.apiKey, 'anthropic-version': ANTHROPIC_VERSION, ...resolveDynamicHeaders(input.defaultHeaders, undefined) },
    })
    if (!resp.ok) throw new Error(`HTTP_${resp.status}: ${(await resp.text().catch(() => '')).slice(0, 200)}`)
    const body = (await resp.json().catch(() => ({}))) as { data?: unknown[] }
    return (body.data ?? []).map(toModelInfo).filter((item): item is NonNullable<typeof item> => item !== null)
  },
}
