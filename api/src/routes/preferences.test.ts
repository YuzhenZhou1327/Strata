import assert from 'node:assert/strict'
import { after, before, beforeEach, test } from 'node:test'
import { Hono } from 'hono'
import { eq } from 'drizzle-orm'
import { migrate } from 'drizzle-orm/postgres-js/migrator'
import { migrationsFolder } from '../migrations-folder'

const testUrl = new URL(process.env.DATABASE_URL!)
testUrl.pathname = '/strata_m5_test'
process.env.DATABASE_URL = testUrl.toString()
process.env.MOONSHOT_API_KEY = 'fake-key'
process.env.MOONSHOT_MODEL = 'fake-scoring'
process.env.AI_CHAT_ENABLED = 'true'
process.env.AI_BUDGET_ENFORCE = 'true'
for (const name of ['INPUT', 'OUTPUT', 'CACHE_HIT', 'CACHE_WRITE_5M', 'CACHE_WRITE_1H']) {
  process.env[`AI_PRICE_FAKE_SCORING_${name}_CNY_PER_MTOK`] = '1'
}

const { db, client } = await import('../db')
const schema = await import('../../../db/schema')
const { preferencesRoute } = await import('./preferences')
const { loadPrefs } = await import('./internal')

const PREF_ID = '00000000-0000-4000-8000-00000000d501'
const JOB_ID = '00000000-0000-4000-8000-00000000d502'

before(async () => {
  await migrate(db, { migrationsFolder: migrationsFolder })
})
beforeEach(async () => {
  await db.delete(schema.modelUsageRequests)
  await db.delete(schema.modelBudgetDays)
  await db.delete(schema.feedbackEvents)
  await db.delete(schema.jobs)
  await db.delete(schema.preferences)
  await db.insert(schema.jobs).values({
    id: JOB_ID, title: '虚构岗位', company: '虚构公司', location: '上海', source: 'fake', sourceUrl: 'https://example.com/job', description: '虚构 JD', dedupKey: 'fake-prefs-job', collectedAt: new Date(),
  })
})
after(async () => {
  await new Promise((resolve) => setTimeout(resolve, 50))
  await db.delete(schema.modelUsageRequests)
  await db.delete(schema.modelBudgetDays)
  await db.delete(schema.jobs)
  await db.delete(schema.preferences)
  await client.end()
})

function payload(industries: string[]) {
  return {
    id: PREF_ID,
    industries,
    roles: ['产品经理'],
    locations: ['上海'],
    salaryMin: null,
    keywordsInclude: [],
    keywordsExclude: [],
    experienceMin: null,
    backgroundText: null,
    updatedAt: new Date().toISOString(),
  }
}

test('仅行业变化触发受控重评，保存相同内容不重复触发', async () => {
  let calls = 0
  globalThis.fetch = async (_input, init) => {
    calls += 1
    const body = JSON.parse(String(init?.body))
    assert.match(body.messages[1].content, /目标行业：人工智能/)
    return new Response(JSON.stringify({ choices: [{ message: { content: '{"score":88,"reasons":[],"highlight":"fake"}' } }], usage: { prompt_tokens: 10, completion_tokens: 5 } }), { status: 200 })
  }
  const app = new Hono().route('/api/preferences', preferencesRoute)
  const first = await app.request('/api/preferences', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload(['人工智能'])) })
  assert.equal(first.status, 200)
  for (let index = 0; index < 100 && calls === 0; index++) await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(calls, 1)
  assert.deepEqual((await loadPrefs()).industries, ['人工智能'])
  const second = await app.request('/api/preferences', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload(['人工智能'])) })
  assert.equal(second.status, 200)
  await new Promise((resolve) => setTimeout(resolve, 50))
  assert.equal(calls, 1)
})

test('experienceMin 缺省不清空已存值；显式 null 清空、0 有效；非法数值返回 400', async () => {
  // 本测试只验证偏好保存语义，关闭 AI 避免异步重评与其它测试的 fetch stub 相互干扰
  const previousAiEnabled = process.env.AI_CHAT_ENABLED
  process.env.AI_CHAT_ENABLED = 'false'
  try {
    const app = new Hono().route('/api/preferences', preferencesRoute)
    const put = (body: Record<string, unknown>) => app.request('/api/preferences', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    const first = await put({ ...payload([]), experienceMin: 3, backgroundText: '虚构背景' })
    assert.equal(first.status, 200)
    assert.equal((await first.json()).experienceMin, 3)

    const legacy = payload([])
    delete (legacy as Partial<typeof legacy>).experienceMin
    const second = await put(legacy)
    assert.equal(second.status, 200)
    assert.equal((await second.json()).experienceMin, 3)
    assert.equal((await loadPrefs()).experienceMin, 3)

    const cleared = await put({ ...legacy, experienceMin: null })
    assert.equal(cleared.status, 200)
    assert.equal((await cleared.json()).experienceMin, null)

    const zero = await put({ ...legacy, experienceMin: 0 })
    assert.equal(zero.status, 200)
    assert.equal((await zero.json()).experienceMin, 0)

    for (const invalid of [-1, 1.5]) {
      assert.equal((await put({ ...legacy, experienceMin: invalid })).status, 400)
    }
    assert.equal((await loadPrefs()).experienceMin, 0)
    // salary_min 是 integer 列，小数必须 400 而不是保存时 500
    assert.equal((await put({ ...legacy, salaryMin: 0.5 })).status, 400)
    assert.equal((await put({ ...legacy, salaryMin: 25000 })).status, 200)
    assert.equal((await loadPrefs()).salaryMin, 25000)
    assert.equal((await put({ ...legacy, salaryMin: -1 })).status, 400)
  } finally {
    if (previousAiEnabled === undefined) delete process.env.AI_CHAT_ENABLED
    else process.env.AI_CHAT_ENABLED = previousAiEnabled
  }
})
