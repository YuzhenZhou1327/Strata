import assert from 'node:assert/strict'
import { after, before, beforeEach, test } from 'node:test'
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

const { scoreJobWithLLM, runScoring, scoreRunState } = await import('./scorer')
const { db, client } = await import('../db')
const schema = await import('../../../db/schema')

const JOB_ID = '00000000-0000-4000-8000-00000000c501'
const JOB = { id: JOB_ID, title: '虚构岗位', company: '虚构公司', location: '上海', salaryMin: null, salaryMax: null, description: '虚构 JD' }
const PREFS = { industries: [], roles: [], locations: [], salaryMin: null, keywordsInclude: [], keywordsExclude: [], experienceMin: null, backgroundText: '虚构背景' }

before(async () => {
  await migrate(db, { migrationsFolder: migrationsFolder })
})
beforeEach(async () => {
  await db.delete(schema.modelUsageRequests)
  await db.delete(schema.modelBudgetDays)
  await db.delete(schema.feedbackEvents)
  await db.delete(schema.jobs)
  await db.insert(schema.jobs).values({
    id: JOB_ID,
    title: JOB.title,
    company: JOB.company,
    location: JOB.location,
    source: 'fake',
    sourceUrl: 'https://example.com/scoring',
    description: JOB.description,
    dedupKey: 'fake-scoring-job',
  })
  process.env.AI_DAILY_BUDGET_CNY = '2'
})
after(async () => {
  await db.delete(schema.modelUsageRequests)
  await db.delete(schema.modelBudgetDays)
  await client.end()
})

const failureCases = [
  { name: '401', expected: 'HTTP 401', respond: async () => new Response('{"error":"fake"}', { status: 401 }) },
  { name: '429', expected: 'HTTP 429', respond: async () => new Response('{"error":"fake"}', { status: 429 }) },
  { name: '上游 500', expected: 'HTTP 500', respond: async () => new Response('{"error":"fake"}', { status: 500 }) },
  { name: '断网', expected: '调用异常', respond: async () => { throw new TypeError('fake network failure') } },
  { name: '超时', expected: '调用异常', respond: async () => { throw new DOMException('fake timeout', 'TimeoutError') } },
]

for (const failure of failureCases) {
  test(`岗位评分 ${failure.name} 仅请求并结算一次，岗位保持待处理`, async () => {
    let calls = 0
    globalThis.fetch = async () => {
      calls += 1
      return failure.respond()
    }
    const result = await scoreJobWithLLM(JOB, PREFS)
    assert.equal(result.result, null)
    assert.ok(result.error?.includes(failure.expected))
    assert.equal(calls, 1)
    const rows = await db.select().from(schema.modelUsageRequests)
    assert.equal(rows.length, 1)
    assert.equal(rows[0].status, 'conservative')
    assert.equal(rows[0].actualAmount, rows[0].reservedAmount)
    const [job] = await db.select().from(schema.jobs).where(eq(schema.jobs.id, JOB_ID))
    assert.equal(job.llmEval, null)
  })
}

test('预算内评分保持原行为并记录真实 fake usage', async () => {
  globalThis.fetch = async (_input, init) => {
    const body = JSON.parse(String(init?.body))
    assert.equal(body.model, 'fake-scoring')
    assert.equal(body.reasoning_effort, 'low')
    assert.equal(body.max_completion_tokens, 1024)
    return new Response(JSON.stringify({ choices: [{ message: { content: '{"score":91,"reasons":["虚构理由"],"highlight":"虚构看点"}' } }], usage: { prompt_tokens: 100, completion_tokens: 20 } }), { status: 200 })
  }
  const result = await scoreJobWithLLM(JOB, PREFS)
  assert.equal(result.result?.score, 91)
  const rows = await db.select().from(schema.modelUsageRequests)
  assert.equal(rows.length, 1)
  assert.equal(rows[0].status, 'completed')
})

test('预算耗尽停止新调用，岗位保持待处理', async () => {
  process.env.AI_DAILY_BUDGET_CNY = '0'
  let calls = 0
  globalThis.fetch = async () => {
    calls += 1
    throw new Error('不应调用')
  }
  const result = await scoreJobWithLLM(JOB, PREFS)
  assert.equal(result.error, 'BUDGET_EXCEEDED')
  assert.equal(result.result, null)
  assert.equal(calls, 0)
  const [job] = await db.select().from(schema.jobs).where(eq(schema.jobs.id, JOB_ID))
  assert.equal(job.llmEval, null)
})

test('近同时评分第二次为 busy，上游不翻倍，异常后 running 正确释放', async () => {
  let calls = 0
  let release: ((response: Response) => void) | undefined
  globalThis.fetch = async () => {
    calls += 1
    return new Promise<Response>((resolve) => { release = resolve })
  }
  const first = runScoring(PREFS, { jobIds: [JOB_ID] })
  await new Promise((resolve) => setImmediate(resolve))
  const second = await runScoring(PREFS, { jobIds: [JOB_ID] })
  assert.equal(second.mode, 'busy')
  for (let index = 0; index < 100 && !release; index++) {
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  assert.ok(release)
  release(new Response(JSON.stringify({ choices: [{ message: { content: '{"score":88,"reasons":[],"highlight":"fake"}' } }], usage: { prompt_tokens: 10, completion_tokens: 5 } }), { status: 200 }))
  const firstResult = await first
  assert.equal(firstResult.mode, 'sync')
  assert.equal(calls, 1)
  assert.equal(scoreRunState().running, false)
  assert.equal((await db.select().from(schema.modelUsageRequests)).length, 1)

  globalThis.fetch = async () => { throw new Error('fake upstream failure') }
  await runScoring(PREFS, { jobIds: [JOB_ID] })
  assert.equal(scoreRunState().running, false)
})

test('AI 开关关闭时评分与批量评分直接跳过：不请求、不预留、不扣预算', async () => {
  process.env.AI_CHAT_ENABLED = 'false'
  let calls = 0
  globalThis.fetch = async () => {
    calls += 1
    throw new Error('AI 关闭后不应发起网络请求')
  }
  try {
    const single = await scoreJobWithLLM(JOB, PREFS)
    assert.equal(single.result, null)
    assert.equal(single.error, 'FEATURE_DISABLED')
    const sync = await runScoring(PREFS, { jobIds: [JOB_ID] })
    assert.equal(sync.error, 'FEATURE_DISABLED')
    assert.equal(sync.started, 0)
    assert.equal(sync.mode, 'sync')
    const asyncRun = await runScoring(PREFS, { jobIds: [JOB_ID], async: true })
    assert.equal(asyncRun.error, 'FEATURE_DISABLED')
    assert.equal(asyncRun.started, 0)
    assert.equal(asyncRun.mode, 'async')
    assert.equal(calls, 0)
    assert.equal((await db.select().from(schema.modelUsageRequests)).length, 0)
    assert.equal((await db.select().from(schema.modelBudgetDays)).length, 0)
    assert.equal(scoreRunState().running, false)
  } finally {
    process.env.AI_CHAT_ENABLED = 'true'
  }
})
