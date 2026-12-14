import assert from 'node:assert/strict'
import { after, before, beforeEach, test } from 'node:test'
import { Hono } from 'hono'
import { migrate } from 'drizzle-orm/postgres-js/migrator'
import { migrationsFolder } from '../migrations-folder'

const testUrl = new URL(process.env.DATABASE_URL!)
testUrl.pathname = '/nextcareer_m5_test'
process.env.DATABASE_URL = testUrl.toString()

const { db, client } = await import('../db')
const schema = await import('../../../db/schema')
const { questionsRoute } = await import('./questions')

const QUESTION_ID = '00000000-0000-4000-8000-00000000d601'

before(async () => {
  await migrate(db, { migrationsFolder: migrationsFolder })
})

beforeEach(async () => {
  await db.delete(schema.interviewQuestions)
  await db.insert(schema.interviewQuestions).values({
    id: QUESTION_ID,
    category: '行为面',
    question: '虚构测试问题',
    answerDraft: '虚构回答',
  })
})

after(async () => {
  await db.delete(schema.interviewQuestions)
  await client.end()
})

test('删除问题成功，重复删除返回 404，非法 ID 返回 400', async () => {
  const app = new Hono().route('/api/questions', questionsRoute)
  const response = await app.request(`/api/questions/${QUESTION_ID}`, { method: 'DELETE' })
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), { ok: true })
  assert.deepEqual(await db.select().from(schema.interviewQuestions), [])
  assert.equal((await app.request(`/api/questions/${QUESTION_ID}`, { method: 'DELETE' })).status, 404)
  assert.equal((await app.request('/api/questions/not-a-uuid', { method: 'DELETE' })).status, 400)
})
