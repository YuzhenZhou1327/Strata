// 设置中心的数据模型（M1）。
// 所有用户可配置项放这里，桌面与开发环境的唯一事实来源；.env 仅作为首次引导。
import { z } from 'zod'

/** 单价：人民币元 / 百万 token。五项齐全才参与精确计费，缺失则按保守估算（预留即结算）。 */
export const modelPricingSchema = z.object({
  input: z.number().min(0),
  output: z.number().min(0),
  cacheHit: z.number().min(0),
  cacheWrite5m: z.number().min(0),
  cacheWrite1h: z.number().min(0),
})
export type ModelPricing = z.infer<typeof modelPricingSchema>

export const capabilitiesSchema = z.object({
  streaming: z.boolean().default(true),
  usage: z.boolean().default(true),
  reasoning: z.boolean().default(false),
  jsonSchema: z.boolean().default(false),
  /** max_completion_tokens（OpenAI 新式）还是 max_tokens（大量兼容服务仍在用）。 */
  maxTokensField: z.enum(['max_completion_tokens', 'max_tokens']).default('max_completion_tokens'),
})
export type ModelCapabilities = z.infer<typeof capabilitiesSchema>

export const modelSettingSchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-_]{0,79}$/),
  label: z.string().trim().min(1).max(80),
  /** 上游模型名，例如 kimi-k3.1-pro、deepseek-chat。 */
  model: z.string().trim().min(1).max(120),
  maxCompletionTokens: z.number().int().min(1).max(64000).default(2000),
  capabilities: capabilitiesSchema,
  pricing: modelPricingSchema.nullable().default(null),
})
export type ModelSetting = z.infer<typeof modelSettingSchema>

export const providerSettingSchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-_]{0,39}$/),
  label: z.string().trim().min(1).max(80),
  /** 协议适配层：openai-completions 或 anthropic-messages。 */
  protocol: z.enum(['openai-completions', 'anthropic-messages']),
  /** API 根路径：openai 系填到 /v1（自动追加 /chat/completions）；anthropic 填到 /v1（自动追加 /messages）。 */
  baseUrl: z.string().url(),
  apiKey: z.string().max(500).default(''),
  enabled: z.boolean().default(true),
  defaultHeaders: z.record(z.string(), z.string()).default({}),
  models: z.array(modelSettingSchema).default([]),
})
export type ProviderSetting = z.infer<typeof providerSettingSchema>

export const aiSettingsSchema = z.object({
  enabled: z.boolean().default(false),
  defaultModelId: z.string().nullable().default(null),
  /** 评分与简历报告不指定时回落 defaultModelId。 */
  scoringModelId: z.string().nullable().default(null),
  reportModelId: z.string().nullable().default(null),
  dailyBudgetCny: z.number().min(0).max(10000).default(2),
  budgetEnforce: z.boolean().default(false),
  providers: z.array(providerSettingSchema).default([]),
})
export type AiSettings = z.infer<typeof aiSettingsSchema>

export const collectorSettingsSchema = z.object({
  enabled: z.boolean().default(true),
  cities: z.array(z.string().trim().min(1)).min(1).default(['010', '020']),
  pageSize: z.number().int().min(1).max(100).default(40),
  maxPagesPerKeyword: z.number().int().min(1).max(10).default(3),
  searchIntervalSec: z.number().int().min(1).max(60).default(2),
  detailIntervalSec: z.number().int().min(1).max(60).default(4),
  detailCapPerRun: z.number().int().min(1).max(500).default(100),
})
export type CollectorSettings = z.infer<typeof collectorSettingsSchema>

export const appSettingsSchema = z.object({
  ai: aiSettingsSchema,
  collector: collectorSettingsSchema,
})
export type AppSettings = z.infer<typeof appSettingsSchema>

export function collectorSettingsDefaults(): CollectorSettings {
  return collectorSettingsSchema.parse({})
}

function envBool(name: string): boolean {
  return process.env[name]?.trim().toLowerCase() === 'true'
}

function envPricesFor(model: string): ModelPricing | null {
  const key = model.replace(/[^A-Za-z0-9]/g, '_').toUpperCase()
  const read = (name: string) => process.env[`AI_PRICE_${key}_${name}_CNY_PER_MTOK`]?.trim()
  const raw = {
    input: read('INPUT'),
    output: read('OUTPUT'),
    cacheHit: read('CACHE_HIT'),
    cacheWrite5m: read('CACHE_WRITE_5M'),
    cacheWrite1h: read('CACHE_WRITE_1H'),
  }
  if (!Object.values(raw).every(Boolean)) return null
  const parsed = {
    input: Number(raw.input),
    output: Number(raw.output),
    cacheHit: Number(raw.cacheHit),
    cacheWrite5m: Number(raw.cacheWrite5m),
    cacheWrite1h: Number(raw.cacheWrite1h),
  }
  return Object.values(parsed).every((value) => Number.isFinite(value) && value >= 0) ? parsed : null
}

const slug = (value: string) => value.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '') || 'provider'

const KIMI_CAPS: ModelCapabilities = {
  streaming: true,
  usage: true,
  reasoning: true,
  jsonSchema: true,
  maxTokensField: 'max_completion_tokens',
}

/**
 * 从旧 env 引导出 AiSettings（兼容层：保持 .env 与既有测试语义）。
 * 仅在 app_settings 无 'ai' 行时使用；用户在设置栏保存过一次后以 DB 为准。
 *
 * 关键：桌面首启没有 env 密钥时**不种任何服务商**——空密钥的占位模型会让新手引导误判
 * 「已配置 AI」，也让用户困惑于一个自己没配过的 kimi 条目。只有显式给了 MOONSHOT_API_KEY
 * （老 docker 部署 / 开发者 .env）才注入这条兼容服务商。
 */
export function aiSettingsFromEnv(): AiSettings {
  const moonshotKey = process.env.MOONSHOT_API_KEY?.trim() ?? ''
  const providers: ProviderSetting[] = []
  const seenModelIds = new Set<string>()
  const seenModels = new Set<string>()

  if (moonshotKey) {
    const moonshotModel = process.env.MOONSHOT_MODEL || 'kimi-k3.1-pro'
    const moonshot: ProviderSetting = providerSettingSchema.parse({
      id: 'moonshot',
      label: 'Moonshot',
      protocol: 'openai-completions',
      baseUrl: process.env.MOONSHOT_BASE_URL || 'https://api.moonshot.cn/v1',
      apiKey: moonshotKey,
      models: [{
        id: 'kimi-default',
        label: moonshotModel,
        model: moonshotModel,
        maxCompletionTokens: 2000,
        capabilities: KIMI_CAPS,
        pricing: envPricesFor(moonshotModel),
      }],
    })
    providers.push(moonshot)
    for (const model of moonshot.models) {
      seenModelIds.add(model.id)
      seenModels.add(model.model)
    }
  }

  // 旧版 AI_CHAT_MODEL_CATALOG_JSON（apiKeyEnv 间接寻址）按 (provider, baseUrl) 归组为新 providers
  const raw = process.env.AI_CHAT_MODEL_CATALOG_JSON?.trim()
  if (raw) {
    try {
      const legacy = z.array(z.object({
        id: z.string(),
        label: z.string().default(''),
        provider: z.string(),
        model: z.string(),
        baseUrl: z.string(),
        apiKeyEnv: z.string(),
        enabled: z.boolean().default(true),
        maxCompletionTokens: z.number().int().default(2000),
        capabilities: z.object({
          streaming: z.boolean().default(true),
          usage: z.boolean().default(true),
          reasoning: z.boolean().default(false),
          jsonSchema: z.boolean().default(false),
        }),
      })).parse(JSON.parse(raw))
      const idCount = new Map<string, number>()
      for (const entry of legacy) {
        if (!entry.enabled) continue
        if (seenModelIds.has(entry.id) || seenModels.has(entry.model)) continue
        const apiKey = process.env[entry.apiKeyEnv] ?? ''
        seenModelIds.add(entry.id)
        seenModels.add(entry.model)
        const groupKey = `${slug(entry.provider)}@${entry.baseUrl}`
        let group = providers.find((p) => `${p.id}@${p.baseUrl}` === groupKey)
        if (!group) {
          const baseId = slug(entry.provider)
          const count = (idCount.get(baseId) ?? 0) + 1
          idCount.set(baseId, count)
          group = providerSettingSchema.parse({
            id: count === 1 ? baseId : `${baseId}-${count}`,
            label: entry.provider,
            protocol: 'openai-completions',
            baseUrl: entry.baseUrl,
            apiKey,
            models: [],
          })
          providers.push(group)
        }
        group.models.push(modelSettingSchema.parse({
          id: entry.id,
          label: entry.label || entry.model,
          model: entry.model,
          maxCompletionTokens: entry.maxCompletionTokens,
          capabilities: { ...entry.capabilities, maxTokensField: 'max_completion_tokens' },
          pricing: envPricesFor(entry.model),
        }))
      }
    } catch {
      console.warn('[ai] AI_CHAT_MODEL_CATALOG_JSON 解析失败，忽略额外模型目录')
    }
  }

  const budgetRaw = process.env.AI_DAILY_BUDGET_CNY?.trim()
  const budget = Number(budgetRaw)
  const firstModelId = providers[0]?.models[0]?.id ?? null
  return aiSettingsSchema.parse({
    enabled: envBool('AI_CHAT_ENABLED'),
    defaultModelId: firstModelId,
    scoringModelId: null,
    reportModelId: null,
    // 0 是合法值：预算归零即全面熔断；仅非数字/负数时回落默认 2。
    dailyBudgetCny: Number.isFinite(budget) && budget >= 0 ? budget : 2,
    budgetEnforce: envBool('AI_BUDGET_ENFORCE'),
    providers,
  })
}

export function appSettingsFromEnv(): AppSettings {
  return { ai: aiSettingsFromEnv(), collector: collectorSettingsDefaults() }
}
