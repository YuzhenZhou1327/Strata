// 模型目录（M1 设置中心版）：由设置中心（DB 快照 / env 引导视图）派生。
// 目录条目内联 baseUrl/apiKey，供 provider 适配层直接调用；不再通过 apiKeyEnv 间接寻址。
import type { ModelCapabilities, ModelPricing, ModelSetting, ProviderSetting } from '../settings/schema'
import { getSettings } from '../settings/store'

export type Protocol = ProviderSetting['protocol']

export interface ChatModelCatalogEntry {
  id: string
  label: string
  /** provider 设置条目的 id（会话表按 provider+model 落库）。 */
  provider: string
  protocol: Protocol
  baseUrl: string
  apiKey: string
  model: string
  enabled: boolean
  maxCompletionTokens: number
  capabilities: ModelCapabilities
  pricing: ModelPricing | null
  defaultHeaders: Record<string, string>
}

function entryFrom(provider: ProviderSetting, model: ModelSetting): ChatModelCatalogEntry {
  return {
    id: model.id,
    label: model.label,
    provider: provider.id,
    protocol: provider.protocol,
    baseUrl: provider.baseUrl,
    apiKey: provider.apiKey,
    model: model.model,
    enabled: provider.enabled,
    maxCompletionTokens: model.maxCompletionTokens,
    capabilities: model.capabilities,
    pricing: model.pricing,
    defaultHeaders: provider.defaultHeaders,
  }
}

export function modelCatalog(): ChatModelCatalogEntry[] {
  const out: ChatModelCatalogEntry[] = []
  const seenIds = new Set<string>()
  for (const provider of getSettings().ai.providers) {
    for (const model of provider.models) {
      // 只按全局唯一的 model.id 去重：不同服务商可以提供同名上游模型（价格/协议可能不同）。
      if (seenIds.has(model.id)) continue
      seenIds.add(model.id)
      out.push(entryFrom(provider, model))
    }
  }
  return out
}

/** 该目录条目当前是否可用于指定用途（不抛错，供默认选择/展示使用）。 */
export function isCatalogEntryUsable(entry: ChatModelCatalogEntry, purpose: 'chat' | 'task' = 'chat'): boolean {
  if (!entry.enabled || !entry.apiKey) return false
  return purpose === 'task' || entry.capabilities.streaming
}

/** 按偏好 id → 首个可用条目的顺序选择；不会返回已禁用/无密钥/不支持流式对话的条目。 */
export function resolveModelEntry(
  preferredId: string | null | undefined,
  purpose: 'chat' | 'task' = 'chat',
): ChatModelCatalogEntry | null {
  const catalog = modelCatalog()
  const preferred = preferredId ? catalog.find((entry) => entry.id === preferredId) : undefined
  if (preferred && isCatalogEntryUsable(preferred, purpose)) return preferred
  return catalog.find((entry) => isCatalogEntryUsable(entry, purpose)) ?? null
}

export function defaultModelId(): string | null {
  return resolveModelEntry(getSettings().ai.defaultModelId, 'chat')?.id ?? null
}

export function catalogEntry(id: string | null | undefined): ChatModelCatalogEntry | null {
  const catalog = modelCatalog()
  if (!catalog.length) return null
  if (!id) return resolveModelEntry(getSettings().ai.defaultModelId, 'chat')
  return catalog.find((entry) => entry.id === id) ?? null
}

export function catalogEntryByModel(model: string, provider?: string): ChatModelCatalogEntry | null {
  const catalog = modelCatalog()
  if (provider) return catalog.find((entry) => entry.provider === provider && entry.model === model) ?? null
  return catalog.find((entry) => entry.model === model && isCatalogEntryUsable(entry, 'task'))
    ?? catalog.find((entry) => entry.model === model)
    ?? null
}

/** 旧会话解析：按落库的 provider+model 找目录；moonshot 旧模型合成 legacy 条目（沿用原 baseUrl/密钥）。 */
export function catalogEntryForConversation(provider: string, model: string): ChatModelCatalogEntry | null {
  const existing = modelCatalog().find((entry) => entry.provider === provider && entry.model === model)
  if (existing) return existing
  if (provider !== 'moonshot') return null
  const moonshot = getSettings().ai.providers.find((p) => p.id === 'moonshot')
  if (!moonshot) return null
  const template = moonshot.models[0]
  const legacyModel: ModelSetting = {
    id: 'kimi-legacy',
    label: model,
    model,
    maxCompletionTokens: template?.maxCompletionTokens ?? 2000,
    capabilities: template?.capabilities ?? {
      streaming: true,
      usage: true,
      reasoning: true,
      jsonSchema: true,
      maxTokensField: 'max_completion_tokens',
    },
    pricing: template?.pricing ?? null,
  }
  return entryFrom(moonshot, legacyModel)
}

/**
 * 使用前校验。purpose='chat' 只要求流式能力（usage 可选：缺失时不请求 usage 并走保守计费）；
 * 'task'（评分/报告）非流式调用，只要求启用与凭据。价格不再作为使用门槛（缺失走保守计费）。
 */
export function assertCatalogEntryUsable(entry: ChatModelCatalogEntry, purpose: 'chat' | 'task' = 'chat'): void {
  if (!entry.enabled) throw new Error('MODEL_DISABLED')
  if (!entry.apiKey) throw new Error('MODEL_NOT_CONFIGURED')
  if (purpose === 'chat' && !entry.capabilities.streaming) {
    throw new Error('MODEL_CAPABILITY_UNSUPPORTED')
  }
}

export function publicModelCatalog() {
  const defId = defaultModelId()
  return modelCatalog().map((entry) => {
    const configured = Boolean(entry.apiKey)
    const supported = entry.capabilities.streaming
    return {
      id: entry.id,
      label: entry.label,
      provider: entry.provider,
      protocol: entry.protocol,
      model: entry.model,
      configured,
      enabled: entry.enabled && supported,
      is_default: entry.id === defId,
      capabilities: entry.capabilities,
      priceConfigured: Boolean(entry.pricing),
      maxCompletionTokens: entry.maxCompletionTokens,
      disabledReason: !entry.enabled
        ? '模型已禁用'
        : !supported
          ? '不支持流式对话（当前版本要求流式输出）'
          : !configured
            ? '尚未配置 API 密钥'
            : null,
    }
  })
}
