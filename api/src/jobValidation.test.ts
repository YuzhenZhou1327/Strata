import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { after, before, test } from 'node:test'
import { eq } from 'drizzle-orm'
import { migrate } from 'drizzle-orm/postgres-js/migrator'
import { migrationsFolder } from './migrations-folder'
import { Hono } from 'hono'

const testUrl = new URL(process.env.DATABASE_URL!)
testUrl.pathname = '/nextcareer_m5_test'
process.env.DATABASE_URL = testUrl.toString()

const { db, client } = await import('./db')
const schema = await import('../../db/schema')
const { validateJobs } = await import('./jobValidation')
const { jobsRoute } = await import('./routes/jobs')
const { internalRoute } = await import('./routes/internal')

const ids = {
  gone: '00000000-0000-4000-8000-00000000d501',
  closed: '00000000-0000-4000-8000-00000000d502',
  ok: '00000000-0000-4000-8000-00000000d503',
  forbidden: '00000000-0000-4000-8000-00000000d504',
  redirect: '00000000-0000-4000-8000-00000000d505',
  error: '00000000-0000-4000-8000-00000000d506',
  slow: '00000000-0000-4000-8000-00000000d507',
  script: '00000000-0000-4000-8000-00000000d508',
  restore: '00000000-0000-4000-8000-00000000d509',
  gone410: '00000000-0000-4000-8000-00000000d510',
  rateLimited: '00000000-0000-4000-8000-00000000d511',
}

const server = createServer((req, res) => {
  if (req.url === '/gone') {
    res.writeHead(404).end('not found')
  } else if (req.url === '/gone410') {
    res.writeHead(410).end('gone')
  } else if (req.url === '/closed') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end('<main>该职位已下线</main>')
  } else if (req.url === '/redirect') {
    res.writeHead(302, { Location: '/gone' }).end()
  } else if (req.url === '/forbidden') {
    res.writeHead(403).end('forbidden')
  } else if (req.url === '/rateLimited') {
    res.writeHead(429).end('rate limited')
  } else if (req.url === '/error') {
    res.writeHead(500).end('error')
  } else if (req.url === '/slow') {
    setTimeout(() => res.writeHead(200).end('late'), 100)
  } else if (req.url === '/script') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end('<script>const message = "职位不存在"</script><main>虚构职位详情</main>')
  } else {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end('<main>虚构职位招聘中</main>')
  }
})

let baseUrl = ''

before(async () => {
  await migrate(db, { migrationsFolder: migrationsFolder })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  baseUrl = `http://127.0.0.1:${address.port}`
  await db.delete(schema.feedbackEvents)
  await db.delete(schema.jobs)
  await db.delete(schema.preferences)
  await db.insert(schema.jobs).values(Object.entries(ids).map(([name, id]) => ({
    id,
    title: `虚构岗位 ${name}`,
    company: '虚构公司',
    location: '上海',
    source: 'fake',
    sourceUrl: `${baseUrl}/${name}`,
    description: '虚构 JD',
    dedupKey: `fake-validation-${name}`,
    archivedAt: name === 'restore' ? new Date('2026-12-01T00:00:00Z') : null,
    archiveReason: name === 'restore' ? 'HTTP_404' : null,
  })))
})

after(async () => {
  await db.delete(schema.feedbackEvents)
  await db.delete(schema.jobs)
  await db.delete(schema.preferences)
  server.close()
  await once(server, 'close')
  await client.end()
})

test('仅明确失效证据归档，异常保留下架记录可恢复且列表排除', async () => {
  const result = await validateJobs({ delayMs: 0, timeoutMs: 30 })
  assert.deepEqual({
    checked: result.checked,
    active: result.active,
    archived: result.archived,
    restored: result.restored,
    stillArchived: result.stillArchived,
    skipped: result.skipped,
    error: result.error,
  }, { checked: 11, active: 2, archived: 3, restored: 1, stillArchived: 0, skipped: 3, error: 2 })

  const rows = await db.select().from(schema.jobs)
  const byId = new Map(rows.map((row) => [row.id, row]))
  assert.ok(byId.get(ids.gone)?.archivedAt)
  assert.equal(byId.get(ids.gone410)?.archiveReason, 'HTTP_410')
  assert.equal(byId.get(ids.closed)?.archiveReason, 'PAGE_OFFLINE:职位已下线')
  assert.equal(byId.get(ids.restore)?.archivedAt, null)
  for (const id of [ids.forbidden, ids.rateLimited, ids.redirect, ids.error, ids.slow, ids.script]) {
    assert.equal(byId.get(id)?.archivedAt, null)
  }
  assert.ok(rows.every((row) => row.lastCheckedAt))

  const app = new Hono().route('/api/jobs', jobsRoute)
  const list = await app.request('/api/jobs')
  assert.equal(list.status, 200)
  const listed = await list.json() as { id: string }[]
  assert.equal(listed.length, 8)
  assert.equal(listed.some((job) => job.id === ids.gone || job.id === ids.gone410 || job.id === ids.closed), false)
  assert.equal((await app.request(`/api/jobs/${ids.gone}`)).status, 404)
  assert.equal((await app.request(`/api/jobs/${ids.ok}`)).status, 200)

  const repeated = await validateJobs({ jobIds: [ids.gone, ids.gone410, ids.closed], delayMs: 0 })
  assert.equal(repeated.archived, 0)
  assert.equal(repeated.stillArchived, 3)
})

test('内网手动入口返回计数并拒绝非法 ID', async () => {
  const app = new Hono().route('/internal', internalRoute)
  const response = await app.request('/internal/validate-jobs', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jobIds: [ids.ok] }),
  })
  assert.equal(response.status, 200)
  const body = await response.json()
  assert.equal(body.checked, 1)
  assert.equal(body.active, 1)
  const invalid = await app.request('/internal/validate-jobs', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jobIds: ['not-a-uuid'] }),
  })
  assert.equal(invalid.status, 400)
})
