// M4 施工项 3：LLM 评分执行器；失败降级留空，永不阻塞采集与推送
// M4 修复批（2026-11-16）：预算闸门（默认只补未评分 + 单次硬上限 60）、
// 干跑分解日志、per-job 失败明细、k3.1-pro + reasoning_effort=low 降本
// M1 设置中心（2026-12）：模型来自设置栏（scoringModelId → defaultModelId → 目录第一个），
// 经 provider 适配层调用（openai-completions / anthropic-messages）
import { randomUUID } from 'node:crypto'
import { desc, eq, sql } from 'drizzle-orm'
import { jobs } from '../../../db/schema'
import { db } from '../db'
import {
  markModelCallRunning,
  reserveModelCall,
  settleModelCall,
} from '../ai/budget'
import { estimateTokens } from '../ai/pricing'
import {
  catalogEntry,
  isCatalogEntryUsable,
  resolveModelEntry,
  type ChatModelCatalogEntry,
} from '../ai/modelCatalog'
import { extractJson, providerAdapter } from '../ai/providers'
import { getSettings } from '../settings/store'
import type { Prefs } from '../scoring'
import { PROMPT_VERSION, systemPrompt, userPrompt } from './scorePrompt'

const REQUEST_TIMEOUT_MS = 45_000
const MAX_COMPLETION_TOKENS = 1024
const PACE_MS = 1000 // 串行低频发评；失败留待后续独立任务处理
const MAX_PER_RUN = 60 // 单次评分硬上限（修复批项 1.2），超出顺延不得静默扩大

export interface LlmResult {
  score: number
  reasons: string[]
  highlight: string
}

export interface ScoreRunState {
  running: boolean
  total: number
  done: number
  scored: number
  failed: number
  startedAt: string | null
  finishedAt: string | null
  lastError: string | null
}

const state: ScoreRunState = {
  running: false,
  total: 0,
  done: 0,
  scored: 0,
  failed: 0,
  startedAt: null,
  finishedAt: null,
  lastError: null,
}

export function scoreRunState(): ScoreRunState {
  return { ...state }
}

export interface ScoreOutcome {
  result: LlmResult | null
  /** 失败原因（HTTP 状态码 + 错误前 200 字符）；成功时为 null */
  error: string | null
}

/** 评分模型：settings.scoringModelId → defaultModelId → 目录第一个；每次现查（设置栏随时可改）。 */
export function scoringModelEntry(): ChatModelCatalogEntry | null {
  const settings = getSettings().ai
  const scoring = settings.scoringModelId ? catalogEntry(settings.scoringModelId) : null
  if (scoring && isCatalogEntryUsable(scoring, 'task')) return scoring
  return resolveModelEntry(settings.defaultModelId, 'task')
}

export async function scoreJobWithLLM(
  job: {
    id?: string
    title: string
    company: string
    location: string | null
    salaryMin: number | null
    salaryMax: number | null
    description: string | null
  },
  prefs: Prefs,
): Promise<ScoreOutcome> {
  if (!getSettings().ai.enabled) return { result: null, error: 'FEATURE_DISABLED' }
  const entry = scoringModelEntry()
  if (!entry || !entry.enabled || !entry.apiKey) {
    return { result: null, error: '模型未配置（降级规则分）' }
  }
  try {
    const outcome = await callLLM(job, prefs, entry)
    if (outcome.kind === 'fail') return { result: null, error: outcome.error }
    return { result: outcome.result, error: null }
  } catch (error) {
    const code = error instanceof Error && 'code' in error ? String(error.code) : 'UPSTREAM_ERROR'
    if (code === 'BUDGET_EXCEEDED' || code === 'BUDGET_CONFIG_MISSING') {
      return { result: null, error: code }
    }
    throw error
  }
}

type CallOutcome =
  | { kind: 'ok'; result: LlmResult }
  | { kind: 'fail'; error: string }

async function callLLM(
  job: Parameters<typeof scoreJobWithLLM>[0],
  prefs: Prefs,
  entry: ChatModelCatalogEntry,
): Promise<CallOutcome> {
  const messages = [
    { role: 'system', content: systemPrompt() },
    { role: 'user', content: userPrompt(job, prefs) },
  ]
  const reservation = await reserveModelCall({
    purpose: 'job_scoring',
    provider: entry.provider,
    model: entry.model,
    estimatedInputTokens: estimateTokens(JSON.stringify(messages)),
    maxCompletionTokens: MAX_COMPLETION_TOKENS,
    businessId: job.id,
  })
  await markModelCallRunning(reservation.requestId)
  let settled = false
  try {
    const outcome = await providerAdapter(entry.protocol).completeChat({
      entry,
      messages,
      maxCompletionTokens: MAX_COMPLETION_TOKENS,
      reasoningEffort: 'low',
      // 聚合网关（OpenCode Go）要求的会话粘性键：单次评分任务一个键
      sessionKey: randomUUID(),
      responseFormat: entry.capabilities.jsonSchema ? { type: 'json_object' } : undefined,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
    await settleModelCall({
      requestId: reservation.requestId,
      // usage:false 表示上游用量不可信/不可用：即使网关偶然回了 usage 也不按它结算，走保守预留。
      usage: outcome.ok && entry.capabilities.usage ? outcome.result.usage : null,
      failed: !outcome.ok,
      errorCode: outcome.ok ? undefined : `HTTP_${outcome.status}`,
    })
    settled = true
    if (!outcome.ok) {
      return { kind: 'fail', error: `HTTP ${outcome.status}: ${outcome.bodySnippet}` }
    }
    const content = outcome.result.content
    const parsed = JSON.parse(extractJson(content) ?? content) as { score?: unknown; reasons?: unknown }
    const score = Number(parsed.score)
    if (!Number.isFinite(score) || score < 0 || score > 100) {
      return { kind: 'fail', error: `非法分数输出: ${content.slice(0, 120)}` }
    }
    const reasons = Array.isArray(parsed.reasons)
      ? parsed.reasons.filter((r): r is string => typeof r === 'string').slice(0, 2)
      : []
    const highlight =
      typeof (parsed as { highlight?: unknown }).highlight === 'string'
        ? ((parsed as { highlight: string }).highlight.slice(0, 60) as string)
        : ''
    return { kind: 'ok', result: { score: Math.round(score), reasons, highlight } }
  } catch (e) {
    if (!settled) {
      await settleModelCall({
        requestId: reservation.requestId,
        usage: null,
        failed: true,
        errorCode: 'UPSTREAM_ERROR',
      })
    }
    return { kind: 'fail', error: `调用异常: ${e instanceof Error ? e.message : e}` }
  }
}

type TargetRow = typeof jobs.$inferSelect

/** 干跑分解（修复批项 0）：正式调用 API 前打印目标构成，解释每次队列怎么算出来的 */
function breakdownOf(rows: TargetRow[]): string {
  const unscored = rows.filter((r) => !r.llmEval).length
  const staleV10 = rows.filter((r) => r.llmEval?.prompt_version === 'v1.0').length
  const staleOther = rows.filter(
    (r) => r.llmEval && r.llmEval.prompt_version !== PROMPT_VERSION && r.llmEval.prompt_version !== 'v1.0',
  ).length
  return `unscored=${unscored} / stale-v1.0=${staleV10} / stale-其他=${staleOther} / 合计=${rows.length}`
}

async function pickTargets(opts: {
  jobIds?: string[]
  sinceDays?: number
  all?: boolean
}): Promise<TargetRow[]> {
  if (opts.jobIds) {
    // 显式传了 jobIds（含空数组）就严格按它，空 = 无事可做
    const rows: TargetRow[] = []
    for (const id of opts.jobIds) {
      const [row] = await db.select().from(jobs).where(eq(jobs.id, id))
      if (row) rows.push(row)
    }
    console.log(`[llm] 干跑：显式 jobIds=${rows.length}`)
    return rows
  }
  if (opts.all) {
    const rows = await db.select().from(jobs).orderBy(desc(jobs.collectedAt))
    console.log(`[llm] 干跑（all=true 全量重评）：${breakdownOf(rows)}`)
    return rows
  }
  const days = opts.sinceDays ?? 7
  const rows = await db
    .select()
    .from(jobs)
    .where(sql`collected_at > now() - make_interval(days => ${days})`)
    .orderBy(desc(jobs.collectedAt))
  const policy = opts.sinceDays === undefined ? '默认（只补未评分）' : `显式重评近 ${days} 天`
  console.log(`[llm] 干跑（${policy}）：池 ${breakdownOf(rows)}`)
  // 修复批项 1.1/1.3：默认只评「近 7 天入库且未评分」；prompt_version 陈旧存量
  // 不自动重评，只有显式传 sinceDays/all 才动（人工触发）
  if (opts.sinceDays === undefined) {
    return rows.filter((r) => !r.llmEval)
  }
  return rows
}

/**
 * 评分入口。async=false → 同步跑完返回计数（daily.sh 推送前调用）；
 * async=true → 后台跑（偏好变更/全量迁移），状态见 scoreRunState()。
 * 单实例互斥：已有评分在跑时新任务直接拒绝（daily.sh 下 run 会再来）。
 * 单次硬上限 MAX_PER_RUN 条，超出顺延（修复批项 1.2）。
 */
export async function runScoring(
  prefs: Prefs,
  opts: { jobIds?: string[]; sinceDays?: number; all?: boolean; async?: boolean },
): Promise<{ started: number; mode: 'sync' | 'async' | 'busy'; scored?: number; failed?: number; error?: string }> {
  if (!getSettings().ai.enabled) {
    return { started: 0, mode: opts.async ? 'async' : 'sync', scored: 0, failed: 0, error: 'FEATURE_DISABLED' }
  }
  if (state.running) return { started: 0, mode: 'busy' }
  state.running = true
  state.startedAt = new Date().toISOString()
  state.finishedAt = null
  state.lastError = null
  try {
    const picked = (await pickTargets(opts)).filter((row) => !row.archivedAt)
    const deferred = Math.max(0, picked.length - MAX_PER_RUN)
    const targets = picked.slice(0, MAX_PER_RUN)
    if (deferred > 0) console.log(`[llm] 单次上限 ${MAX_PER_RUN} 条：deferred=${deferred} 条，留待下次`)
    console.log(`[llm] 本次评分目标 ${targets.length} 条`)
    if (!targets.length) return { started: 0, mode: opts.async ? 'async' : 'sync', scored: 0, failed: 0 }

    const execute = async () => {
      state.total = targets.length
      state.done = 0
      state.scored = 0
      state.failed = 0
      state.startedAt = new Date().toISOString()
      state.finishedAt = null
      state.lastError = null
      for (const job of targets) {
        if (!getSettings().ai.enabled) {
          state.lastError = 'FEATURE_DISABLED'
          break
        }
        try {
          const { result, error } = await scoreJobWithLLM(job, prefs)
          if (result) {
            await db
              .update(jobs)
              .set({
                llmEval: {
                  score: result.score,
                  reasons: result.reasons,
                  highlight: result.highlight,
                  prompt_version: PROMPT_VERSION,
                  scored_at: new Date().toISOString(),
                },
              })
              .where(eq(jobs.id, job.id))
            state.scored += 1
          } else {
            if (error === 'FEATURE_DISABLED') {
              state.lastError = error
              break
            }
            state.failed += 1
            state.lastError = error ?? 'unknown'
            console.error(`[llm] 评分失败 job=${job.id}：${state.lastError}`)
          }
        } catch (e) {
          state.failed += 1
          state.lastError = e instanceof Error ? e.message : String(e)
          console.error(`[llm] 评分异常 job=${job.id}: ${state.lastError}`)
        }
        state.done += 1
        if (state.done % 20 === 0) {
          console.log(`[llm] 评分进度 ${state.done}/${state.total}（成功 ${state.scored} 失败 ${state.failed}）`)
        }
        if (state.lastError === 'BUDGET_EXCEEDED' || state.lastError === 'BUDGET_CONFIG_MISSING') {
          console.log(`[llm] ${state.lastError}：停止本轮新评分，未评分岗位留待后续运行`)
          break
        }
        await new Promise((r) => setTimeout(r, PACE_MS))
      }
      console.log(`[llm] 评分完成：${state.scored} 成功 / ${state.failed} 失败（共 ${state.total}）`)
    }

    if (opts.async) {
      void execute()
      return { started: targets.length, mode: 'async' }
    }
    await execute()
    return { started: targets.length, mode: 'sync', scored: state.scored, failed: state.failed }
  } finally {
    state.running = false
    state.finishedAt = new Date().toISOString()
  }
}
