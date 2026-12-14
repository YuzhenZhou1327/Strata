import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { eq, sql } from 'drizzle-orm'
import { migrate } from 'drizzle-orm/postgres-js/migrator'
import { migrationsFolder } from './migrations-folder'

const testUrl = new URL(process.env.DATABASE_URL!)
testUrl.pathname = '/nextcareer_m5_test'
process.env.DATABASE_URL = testUrl.toString()

const { db, client } = await import('./db')
const schema = await import('../../db/schema')
const { addFeedback } = await import('./feedback')

const JOB_ID = '00000000-0000-4000-8000-00000000e501'

before(async () => {
  await migrate(db, { migrationsFolder: migrationsFolder })
  await db.insert(schema.jobs).values({
    id: JOB_ID, title: '虚构岗位', company: '虚构公司', location: '上海', source: 'fake', sourceUrl: 'https://example.com/job', description: '虚构 JD', dedupKey: 'fake-feedback-job',
  })
})

after(async () => {
  await db.execute(sql`DROP TRIGGER IF EXISTS fail_feedback_insert ON feedback_events`)
  await db.execute(sql`DROP FUNCTION IF EXISTS fail_feedback_insert()`)
  await db.delete(schema.feedbackEvents)
  await db.delete(schema.jobs)
  await client.end()
})

test('新反馈插入失败时旧有效状态回滚保留', async () => {
  await db.insert(schema.feedbackEvents).values({ jobId: JOB_ID, action: 'interested', reason: '职能对口' })
  await db.execute(sql`
    CREATE OR REPLACE FUNCTION fail_feedback_insert() RETURNS trigger AS $trigger$
    BEGIN
      RAISE EXCEPTION 'FAIL_FEEDBACK_INSERT_TEST';
    END;
    $trigger$ LANGUAGE plpgsql;
  `)
  await db.execute(sql`CREATE TRIGGER fail_feedback_insert BEFORE INSERT ON feedback_events FOR EACH ROW EXECUTE FUNCTION fail_feedback_insert()`)
  await assert.rejects(addFeedback(JOB_ID, 'pass', '职能'))
  const [previous] = await db.select().from(schema.feedbackEvents).where(eq(schema.feedbackEvents.jobId, JOB_ID))
  assert.equal(previous.action, 'interested')
  assert.equal(previous.canceledAt, null)
})
