import assert from 'node:assert/strict'
import { after, before, beforeEach, test } from 'node:test'
import { eq } from 'drizzle-orm'
import { Hono } from 'hono'
import { migrate } from 'drizzle-orm/postgres-js/migrator'
import { migrationsFolder } from '../migrations-folder'

const testUrl = new URL(process.env.DATABASE_URL!)
testUrl.pathname = '/nextcareer_m5_test'
process.env.DATABASE_URL = testUrl.toString()
process.env.MOONSHOT_API_KEY = 'fake-key'
process.env.MOONSHOT_MODEL = 'fake-chat'
process.env.AI_CHAT_ENABLED = 'true'

const { db, client } = await import('../db')
const schema = await import('../../../db/schema')
const { getSettings, resetSettingsCache } = await import('../settings/store')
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
    assert.deepEqual((await response.json()).models, ['model-a', 'model-b'])
  } finally {
    globalThis.fetch = original
  }
})
