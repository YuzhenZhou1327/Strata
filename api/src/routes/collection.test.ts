import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { Hono } from 'hono'
import { collectorSettingsDefaults, type CollectorSettings } from '../settings/schema'

process.env.COLLECTOR_INTERNAL_URL = 'http://collector.test'
const { collectionRoute, createCollectionRoute } = await import('./collection')
const app = new Hono().route('/api/collection', collectionRoute)
const originalFetch = globalThis.fetch
const run = { id: '10000000-0000-4000-8000-000000000001', status: 'running', sources: [] }

type CollectorPayload = {
  config: {
    rate_limit: Record<string, number>
    liepin: Record<string, unknown>
    boss: Record<string, unknown>
  }
}

async function captureRunsPayload(
  context: TestContext,
  target: Hono,
): Promise<{ status: number; payload: CollectorPayload }> {
  let payload: CollectorPayload | undefined
  context.mock.method(globalThis, 'fetch', async (_input: RequestInfo | URL, init?: RequestInit) => {
    payload = JSON.parse(String(init?.body)) as CollectorPayload
    return Response.json(run, { status: 202 })
  })
  const response = await target.request('/api/collection/runs', { method: 'POST' })
  assert.ok(payload, 'collector /runs 应收到 config payload')
  return { status: response.status, payload }
}

test('API 启动采集并转发 worker 防重复响应', async (context) => {
  const calls: string[] = []
  context.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
    calls.push(String(input))
    return Response.json(run, { status: calls.length === 1 ? 202 : 409 })
  })
  const first = await app.request('/api/collection/runs', { method: 'POST' })
  const duplicate = await app.request('/api/collection/runs', { method: 'POST' })
  assert.equal(first.status, 202)
  assert.equal(duplicate.status, 409)
  assert.deepEqual(calls, ['http://collector.test/runs', 'http://collector.test/runs'])
})

test('API 查询任务状态以支持页面刷新恢复', async (context) => {
  context.mock.method(globalThis, 'fetch', async () => Response.json({ ...run, status: 'completed', inserted: 2 }))
  const response = await app.request(`/api/collection/runs/${run.id}`)
  assert.equal(response.status, 200)
  assert.equal((await response.json()).inserted, 2)
})

test('worker 未启动时返回可操作的 503 提示', async (context) => {
  context.mock.method(globalThis, 'fetch', async () => { throw new Error('connection refused') })
  const response = await app.request('/api/collection/runs', { method: 'POST' })
  assert.equal(response.status, 503)
  const body = await response.json()
  assert.equal(body.code, 'COLLECTOR_UNAVAILABLE')
  assert.match(body.error, /重启应用/)
})

test('默认设置下采集 payload 的 BOSS 块取默认值，并保留猎聘与限流配置', async (context) => {
  const { status, payload } = await captureRunsPayload(context, app)
  assert.equal(status, 202)
  assert.deepEqual(payload.config.boss, {
    enabled: true,
    browser: 'auto',
    cities: ['上海'],
    max_pages_per_keyword: 3,
    detail_cap_per_run: 15,
  })
  assert.deepEqual(payload.config.liepin, {
    enabled: true,
    cities: ['010', '020'],
    page_size: 40,
    max_pages_per_keyword: 3,
  })
  assert.deepEqual(payload.config.rate_limit, {
    search_interval_sec: 2,
    detail_interval_sec: 4,
    detail_cap_per_run: 100,
  })
})

test('采集 payload 的 BOSS 块与当前设置一致，且不传 cdp_port', async (context) => {
  const settings: CollectorSettings = {
    ...collectorSettingsDefaults(),
    enabled: false,
    cities: ['020'],
    pageSize: 20,
    maxPagesPerKeyword: 2,
    searchIntervalSec: 3,
    detailIntervalSec: 5,
    detailCapPerRun: 40,
    bossEnabled: false,
    bossBrowser: 'edge',
    bossCities: ['上海', '101020100'],
    bossMaxPagesPerKeyword: 7,
    bossDetailCapPerRun: 25,
  }
  const customApp = new Hono().route('/api/collection', createCollectionRoute(() => settings))
  const { status, payload } = await captureRunsPayload(context, customApp)
  assert.equal(status, 202)
  assert.deepEqual(payload, {
    config: {
      rate_limit: { search_interval_sec: 3, detail_interval_sec: 5, detail_cap_per_run: 40 },
      liepin: { enabled: false, cities: ['020'], page_size: 20, max_pages_per_keyword: 2 },
      boss: {
        enabled: false,
        browser: 'edge',
        cities: ['上海', '101020100'],
        max_pages_per_keyword: 7,
        detail_cap_per_run: 25,
      },
    },
  })
  // 浏览器调试端口由 collector 默认 9222 决定，API 不持有也不下发 cdp_port。
  assert.equal('cdp_port' in payload.config.boss, false)
})

test('登录等待期间 collector 对 /runs 返回 409 BOSS_SETUP_IN_PROGRESS 时原样透传', async (context) => {
  const busy = { error: '正在等待 BOSS 登录，请登录完成后再开始采集', code: 'BOSS_SETUP_IN_PROGRESS' }
  context.mock.method(globalThis, 'fetch', async () => Response.json(busy, { status: 409 }))
  const response = await app.request('/api/collection/runs', { method: 'POST' })
  assert.equal(response.status, 409)
  assert.deepEqual(await response.json(), busy)
})

test.after(() => { globalThis.fetch = originalFetch })
