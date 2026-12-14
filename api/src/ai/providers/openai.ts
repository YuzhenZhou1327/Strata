// OpenAI /chat/completions 兼容适配层。
// 兼容各家变体：max_completion_tokens ↔ max_tokens、reasoning_effort 仅推理模型下发、
// response_format 仅 jsonSchema 能力模型下发、stream_options.include_usage 仅 usage 能力模型下发。
import { usageFromOpenAI } from '../budget'
import { sseDataChunks } from './sse'
import {
  resolveDynamicHeaders,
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
    message?: { content?: string; reasoning_content?: string }
    finish_reason?: string | null
  }[]
  usage?: unknown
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
      payload = JSON.parse(bodyText) as OpenAiPayload
    } catch {
      payload = {}
    }
    const message = payload.choices?.[0]?.message
    return {
      ok: true,
      result: {
        content: message?.content ?? '',
        reasoning: message?.reasoning_content ?? '',
        finishReason: payload.choices?.[0]?.finish_reason ?? null,
        usage: usageFromOpenAI(payload),
      },
    }
  },

  async listModels(input: ListModelsInput): Promise<string[]> {
    const resp = await fetch(`${trimSlash(input.baseUrl)}/models`, {
      headers: { Authorization: `Bearer ${input.apiKey}`, ...resolveDynamicHeaders(input.defaultHeaders, undefined) },
    })
    if (!resp.ok) throw new Error(`HTTP_${resp.status}: ${(await resp.text().catch(() => '')).slice(0, 200)}`)
    const body = (await resp.json().catch(() => ({}))) as { data?: { id?: string }[]; models?: { id?: string }[] }
    const list = body.data ?? body.models ?? []
    return list.map((item) => item.id).filter((id): id is string => Boolean(id))
  },
}
