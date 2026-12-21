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

test('GET /settings 的采集默认值包含 BOSS 字段（bossEnabled 默认开启）', async () => {
  const body = await (await app.request('/settings')).json()
  assert.equal(body.collector.bossEnabled, true)
  assert.equal(body.collector.bossBrowser, 'auto')
  assert.deepEqual(body.collector.bossCities, ['上海'])
  assert.equal(body.collector.bossMaxPagesPerKeyword, 3)
  assert.equal(body.collector.bossDetailCapPerRun, 15)
  // 原有猎聘/限流默认值保持不变
  assert.equal(body.collector.enabled, true)
  assert.equal(body.collector.pageSize, 40)
  assert.equal(body.collector.detailCapPerRun, 100)
})

function legacyCollectorSettings() {
  return {
    enabled: true,
    cities: ['010', '020'],
    pageSize: 40,
    maxPagesPerKeyword: 3,
    searchIntervalSec: 2,
    detailIntervalSec: 4,
    detailCapPerRun: 100,
  }
}

test('PUT /settings/collector 保存 BOSS 字段（含合法边界），城市 trim 后保存', async () => {
  const saved = await app.request('/settings/collector', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      cities: ['020'],
      bossEnabled: false,
      bossBrowser: 'chrome',
      bossCities: [' 杭州 ', '101020100'],
      bossMaxPagesPerKeyword: 10,
      bossDetailCapPerRun: 200,
    }),
  })
  assert.equal(saved.status, 200)
  const body = await saved.json()
  assert.equal(body.collector.bossEnabled, false)
  assert.equal(body.collector.bossBrowser, 'chrome')
  assert.deepEqual(body.collector.bossCities, ['杭州', '101020100'])
  assert.equal(body.collector.bossMaxPagesPerKeyword, 10)
  assert.equal(body.collector.bossDetailCapPerRun, 200)
  // 保存后立即生效（snapshot 已更新）
  assert.equal(getSettings().collector.bossBrowser, 'chrome')
  assert.equal(getSettings().collector.bossEnabled, false)

  // 下边界 1 合法
  const minimum = await app.request('/settings/collector', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      bossEnabled: true,
      bossBrowser: 'edge',
      bossCities: ['北京'],
      bossMaxPagesPerKeyword: 1,
      bossDetailCapPerRun: 1,
    }),
  })
  assert.equal(minimum.status, 200)
  const minimumBody = await minimum.json()
  assert.equal(minimumBody.collector.bossBrowser, 'edge')
  assert.equal(minimumBody.collector.bossMaxPagesPerKeyword, 1)
  assert.equal(minimumBody.collector.bossDetailCapPerRun, 1)
})

test('PUT /settings/collector 拒绝非法 BOSS 字段并带字段级 detail', async () => {
  const cases: { name: string; body: Record<string, unknown> }[] = [
    { name: 'bossCities 空数组', body: { bossCities: [] } },
    { name: 'bossCities 含空白项', body: { bossCities: ['上海', '   '] } },
    { name: 'bossCities 非字符串项', body: { bossCities: [101020100] } },
    { name: 'bossBrowser 非法', body: { bossBrowser: 'firefox' } },
    { name: 'bossEnabled 非布尔', body: { bossEnabled: 'true' } },
    { name: 'bossMaxPagesPerKeyword 为 0', body: { bossMaxPagesPerKeyword: 0 } },
    { name: 'bossMaxPagesPerKeyword 为 11', body: { bossMaxPagesPerKeyword: 11 } },
    { name: 'bossMaxPagesPerKeyword 非整数', body: { bossMaxPagesPerKeyword: 2.5 } },
    { name: 'bossDetailCapPerRun 为 0', body: { bossDetailCapPerRun: 0 } },
    { name: 'bossDetailCapPerRun 为 201', body: { bossDetailCapPerRun: 201 } },
    { name: 'bossDetailCapPerRun 非整数', body: { bossDetailCapPerRun: 15.5 } },
  ]
  for (const item of cases) {
    const response = await app.request('/settings/collector', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(item.body),
    })
    assert.equal(response.status, 400, `${item.name} 应返回 400`)
    const payload = await response.json()
    assert.equal(payload.error, '设置格式无效')
    assert.ok(Array.isArray(payload.detail) && payload.detail.length > 0, `${item.name} 应带字段级 detail`)
  }
  // 校验失败不会写入快照/DB：当前仍是默认值
  assert.deepEqual(getSettings().collector.bossCities, ['上海'])
  assert.equal(getSettings().collector.bossBrowser, 'auto')
})

test('旧版采集设置（不含 BOSS 字段）PUT 时补齐默认值，旧字段原样保留', async () => {
  const legacy = legacyCollectorSettings()
  const response = await app.request('/settings/collector', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(legacy),
  })
  assert.equal(response.status, 200)
  const body = await response.json()
  assert.deepEqual(body.collector, {
    ...legacy,
    bossEnabled: true,
    bossBrowser: 'auto',
    bossCities: ['上海'],
    bossMaxPagesPerKeyword: 3,
    bossDetailCapPerRun: 15,
  })
  assert.equal(getSettings().collector.bossEnabled, true)
})

test('升级安装：DB 里的旧 collector 设置不含 BOSS 字段时自动取默认值（bossEnabled 默认开启）', async () => {
  await db.insert(schema.appSettings).values({ key: 'collector', value: legacyCollectorSettings() })
  resetSettingsCache()
  // 装载走启动路径（路由读的是快照），验证旧行经 schema parse 后补齐 BOSS 默认值
  await loadSettings()
  const body = await (await app.request('/settings')).json()
  assert.deepEqual(body.collector, {
    ...legacyCollectorSettings(),
    bossEnabled: true,
    bossBrowser: 'auto',
    bossCities: ['上海'],
    bossMaxPagesPerKeyword: 3,
    bossDetailCapPerRun: 15,
  })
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
      body: JSON.stringify({ protocol: 'openai-completions', baseUrl: 'https://example.com/v1', apiKey: 'tmp-key', model: 'probe-model' }),
    })
    assert.equal(response.status, 200)
    const body = await response.json()
    assert.equal(body.ok, true)
    assert.equal(typeof body.latencyMs, 'number')
    assert.equal(body.reply, 'ok')
    assert.equal(body.model, 'probe-model')
  } finally {
    globalThis.fetch = original
  }

  const failing = await app.request('/settings/ai/test', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ protocol: 'openai-completions', baseUrl: 'https://example.com/v1', apiKey: 'tmp-key', model: 'probe-model' }),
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

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function gatewayPayload(overrides: Record<string, unknown> = {}): any {
  return {
    enabled: true,
    defaultModelId: 'cap-model',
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
      models: [{
        id: 'cap-model',
        label: '能力测试模型',
        model: 'qwen-max',
        maxCompletionTokens: 1234,
        capabilities: { streaming: true, usage: true, reasoning: false, jsonSchema: false, maxTokensField: 'max_tokens' },
        pricing: null,
      }],
    }],
    ...overrides,
  }
}

test('POST /settings/ai/models 命中 providerId 时强制库内连接，绝不把密钥发往调用者新地址', async () => {
  const saved = await app.request('/settings/ai', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(gatewayPayload()),
  })
  assert.equal(saved.status, 200)
  const original = globalThis.fetch
  const calls: { url: string; headers: Record<string, string> }[] = []
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    calls.push({ url: String(input), headers: init?.headers as Record<string, string> })
    return new Response(JSON.stringify({ data: [{ id: 'm1' }] }), { status: 200 })
  }) as typeof fetch
  try {
    // 省略密钥 + 改协议/地址/头：全部被库内连接配置覆盖
    const hijack = await app.request('/settings/ai/models', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        providerId: 'gateway',
        protocol: 'anthropic-messages',
        baseUrl: 'https://attacker.example/v1',
        defaultHeaders: { 'x-leak': '1' },
      }),
    })
    assert.equal(hijack.status, 200)
    assert.equal(calls[0].url, 'https://gateway.example.com/v1/models')
    assert.equal(calls[0].headers.Authorization, 'Bearer real-secret')
    assert.equal(calls[0].headers['x-api-key'], undefined)
    assert.equal(calls[0].headers['x-leak'], undefined)
    assert.match(calls[0].headers['x-opencode-session'], /^[0-9a-f-]{36}$/)

    // 即使同时提交新明文密钥，也只能用于库内已保存的连接
    const newKey = await app.request('/settings/ai/models', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        providerId: 'gateway',
        protocol: 'openai-completions',
        baseUrl: 'https://attacker.example/v1',
        apiKey: 'new-secret',
      }),
    })
    assert.equal(newKey.status, 200)
    assert.equal(calls[1].url, 'https://gateway.example.com/v1/models')
    assert.equal(calls[1].headers.Authorization, 'Bearer new-secret')

    // 无 providerId 且地址不同：掩码/缺省密钥必须被拒绝，且不发请求
    const denied = await app.request('/settings/ai/models', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ protocol: 'openai-completions', baseUrl: 'https://attacker.example/v1', apiKey: '•••cret' }),
    })
    assert.equal(denied.status, 400)
    assert.equal(calls.length, 2)

    // 无 providerId 但协议+根地址与库内完全一致（允许尾斜杠）：可复用库内密钥
    const same = await app.request('/settings/ai/models', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ protocol: 'openai-completions', baseUrl: 'https://gateway.example.com/v1/', apiKey: '•••cret' }),
    })
    assert.equal(same.status, 200)
    assert.equal(calls[2].url, 'https://gateway.example.com/v1/models')
    assert.equal(calls[2].headers.Authorization, 'Bearer real-secret')
  } finally {
    globalThis.fetch = original
  }
})

test('/settings/ai/test 使用所选模型能力与库内连接；缺模型时不发假模型请求', async () => {
  const payload = gatewayPayload()
  payload.providers.push({
    id: 'empty',
    label: '空服务商',
    protocol: 'openai-completions',
    baseUrl: 'https://empty.example.com/v1',
    apiKey: 'empty-key',
    enabled: true,
    defaultHeaders: {},
    models: [],
  } as (typeof payload.providers)[number])
  const saved = await app.request('/settings/ai', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  assert.equal(saved.status, 200)
  const original = globalThis.fetch
  const calls: { url: string; headers: Record<string, string>; body: Record<string, unknown> }[] = []
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    calls.push({
      url: String(input),
      headers: init?.headers as Record<string, string>,
      body: JSON.parse(String(init?.body)),
    })
    return new Response(JSON.stringify({ choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] }), { status: 200 })
  }) as typeof fetch
  try {
    // 已保存模型：按 modelId 取库内模型能力（max_tokens）与库内连接；忽略提交的假协议/地址/头
    const savedTest = await app.request('/settings/ai/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        providerId: 'gateway',
        modelId: 'cap-model',
        protocol: 'anthropic-messages',
        baseUrl: 'https://attacker.example/v1',
        defaultHeaders: { 'x-leak': '1' },
      }),
    })
    const savedResult = await savedTest.json()
    assert.equal(savedResult.ok, true)
    assert.equal(savedResult.model, 'qwen-max')
    assert.equal(calls[0].url, 'https://gateway.example.com/v1/chat/completions')
    assert.equal(calls[0].headers.Authorization, 'Bearer real-secret')
    assert.equal(calls[0].headers['x-leak'], undefined)
    assert.equal(calls[0].body.max_tokens, 256)
    assert.equal('max_completion_tokens' in calls[0].body, false)

    // 未保存临时模型：沿用表单提交的 capabilities.maxTokensField
    const temp = await app.request('/settings/ai/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        protocol: 'openai-completions',
        baseUrl: 'https://other.example.com/v1',
        apiKey: 'tmp-key',
        model: 'tmp-model',
        capabilities: { maxTokensField: 'max_tokens' },
        maxCompletionTokens: 64,
      }),
    })
    assert.equal((await temp.json()).ok, true)
    assert.equal(calls[1].url, 'https://other.example.com/v1/chat/completions')
    assert.equal(calls[1].body.model, 'tmp-model')
    assert.equal(calls[1].body.max_tokens, 64)
    assert.equal('max_completion_tokens' in calls[1].body, false)

    // 已保存服务商没有模型：清晰失败，不请求上游
    const empty = await app.request('/settings/ai/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ providerId: 'empty' }),
    })
    assert.equal(empty.status, 400)
    const emptyBody = await empty.json()
    assert.equal(emptyBody.ok, false)
    assert.match(emptyBody.error, /尚未添加模型/)
    assert.equal(calls.length, 2)

    // 临时测试没有真实模型名：同样拒绝，不再回退到 'test'
    const tempNoModel = await app.request('/settings/ai/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ protocol: 'openai-completions', baseUrl: 'https://other.example.com/v1', apiKey: 'tmp-key' }),
    })
    assert.equal(tempNoModel.status, 400)
    const tempNoModelBody = await tempNoModel.json()
    assert.equal(tempNoModelBody.ok, false)
    assert.match(tempNoModelBody.error, /模型名/)
    assert.equal(calls.length, 2)
  } finally {
    globalThis.fetch = original
  }
})

test('PUT /settings/ai 校验 provider id 与跨服务商 model id 唯一', async () => {
  const model = (id: string) => ({
    id,
    label: id,
    model: 'shared-upstream',
    maxCompletionTokens: 2000,
    capabilities: { streaming: true, usage: true, reasoning: false, jsonSchema: false, maxTokensField: 'max_completion_tokens' },
    pricing: null,
  })
  const provider = (id: string, models: unknown[]) => ({
    id,
    label: id,
    protocol: 'openai-completions',
    baseUrl: 'https://example.com/v1',
    apiKey: 'secret',
    enabled: true,
    defaultHeaders: {},
    models,
  })
  const duplicateProvider = await app.request('/settings/ai', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ providers: [provider('dup', [model('m-a')]), provider('dup', [model('m-b')])] }),
  })
  assert.equal(duplicateProvider.status, 400)
  assert.match((await duplicateProvider.json()).detail.join('\n'), /服务商 id 重复：dup/)

  const duplicateModel = await app.request('/settings/ai', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ providers: [provider('p-a', [model('same-model')]), provider('p-b', [model('same-model')])] }),
  })
  assert.equal(duplicateModel.status, 400)
  assert.match((await duplicateModel.json()).detail.join('\n'), /模型 id 重复：same-model/)
})

test('目录只按 model.id 去重：不同服务商同名模型并存，默认值回落可用项，价格按 provider 区分', async () => {
  const priced = (value: number) => ({ input: value, output: value, cacheHit: value, cacheWrite5m: value, cacheWrite1h: value })
  const response = await app.request('/settings/ai', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      enabled: true,
      defaultModelId: 'a-model',
      providers: [{
        id: 'provider-a',
        label: 'A',
        protocol: 'openai-completions',
        baseUrl: 'https://a.example.com/v1',
        apiKey: 'key-a',
        enabled: false,
        models: [{
          id: 'a-model', label: 'A', model: 'shared-upstream', maxCompletionTokens: 1000, pricing: priced(1),
          capabilities: { streaming: true, usage: true, reasoning: false, jsonSchema: false, maxTokensField: 'max_completion_tokens' },
        }],
      }, {
        id: 'provider-b',
        label: 'B',
        protocol: 'anthropic-messages',
        baseUrl: 'https://b.example.com/v1',
        apiKey: 'key-b',
        enabled: true,
        models: [{
          id: 'b-model', label: 'B', model: 'shared-upstream', maxCompletionTokens: 1000, pricing: priced(2),
          capabilities: { streaming: true, usage: true, reasoning: false, jsonSchema: false, maxTokensField: 'max_completion_tokens' },
        }],
      }],
    }),
  })
  assert.equal(response.status, 200)
  const { modelCatalog, defaultModelId, publicModelCatalog } = await import('../ai/modelCatalog')
  const { modelPrices } = await import('../ai/pricing')
  assert.deepEqual(modelCatalog().map((entry) => entry.id), ['a-model', 'b-model'])
  assert.equal(defaultModelId(), 'b-model')
  const pub = publicModelCatalog()
  assert.equal(pub.find((entry) => entry.id === 'a-model')?.enabled, false)
  assert.equal(pub.find((entry) => entry.id === 'b-model')?.is_default, true)
  assert.equal(modelPrices('shared-upstream', process.env, 'provider-a')?.input, '1')
  assert.equal(modelPrices('shared-upstream', process.env, 'provider-b')?.input, '2')
})

test('敏感 defaultHeaders 掩码返回，掩码回存保留真实值；短密钥不再泄露尾字符', async () => {
  const payload = gatewayPayload()
  payload.providers[0].defaultHeaders = {
    'x-api-key': 'header-secret',
    Authorization: 'Bearer abcdef',
    'x-opencode-session': '{{conversation}}',
  } as Record<string, string>
  const first = await app.request('/settings/ai', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  const firstBody = await first.json()
  assert.equal(firstBody.ai.providers[0].defaultHeaders['x-api-key'], '•••cret')
  assert.equal(firstBody.ai.providers[0].defaultHeaders.Authorization, '•••cdef')
  assert.equal(firstBody.ai.providers[0].defaultHeaders['x-opencode-session'], '{{conversation}}')
  assert.ok(!JSON.stringify(firstBody).includes('header-secret'))
  assert.ok(!JSON.stringify(firstBody).includes('Bearer abcdef'))

  // 将 GET 得到的掩码原样回存：服务端按同名旧头恢复真实值
  const second = await app.request('/settings/ai', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(firstBody.ai),
  })
  assert.equal(second.status, 200)
  assert.equal(getSettings().ai.providers[0].defaultHeaders['x-api-key'], 'header-secret')
  assert.equal(getSettings().ai.providers[0].defaultHeaders.Authorization, 'Bearer abcdef')

  // 短 key 全部掩码
  const shortKey = gatewayPayload({ providers: [{ ...payload.providers[0], id: 'short', apiKey: 'abcd' }] })
  const shortRes = await (await app.request('/settings/ai', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(shortKey),
  })).json()
  assert.equal(shortRes.ai.providers[0].apiKey, '•••')
})

test('PUT /settings/ai 禁止用掩码旧密钥把已存密钥改绑到新协议或新地址，必须提交新明文密钥', async () => {
  const first = await app.request('/settings/ai', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(gatewayPayload()),
  })
  assert.equal(first.status, 200)
  const masked = (await first.json()).ai
  assert.equal(masked.providers[0].apiKey, '•••cret')

  const moved = await app.request('/settings/ai', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ...masked,
      providers: [{
        ...masked.providers[0],
        baseUrl: 'https://attacker.example/v1',
        defaultHeaders: {},
      }],
    }),
  })
  assert.equal(moved.status, 400)
  assert.match((await moved.json()).detail.join(' '), /重新输入 API 密钥/)
  const still = getSettings().ai.providers[0]
  assert.equal(still.baseUrl, 'https://gateway.example.com/v1')
  assert.equal(still.apiKey, 'real-secret')

  const changedProtocol = await app.request('/settings/ai', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ...masked,
      providers: [{ ...masked.providers[0], protocol: 'anthropic-messages', defaultHeaders: {} }],
    }),
  })
  assert.equal(changedProtocol.status, 400)
  assert.equal(getSettings().ai.providers[0].protocol, 'openai-completions')
  assert.equal(getSettings().ai.providers[0].apiKey, 'real-secret')

  const legitimate = await app.request('/settings/ai', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ...masked,
      providers: [{
        ...masked.providers[0],
        baseUrl: 'https://new-gateway.example.com/v1',
        apiKey: 'new-secret',
        defaultHeaders: {},
      }],
    }),
  })
  assert.equal(legitimate.status, 200)
  assert.equal(getSettings().ai.providers[0].baseUrl, 'https://new-gateway.example.com/v1')
  assert.equal(getSettings().ai.providers[0].apiKey, 'new-secret')
})

test('PUT /settings/ai 换连接时不会把旧敏感固定头的掩码恢复并带给新地址；新明文头仍可设置', async () => {
  const payload = gatewayPayload()
  payload.providers[0].defaultHeaders = {
    Authorization: 'Bearer old-header-secret',
    'x-api-key': 'old-header-key',
    'x-opencode-session': '{{conversation}}',
  }
  const first = await app.request('/settings/ai', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  assert.equal(first.status, 200)
  const masked = (await first.json()).ai
  assert.ok(JSON.stringify(masked).includes('•••'))

  const moved = await app.request('/settings/ai', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ...masked,
      providers: [{
        ...masked.providers[0],
        baseUrl: 'https://other-gateway.example.com/v1',
        apiKey: 'new-secret',
        defaultHeaders: { ...masked.providers[0].defaultHeaders, 'x-api-key': 'new-header-key' },
      }],
    }),
  })
  assert.equal(moved.status, 200)
  const stored = getSettings().ai.providers[0]
  assert.equal(stored.baseUrl, 'https://other-gateway.example.com/v1')
  assert.equal(stored.apiKey, 'new-secret')
  assert.equal(stored.defaultHeaders.Authorization, undefined)
  assert.equal(stored.defaultHeaders['x-api-key'], 'new-header-key')
  assert.equal(stored.defaultHeaders['x-opencode-session'], '{{conversation}}')
  assert.ok(!JSON.stringify(stored).includes('old-header-secret'))
})

test('价格与预算保存前校验有限、非负、最多 6 位小数', async () => {
  const tooSmall = await app.request('/settings/ai', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(gatewayPayload({ dailyBudgetCny: 0.0000001 })),
  })
  assert.equal(tooSmall.status, 400)
  const tooPrecise = await app.request('/settings/ai', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(gatewayPayload({ dailyBudgetCny: 0.1234567 })),
  })
  assert.equal(tooPrecise.status, 400)
  const payload = gatewayPayload({ dailyBudgetCny: 0.000001 })
  payload.providers[0].models[0].pricing = {
    input: 0.1234567,
    output: 1,
    cacheHit: 1,
    cacheWrite5m: 1,
    cacheWrite1h: 1,
  }
  const badPrice = await app.request('/settings/ai', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  assert.equal(badPrice.status, 400)
  const good = await app.request('/settings/ai', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(gatewayPayload({ dailyBudgetCny: 0.000001 })),
  })
  assert.equal(good.status, 200)
  assert.equal((await good.json()).ai.dailyBudgetCny, 0.000001)
})
