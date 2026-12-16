import assert from 'node:assert/strict'
import { test } from 'node:test'

// providers 模块链会经过 db（仅建立连接对象，不实际连接），DATABASE_URL 必须存在
if (!process.env.DATABASE_URL) process.env.DATABASE_URL = 'postgres://strata:devpass@127.0.0.1:5433/strata'

const { openaiAdapter } = await import('./openai')
const { anthropicAdapter } = await import('./anthropic')
const { extractJson } = await import('./index')
import type { ChatModelCatalogEntry } from '../modelCatalog'
import type { StreamChunk } from './types'

function entry(overrides: Partial<ChatModelCatalogEntry> = {}): ChatModelCatalogEntry {
  return {
    id: 'test', label: 'test', provider: 'test', protocol: 'openai-completions',
    baseUrl: 'https://example.com/v1', apiKey: 'k', model: 'm', enabled: true,
    maxCompletionTokens: 100,
    capabilities: { streaming: true, usage: true, reasoning: false, jsonSchema: false, maxTokensField: 'max_completion_tokens' },
    pricing: null, defaultHeaders: {},
    ...overrides,
  }
}

test('extractJson 容忍围栏与说明文字，未闭合返回 null', () => {
  assert.equal(extractJson('前置说明 {"a":1} 后置'), '{"a":1}')
  assert.equal(extractJson('```json\n{"a":{"b":2}}\n```'), '{"a":{"b":2}}')
  assert.equal(extractJson('嵌套字符串 {"a":"含}括号"} 尾部'), '{"a":"含}括号"}')
  assert.equal(extractJson('没有对象'), null)
  assert.equal(extractJson('未闭合 {"a":1'), null)
})

test('openai completeChat 组装 max_completion_tokens 与可选字段', async () => {
  const original = globalThis.fetch
  let body: Record<string, unknown> | null = null
  globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
    body = JSON.parse(String(init?.body))
    return new Response(JSON.stringify({
      choices: [{ message: { content: '回答', reasoning_content: '推理' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 100, completion_tokens: 20 },
    }), { status: 200 })
  }) as typeof fetch
  try {
    const outcome = await openaiAdapter.completeChat({
      entry: entry({ capabilities: { streaming: true, usage: true, reasoning: true, jsonSchema: true, maxTokensField: 'max_completion_tokens' } }),
      messages: [{ role: 'user', content: 'q' }],
      reasoningEffort: 'low',
      responseFormat: { type: 'json_object' },
    })
    assert.ok(outcome.ok)
    assert.equal(outcome.result.content, '回答')
    assert.equal(outcome.result.reasoning, '推理')
    assert.equal(outcome.result.finishReason, 'stop')
    assert.deepEqual(outcome.result.usage, { inputTokens: 100, cacheHitTokens: 0, cacheWriteTokens: 0, outputTokens: 20, cacheTtl: '5m' })
    assert.equal(body!.reasoning_effort, 'low')
    assert.equal(body!.max_completion_tokens, 100)
    assert.deepEqual(body!.response_format, { type: 'json_object' })
  } finally {
    globalThis.fetch = original
  }
})

test('openai 请求按能力裁剪：max_tokens 风格、无 reasoning、无 response_format', async () => {
  const original = globalThis.fetch
  let body: Record<string, unknown> | null = null
  globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
    body = JSON.parse(String(init?.body))
    return new Response(JSON.stringify({ choices: [{ message: { content: 'x' } }] }), { status: 200 })
  }) as typeof fetch
  try {
    const outcome = await openaiAdapter.completeChat({
      entry: entry({ capabilities: { streaming: false, usage: false, reasoning: false, jsonSchema: false, maxTokensField: 'max_tokens' } }),
      messages: [{ role: 'user', content: 'q' }],
      reasoningEffort: 'low',
      responseFormat: { type: 'json_object' },
    })
    assert.ok(outcome.ok)
    assert.equal(body!.max_tokens, 100)
    assert.equal('max_completion_tokens' in body!, false)
    assert.equal('reasoning_effort' in body!, false)
    assert.equal('response_format' in body!, false)
  } finally {
    globalThis.fetch = original
  }
})

test('openai HTTP 错误返回 ok:false 而不抛出', async () => {
  const original = globalThis.fetch
  globalThis.fetch = (async () => new Response('{"error":"x"}', { status: 401 })) as typeof fetch
  try {
    const outcome = await openaiAdapter.completeChat({ entry: entry(), messages: [{ role: 'user', content: 'q' }] })
    assert.ok(!outcome.ok)
    if (!outcome.ok) {
      assert.equal(outcome.status, 401)
      assert.ok(outcome.bodySnippet.includes('error'))
    }
  } finally {
    globalThis.fetch = original
  }
})

test('openai streamChat 归一化 reasoning/content/finish/usage', async () => {
  const original = globalThis.fetch
  globalThis.fetch = (async () => new Response([
    { choices: [{ delta: { reasoning_content: '思考' } }] },
    { choices: [{ delta: { content: '你好' } }] },
    { choices: [{ delta: { content: '！' }, finish_reason: 'stop' }] },
    { choices: [], usage: { prompt_tokens: 10, completion_tokens: 2 } },
  ].map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join('') + 'data: [DONE]\n\n', {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream' },
  })) as typeof fetch
  try {
    const chunks: unknown[] = []
    for await (const chunk of openaiAdapter.streamChat({
      entry: entry({ capabilities: { streaming: true, usage: true, reasoning: false, jsonSchema: false, maxTokensField: 'max_completion_tokens' } }),
      messages: [{ role: 'user', content: 'q' }],
    })) {
      chunks.push(chunk)
    }
    assert.deepEqual(chunks.map((c) => (c as { deltaContent?: string }).deltaContent), [undefined, '你好', '！', undefined])
    assert.equal((chunks[0] as { deltaReasoning?: string }).deltaReasoning, '思考')
    assert.equal((chunks[2] as { finishReason?: string }).finishReason, 'stop')
    assert.deepEqual((chunks[3] as { usage?: unknown }).usage, { inputTokens: 10, cacheHitTokens: 0, cacheWriteTokens: 0, outputTokens: 2, cacheTtl: '5m' })
  } finally {
    globalThis.fetch = original
  }
})

test('anthropic completeChat 提取 system、自动补 /v1、映射 usage 与 max_tokens 停机', async () => {
  const original = globalThis.fetch
  let url = ''
  let headers: Record<string, string> = {}
  let body: Record<string, unknown> = {}
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    url = String(input)
    headers = init?.headers as Record<string, string>
    body = JSON.parse(String(init?.body))
    return new Response(JSON.stringify({
      content: [{ type: 'text', text: '回答一' }, { type: 'text', text: '回答二' }],
      stop_reason: 'max_tokens',
      usage: { input_tokens: 100, output_tokens: 30, cache_read_input_tokens: 20, cache_creation_input_tokens: 10 },
    }), { status: 200 })
  }) as typeof fetch
  try {
    const outcome = await anthropicAdapter.completeChat({
      entry: entry({ protocol: 'anthropic-messages', baseUrl: 'https://api.anthropic.com' }),
      messages: [
        { role: 'system', content: '系统指令' },
        { role: 'user', content: '问题' },
      ],
    })
    assert.ok(outcome.ok)
    assert.equal(url, 'https://api.anthropic.com/v1/messages')
    assert.equal(headers['x-api-key'], 'k')
    assert.equal(headers['anthropic-version'], '2023-06-01')
    assert.equal(body.system, '系统指令')
    assert.deepEqual(body.messages, [{ role: 'user', content: '问题' }])
    assert.equal(body.max_tokens, 100)
    assert.equal(outcome.result.content, '回答一回答二')
    assert.equal(outcome.result.finishReason, 'length')
    assert.deepEqual(outcome.result.usage, { inputTokens: 100, cacheHitTokens: 20, cacheWriteTokens: 10, outputTokens: 30, cacheTtl: '5m' })
  } finally {
    globalThis.fetch = original
  }
})

test('anthropic streamChat 归一化事件流并在 message_stop 汇总 usage', async () => {
  const original = globalThis.fetch
  globalThis.fetch = (async () => new Response([
    'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":50,"cache_read_input_tokens":5,"cache_creation_input_tokens":0}}}\n\n',
    'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"你好"}}\n\n',
    'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":7}}\n\n',
    'event: message_stop\ndata: {"type":"message_stop"}\n\n',
  ].join(''), { status: 200, headers: { 'Content-Type': 'text/event-stream' } })) as typeof fetch
  try {
    const chunks: unknown[] = []
    for await (const chunk of anthropicAdapter.streamChat({
      entry: entry({ protocol: 'anthropic-messages', baseUrl: 'https://api.anthropic.com/v1' }),
      messages: [{ role: 'user', content: 'q' }],
    })) {
      chunks.push(chunk)
    }
    assert.equal((chunks[0] as { deltaContent?: string }).deltaContent, '你好')
    const last = chunks[chunks.length - 1] as { finishReason?: string; usage?: { inputTokens: number; cacheHitTokens: number; outputTokens: number } }
    assert.equal(last.finishReason, 'stop')
    assert.deepEqual(last.usage, { inputTokens: 50, cacheHitTokens: 5, cacheWriteTokens: 0, outputTokens: 7, cacheTtl: '5m' })
  } finally {
    globalThis.fetch = original
  }
})

test('defaultHeaders 的 {{conversation}} 占位符按会话展开（OpenCode Go 粘性路由头）', async () => {
  const original = globalThis.fetch
  const seen: Record<string, Record<string, string>> = {}
  globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
    seen.openai = init?.headers as Record<string, string>
    return new Response(JSON.stringify({ choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] }), { status: 200 })
  }) as typeof fetch
  try {
    await openaiAdapter.completeChat({
      entry: entry({ defaultHeaders: { 'x-opencode-session': '{{conversation}}', 'x-opencode-client': 'Strata' } }),
      messages: [{ role: 'user', content: 'q' }],
      sessionKey: 'conv-42',
    })
    assert.equal(seen.openai['x-opencode-session'], 'conv-42')
    assert.equal(seen.openai['x-opencode-client'], 'Strata')
  } finally {
    globalThis.fetch = original
  }

  globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
    seen.anthropic = init?.headers as Record<string, string>
    return new Response(JSON.stringify({ content: [{ type: 'text', text: 'ok' }], usage: { input_tokens: 1, output_tokens: 1 } }), { status: 200 })
  }) as typeof fetch
  try {
    await anthropicAdapter.completeChat({
      entry: entry({ protocol: 'anthropic-messages', defaultHeaders: { 'x-opencode-session': '{{conversation}}' } }),
      messages: [{ role: 'user', content: 'q' }],
      sessionKey: 'conv-42',
    })
    assert.equal(seen.anthropic['x-opencode-session'], 'conv-42')
  } finally {
    globalThis.fetch = original
  }
})

test('listModels 无会话键时占位符展开为随机 UUID（网关要求头存在）', async () => {
  const original = globalThis.fetch
  let sessionHeader = ''
  globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
    sessionHeader = (init?.headers as Record<string, string>)['x-opencode-session']
    assert.equal(init?.signal instanceof AbortSignal, true)
    return new Response(JSON.stringify({ data: [{ id: 'm1' }] }), { status: 200 })
  }) as typeof fetch
  try {
    const models = await openaiAdapter.listModels({
      baseUrl: 'https://opencode.ai/inference/go/v1',
      apiKey: 'k',
      defaultHeaders: { 'x-opencode-session': '{{conversation}}' },
    })
    assert.deepEqual(models.map((model) => model.id), ['m1'])
    assert.match(sessionHeader, /^[0-9a-f-]{36}$/)
  } finally {
    globalThis.fetch = original
  }
})

async function collectSse(parts: string[]): Promise<string[]> {
  const { sseDataChunks } = await import('./sse')
  const encoder = new TextEncoder()
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const part of parts) controller.enqueue(encoder.encode(part))
      controller.close()
    },
  })
  const out: string[] = []
  for await (const chunk of sseDataChunks(stream)) out.push(chunk)
  return out
}

test('SSE 解析支持 CRLF/CR/LF、跨块拆开的 CRLF、多行 data、注释与流尾 flush', async () => {
  assert.deepEqual(
    await collectSse(['data: {"a":1}\r', '\n\r\n: keepalive\r\ndata:line 1\ndata: line 2\n\ndata: tail']),
    ['{"a":1}', 'line 1\nline 2', 'tail'],
  )
  assert.deepEqual(await collectSse(['data: one\r\rdata: two\r']), ['one', 'two'])
})

test('OpenAI/Anthropic 流式兼容 CRLF 与没有尾空行的最后一个事件', async () => {
  const original = globalThis.fetch
  const encoder = new TextEncoder()
  try {
    const openaiRaw = 'data: {"choices":[{"delta":{"content":"你"}}]}\r\n\r\ndata: {"choices":[{"delta":{"content":"好"},"finish_reason":"stop"}]}\r\n'
    globalThis.fetch = (async () => new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        const bytes = encoder.encode(openaiRaw)
        const cut = bytes.indexOf(13) + 1
        controller.enqueue(bytes.slice(0, cut))
        controller.enqueue(bytes.slice(cut))
        controller.close()
      },
    }), { status: 200 })) as typeof fetch
    const openaiChunks: StreamChunk[] = []
    for await (const chunk of openaiAdapter.streamChat({ entry: entry(), messages: [{ role: 'user', content: 'q' }] })) {
      openaiChunks.push(chunk)
    }
    assert.equal(openaiChunks.map((chunk) => chunk.deltaContent).join(''), '你好')
    assert.equal(openaiChunks.at(-1)?.finishReason, 'stop')

    const anthropicRaw = [
      'event: message_start\r\ndata: {"type":"message_start","message":{"usage":{"input_tokens":10}}}\r\n\r\n',
      'event: content_block_delta\r\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"回答"}}\r\n\r\n',
      'event: message_delta\r\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":3}}\r\n\r\n',
      'event: message_stop\r\ndata: {"type":"message_stop"}',
    ].join('')
    globalThis.fetch = (async () => new Response(anthropicRaw, { status: 200 })) as typeof fetch
    const anthropicChunks: StreamChunk[] = []
    for await (const chunk of anthropicAdapter.streamChat({
      entry: entry({ protocol: 'anthropic-messages', baseUrl: 'https://api.anthropic.com/v1' }),
      messages: [{ role: 'user', content: 'q' }],
    })) {
      anthropicChunks.push(chunk)
    }
    assert.equal(anthropicChunks[0]?.deltaContent, '回答')
    const last = anthropicChunks.at(-1)
    assert.equal(last?.finishReason, 'stop')
    assert.equal(last?.usage?.inputTokens, 10)
    assert.equal(last?.usage?.outputTokens, 3)
  } finally {
    globalThis.fetch = original
  }
})

test('Anthropic usage 1h 缓存写入细分按 1h 计价；缺失细分保持 5m', async () => {
  const original = globalThis.fetch
  try {
    globalThis.fetch = (async () => new Response(JSON.stringify({
      content: [{ type: 'text', text: 'ok' }],
      stop_reason: 'end_turn',
      usage: {
        input_tokens: 12,
        output_tokens: 3,
        cache_read_input_tokens: 5,
        cache_creation_input_tokens: 20,
        cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 20 },
      },
    }), { status: 200 })) as typeof fetch
    const outcome = await anthropicAdapter.completeChat({
      entry: entry({ protocol: 'anthropic-messages', baseUrl: 'https://api.anthropic.com/v1' }),
      messages: [{ role: 'user', content: 'q' }],
    })
    assert.ok(outcome.ok)
    assert.deepEqual(outcome.result.usage, { inputTokens: 12, cacheHitTokens: 5, cacheWriteTokens: 20, outputTokens: 3, cacheTtl: '1h' })
  } finally {
    globalThis.fetch = original
  }
})

test('completeChat 对 HTTP 200 非 JSON、顶层 error、缺字段、空内容返回 ok:false', async () => {
  const original = globalThis.fetch
  const bad = [
    '<html>gateway</html>',
    JSON.stringify({ error: { message: 'bad gateway' } }),
    JSON.stringify({ id: 'missing-choices' }),
    JSON.stringify({ choices: [{ message: { content: '   ' } }] }),
  ]
  try {
    for (const body of bad) {
      globalThis.fetch = (async () => new Response(body, { status: 200 })) as typeof fetch
      const openai = await openaiAdapter.completeChat({ entry: entry(), messages: [{ role: 'user', content: 'q' }] })
      assert.equal(openai.ok, false, body)
      if (!openai.ok) assert.equal(openai.status, 200)
    }
    for (const body of [
      '<html>gateway</html>',
      JSON.stringify({ type: 'error', error: { message: 'bad' } }),
      JSON.stringify({ id: 'missing-content' }),
      JSON.stringify({ content: [{ type: 'text', text: '  ' }] }),
    ]) {
      globalThis.fetch = (async () => new Response(body, { status: 200 })) as typeof fetch
      const anthropic = await anthropicAdapter.completeChat({
        entry: entry({ protocol: 'anthropic-messages', baseUrl: 'https://api.anthropic.com/v1' }),
        messages: [{ role: 'user', content: 'q' }],
      })
      assert.equal(anthropic.ok, false, body)
      if (!anthropic.ok) assert.equal(anthropic.status, 200)
    }
  } finally {
    globalThis.fetch = original
  }
})

test('listModels 非 JSON/error/缺数组明确抛错，Anthropic 支持分页', async () => {
  const original = globalThis.fetch
  try {
    for (const body of ['<html>bad</html>', JSON.stringify({ error: 'denied' }), JSON.stringify({ items: [] })]) {
      globalThis.fetch = (async () => new Response(body, { status: 200 })) as typeof fetch
      await assert.rejects(
        openaiAdapter.listModels({ baseUrl: 'https://example.com/v1', apiKey: 'k' }),
        /JSON|error|data\/models/,
      )
    }
    const urls: string[] = []
    globalThis.fetch = (async (input: unknown) => {
      urls.push(String(input))
      if (urls.length === 1) {
        return new Response(JSON.stringify({ data: [{ id: 'claude-a', display_name: 'Claude A' }], has_more: true, last_id: 'claude-a' }), { status: 200 })
      }
      return new Response(JSON.stringify({ data: [{ id: 'claude-b' }, { id: 'claude-a' }], has_more: false }), { status: 200 })
    }) as typeof fetch
    const models = await anthropicAdapter.listModels({ baseUrl: 'https://api.anthropic.com', apiKey: 'k' })
    assert.deepEqual(models.map((model) => model.id), ['claude-a', 'claude-b'])
    assert.equal(urls[0], 'https://api.anthropic.com/v1/models')
    assert.equal(urls[1], 'https://api.anthropic.com/v1/models?after_id=claude-a&limit=1000')
  } finally {
    globalThis.fetch = original
  }
})
