import assert from 'node:assert/strict'
import { after, before, beforeEach, test } from 'node:test'
import { eq } from 'drizzle-orm'
import { migrate } from 'drizzle-orm/postgres-js/migrator'
import { migrationsFolder } from '../migrations-folder'

const testUrl = new URL(process.env.DATABASE_URL!)
testUrl.pathname = '/nextcareer_m5_test'
process.env.DATABASE_URL = testUrl.toString()

const { db, client } = await import('../db')
const schema = await import('../../../db/schema')
const { createConversation } = await import('./chat')
const { generateReport } = await import('./report')

const PREF_ID = '00000000-0000-4000-8000-00000000f601'
const JOB_ID = '00000000-0000-4000-8000-00000000f602'
const JOB = { id: JOB_ID, title: '虚构 AI 产品经理', company: '虚构公司', location: '上海', salaryMin: null, salaryMax: null, description: '虚构 JD' }
const PREFS = { industries: [], roles: [], locations: [], salaryMin: null, keywordsInclude: [], keywordsExclude: [], experienceMin: null, backgroundText: '虚构简历正文' }

before(async () => {
  await migrate(db, { migrationsFolder: migrationsFolder })
})

beforeEach(async () => {
  process.env.MOONSHOT_API_KEY = 'fake-kimi-key'
  process.env.MOONSHOT_MODEL = 'fake-chat'
  process.env.AI_BUDGET_ENFORCE = 'true'
  process.env.RESUME_STRATEGY_ENABLED = 'true'
  process.env.FAKE_GPT_API_KEY = 'fake-gpt-key'
  process.env.AI_CHAT_MODEL_CATALOG_JSON = JSON.stringify([{
    id: 'fake-gpt',
    label: '虚构 GPT',
    provider: 'openai',
    model: 'fake-gpt',
    baseUrl: 'https://example.com/gpt/v1',
    apiKeyEnv: 'FAKE_GPT_API_KEY',
    enabled: true,
    maxCompletionTokens: 1500,
    capabilities: { streaming: true, usage: true, reasoning: false, jsonSchema: false },
  }])
  for (const name of ['INPUT', 'OUTPUT', 'CACHE_HIT', 'CACHE_WRITE_5M', 'CACHE_WRITE_1H']) {
    process.env[`AI_PRICE_FAKE_CHAT_${name}_CNY_PER_MTOK`] = '1'
    process.env[`AI_PRICE_FAKE_GPT_${name}_CNY_PER_MTOK`] = '2'
  }

  await db.delete(schema.aiMessageSaves)
  await db.delete(schema.reportSourceSnapshots)
  await db.delete(schema.reportPushLog)
  await db.delete(schema.resumeStrategyReports)
  await db.delete(schema.resumeStrategySettings)
  await db.delete(schema.feedbackEvents)
  await db.delete(schema.messages)
  await db.delete(schema.conversations)
  await db.delete(schema.jobs)
  await db.delete(schema.materials)
  await db.delete(schema.preferences)
  await db.delete(schema.modelUsageRequests)
  await db.delete(schema.modelBudgetDays)
  await db.insert(schema.preferences).values({
    id: PREF_ID,
    roles: ['AI 产品经理'],
    locations: ['上海'],
    backgroundText: '虚构简历正文',
    updatedAt: new Date(),
  })
  await db.insert(schema.jobs).values({
    id: JOB_ID,
    title: JOB.title,
    company: JOB.company,
    location: JOB.location,
    source: 'fake',
    sourceUrl: 'https://example.com/routing',
    description: JOB.description,
    dedupKey: 'fake-routing-job',
  })
  await db.insert(schema.feedbackEvents).values({ jobId: JOB_ID, action: 'interested' })
})

after(async () => {
  await db.delete(schema.aiMessageSaves)
  await db.delete(schema.reportSourceSnapshots)
  await db.delete(schema.reportPushLog)
  await db.delete(schema.resumeStrategyReports)
  await db.delete(schema.resumeStrategySettings)
  await db.delete(schema.feedbackEvents)
  await db.delete(schema.messages)
  await db.delete(schema.conversations)
  await db.delete(schema.jobs)
  await db.delete(schema.preferences)
  await db.delete(schema.modelUsageRequests)
  await db.delete(schema.modelBudgetDays)
  await client.end()
})

function reportJson() {
  return {
    resume_count: 1,
    overview: '虚构概览',
    directions: [{
      name: '虚构方向',
      summary: '虚构摘要',
      key_capabilities: ['虚构能力一', '虚构能力二'],
      priority_experiences: [],
      evidence: [],
      gaps: [],
    }],
    source_summary: {
      interested_job_count: 1,
      resume_id: PREF_ID,
      resume_name: '当前简历（个人背景）',
      material_ids: [],
      material_count: 0,
    },
  }
}

async function waitForReport(id: string) {
  for (let index = 0; index < 100; index++) {
    const [row] = await db.select().from(schema.resumeStrategyReports).where(eq(schema.resumeStrategyReports.id, id))
    if (row.status === 'done') return row
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error('报告未按预期完成')
}

test('选择 GPT 的 AI 会话不改变评分和报告的 Kimi 路由，GPT 调用为零', async () => {
  const conversation = await createConversation('fake-gpt')
  assert.equal(conversation.provider, 'openai')
  assert.equal(conversation.model, 'fake-gpt')

  const models: string[] = []
  globalThis.fetch = async (_input, init) => {
    const body = JSON.parse(String(init?.body))
    models.push(body.model)
    if (body.response_format?.type === 'json_object') {
      return new Response(JSON.stringify({
        choices: [{ message: { content: '{"score":88,"reasons":["虚构理由"],"highlight":"虚构看点"}' } }],
        usage: { prompt_tokens: 100, completion_tokens: 20 },
      }), { status: 200 })
    }
    return new Response(JSON.stringify({
      choices: [{ message: { content: JSON.stringify(reportJson()) }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 100, completion_tokens: 50 },
    }), { status: 200 })
  }

  const { scoreJobWithLLM } = await import('../llm/scorer')
  const scoring = await scoreJobWithLLM(JOB, PREFS)
  assert.equal(scoring.result?.score, 88)
  const created = await generateReport()
  const report = await waitForReport(created.report.id)
  assert.equal(report.model, 'fake-chat')

  assert.deepEqual(models, ['fake-chat', 'fake-chat'])
  assert.equal(models.filter((model) => model === 'fake-gpt').length, 0)
  const [unchanged] = await db.select().from(schema.conversations).where(eq(schema.conversations.id, conversation.id))
  assert.equal(unchanged.model, 'fake-gpt')
  const usage = await db.select().from(schema.modelUsageRequests)
  assert.equal(usage.length, 2)
  assert.ok(usage.every((row) => row.model === 'fake-chat'))
  assert.equal(usage.filter((row) => row.model === 'fake-gpt').length, 0)
})
