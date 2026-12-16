// OpenAI /chat/completions 兼容适配层。
// 兼容各家变体：max_completion_tokens ↔ max_tokens、reasoning_effort 仅推理模型下发、
// response_format 仅 jsonSchema 能力模型下发、stream_options.include_usage 仅 usage 能力模型下发。
import { usageFromOpenAI } from '../budget'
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

function buildBody(req: ChatRequest, stream: boolean) {
  const caps = req.entry.capabilities
  return {
    model: req.entry.model,
    ...(caps.reasoning && req.reasoningEffort ? { reasoning_effort: req.reasoningEffort } : {}),
    [caps.maxTokensField]: req.maxCompletionTokens ?? req.entry.maxCompletionTokens,
    ...(req.responseFormat && caps.jsonSchema ? { response_format: req.responseFormat } : {}),
    ...(stream ? { stream: true, ...(caps.usage ? { stream_options: { include_usage: true } } : {}) } : {}),
    messages: req.messages satisfies ProviderMessage[],
  }
}

function endpoint(entry: ChatRequest['entry']) {
  return `${trimSlash(entry.baseUrl)}/chat/completions`
}

function headers(entry: ChatRequest['entry'], sessionKey?: string) {
  return {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${entry.apiKey}`,
    ...resolveDynamicHeaders(entry.defaultHeaders, sessionKey),
  }
}

interface OpenAiPayload {
  choices?: {
    delta?: { content?: string; reasoning_content?: string }
    message?: { content?: string | { type?: string; text?: string }[] | null; reasoning_content?: string | null }
    finish_reason?: string | null
  }[]
  usage?: unknown
  error?: unknown
}

const LIST_MODELS_TIMEOUT_MS = 20_000

function textOf(value: unknown): string {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) {
    return value.map((part) => (part && typeof part === 'object' && typeof part.text === 'string' ? part.text : '')).join('')
  }
  return ''
}

function invalidBody(status: number, bodyText: string, reason: string): CompletionOutcome {
  return { ok: false, status, bodySnippet: `${reason}: ${bodyText.slice(0, 180)}` }
}

export const openaiAdapter: ProviderAdapter = {
  protocol: 'openai-completions',

  async *streamChat(req: ChatRequest): AsyncGenerator<import('./types').StreamChunk> {
    const resp = await fetch(endpoint(req.entry), {
      method: 'POST',
      headers: headers(req.entry, req.sessionKey),
      body: JSON.stringify(buildBody(req, true)),
      ...(req.signal ? { signal: req.signal } : {}),
    })
    if (!resp.ok) {
      const text = await resp.text().catch(() => '')
      throw new Error(`HTTP_${resp.status}: ${text.slice(0, 200)}`)
    }
    if (!resp.body) throw new Error('UPSTREAM_EMPTY_STREAM')
    for await (const raw of sseDataChunks(resp.body)) {
      if (raw === '[DONE]') continue
      let chunk: OpenAiPayload
      try {
        chunk = JSON.parse(raw) as OpenAiPayload
      } catch {
        continue
      }
      const choice = chunk.choices?.[0]
      const out: import('./types').StreamChunk = {}
      if (chunk.usage) out.usage = usageFromOpenAI(chunk)
      if (choice?.delta?.reasoning_content) out.deltaReasoning = choice.delta.reasoning_content
      if (choice?.delta?.content) out.deltaContent = choice.delta.content
      if (choice?.finish_reason) out.finishReason = choice.finish_reason
      if (out.deltaContent !== undefined || out.deltaReasoning !== undefined || out.finishReason !== undefined || out.usage !== undefined) {
        yield out
      }
    }
  },

  async completeChat(req: ChatRequest): Promise<CompletionOutcome> {
    const resp = await fetch(endpoint(req.entry), {
      method: 'POST',
      headers: headers(req.entry, req.sessionKey),
      body: JSON.stringify(buildBody(req, false)),
      ...(req.signal ? { signal: req.signal } : {}),
    })
    const bodyText = await resp.text()
    if (!resp.ok) return { ok: false, status: resp.status, bodySnippet: bodyText.slice(0, 200) }
    let payload: OpenAiPayload
    try {
      const parsed: unknown = JSON.parse(bodyText)
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return invalidBody(resp.status, bodyText, '响应不是 JSON 对象')
      payload = parsed as OpenAiPayload
    } catch {
      return invalidBody(resp.status, bodyText, 'HTTP 200 响应不是有效 JSON')
    }
    if (payload.error) return invalidBody(resp.status, bodyText, '上游返回 error')
    if (!Array.isArray(payload.choices) || payload.choices.length === 0) return invalidBody(resp.status, bodyText, '响应缺少 choices')
    const message = payload.choices?.[0]?.message
    if (!message || typeof message !== 'object') return invalidBody(resp.status, bodyText, '响应缺少 message')
    const content = textOf(message.content)
    if (!content.trim()) return invalidBody(resp.status, bodyText, '响应缺少有效内容')
    return {
      ok: true,
      result: {
        content,
        reasoning: typeof message.reasoning_content === 'string' ? message.reasoning_content : '',
        finishReason: payload.choices?.[0]?.finish_reason ?? null,
        usage: usageFromOpenAI(payload),
      },
    }
  },

  async listModels(input: ListModelsInput) {
    const resp = await fetch(`${trimSlash(input.baseUrl)}/models`, {
      headers: { Authorization: `Bearer ${input.apiKey}`, ...resolveDynamicHeaders(input.defaultHeaders, undefined) },
      signal: input.signal ?? AbortSignal.timeout(LIST_MODELS_TIMEOUT_MS),
    })
    if (!resp.ok) throw new Error(`HTTP_${resp.status}: ${(await resp.text().catch(() => '')).slice(0, 200)}`)
    const bodyText = await resp.text()
    let parsed: unknown
    try {
      parsed = JSON.parse(bodyText)
    } catch {
      throw new Error(`模型列表响应不是有效 JSON: ${bodyText.slice(0, 160)}`)
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('模型列表响应不是 JSON 对象')
    const body = parsed as { data?: unknown; models?: unknown; error?: unknown }
    if (body.error) throw new Error(`上游返回 error: ${JSON.stringify(body.error).slice(0, 160)}`)
    const list = Array.isArray(body.data) ? body.data : Array.isArray(body.models) ? body.models : null
    if (!list) throw new Error('模型列表响应缺少 data/models 数组')
    return list.map(toModelInfo).filter((item): item is NonNullable<typeof item> => item !== null)
  },
}
