import assert from 'node:assert/strict'
import { after, before, beforeEach, test } from 'node:test'
import { eq } from 'drizzle-orm'
import { Hono } from 'hono'
import { migrate } from 'drizzle-orm/postgres-js/migrator'
import { migrationsFolder } from '../migrations-folder'

const testUrl = new URL(process.env.DATABASE_URL!)
testUrl.pathname = '/strata_m5_test'
process.env.DATABASE_URL = testUrl.toString()
process.env.MOONSHOT_API_KEY = 'fake-key'
process.env.MOONSHOT_MODEL = 'fake-chat'
process.env.AI_CHAT_ENABLED = 'true'

const { db, client } = await import('../db')
const schema = await import('../../../db/schema')
const { getSettings, loadSettings, resetSettingsCache } = await import('../settings/store')
const { settingsRoute } = await import('./settings')

const app = new Hono().route('/settings', settingsRoute)

async function cleanup() {
  await db.delete(schema.appSettings)
  resetSettingsCache()
}

before(async () => {
  await migrate(db, { migrationsFolder })
})
beforeEach(cleanup)
after(async () => {
  await cleanup()
  await client.end()
})

test('GET /settings 默认来自 env 引导且密钥掩码', async () => {
  const response = await app.request('/settings')
  assert.equal(response.status, 200)
  const body = await response.json()
  assert.equal(body.ai.enabled, true)
  assert.equal(body.ai.providers[0].id, 'moonshot')
  assert.equal(body.ai.providers[0].apiKey, '•••-key')
  assert.equal(body.ai.providers[0].models[0].model, 'fake-chat')
  assert.deepEqual(body.collector.cities, ['010', '020'])
})

test('PUT /settings/ai 保存并生效，掩码与空串保留原密钥', async () => {
  const current = await (await app.request('/settings')).json()
  const ai = current.ai
  // 掩码原样回传 → 保留 fake-key
  const kept = await app.request('/settings/ai', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...ai, dailyBudgetCny: 5, budgetEnforce: true }),
  })
  assert.equal(kept.status, 200)
  const keptBody = await kept.json()
  assert.equal(keptBody.ai.dailyBudgetCny, 5)
  assert.equal(keptBody.ai.budgetEnforce, true)
  assert.equal(getSettings().ai.providers[0].apiKey, 'fake-key')

  // 空串 → 同样保留
  const emptied = { ...ai, providers: [{ ...ai.providers[0], apiKey: '' }] }
  await app.request('/settings/ai', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(emptied),
  })
  assert.equal(getSettings().ai.providers[0].apiKey, 'fake-key')

  // 新明文 → 覆盖
  const renewed = { ...ai, providers: [{ ...ai.providers[0], apiKey: 'new-secret' }] }
  await app.request('/settings/ai', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(renewed),
  })
  assert.equal(getSettings().ai.providers[0].apiKey, 'new-secret')

  // DB 行已持久化，重启语义由 app_settings 表承担
  const [row] = await db.select().from(schema.appSettings).where(eq(schema.appSettings.key, 'ai'))
  assert.equal((row.value as { providers: { apiKey: string }[] }).providers[0].apiKey, 'new-secret')
})

test('PUT /settings/ai 非法输入返回 400', async () => {
  const response = await app.request('/settings/ai', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ dailyBudgetCny: -1 }),
  })
  assert.equal(response.status, 400)
  const body = await response.json()
  assert.equal(body.error, '设置格式无效')
})

test('PUT /settings/collector 校验并保存', async () => {
  const invalid = await app.request('/settings/collector', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ cities: [] }),
  })
  assert.equal(invalid.status, 400)

  const valid = await app.request('/settings/collector', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ cities: ['020'], detailCapPerRun: 50 }),
  })
  assert.equal(valid.status, 200)
  const body = await valid.json()
  assert.deepEqual(body.collector.cities, ['020'])
  assert.equal(body.collector.detailCapPerRun, 50)
})

test('POST /settings/ai/test 临时凭据连通性测试', async () => {
  const original = globalThis.fetch
  globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as { messages?: unknown[] }
    assert.equal(body.messages?.length, 1)
    return new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }), { status: 200 })
  }) as typeof fetch
  try {
    const response = await app.request('/settings/ai/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ protocol: 'openai-completions', baseUrl: 'https://example.com/v1', apiKey: 'tmp-key' }),
    })
    assert.equal(response.status, 200)
    const body = await response.json()
    assert.equal(body.ok, true)
    assert.equal(typeof body.latencyMs, 'number')
    assert.equal(body.reply, 'ok')
  } finally {
    globalThis.fetch = original
  }

  const failing = await app.request('/settings/ai/test', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ protocol: 'openai-completions', baseUrl: 'https://example.com/v1', apiKey: 'tmp-key' }),
  })
  const failBody = await failing.json()
  assert.equal(failBody.ok, false)
})

test('首启无 env 密钥时不种入任何服务商（不再出现占位的 kimi 条目）', async () => {
  const saved = process.env.MOONSHOT_API_KEY
  delete process.env.MOONSHOT_API_KEY
  try {
    const body = await (await app.request('/settings')).json()
    assert.deepEqual(body.ai.providers, [])
    assert.equal(body.ai.defaultModelId, null)
  } finally {
    process.env.MOONSHOT_API_KEY = saved
  }
})

test('POST /settings/ai/models 支持 providerId：掩码/缺省密钥回落到库内真实密钥，并带回上下文信息', async () => {
  // 先保存一个带固定头的服务商（模拟 OpenCode Go）
  const saved = await (
    await app.request('/settings/ai', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        enabled: true,
        defaultModelId: null,
        scoringModelId: null,
        reportModelId: null,
        dailyBudgetCny: 2,
        budgetEnforce: false,
        providers: [{
          id: 'gateway',
          label: '网关',
          protocol: 'openai-completions',
          baseUrl: 'https://gateway.example.com/v1',
          apiKey: 'real-secret',
          enabled: true,
          defaultHeaders: { 'x-opencode-session': '{{conversation}}' },
          models: [],
        }],
      }),
    })
  ).json()
  assert.ok(saved.ai.providers[0].apiKey.startsWith('•••'))

  const original = globalThis.fetch
  let headers: Record<string, string> = {}
  globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
    headers = init?.headers as Record<string, string>
    return new Response(JSON.stringify({
      data: [
        { id: 'claude-sonnet-5', display_name: 'Claude Sonnet 5', context_length: 200000, max_completion_tokens: 64000 },
        { id: 'qwen4-max' },
      ],
    }), { status: 200 })
  }) as typeof fetch
  try {
    // 前端只拿得到掩码：传掩码也必须能用库内真实密钥
    const response = await app.request('/settings/ai/models', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        protocol: 'openai-completions',
        baseUrl: 'https://gateway.example.com/v1',
        providerId: 'gateway',
        apiKey: '•••cret',
      }),
    })
    assert.equal(response.status, 200)
    const body = await response.json()
    assert.equal(body.models[0].id, 'claude-sonnet-5')
    assert.equal(body.models[0].label, 'Claude Sonnet 5')
    assert.equal(body.models[0].contextWindow, 200000)
    assert.equal(body.models[0].maxOutputTokens, 64000)
    assert.equal(body.models[1].contextWindow, undefined)
    // 预设的会话粘性头随拉取请求下发
    assert.match(headers['x-opencode-session'], /^[0-9a-f-]{36}$/)
    assert.equal(headers.Authorization, 'Bearer real-secret')
  } finally {
    globalThis.fetch = original
  }
})

test('POST /settings/ai/test 支持 providerId 且无需已有模型，带库内固定头测试', async () => {
  await app.request('/settings/ai', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      enabled: true,
      defaultModelId: null,
      scoringModelId: null,
      reportModelId: null,
      dailyBudgetCny: 2,
      budgetEnforce: false,
      providers: [{
        id: 'gateway',
        label: '网关',
        protocol: 'openai-completions',
        baseUrl: 'https://gateway.example.com/v1',
        apiKey: 'real-secret',
        enabled: true,
        defaultHeaders: { 'x-opencode-session': '{{conversation}}' },
        models: [],
      }],
    }),
  })
  const original = globalThis.fetch
  let headers: Record<string, string> = {}
  let body: Record<string, unknown> = {}
  globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
    headers = init?.headers as Record<string, string>
    body = JSON.parse(String(init?.body))
    return new Response(JSON.stringify({ choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] }), { status: 200 })
  }) as typeof fetch
  try {
    const response = await app.request('/settings/ai/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ providerId: 'gateway', model: 'qwen4-max' }),
    })
    const result = await response.json()
    assert.equal(result.ok, true)
    assert.equal(body.model, 'qwen4-max')
    assert.equal(headers['x-opencode-session'] !== undefined, true)
    assert.equal(new RegExp('^[0-9a-f-]{36}$').test(headers['x-opencode-session']), true)
    assert.equal(headers.Authorization, 'Bearer real-secret')
  } finally {
    globalThis.fetch = original
  }
})

test('GET /api/preferences 首访创建默认单例而不是 404', async () => {
  const { preferencesRoute } = await import('./preferences')
  const preferencesApp = new Hono().route('/api/preferences', preferencesRoute)
  await db.delete(schema.preferences)
  const first = await preferencesApp.request('/api/preferences')
  assert.equal(first.status, 200)
  const body = await first.json()
  assert.equal(body.id, '00000000-0000-4000-8000-000000000001')
  assert.deepEqual(body.roles, [])
  // 再读一次不会新建第二行
  const second = await preferencesApp.request('/api/preferences')
  assert.equal((await second.json()).id, body.id)
  assert.equal((await db.select().from(schema.preferences)).length, 1)
})

test('POST /settings/ai/models 拉取模型列表', async () => {
  const original = globalThis.fetch
  globalThis.fetch = (async (input: unknown) => {
    assert.equal(String(input), 'https://example.com/v1/models')
    return new Response(JSON.stringify({ data: [{ id: 'model-a' }, { id: 'model-b' }] }), { status: 200 })
  }) as typeof fetch
  try {
    const response = await app.request('/settings/ai/models', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ protocol: 'openai-completions', baseUrl: 'https://example.com/v1', apiKey: 'k' }),
    })
    assert.equal(response.status, 200)
    const body = await response.json()
    assert.deepEqual(body.models.map((model: { id: string }) => model.id), ['model-a', 'model-b'])
  } finally {
    globalThis.fetch = original
  }
})

/** 老版本首启写进 DB 的占位服务商（moonshot + kimi-default，密钥为空）。 */
function legacyAiSettings(withKey: boolean) {
  return {
    enabled: true,
    defaultModelId: withKey ? 'kimi-default' : 'kimi-default',
    scoringModelId: null,
    reportModelId: null,
    dailyBudgetCny: 2,
    budgetEnforce: false,
    providers: [{
      id: 'moonshot',
      label: 'Moonshot',
      protocol: 'anthropic-messages',
      baseUrl: 'https://api.moonshot.cn/anthropic',
      apiKey: withKey ? 'sk-real-user-key' : '',
      enabled: true,
      defaultHeaders: {},
      models: [{
        id: 'kimi-default',
        label: 'Kimi',
        model: 'kimi-k2',
        maxCompletionTokens: 8000,
        capabilities: { streaming: true, usage: true, reasoning: false, jsonSchema: false, maxTokensField: 'max_tokens' },
        pricing: null,
      }],
    }],
  }
}

test('升级安装：清掉旧版落库的空密钥 kimi 占位，不留「假装配过 AI」的状态', async () => {
  await db.insert(schema.appSettings).values({ key: 'ai', value: legacyAiSettings(false) })
  resetSettingsCache()
  // 装载走启动路径（路由读的是快照），否则测不到 stripLegacySeed
  await loadSettings()
  const body = await (await app.request('/settings')).json()
  assert.deepEqual(body.ai.providers, [])
  assert.equal(body.ai.defaultModelId, null)
})

test('升级安装：用户自己填过密钥的 Moonshot 不会被当成占位清掉', async () => {
  await db.insert(schema.appSettings).values({ key: 'ai', value: legacyAiSettings(true) })
  resetSettingsCache()
  await loadSettings()
  const body = await (await app.request('/settings')).json()
  assert.equal(body.ai.providers.length, 1)
  assert.equal(body.ai.providers[0].id, 'moonshot')
  assert.equal(body.ai.defaultModelId, 'kimi-default')
})
