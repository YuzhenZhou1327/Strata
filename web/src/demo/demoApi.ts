import { createDemoState, DEMO_IDS, type DemoState } from './data'
import { migrateDemoSeed } from './migrateSeed'
import type { AIContextSelection, AISaveTargetType, AISettingsInput, AppSettings, CollectorSettings, Material } from '@/types'
import type { ReportRow, ReportState } from '@/lib/reportApi'
import type { BossSetupResult, CollectionRun, CollectionSource } from '@/lib/collectionApi'
import { DEFAULT_BOSS_SETTINGS, validateCollectorSettings } from '@/lib/collectorSettingsRules'

const STORAGE_KEY = 'strata.public-demo.v1'
const SETTINGS_KEY = 'strata.public-demo.settings.v1'
const EMPTY_SELECTION: AIContextSelection = { includePreferences: true, resumeId: DEMO_IDS.resume, materialIds: [DEMO_IDS.material], jobIds: [] }
let state = loadState()
let latestDemoCollection: CollectionRun | null = null
let originalFetch: typeof window.fetch

function loadState(): DemoState {
  try {
    const stored = localStorage.getItem(STORAGE_KEY)
    if (!stored) return createDemoState()
    const parsed = JSON.parse(stored) as DemoState
    if (!Array.isArray(parsed.jobs) || !Array.isArray(parsed.materials) || !Array.isArray(parsed.conversations)) return createDemoState()
    const fresh = createDemoState()
    const saved = { ...fresh, ...parsed, attachments: parsed.attachments ?? {}, preferences: { ...fresh.preferences, ...parsed.preferences } }
    return (parsed.seedVersion ?? 1) === 1 ? migrateDemoSeed(saved, fresh) : saved
  } catch {
    return createDemoState()
  }
}

function persist() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state))
}

/** 公开 Demo 的设置中心：本地伪造一份可编辑配置，保存写进 localStorage。 */
function demoSettingsDefaults(): AppSettings {
  return {
    ai: {
      enabled: true,
      defaultModelId: 'demo-model',
      scoringModelId: null,
      reportModelId: null,
      dailyBudgetCny: 2,
      budgetEnforce: false,
      providers: [{
        id: 'demo-provider',
        label: '演示服务商',
        protocol: 'openai-completions',
        baseUrl: 'https://api.example.com/v1',
        apiKey: 'sk-demo-0001',
        enabled: true,
        defaultHeaders: {},
        models: [{
          id: 'demo-model',
          label: '演示模型',
          model: 'demo-model',
          maxCompletionTokens: 2000,
          capabilities: { streaming: true, usage: true, reasoning: false, jsonSchema: false, maxTokensField: 'max_completion_tokens' },
          pricing: null,
        }],
      }],
    },
    collector: {
      enabled: true,
      cities: ['010', '020'],
      pageSize: 40,
      maxPagesPerKeyword: 3,
      searchIntervalSec: 2,
      detailIntervalSec: 4,
      detailCapPerRun: 100,
      ...DEFAULT_BOSS_SETTINGS,
    },
  }
}

function loadDemoSettings(): AppSettings {
  try {
    const stored = localStorage.getItem(SETTINGS_KEY)
    if (!stored) return demoSettingsDefaults()
    const parsed = JSON.parse(stored) as Partial<AppSettings>
    const fresh = demoSettingsDefaults()
    const providers = parsed.ai && Array.isArray(parsed.ai.providers) ? parsed.ai.providers : fresh.ai.providers
    return {
      ai: { ...fresh.ai, ...parsed.ai, providers },
      collector: { ...fresh.collector, ...parsed.collector },
    }
  } catch {
    return demoSettingsDefaults()
  }
}

let demoSettings = loadDemoSettings()

function persistDemoSettings() {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(demoSettings))
}

function maskDemoKey(key: string): string {
  return key ? `•••${key.slice(-4)}` : ''
}

function maskDemoAi(ai: AISettingsInput): AISettingsInput {
  return { ...ai, providers: ai.providers.map((provider) => ({ ...provider, apiKey: maskDemoKey(provider.apiKey) })) }
}

/** 与后端一致：掩码/空串 = 保留旧密钥，其余视为新明文。 */
function mergeDemoAi(input: AISettingsInput): AISettingsInput {
  return {
    ...input,
    providers: input.providers.map((provider) => {
      const previous = demoSettings.ai.providers.find((item) => item.id === provider.id)
      const apiKey = !provider.apiKey || provider.apiKey.startsWith('•••') ? previous?.apiKey ?? '' : provider.apiKey
      return { ...provider, apiKey }
    }),
  }
}

function validateDemoAi(ai: AISettingsInput): string[] {
  const problems: string[] = []
  if (typeof ai.dailyBudgetCny !== 'number' || ai.dailyBudgetCny < 0 || ai.dailyBudgetCny > 10000) problems.push('dailyBudgetCny: 需为 0–10000 的数字')
  if (!Array.isArray(ai.providers)) return [...problems, 'providers: 需为数组']
  ai.providers.forEach((provider, index) => {
    if (!/^[a-z0-9][a-z0-9-_]{0,39}$/.test(provider.id)) problems.push(`providers.${index}.id: 需匹配小写 slug`)
    if (!provider.label?.trim()) problems.push(`providers.${index}.label: 不能为空`)
    if (!/^https?:\/\/\S+$/.test(provider.baseUrl ?? '')) problems.push(`providers.${index}.baseUrl: 需为 http(s) 地址`)
  })
  return problems
}

function validateDemoCollector(collector: CollectorSettings): string[] {
  return validateCollectorSettings(collector)
}

export function resetDemoState() {
  state = createDemoState()
  latestDemoCollection = null
  persist()
  demoSettings = demoSettingsDefaults()
  persistDemoSettings()
}

function json(value: unknown, status = 200) {
  return new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } })
}

function now() {
  return new Date().toISOString()
}

function readImage(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(new Error('图片读取失败'))
    reader.readAsDataURL(file)
  })
}

function simulateCollection(): CollectionRun {
  const id = '10000000-0000-4000-8000-000000000006'
  const liepinEnabled = demoSettings.collector.enabled
  const bossEnabled = demoSettings.collector.bossEnabled
  const anyEnabled = liepinEnabled || bossEnabled
  const exists = state.jobs.some((job) => job.id === id)
  if (anyEnabled && !exists) {
    const timestamp = now()
    state.jobs.unshift({
      id, title: 'AI Native 产品经理（模拟采集）', company: '虚构新川科技', location: '上海', salaryMin: 30000, salaryMax: 46000, currency: 'CNY', source: 'demo', sourceUrl: 'https://demo.invalid/jobs/simulated-collection', description: '虚构岗位：由公开 Demo 的模拟采集按钮添加，不对应真实招聘信息。', postedAt: timestamp.slice(0, 10), collectedAt: timestamp, dedupKey: 'demo-simulated-collection', llmEval: null, status: 'new', feedbackEvents: [],
      score: { final: 86, llm: 86, rule: 86, ruleDims: { role: 30, salary: 20, company: 20, freshness: 10, experience: 20 }, usedFallback: false, feedback: { total: 0, items: [] }, ruleFacts: ['虚构模拟采集'], llmReasons: ['虚构评分，仅用于演示'], llmHighlight: '模拟采集不会请求真实网站或模型' },
    })
    persist()
  }
  const inserted = anyEnabled && !exists ? 1 : 0
  const skipped = anyEnabled && exists ? 1 : 0
  // 两个来源都出现在报告里：未启用的来源标 disabled；模拟新增只记到第一个启用来源，避免重复计数。
  const liepinSource: CollectionSource = liepinEnabled
    ? { name: '猎聘', kind: 'liepin', status: 'success', extracted: inserted, inserted, skipped, error: null }
    : { name: '猎聘', kind: 'liepin', status: 'disabled', extracted: 0, error: null }
  const bossInserted = bossEnabled && !liepinEnabled ? inserted : 0
  const bossSkipped = bossEnabled && !liepinEnabled ? skipped : 0
  const bossSource: CollectionSource = bossEnabled
    ? { name: 'BOSS直聘', kind: 'boss', status: bossInserted || bossSkipped ? 'success' : 'empty', extracted: bossInserted, inserted: bossInserted, skipped: bossSkipped, error: null }
    : { name: 'BOSS直聘', kind: 'boss', status: 'disabled', extracted: 0, error: null }
  latestDemoCollection = {
    id: crypto.randomUUID(), status: anyEnabled ? 'completed' : 'all_disabled', demo: true, inserted, skipped, updated: 0, filtered: 0,
    sources: [liepinSource, bossSource],
    scoring: { status: 'skipped' }, error: null,
  }
  return latestDemoCollection
}

async function body<T>(request: Request): Promise<T> {
  return await request.json() as T
}

function listConversations() {
  return state.conversations.map(({ messages, ...conversation }) => {
    const first = messages[0]
    const last = messages.at(-1)
    return {
      ...conversation,
      title: first?.content.slice(0, 24) || '新对话',
      lastMessage: last?.content ?? null,
      messageCount: messages.length,
    }
  }).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
}

function estimate(selection: AIContextSelection) {
  const segments = [
    ...(selection.includePreferences ? [{ sourceType: 'preferences' as const, sourceId: state.preferences.id, name: '求职偏好', content: JSON.stringify(state.preferences), length: JSON.stringify(state.preferences).length, version: state.preferences.updatedAt, hash: state.preferences.updatedAt }] : []),
    ...(selection.resumeId ? [{ sourceType: 'resume' as const, sourceId: state.preferences.id, name: '当前简历', content: state.preferences.backgroundText ?? '', length: (state.preferences.backgroundText ?? '').length, version: state.preferences.updatedAt, hash: state.preferences.updatedAt }] : []),
    ...state.materials.filter((material) => selection.materialIds.includes(material.id)).map((material) => ({ sourceType: 'material' as const, sourceId: material.id, name: material.title, content: material.content ?? '', length: (material.content ?? '').length, version: material.updatedAt, hash: material.updatedAt })),
    ...state.jobs.filter((job) => selection.jobIds.includes(job.id)).map((job) => ({ sourceType: 'job' as const, sourceId: job.id, name: `${job.company} · ${job.title}`, content: job.description ?? '', length: (job.description ?? '').length, version: job.collectedAt, hash: job.dedupKey })),
  ]
  const totalChars = segments.reduce((sum, segment) => sum + segment.length, 0)
  return { totalChars, limitChars: 20000, exceeds: totalChars > 20000, segments }
}

function reportState(): ReportState {
  const current = [...state.reports].filter((report) => report.status === 'done').sort((a, b) => b.version - a.version)[0] ?? null
  const latestTask = [...state.reports].sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0] ?? null
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date())
  return {
    enabled: true,
    modelConfigured: true,
    current,
    generating: null,
    latestTask,
    selection: state.reportSelection,
    interestedCount: state.jobs.filter((job) => job.status === 'interested').length,
    resumeAvailable: Boolean(state.preferences.backgroundText?.trim()),
    materialCount: state.reportSelection.materialIds.length,
    diff: { added_job_ids: [], removed_job_ids: [], changed_job_ids: [] },
    inputHash: current?.inputHash ?? 'demo-input',
    stale: false,
    noChange: false,
    dailyUsed: state.reports.filter((report) => report.createdAt.slice(0, 10) === today).length,
    dailyLimit: 3,
    budget: { totalCny: '0.000000', limitCny: '0.000000', percent: 0, exhausted: false },
  }
}

function createReport(selection: AIContextSelection, mode: 'initial' | 'update' | 'rebuild'): ReportRow {
  const interested = state.jobs.filter((job) => job.status === 'interested')
  if (!interested.length) throw new Error('还没有有效的感兴趣岗位')
  if (!state.preferences.backgroundText?.trim()) throw new Error('请先填写当前简历')
  if (reportState().dailyUsed >= 3) throw new Error('今日 Demo 报告生成次数已用完')
  const id = crypto.randomUUID()
  const createdAt = now()
  const selectedMaterials = state.materials.filter((material) => selection.materialIds.includes(material.id))
  const report: ReportRow = {
    id,
    version: Math.max(0, ...state.reports.map((item) => item.version)) + 1,
    status: 'done',
    generationMode: mode,
    report: {
      resume_count: 2,
      overview: '虚构 Demo 报告：建议分别准备 Agent 产品方向和数据产品方向的简历。所有内容均为本地 fake provider 生成的演示，不是实际模型分析。',
      sample_warning: '本报告仅用于展示产品流程，正式使用前请换成你自己的真实信息。',
      directions: [
        {
          name: 'Agent 产品与评测',
          summary: '围绕虚构的 Agent 任务设计、评测指标和失败复盘组织经历。',
          key_capabilities: ['任务分层与指标设计', '失败样例复盘', '跨团队验证流程'],
          priority_experiences: selectedMaterials.slice(0, 1).map((material) => ({ title: material.title, reason: '与 Agent 评测方向直接相关（虚构演示）', source_type: 'material' as const, source_id: material.id })),
          evidence: selectedMaterials.slice(0, 1).map((material) => ({ text: material.metrics ?? '虚构评测经历', source_type: 'material' as const, source_id: material.id })),
          gaps: ['补充不同任务复杂度下的效果对比'],
        },
        {
          name: '数据产品与指标体系',
          summary: '突出虚构的指标定义、数据验证和看板建设经验。',
          key_capabilities: ['指标口径设计', '数据质量验证', '业务沟通与推进'],
          priority_experiences: [{ title: '当前简历中的虚构数据产品经历', reason: '支持数据产品方向（虚构演示）', source_type: 'resume' as const, source_id: state.preferences.id }],
          evidence: [{ text: state.preferences.backgroundText ?? '', source_type: 'resume' as const, source_id: state.preferences.id }],
          gaps: ['补充指标改进后的业务结果'],
        },
      ],
      source_summary: { interested_job_count: interested.length, resume_id: state.preferences.id, resume_name: '当前简历（个人背景）', material_ids: selectedMaterials.map((material) => material.id), material_count: selectedMaterials.length },
    },
    inputHash: `demo-${Date.now()}`,
    selection,
    sourceJobIds: interested.map((job) => job.id),
    model: 'fake-demo-model',
    usageRequestId: null,
    errorCode: null,
    createdAt,
    completedAt: createdAt,
  }
  state.reports = [report, ...state.reports]
  state.reportSnapshots[id] = [
    { id: crypto.randomUUID(), sourceType: 'resume', sourceId: state.preferences.id, version: state.preferences.updatedAt, hash: state.preferences.updatedAt, content: state.preferences.backgroundText ?? '' },
    ...selectedMaterials.map((material) => ({ id: crypto.randomUUID(), sourceType: 'material' as const, sourceId: material.id, version: material.updatedAt, hash: material.updatedAt, content: material.content ?? '' })),
    ...interested.map((job) => ({ id: crypto.randomUUID(), sourceType: 'job' as const, sourceId: job.id, version: job.collectedAt, hash: job.dedupKey, content: `${job.company} · ${job.title}\n${job.description ?? ''}` })),
  ]
  persist()
  return report
}

async function saveAIMessage(messageId: string, targetType: AISaveTargetType, data: Record<string, unknown>) {
  const conversation = state.conversations.find((item) => item.messages.some((message) => message.id === messageId))
  const message = conversation?.messages.find((item) => item.id === messageId)
  if (!conversation || !message || message.role !== 'assistant' || message.status !== 'done' || !message.content.trim()) throw new Error('只有成功且非空的 AI 回复可以保存')
  const targetId = crypto.randomUUID()
  const source = { sourceType: 'ai_message' as const, conversationId: conversation.id, messageId, provider: conversation.provider, model: conversation.model, savedAt: now(), targetType, targetId }
  if (targetType === 'material') {
    const material: Material = {
      id: targetId,
      project: String(data.project), title: String(data.title), role: null, duration: null,
      capabilityL1: typeof data.capabilityL1 === 'string' ? data.capabilityL1 : null,
      capabilityL2: typeof data.capabilityL2 === 'string' ? data.capabilityL2 : null,
      tags: [], facets: Array.isArray(data.facets) ? data.facets.map(String) : [],
      metrics: typeof data.metrics === 'string' ? data.metrics : null,
      content: String(data.content), attachments: [], others: null, aiSource: source, updatedAt: now(),
    }
    state.materials = [material, ...state.materials]
  } else {
    state.questions = [{ id: targetId, category: String(data.category ?? '其他'), question: String(data.question), answerDraft: String(data.answerDraft), linkedMaterialId: typeof data.linkedMaterialId === 'string' ? data.linkedMaterialId : null, confidence: null, aiSource: source, updatedAt: now() }, ...state.questions]
  }
  persist()
  return { targetType, targetId, existing: false, source }
}

async function handle(request: Request): Promise<Response> {
  const url = new URL(request.url)
  const path = url.pathname.slice(4)
  const method = request.method
  if (path === '/export' && method === 'GET') {
    const payload = {
      format: 'strata-export', version: 1, exportedAt: now(),
      data: {
        jobs: state.jobs,
        feedback_events: state.jobs.flatMap((job) => job.feedbackEvents.map((event) => ({ ...event, jobId: job.id }))),
        preferences: [state.preferences], materials: state.materials, interview_questions: state.questions,
        inspirations: state.inspirations, conversations: state.conversations, resume_strategy_reports: state.reports,
      },
    }
    const date = new Date().toISOString().slice(0, 10).replaceAll('-', '')
    return new Response(JSON.stringify(payload, null, 2), { headers: { 'Content-Type': 'application/json; charset=utf-8', 'Content-Disposition': `attachment; filename="strata-export-${date}.json"` } })
  }
  if (path === '/settings' && method === 'GET') {
    return json({ ai: maskDemoAi(demoSettings.ai), collector: demoSettings.collector })
  }
  if (path === '/settings/ai' && method === 'PUT') {
    const input = await body<AISettingsInput>(request)
    const problems = validateDemoAi(input)
    if (problems.length) return json({ error: '设置格式无效', detail: problems.slice(0, 8) }, 400)
    demoSettings = { ...demoSettings, ai: mergeDemoAi(input) }
    persistDemoSettings()
    return json({ ai: maskDemoAi(demoSettings.ai) })
  }
  if (path === '/settings/collector' && method === 'PUT') {
    const input = await body<CollectorSettings>(request)
    const problems = validateDemoCollector(input)
    if (problems.length) return json({ error: '设置格式无效', detail: problems.slice(0, 8) }, 400)
    demoSettings = { ...demoSettings, collector: input }
    persistDemoSettings()
    return json({ collector: demoSettings.collector })
  }
  if (path === '/settings/ai/test' && method === 'POST') {
    return json({ ok: false, error: '公开 Demo 不发起真实模型请求；桌面版填入密钥后可测试连通性。' })
  }
  if (path === '/settings/ai/models' && method === 'POST') {
    return json({ error: '公开 Demo 无法访问服务商模型列表；桌面版填入密钥后可拉取。' }, 400)
  }
  if (path === '/collection/boss/setup' && method === 'POST') {
    const result: BossSetupResult = { ok: true, message: '演示模式：已模拟打开 BOSS 登录窗口' }
    return json(result)
  }
  if (path === '/collection/runs' && method === 'POST') return json(simulateCollection(), 202)
  if (path === '/collection/runs/latest' && method === 'GET') return latestDemoCollection ? json(latestDemoCollection) : json({ error: '尚无采集任务' }, 404)
  if (path === '/jobs' && method === 'GET') {
    const status = url.searchParams.get('status')
    const sort = url.searchParams.get('sort') ?? 'score'
    const classified = (job: DemoState['jobs'][number]) => job.status === 'new' ? 0 : 1
    const jobs = state.jobs.map((job, index) => ({ job, index })).filter(({ job }) => !status || job.status === status).sort((a, b) => {
      if (!status) {
        const group = classified(a.job) - classified(b.job)
        if (group) return group
      }
      const result = sort === 'time' ? b.job.collectedAt.localeCompare(a.job.collectedAt) : b.job.score.final - a.job.score.final
      return result || a.index - b.index
    }).map(({ job }) => job)
    return json(jobs)
  }
  if (path === '/jobs/hidden-count' && method === 'GET') return json({ hidden: 0 })
  let match = path.match(/^\/jobs\/([^/]+)$/)
  if (match && method === 'GET') return json(state.jobs.find((job) => job.id === match![1]) ?? null)
  match = path.match(/^\/jobs\/([^/]+)\/feedback$/)
  if (match && method === 'POST') {
    const input = await body<{ action: 'interested' | 'pass' | 'applied'; reason: string | null; comment?: string }>(request)
    const job = state.jobs.find((item) => item.id === match![1])
    if (!job) return json({ error: '岗位不存在' }, 404)
    job.status = input.action
    job.feedbackEvents = [{ id: crypto.randomUUID(), jobId: job.id, action: input.action, reason: input.reason, comment: input.comment?.trim() || null, createdAt: now() }, ...job.feedbackEvents]
    const delta = input.action === 'pass' ? -20 : input.action === 'interested' && input.reason !== '面试练习' ? 10 : 0
    job.score = { ...job.score, final: Math.max(0, Math.min(100, job.score.final + delta)), feedback: { total: delta, items: [{ keyword: input.reason ?? input.action, delta, action: input.action }] } }
    persist()
    return json({ ok: true })
  }
  if (path === '/materials' && method === 'GET') return json([...state.materials].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)))
  if (path === '/materials' && method === 'POST') {
    const input = await body<Material>(request)
    const saved = { ...input, updatedAt: now() }
    const exists = state.materials.some((material) => material.id === saved.id)
    state.materials = exists ? state.materials.map((material) => material.id === saved.id ? saved : material) : [saved, ...state.materials]
    persist()
    return json(saved, exists ? 200 : 201)
  }
  match = path.match(/^\/materials\/([^/]+)$/)
  if (match && method === 'DELETE') {
    state.materials = state.materials.filter((material) => material.id !== match![1])
    state.questions = state.questions.map((question) => question.linkedMaterialId === match![1] ? { ...question, linkedMaterialId: null } : question)
    delete state.attachments[match![1]]
    persist()
    return json({ ok: true })
  }
  match = path.match(/^\/materials\/([^/]+)\/attachments$/)
  if (match && method === 'POST') {
    const form = await request.formData()
    const file = form.get('file')
    if (!(file instanceof File)) return json({ error: '缺少附件' }, 400)
    if (file.size > 2 * 1024 * 1024) return json({ error: '公开 Demo 附件最大 2 MB' }, 413)
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result))
      reader.onerror = () => reject(new Error('附件读取失败'))
      reader.readAsDataURL(file)
    })
    state.attachments[match![1]] = { ...state.attachments[match![1]], [file.name]: dataUrl }
    persist()
    return json({ ok: true }, 201)
  }
  match = path.match(/^\/materials\/([^/]+)\/attachments\/([^/]+)\/download$/)
  if (match && method === 'GET') {
    const dataUrl = state.attachments[match![1]]?.[decodeURIComponent(match![2])]
    if (!dataUrl) return json({ error: '附件不存在' }, 404)
    return originalFetch(dataUrl)
  }
  if (path === '/facets' && method === 'GET') {
    const counts = new Map<string, number>()
    for (const material of state.materials) for (const facet of material.facets) counts.set(facet, (counts.get(facet) ?? 0) + 1)
    return json([...counts].map(([value, count]) => ({ value, count })).sort((a, b) => b.count - a.count))
  }
  if (path === '/questions' && method === 'GET') return json([...state.questions].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)))
  if (path === '/questions' && method === 'POST') {
    const input = await body<DemoState['questions'][number]>(request)
    const saved = { ...input, updatedAt: now() }
    const exists = state.questions.some((question) => question.id === saved.id)
    state.questions = exists ? state.questions.map((question) => question.id === saved.id ? saved : question) : [saved, ...state.questions]
    persist()
    return json(saved, exists ? 200 : 201)
  }
  match = path.match(/^\/questions\/([^/]+)$/)
  if (match && method === 'DELETE') {
    state.questions = state.questions.filter((question) => question.id !== match![1])
    persist()
    return json({ ok: true })
  }
  if (path === '/preferences' && method === 'GET') return json(state.preferences)
  if (path === '/preferences' && method === 'PUT') {
    state.preferences = { ...await body<DemoState['preferences']>(request), updatedAt: now() }
    persist()
    return json(state.preferences)
  }
  if (path === '/inspirations' && method === 'GET') return json([...state.inspirations].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id)))
  if (path === '/inspirations' && method === 'POST') {
    const input = await body<DemoState['inspirations'][number] & { expectedVersion?: number }>(request)
    const existing = state.inspirations.find((inspiration) => inspiration.id === input.id)
    if ((existing && input.expectedVersion !== existing.version) || (!existing && input.expectedVersion !== undefined)) return json({ error: 'VERSION_CONFLICT', current: existing ?? null }, 409)
    const saved = { id: input.id, title: input.title.trim().slice(0, 200), content: input.content, version: (existing?.version ?? 0) + 1, createdAt: existing?.createdAt ?? now(), updatedAt: now() }
    state.inspirations = [saved, ...state.inspirations.filter((inspiration) => inspiration.id !== saved.id)]
    persist()
    return json(saved, existing ? 200 : 201)
  }
  match = path.match(/^\/inspirations\/([^/]+)\/assets$/)
  if (match && method === 'POST') {
    const form = await request.formData()
    const file = form.get('file')
    if (!(file instanceof File)) return json({ error: '请选择图片文件' }, 400)
    if (file.size > 2 * 1024 * 1024) return json({ error: 'Demo 图片最大 2 MB' }, 413)
    if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(file.type)) return json({ error: '仅支持 PNG、JPEG、WebP 或 GIF 图片' }, 400)
    const key = `${match[1]}/${crypto.randomUUID()}.${file.name.split('.').pop() ?? 'png'}`
    state.inspirationAssets[key] = await readImage(file)
    persist()
    return json({ url: `/api/inspirations/${match[1]}/assets/${key.split('/')[1]}` }, 201)
  }
  match = path.match(/^\/inspirations\/([^/]+)\/assets\/([^/]+)$/)
  if (match && method === 'GET') {
    const dataUrl = state.inspirationAssets[`${match[1]}/${match[2]}`]
    if (!dataUrl) return json({ error: 'image not found' }, 404)
    return originalFetch(dataUrl)
  }
  match = path.match(/^\/inspirations\/([^/]+)$/)
  if (match && method === 'GET') return json(state.inspirations.find((inspiration) => inspiration.id === match![1]) ?? null)
  if (match && method === 'DELETE') {
    state.inspirations = state.inspirations.filter((inspiration) => inspiration.id !== match![1])
    for (const key of Object.keys(state.inspirationAssets)) {
      if (key.startsWith(`${match[1]}/`)) delete state.inspirationAssets[key]
    }
    persist()
    return json({ ok: true })
  }
  if (path === '/ai/config' && method === 'GET') {
    const catalog = [{ id: 'fake-demo', label: 'fake-demo-model', provider: 'fake-provider', model: 'fake-demo-model', configured: true, enabled: true, is_default: true, capabilities: { streaming: true, usage: true, reasoning: false, jsonSchema: false }, priceConfigured: true, disabledReason: null }]
    const limitCny = demoSettings.ai.dailyBudgetCny.toFixed(6)
    return json({ provider: 'fake-provider', baseUrl: '', model: 'fake-demo-model', models: ['fake-demo-model'], catalog, configured: true, enabled: demoSettings.ai.enabled, budget: { date: new Date().toISOString().slice(0, 10), spentCny: '0.000000', reservedCny: '0.000000', totalCny: '0.000000', limitCny, percent: 0, exhausted: false, enforce: demoSettings.ai.budgetEnforce } })
  }
  if (path === '/ai/conversations' && method === 'GET') return json(listConversations())
  if (path === '/ai/conversations' && method === 'POST') {
    const timestamp = now()
    const conversation = { id: crypto.randomUUID(), title: '新对话', provider: 'fake-provider', model: 'fake-demo-model', contextSelection: structuredClone(EMPTY_SELECTION), createdAt: timestamp, updatedAt: timestamp, messages: [] }
    state.conversations = [conversation, ...state.conversations]
    persist()
    return json(conversation, 201)
  }
  match = path.match(/^\/ai\/conversations\/([^/]+)$/)
  if (match && method === 'GET') return json(state.conversations.find((conversation) => conversation.id === match![1]) ?? null)
  match = path.match(/^\/ai\/conversations\/([^/]+)\/context$/)
  if (match && method === 'PUT') {
    const input = await body<{ selection: AIContextSelection }>(request)
    const conversation = state.conversations.find((item) => item.id === match![1])
    if (!conversation) return json({ error: '会话不存在' }, 404)
    conversation.contextSelection = input.selection
    conversation.updatedAt = now()
    persist()
    return json({ estimate: estimate(input.selection) })
  }
  if (path === '/ai/context/estimate' && method === 'POST') return json(estimate((await body<{ selection: AIContextSelection }>(request)).selection))
  if (path === '/ai/chat/stream' && method === 'POST') {
    const input = await body<{ conversationId: string; content: string; clientRequestId: string }>(request)
    const conversation = state.conversations.find((item) => item.id === input.conversationId)
    if (!conversation) return json({ error: '会话不存在' }, 404)
    const assistantMessageId = crypto.randomUUID()
    const content = `虚构 AI 回复：你提到了“${input.content.slice(0, 80)}”。建议按背景、行动、结果和反思组织表达，并在正式使用前替换为真实经历。`
    conversation.messages.push({ id: crypto.randomUUID(), role: 'user', content: input.content, status: 'done', createdAt: now() })
    conversation.messages.push({ id: assistantMessageId, role: 'assistant', content, status: 'done', createdAt: now() })
    conversation.updatedAt = now()
    persist()
    const stream = `event: meta\ndata: ${JSON.stringify({ assistantMessageId })}\n\nevent: delta\ndata: ${JSON.stringify({ content })}\n\nevent: done\ndata: ${JSON.stringify({ status: 'done' })}\n\n`
    return new Response(stream, { headers: { 'Content-Type': 'text/event-stream; charset=utf-8' } })
  }
  match = path.match(/^\/ai\/messages\/([^/]+)\/stop$/)
  if (match && method === 'POST') return json({ stopped: true })
  match = path.match(/^\/ai\/messages\/([^/]+)\/save$/)
  if (match && method === 'POST') {
    const input = await body<{ targetType: AISaveTargetType; data: Record<string, unknown> }>(request)
    return json(await saveAIMessage(match![1], input.targetType, input.data), 201)
  }
  if (path === '/reports/strategy' && method === 'GET') return json(reportState())
  if (path === '/reports/strategy/selection' && method === 'PUT') {
    state.reportSelection = (await body<{ selection: AIContextSelection }>(request)).selection
    persist()
    return json(reportState())
  }
  if (path === '/reports/strategy/generate' && method === 'POST') {
    const input = await body<{ selection: AIContextSelection; mode?: 'initial' | 'update' | 'rebuild' }>(request)
    state.reportSelection = input.selection
    const report = createReport(input.selection, input.mode ?? 'update')
    return json({ noChange: false, report }, 201)
  }
  if (path === '/reports/strategy/history' && method === 'GET') return json(state.reports)
  match = path.match(/^\/reports\/strategy\/([^/]+)\/snapshots$/)
  if (match && method === 'GET') {
    const report = state.reports.find((item) => item.id === match![1])
    return report ? json({ report, snapshots: state.reportSnapshots[report.id] ?? [] }) : json({ error: '报告不存在' }, 404)
  }
  match = path.match(/^\/reports\/strategy\/([^/]+)\/cancel$/)
  if (match && method === 'POST') return json({ canceled: false })
  return json({ error: `Demo API 未覆盖：${method} ${path}` }, 404)
}

export function installDemoApi() {
  originalFetch = window.fetch.bind(window)
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init)
    const url = new URL(request.url)
    if (url.origin !== window.location.origin || !url.pathname.startsWith('/api/')) return originalFetch(request)
    try {
      await new Promise((resolve) => setTimeout(resolve, 40))
      return await handle(request)
    } catch (error) {
      return json({ error: error instanceof Error ? error.message : 'Demo 操作失败' }, 400)
    }
  }
}
