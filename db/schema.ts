import { sql } from 'drizzle-orm'
import {
  check,
  boolean,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core'
import type { AttachmentMeta } from '../web/src/types'

// 单一事实来源（M2 起）：schema 即代码，迁移由 drizzle-kit 生成。
// db/schema.sql 仅作历史存档，不再维护。

export const jobs = pgTable('jobs', {
  id: uuid('id').primaryKey().defaultRandom(),
  title: text('title').notNull(),
  company: text('company').notNull(),
  location: text('location'),
  salaryMin: integer('salary_min'),
  salaryMax: integer('salary_max'),
  currency: text('currency').default('CNY'),
  source: text('source').notNull(),
  sourceUrl: text('source_url').notNull(),
  description: text('description'),
  /** 采集时从列表页结构化字段提取的最低经验要求；0=不限/应届，NULL=未知（展示/重算时从 JD 回退解析）。 */
  minExperienceYears: integer('min_experience_years'),
  postedAt: date('posted_at'),
  collectedAt: timestamp('collected_at', { withTimezone: true }).notNull().defaultNow(),
  lastCheckedAt: timestamp('last_checked_at', { withTimezone: true }),
  archivedAt: timestamp('archived_at', { withTimezone: true }),
  archiveReason: text('archive_reason'),
  dedupKey: text('dedup_key').notNull().unique(),
  /** M4：LLM 主导分缓存；NULL = 未评分/评分失败（走规则分降级） */
  llmEval: jsonb('llm_eval').$type<{
    score: number
    reasons: string[]
    /** v1.1+：一句话看点（岗位是干啥的 + 为什么值得看），推送卡片与 Web 卡片共用 */
    highlight?: string
    prompt_version: string
    scored_at: string
  }>(),
})

export const feedbackEvents = pgTable(
  'feedback_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    jobId: uuid('job_id')
      .notNull()
      .references(() => jobs.id),
    action: text('action').notNull(),
    /** M4：结构化反馈维度——不合适必选六选一（职能/薪资/地点/职级/公司/其他）；感兴趣可选三选 */
    reason: text('reason'),
    comment: text('comment'),
    /** M4.5：撤销时间（软取消，不删行）；派生状态/调整分查询统一过滤 canceled_at IS NULL */
    canceledAt: timestamp('canceled_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check(
      'feedback_events_action_check',
      sql`${t.action} IN ('interested','pass','applied')`,
    ),
    index('idx_feedback_job').on(t.jobId, t.createdAt.desc()),
  ],
)

export const preferences = pgTable('preferences', {
  id: uuid('id').primaryKey().defaultRandom(),
  industries: text('industries').array(),
  roles: text('roles').array(),
  locations: text('locations').array(),
  salaryMin: integer('salary_min'),
  keywordsInclude: text('keywords_include').array(),
  keywordsExclude: text('keywords_exclude').array(),
  /** M3：我的工作经验年限（年）；NULL = 未填写 */
  experienceMin: integer('experience_min'),
  /** M4：个人背景自述（300–500 字），注入 LLM 评分；保存触发近 60 天岗位重评 */
  backgroundText: text('background_text'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
})

export const materials = pgTable(
  'materials',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    project: text('project').notNull(),
    title: text('title').notNull(),
    role: text('role'),
    duration: text('duration'),
    capabilityL1: text('capability_l1'),
    capabilityL2: text('capability_l2'),
    tags: text('tags').array(),
    facets: text('facets').array(),
    metrics: text('metrics'),
    content: text('content'),
    attachments: jsonb('attachments').$type<AttachmentMeta[]>(),
    others: jsonb('others'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique('materials_project_title_key').on(t.project, t.title)],
)

export const interviewQuestions = pgTable('interview_questions', {
  id: uuid('id').primaryKey().defaultRandom(),
  category: text('category'),
  question: text('question').notNull(),
  answerDraft: text('answer_draft'),
  linkedMaterialId: uuid('linked_material_id').references(() => materials.id),
  confidence: integer('confidence'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
})

export const pushLog = pgTable('push_log', {
  id: uuid('id').primaryKey().defaultRandom(),
  jobId: uuid('job_id').references(() => jobs.id),
  channel: text('channel').notNull(),
  pushedAt: timestamp('pushed_at', { withTimezone: true }).notNull().defaultNow(),
  userReply: text('user_reply'),
})

export const modelUsageRequests = pgTable(
  'model_usage_requests',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    requestId: uuid('request_id').notNull().unique(),
    budgetDate: text('budget_date').notNull(),
    purpose: text('purpose').notNull(),
    provider: text('provider').notNull(),
    model: text('model').notNull(),
    status: text('status').notNull(),
    estimatedInputTokens: integer('estimated_input_tokens').notNull(),
    maxCompletionTokens: integer('max_completion_tokens').notNull(),
    reservedAmount: numeric('reserved_amount', { precision: 14, scale: 6 }).notNull(),
    inputTokens: integer('input_tokens'),
    cacheHitTokens: integer('cache_hit_tokens'),
    cacheWriteTokens: integer('cache_write_tokens'),
    cacheTtl: text('cache_ttl'),
    outputTokens: integer('output_tokens'),
    actualAmount: numeric('actual_amount', { precision: 14, scale: 6 }),
    businessId: text('business_id'),
    errorCode: text('error_code'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    startedAt: timestamp('started_at', { withTimezone: true }),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
  },
  (t) => [index('idx_model_usage_budget_date').on(t.budgetDate, t.status)],
)

export const modelBudgetDays = pgTable('model_budget_days', {
  budgetDate: text('budget_date').primaryKey(),
  totalAmount: numeric('total_amount', { precision: 14, scale: 6 }).notNull().default('0'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
})

export const modelBudgetAlerts = pgTable('model_budget_alerts', {
  id: uuid('id').primaryKey().defaultRandom(),
  budgetDate: text('budget_date').notNull(),
  threshold: integer('threshold').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [unique('model_budget_alerts_date_threshold_key').on(t.budgetDate, t.threshold)])

export const conversations = pgTable('conversations', {
  id: uuid('id').primaryKey().defaultRandom(),
  provider: text('provider').notNull(),
  model: text('model').notNull(),
  contextSelection: jsonb('context_selection').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
})

export const messages = pgTable(
  'messages',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    conversationId: uuid('conversation_id').notNull().references(() => conversations.id),
    role: text('role').notNull(),
    content: text('content').notNull(),
    status: text('status').notNull(),
    clientRequestId: text('client_request_id').unique(),
    contextSnapshot: jsonb('context_snapshot'),
    usageRequestId: uuid('usage_request_id'),
    providerMessage: jsonb('provider_message'),
    errorCode: text('error_code'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    completedAt: timestamp('completed_at', { withTimezone: true }),
  },
  (t) => [index('idx_messages_conversation_created').on(t.conversationId, t.createdAt)],
)

export const aiMessageSaves = pgTable(
  'ai_message_saves',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    sourceType: text('source_type').notNull().default('ai_message'),
    conversationId: uuid('conversation_id').notNull().references(() => conversations.id),
    messageId: uuid('message_id').notNull().references(() => messages.id),
    provider: text('provider').notNull(),
    model: text('model').notNull(),
    targetType: text('target_type').notNull(),
    targetId: uuid('target_id').notNull(),
    savedAt: timestamp('saved_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('ai_message_saves_message_target_unique').on(t.messageId, t.targetType),
    index('idx_ai_message_saves_target').on(t.targetType, t.targetId),
  ],
)

export const inspirations = pgTable(
  'inspirations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    title: text('title').notNull().default(''),
    content: jsonb('content').notNull(),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('idx_inspirations_updated_id').on(t.updatedAt.desc(), t.id)],
)

export const resumeStrategySettings = pgTable('resume_strategy_settings', {
  id: uuid('id').primaryKey().defaultRandom(),
  selection: jsonb('selection').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
})

export const resumeStrategyReports = pgTable(
  'resume_strategy_reports',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    version: integer('version').notNull(),
    status: text('status').notNull(),
    generationMode: text('generation_mode').notNull().default('update'),
    report: jsonb('report'),
    inputHash: text('input_hash').notNull(),
    selection: jsonb('selection').notNull(),
    sourceJobIds: jsonb('source_job_ids').notNull(),
    model: text('model').notNull(),
    usageRequestId: uuid('usage_request_id'),
    errorCode: text('error_code'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    completedAt: timestamp('completed_at', { withTimezone: true }),
  },
  (t) => [unique('resume_strategy_reports_version_key').on(t.version)],
)

export const reportSourceSnapshots = pgTable(
  'report_source_snapshots',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    reportId: uuid('report_id').notNull().references(() => resumeStrategyReports.id),
    sourceType: text('source_type').notNull(),
    sourceId: text('source_id').notNull(),
    version: text('version').notNull(),
    hash: text('hash').notNull(),
    content: text('content').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('idx_report_snapshots_report').on(t.reportId)],
)

export const reportPushLog = pgTable('report_push_log', {
  id: uuid('id').primaryKey().defaultRandom(),
  reportId: uuid('report_id').notNull().references(() => resumeStrategyReports.id),
  mode: text('mode').notNull(),
  inputHash: text('input_hash').notNull(),
  pushedAt: timestamp('pushed_at', { withTimezone: true }).notNull().defaultNow(),
})

/** 应用设置（M1 设置中心）：key 为 'ai' / 'collector'，value 为对应 JSON 配置。 */
export const appSettings = pgTable('app_settings', {
  key: text('key').primaryKey(),
  value: jsonb('value').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
})
