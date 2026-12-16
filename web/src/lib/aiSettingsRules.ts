import type { AIModelCatalogItem } from '@/types'

interface KeyStateLike {
  apiKey: string
  savedApiKey: string
}

interface DraftModelLike {
  id: string
  label: string
  model: string
  capabilities: { streaming: boolean }
}

interface DraftProviderLike extends KeyStateLike {
  id: string
  label: string
  enabled: boolean
  models: DraftModelLike[]
}

export interface UsableModelOption {
  id: string
  label: string
}

/**
 * 新建会话只按服务端目录给出的可用性判断。
 * 未配置价格是允许的（按保守估算计费），不能成为禁用理由。
 */
export function isCatalogModelUsable(
  item: Pick<AIModelCatalogItem, 'enabled' | 'configured'>,
): boolean {
  return item.enabled && item.configured
}

/** 草稿里「当前能用」的模型：服务商启用、有已保存或新填密钥、上游模型名非空且支持流式输出。 */
export function usableModelOptions(providers: DraftProviderLike[]): UsableModelOption[] {
  return providers.flatMap((provider) => {
    const keyReady = provider.apiKey.trim() !== '' || provider.savedApiKey !== ''
    if (!provider.enabled || !keyReady) return []
    return provider.models
      .filter((model) => model.model.trim() !== '' && model.capabilities.streaming)
      .map((model) => ({
        id: model.id,
        label: `${provider.label.trim() || provider.id} / ${model.label.trim() || model.model.trim() || model.id}`,
      }))
  })
}

/** 已选默认模型不再可用时回退到第一个可用模型；未指定（null）保持未指定。 */
export function resolveDefaultModelId(
  current: string | null,
  options: Pick<UsableModelOption, 'id'>[],
): string | null {
  if (current === null) return null
  if (options.some((option) => option.id === current)) return current
  return options[0]?.id ?? null
}
