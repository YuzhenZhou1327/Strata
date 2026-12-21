// Career Agent 实体类型定义
// 与 db/schema.sql 一一对应（字段命名从 snake_case 转为 camelCase）

/** 反馈动作（feedback_events.action 的受控取值） */
export type FeedbackAction = 'interested' | 'pass' | 'applied'

/** M4：结构化反馈维度——不合适必选六选一；感兴趣可选三选 */
export const PASS_REASONS = ['职能', '薪资', '地点', '职级', '公司', '其他'] as const
export const INTERESTED_REASONS = ['职能对口', '薪资满意', '公司想去', '面试练习'] as const

/** M4：岗位打分的可解释结构（api 实时计算） */
export interface ScoreBreakdown {
  final: number
  llm: number | null
  rule: number
  ruleDims: { role: number; salary: number; company: number; freshness: number; experience: number }
  /** true = LLM 分缺失，按规则参考分排序（降级） */
  usedFallback: boolean
  feedback: { total: number; items: { keyword: string; delta: number; action: string }[] }
  ruleFacts: string[]
  llmReasons: string[]
  /** v1.1+：LLM 一句话看点；未评分/旧版本为空串 */
  llmHighlight: string
}

/** M4：LLM 主导分缓存（jobs.llm_eval） */
export interface LlmEval {
  score: number
  reasons: string[]
  prompt_version: string
  scored_at: string
}

/**
 * 岗位派生状态：
 * - new：该岗位没有任何反馈事件
 * - 其余：取该岗位最新一条 feedback_event 的 action
 */
export type JobStatus = 'new' | FeedbackAction

export interface Job {
  id: string
  title: string
  company: string
  location: string | null
  salaryMin: number | null
  salaryMax: number | null
  currency: string
  source: string
  sourceUrl: string
  description: string | null
  /** ISO 日期（YYYY-MM-DD） */
  postedAt: string | null
  /** ISO 时间戳 */
  collectedAt: string
  dedupKey: string
  /** M4：LLM 评分缓存；null = 未评分/评分失败（走规则分降级） */
  llmEval: LlmEval | null
}

export interface FeedbackEvent {
  id: string
  jobId: string
  action: FeedbackAction
  reason: string | null
  comment: string | null
  createdAt: string
}

/** 岗位 + 派生状态 + 反馈历史（列表/详情视图使用） */
export interface JobWithStatus extends Job {
  status: JobStatus
  feedbackEvents: FeedbackEvent[]
  score: ScoreBreakdown
}

export interface Preferences {
  id: string
  industries: string[]
  roles: string[]
  locations: string[]
  salaryMin: number | null
  keywordsInclude: string[]
  keywordsExclude: string[]
  /** 我的工作经验年限（年）；null = 未填写 */
  experienceMin: number | null
  /** M4：个人背景自述（300–500 字），注入 LLM 评分 */
  backgroundText: string | null
  updatedAt: string
}

/** 附件元信息（10.9）；文件本体在内存实现中仅存于会话，刷新后丢失 */
export interface AttachmentMeta {
  name: string
  size: number
  mime: string
  importedAt: string
}

/** 素材库条目：一行 = 一个可讲的项目 */
export interface Material {
  id: string
  project: string
  title: string
  role: string | null
  duration: string | null
  capabilityL1: string | null
  capabilityL2: string | null
  tags: string[]
  /** 经历/公司标签（自由文本、不分类型）；素材库 chips 由该字段派生 */
  facets: string[]
  metrics: string | null
  /** markdown，自由结构（不强制 STAR 四段） */
  content: string | null
  attachments: AttachmentMeta[]
  others: Record<string, unknown> | null
  aiSource?: AISourceMetadata | null
  updatedAt: string
}

export interface InterviewQuestion {
  id: string
  category: string | null
  question: string
  /** markdown 回答草稿 */
  answerDraft: string | null
  linkedMaterialId: string | null
  /** 把握度 1–5 */
  confidence: number | null
  aiSource?: AISourceMetadata | null
  updatedAt: string
}

export interface Inspiration {
  id: string
  title: string
  content: Record<string, unknown>
  version: number
  createdAt: string
  updatedAt: string
}

export interface PushLog {
  id: string
  jobId: string | null
  channel: string
  pushedAt: string
  userReply: string | null
}

export type AISaveTargetType = 'material' | 'question'

export interface AISourceMetadata {
  sourceType: 'ai_message'
  conversationId: string
  messageId: string
  provider: string
  model: string
  savedAt: string
  targetType: AISaveTargetType
  targetId: string
}

export interface AISaveResult {
  targetType: AISaveTargetType
  targetId: string
  existing: boolean
  source: AISourceMetadata
}

export interface AIModelCatalogItem {
  id: string
  label: string
  provider: string
  model: string
  configured: boolean
  enabled: boolean
  is_default: boolean
  capabilities: {
    streaming: boolean
    usage: boolean
    reasoning: boolean
    jsonSchema: boolean
  }
  priceConfigured: boolean
  disabledReason: string | null
}

export interface AISettings {
  provider: string
  baseUrl: string
  model: string
  models: string[]
  catalog: AIModelCatalogItem[]
  configured: boolean
  enabled: boolean
  budget: BudgetStatus
}

/** 当日预算用量（GET /api/ai/config 的 budget 字段） */
export interface BudgetStatus {
  /** 预算日期（Asia/Shanghai） */
  date: string
  spentCny: string
  reservedCny: string
  totalCny: string
  limitCny: string
  percent: number
  exhausted: boolean
  enforce: boolean
}

export type ProviderProtocol = 'openai-completions' | 'anthropic-messages'
export type MaxTokensField = 'max_completion_tokens' | 'max_tokens'

/** 价格：人民币元 / 百万 token；五项齐全才参与精确计费。 */
export interface AIModelPricing {
  input: number
  output: number
  cacheHit: number
  cacheWrite5m: number
  cacheWrite1h: number
}

export interface AIModelCapabilities {
  streaming: boolean
  usage: boolean
  reasoning: boolean
  jsonSchema: boolean
  maxTokensField: MaxTokensField
}

/** 设置中心里的模型条目（/api/settings 的 providers[].models[]） */
export interface AIModelSetting {
  /** 全局唯一 slug（^[a-z0-9][a-z0-9-_]{0,79}$） */
  id: string
  label: string
  /** 上游模型名，如 deepseek-chat */
  model: string
  maxCompletionTokens: number
  capabilities: AIModelCapabilities
  /** null = 未配置价格，按保守估算计费 */
  pricing: AIModelPricing | null
}

export interface AIProviderSetting {
  /** 小写 slug（^[a-z0-9][a-z0-9-_]{0,39}$） */
  id: string
  label: string
  protocol: ProviderProtocol
  baseUrl: string
  /** 服务端下发为掩码 '•••尾4位'；PUT 回传掩码或空串表示保留已存密钥 */
  apiKey: string
  enabled: boolean
  defaultHeaders: Record<string, string>
  models: AIModelSetting[]
}

/** GET/PUT /api/settings 的 ai 对象（可编辑形态） */
export interface AISettingsInput {
  enabled: boolean
  defaultModelId: string | null
  /** null = 跟随默认 */
  scoringModelId: string | null
  /** null = 跟随默认 */
  reportModelId: string | null
  dailyBudgetCny: number
  budgetEnforce: boolean
  providers: AIProviderSetting[]
}

/** BOSS 直聘使用的本地浏览器：auto = 自动探测本机 Edge / Chrome */
export type BossBrowser = 'auto' | 'edge' | 'chrome'

/** 岗位采集参数（/api/settings 的 collector 对象；含猎聘与 BOSS 直聘两个来源） */
export interface CollectorSettings {
  enabled: boolean
  /** 猎聘城市码，如 '010' 北京、'020' 上海 */
  cities: string[]
  pageSize: number
  maxPagesPerKeyword: number
  searchIntervalSec: number
  detailIntervalSec: number
  detailCapPerRun: number
  /** BOSS 直聘来源开关（默认 true） */
  bossEnabled: boolean
  /** BOSS 登录与采集使用的本地浏览器（默认 'auto'） */
  bossBrowser: BossBrowser
  /** BOSS 备用搜索城市：中文名或 9 位城市码，非空（默认 ['上海']） */
  bossCities: string[]
  /** BOSS 每个关键词最多翻页（1–10，默认 3） */
  bossMaxPagesPerKeyword: number
  /** BOSS 单轮详情配额（1–200，默认 15） */
  bossDetailCapPerRun: number
}

export interface AppSettings {
  ai: AISettingsInput
  collector: CollectorSettings
}

/** POST /api/settings/ai/test 的返回 */
export interface AIModelTestResult {
  ok: boolean
  latencyMs?: number
  model?: string
  reply?: string
  error?: string
}

export interface AIContextSelection {
  includePreferences: boolean
  resumeId: string | null
  materialIds: string[]
  jobIds: string[]
}

export interface AIContextEstimate {
  totalChars: number
  limitChars: number
  exceeds: boolean
  segments: {
    sourceType: 'preferences' | 'resume' | 'material' | 'job'
    sourceId: string
    name: string
    content: string
    length: number
    version: string
    hash: string
  }[]
}

export interface AIConversation {
  id: string
  title: string
  provider: string
  model: string
  contextSelection: AIContextSelection
  createdAt: string
  updatedAt: string
  lastMessage?: string | null
  messageCount?: number
}

export interface AIMessage {
  id: string
  role: 'user' | 'assistant'
  content: string
  status: 'streaming' | 'done' | 'stopped' | 'error' | 'truncated'
  createdAt: string
}

/** 能力域受控词表（capability_l1，只服务筛选，不承担身份） */
export const CAPABILITY_L1_OPTIONS = [
  '数据分析',
  '用户增长',
  '产品设计',
  '项目管理',
  '技术工程',
  '商业分析',
] as const

/** 问题库分类（受控取值） */
export const QUESTION_CATEGORIES = ['项目深挖', '行为面', '技术概念', '其他'] as const
