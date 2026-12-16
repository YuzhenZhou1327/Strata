import tasks from './tasks.xlsx?url&inline'
import review from './review.pdf?url&inline'
import type { AIConversation, AIMessage, Inspiration, InterviewQuestion, JobWithStatus, Material, Preferences } from '@/types'
import type { ReportRow, ReportSnapshot } from '@/lib/reportApi'

export const DEMO_IDS = {
  resume: '10000000-0000-4000-8000-000000000201',
  material: '10000000-0000-4000-8000-000000000101',
  conversation: '10000000-0000-4000-8000-000000000401',
}

const toolEvaluationId = '10000000-0000-4000-8000-000000000104'

export type DemoConversation = AIConversation & { messages: AIMessage[] }

export interface DemoState {
  seedVersion: number
  jobs: JobWithStatus[]
  materials: Material[]
  questions: InterviewQuestion[]
  preferences: Preferences
  inspirations: Inspiration[]
  conversations: DemoConversation[]
  reports: ReportRow[]
  reportSnapshots: Record<string, ReportSnapshot[]>
  reportSelection: AIConversation['contextSelection']
  attachments: Record<string, Record<string, string>>
  inspirationAssets: Record<string, string>
}

function score(final: number, highlight = '岗位职责与关注的产品方向相关。'): JobWithStatus['score'] {
  return {
    final,
    llm: final,
    rule: final,
    ruleDims: { role: 30, salary: 20, company: 20, freshness: 10, experience: 20 },
    usedFallback: false,
    feedback: { total: 0, items: [] },
    ruleFacts: ['虚构评分', '匹配 Demo 偏好'],
    llmReasons: [highlight],
    llmHighlight: highlight,
  }
}

const jobs: DemoState['jobs'] = [
  {
    id: '10000000-0000-4000-8000-000000000001', title: 'AI 产品经理（Agent 评测）', company: '北辰智联', location: '上海', salaryMin: 30000, salaryMax: 45000, currency: 'CNY', source: 'demo', sourceUrl: 'https://demo.invalid/jobs/agent-evaluation', description: '岗位职责\n1. 设计面向真实业务的 Agent 评测任务，覆盖多轮对话、工具调用与结果生成。\n2. 建设评测看板，定位失败环节，推动产品和工程团队完成迭代。\n\n任职要求\n具备 AI 产品或数据分析经验，能够独立设计评测指标并解释实验结果。', postedAt: '2026-11-01', collectedAt: '2026-11-02T01:00:00Z', dedupKey: 'demo-job-agent-evaluation', llmEval: null, status: 'new', feedbackEvents: [], score: score(92, '你的 30 个任务评测项目覆盖了岗位关注的工具调用与失败归因。'),
  },
  {
    id: '10000000-0000-4000-8000-000000000002', title: '数据产品经理（指标体系）', company: '云杉智能', location: '远程', salaryMin: 28000, salaryMax: 42000, currency: 'CNY', source: 'demo', sourceUrl: 'https://demo.invalid/jobs/data-metrics', description: '虚构岗位：梳理业务指标口径，建设评测看板与异常预警机制。', postedAt: '2026-11-02', collectedAt: '2026-11-03T01:00:00Z', dedupKey: 'demo-job-data-metrics', llmEval: null, status: 'interested', feedbackEvents: [{ id: '10000000-0000-4000-8000-000000000021', jobId: '10000000-0000-4000-8000-000000000002', action: 'interested', reason: '职能对口', comment: null, createdAt: '2026-11-03T02:00:00Z' }], score: score(88),
  },
  {
    id: '10000000-0000-4000-8000-000000000003', title: '内容策略运营', company: '青禾文化', location: '北京', salaryMin: 18000, salaryMax: 24000, currency: 'CNY', source: 'demo', sourceUrl: 'https://demo.invalid/jobs/content-operations', description: '虚构岗位：策划内容活动并复盘传播数据。', postedAt: '2026-10-30', collectedAt: '2026-11-01T01:00:00Z', dedupKey: 'demo-job-content-operations', llmEval: null, status: 'pass', feedbackEvents: [{ id: '10000000-0000-4000-8000-000000000022', jobId: '10000000-0000-4000-8000-000000000003', action: 'pass', reason: '职能', comment: null, createdAt: '2026-11-01T02:00:00Z' }], score: score(46),
  },
  {
    id: '10000000-0000-4000-8000-000000000004', title: 'Agent 平台产品经理', company: '星澜科技', location: '上海', salaryMin: 35000, salaryMax: 50000, currency: 'CNY', source: 'demo', sourceUrl: 'https://demo.invalid/jobs/agent-platform', description: '虚构岗位：设计任务编排、工具调用与开发者评测能力。', postedAt: '2026-10-29', collectedAt: '2026-10-31T01:00:00Z', dedupKey: 'demo-job-agent-platform', llmEval: null, status: 'applied', feedbackEvents: [{ id: '10000000-0000-4000-8000-000000000023', jobId: '10000000-0000-4000-8000-000000000004', action: 'applied', reason: null, comment: '虚构投递记录', createdAt: '2026-10-31T02:00:00Z' }], score: score(85),
  },
  {
    id: '10000000-0000-4000-8000-000000000005', title: '商业分析师（增长方向）', company: '远帆网络', location: '杭州', salaryMin: 24000, salaryMax: 36000, currency: 'CNY', source: 'demo', sourceUrl: 'https://demo.invalid/jobs/growth-analysis', description: '虚构岗位：分析用户转化漏斗，设计增长实验并验证结果。', postedAt: '2026-11-03', collectedAt: '2026-11-04T01:00:00Z', dedupKey: 'demo-job-growth-analysis', llmEval: null, status: 'new', feedbackEvents: [], score: score(67),
  },

  ...([
    [10, 'llm-applications', '大模型产品经理（应用方向）', '云杉智能', 89, '多轮回归用例设计经历可用于验证模型应用的稳定性。', '负责大模型应用迭代，设计对话场景和回归测试，跟踪回答质量。'],
    [11, 'search-strategy', '搜索策略产品经理', '远帆网络', 86, '评测中的错误归因方法可用于分析搜索失败样例。', '分析查询意图与无结果样例，设计搜索相关性评测并验证排序策略。'],
    [12, 'data-quality', '数据产品经理（质量平台）', '星澜科技', 83, '统一指标口径的经验符合数据质量平台建设要求。', '建设数据质量看板，统一业务指标，跟踪数据异常及修复进度。'],
    [13, 'assistant-product', '智能助手产品经理', '青禾科技', 80, '工具调用优化经验与智能助手的任务编排相关。', '设计多轮对话和工具选择流程，分析用户反馈并持续改进任务完成率。'],
  ] as const).map(([number, slug, title, company, points, highlight, description]) => ({
    id: `10000000-0000-4000-8000-0000000000${number}`, title, company, description,
    location: '上海', salaryMin: 30000, salaryMax: 45000, currency: 'CNY', source: 'demo',
    sourceUrl: `https://demo.invalid/jobs/${slug}`, dedupKey: `demo-job-${slug}`,
    postedAt: '2026-11-01', collectedAt: '2026-11-02T01:00:00Z',
    llmEval: null, status: 'new' as const, feedbackEvents: [], score: score(points, highlight),
  })),
]

const files = { '任务评测表.xlsx': tasks, '失败样例复盘.pdf': review }
const materials: Material[] = [
  {
    id: DEMO_IDS.material, project: '智能助手质量评测', title: '搭建多模型任务评测框架',
    role: 'AI 产品经理', duration: '2025.01–2025.06', capabilityL1: 'AI 产品', capabilityL2: '评测设计',
    tags: ['Agent 评测', '模型选型'], facets: ['AI 产品', '评测设计'],
    metrics: '覆盖 30 个任务，人工抽检耗时减少 40%',
    content: `## 为什么评测
两个模型都完成了 24 个任务，但用户反馈差异明显。只看 80% 的成功率，无法决定下一轮先改哪里。

## 如何定位
我设计了 30 个任务，覆盖单轮查询、多轮追问和跨工具协作。逐步记录意图识别、工具调用和最终回答，按首次出错的环节归类。

## 关键决策
模型 A 的 6 次失败中有 4 次选错工具，模型 B 则有 5 次漏掉关键结论。我们分别调整工具描述和回答检查项，再用同一批任务回归。

## 结果
按失败类型抽样后，每轮人工复核从 50 分钟降到 30 分钟。`,
    attachments: Object.entries(files).map(([name, url]) => ({
      name, size: atob(url.split(',')[1]).length, mime: url.slice(5, url.indexOf(';')), importedAt: '2026-11-02T08:00:00Z',
    })),
    others: null, updatedAt: '2026-11-02T08:00:00Z',
  },
  ...([
    ['10000000-0000-4000-8000-000000000103', 30, '智能助手质量评测', '为多轮对话设计回归用例', 'AI 产品', '模型优化', '覆盖 12 类追问场景', '将补充条件、纠正条件和切换任务等追问写成对话脚本，逐轮核对保留和更新的条件。'],
    [toolEvaluationId, 29, '智能助手质量评测', '按失败环节优化工具描述', 'AI 产品', '模型优化', '工具误选次数由 4 次降到 1 次', '对比误选记录，补充相似工具的适用边界和反例，再用同一批任务验证。'],
    ['10000000-0000-4000-8000-000000000102', 28, '数据治理', '统一产品健康度指标口径', '数据分析', '产品增长', '统一 18 个核心指标', '核对各团队的统计周期和去重规则，用历史数据回算，整理为可复用的指标字典。'],
    ['10000000-0000-4000-8000-000000000105', 27, '用户反馈分析', '搭建产品反馈看板', '数据分析', '产品增长', '每周减少 2 小时手工汇总', '按产品模块标注反馈并合并重复记录，让团队直接在看板上查看高频问题。'],
    ['10000000-0000-4000-8000-000000000106', 26, '增长实验', '验证新用户引导策略', '数据分析', '产品增长', '新用户激活率提高 3 个百分点', '对比两组用户的首次任务完成情况，简化引导步骤并复核后续留存。'],
  ] as const).map(([id, day, project, title, capabilityL1, capabilityL2, metrics, content]) => ({
    id, project, title, capabilityL1, capabilityL2, metrics, content,
    role: capabilityL1 === 'AI 产品' ? 'AI 产品经理' : '数据产品经理',
    duration: capabilityL1 === 'AI 产品' ? '2025.01–2025.06' : '2024.06–2024.12',
    tags: [capabilityL2], facets: [capabilityL1, capabilityL2],
    attachments: [], others: null, updatedAt: `2026-10-${day}T08:00:00Z`,
  })),
]

const questions: InterviewQuestion[] = ([
  [1, DEMO_IDS.material, 4, '你是如何设计 Agent 评测体系的？', `我先明确评测要支持的决策。两个模型成功率一样时，团队需要知道该先优化工具选择，还是回答质量。

因此，我把 30 个任务按复杂度分层，逐步核对意图、工具参数和最终回答，再给首次出错的环节打标。

复测时沿用相同任务，检查原来的失败是否修复，同时观察复核耗时。`],
  [2, DEMO_IDS.material, 4, '为什么不能只看整体成功率？', '两个模型各通过 24 道题，但一个常选错工具，另一个常遗漏结论。相同的成功率对应不同的改进方向。'],
  [3, toolEvaluationId, 3, '如何根据评测结果推动产品优化？', '把失败样例分给对应负责人，给出改进建议和复测标准。调整工具描述后，误选从 4 次降至 1 次。'],
  [4, DEMO_IDS.material, 3, '如何判断工具调用是否正确？', '先看是否需要工具，再核对工具选择、参数和返回结果，最后检查回答是否正确引用结果。'],
] as const).map(([number, linkedMaterialId, confidence, question, answerDraft]) => ({
  id: `10000000-0000-4000-8000-00000000030${number}`, category: '项目深挖', question, answerDraft,
  linkedMaterialId, confidence, updatedAt: `2026-11-${24 - number}T08:00:00Z`,
}))

const preferences: DemoState['preferences'] = {
  id: DEMO_IDS.resume,
  industries: ['人工智能', '演示行业'], roles: ['AI 产品经理', '数据产品经理'], locations: ['上海', '远程'], salaryMin: 25000, keywordsInclude: ['Agent', '评测', '指标体系'], keywordsExclude: ['驻场', '外包'], experienceMin: null, backgroundText: 'Alex 是虚构的 AI 产品经理。在「智能助手质量评测」中设计了 30 个 Agent 任务，并将每轮人工复核从 50 分钟缩短到 30 分钟。参与数据治理，统一了 18 个核心指标。', updatedAt: '2026-11-02T08:00:00Z',
}

const inspirations: Inspiration[] = [
  ['整体成功率掩盖了什么？','如果只看整体任务成功率，就无法判断问题究竟出在意图识别、工具调用，还是最终回答。','今天有个很有意思的例子。两个模型都答对了 24 道题，剩下的 6 道却错在完全不同的地方。','模型 A 经常选错工具，模型 B 能拿到数据，却在回答中漏掉了关键结论。','下次评测，给每个失败样例标上第一次出错的环节。'],
  ['同一问题，换个问法再测一次','保留原始意图，只修改表达方式。观察工具选择是否稳定。'],
  ['失败样例如何分类','记录首次出错的环节，避免一次错误被重复统计。'],
  ['用户纠正条件后要不要重查？','城市变了就重新查询；只改展示顺序时可以复用结果。'],
  ['用中位数还是 P95 看延迟','中位数代表典型体验，P95 更容易暴露慢工具。'],
  ['回归测试要保留成功样例','修复工具选择后，别忘了检查原来答对的问题。'],
].map(([title,...lines], i) => ({
  id: `10000000-0000-4000-8000-00000000060${i+1}`, title, version: 1,
  createdAt: `2026-11-${23-i}T08:00:00Z`, updatedAt: `2026-11-${23-i}T08:00:00Z`,
  content: { type: 'doc', content: lines.map((text,j) => ({ type: 'paragraph', content: [
    { type: 'text', text, marks: i === 0 && j === 0 ? [{ type: 'bold' }] : [] },
  ] })) },
}))

const reply = `1. **以真实任务为单位** 用 30 个任务覆盖单轮查询、多轮追问和跨工具协作。
2. **定位首次出错的环节** 两个模型均为 80% 的成功率，但一个容易选错工具，另一个容易遗漏结论。
3. **按失败类型抽样复核** 每轮复核从 50 分钟缩短至 30 分钟。建议保留原始评测表，方便核对。`
const prompt = '帮我梳理评测项目中最关键的三个决策。'

const conversations: DemoState['conversations'] = [
  {
    id: DEMO_IDS.conversation,
    title: prompt, provider: 'fake-provider', model: 'fake-demo-model', contextSelection: { includePreferences: true, resumeId: DEMO_IDS.resume, materialIds: [DEMO_IDS.material], jobIds: [] }, createdAt: '2026-11-03T08:00:00Z', updatedAt: '2026-11-03T08:05:00Z', lastMessage: reply, messageCount: 2,
    messages: [
      { id: '10000000-0000-4000-8000-000000000501', role: 'user', content: prompt, status: 'done', createdAt: '2026-11-03T08:00:00Z' },
      { id: '10000000-0000-4000-8000-000000000502', role: 'assistant', content: reply, status: 'done', createdAt: '2026-11-03T08:05:00Z' },
    ],
  },
]

export function createDemoState(): DemoState {
  return structuredClone({
    seedVersion: 2,
    jobs,
    materials,
    questions,
    preferences,
    inspirations,
    conversations,
    reports: [],
    reportSnapshots: {},
    reportSelection: { includePreferences: true, resumeId: DEMO_IDS.resume, materialIds: [DEMO_IDS.material], jobIds: [] },
    attachments: { [DEMO_IDS.material]: files },
    inspirationAssets: {},
  })
}
