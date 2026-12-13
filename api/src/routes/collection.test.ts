import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Hono } from 'hono'

process.env.COLLECTOR_INTERNAL_URL = 'http://collector.test'
const { collectionRoute } = await import('./collection')
const app = new Hono().route('/api/collection', collectionRoute)
const originalFetch = globalThis.fetch
const run = { id: '10000000-0000-4000-8000-000000000001', status: 'running', sources: [] }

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
  assert.match(body.error, /docker compose up/)
})

test.after(() => { globalThis.fetch = originalFetch })
