import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { Hono } from 'hono'
import { migrate } from 'drizzle-orm/postgres-js/migrator'
import { migrationsFolder } from '../migrations-folder'

const testUrl = new URL(process.env.DATABASE_URL!)
testUrl.pathname = '/nextcareer_m5_test'
process.env.DATABASE_URL = testUrl.toString()

const { db, client } = await import('../db')
const schema = await import('../../../db/schema')
const { exportRoute } = await import('./export')

before(async () => {
  await migrate(db, { migrationsFolder: migrationsFolder })
  await db.insert(schema.materials).values({
    id: '00000000-0000-4000-8000-00000000d701',
    project: '虚构导出项目',
    title: '虚构导出故事',
    attachments: [{ name: 'fake.pdf', size: 128, mime: 'application/pdf', importedAt: '2026-12-12T00:00:00Z' }],
  })
})

after(async () => {
  await db.delete(schema.materials)
  await client.end()
})

test('导出八类用户数据、附件元信息和下载文件名，不包含运行台账', async () => {
  const app = new Hono().route('/api/export', exportRoute)
  const response = await app.request('/api/export')
  assert.equal(response.status, 200)
  assert.match(response.headers.get('Content-Disposition') ?? '', /strata-export-\d{8}\.json/)
  const body = await response.json()
  assert.equal(body.format, 'strata-export')
  assert.deepEqual(Object.keys(body.data), ['jobs', 'feedback_events', 'preferences', 'materials', 'interview_questions', 'inspirations', 'conversations', 'resume_strategy_reports'])
  assert.equal(body.data.materials[0].attachments[0].name, 'fake.pdf')
  assert.equal(JSON.stringify(body.data).includes('model_usage_requests'), false)
  assert.equal(JSON.stringify(body.data).includes('push_log'), false)
})
