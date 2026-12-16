// 设置中心 REST（M1）：GET/PUT /api/settings/*、模型连通性测试与 /models 探测。
// 密钥不回传明文：GET 返回掩码（•••尾4位），PUT 收到掩码或空串表示保留原值。
import { randomUUID } from 'node:crypto'
import { Hono } from 'hono'
import { z } from 'zod'
import {
  aiSettingsSchema,
  collectorSettingsSchema,
  type AiSettings,
  type ModelCapabilities,
  type ProviderSetting,
} from '../settings/schema'
import { getSettings, updateAiSettings, updateCollectorSettings } from '../settings/store'
import { catalogEntry, type ChatModelCatalogEntry } from '../ai/modelCatalog'
import { providerAdapter } from '../ai/providers'

const MASK = '•••'
const PROBE_MAX_TOKENS = 256

function maskApiKey(key: string): string {
  if (!key) return ''
  // 短密钥若保留尾 4 位等于直接泄露明文。
  return key.length <= 4 ? MASK : MASK + key.slice(-4)
}

function isSensitiveHeader(name: string): boolean {
  return /(?:^|[-_])(authorization|api[-_]?key|apikey|token|secret|credential|cookie)(?:$|[-_])/i.test(name.trim())
}

function maskHeaderValue(value: string): string {
  if (!value || value.includes('{{conversation}}')) return value
  return value.length <= 4 ? MASK : MASK + value.slice(-4)
}

function maskDefaultHeaders(headers: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [name, value] of Object.entries(headers)) {
    out[name] = isSensitiveHeader(name) ? maskHeaderValue(value) : value
  }
  return out
}

/** 明文的敏感头原样保存；掩码只从同名的已存头恢复，否则丢弃（绝不把掩码当请求头发出去）。 */
function mergeDefaultHeaders(
  incoming: Record<string, string>,
  previous: Record<string, string> | undefined,
): Record<string, string> {
  const oldEntries = Object.entries(previous ?? {})
  const out: Record<string, string> = {}
  for (const [name, value] of Object.entries(incoming)) {
    if (!isSensitiveHeader(name)) {
      out[name] = value
      continue
    }
    if (value.startsWith(MASK)) {
      const found = oldEntries.find(([oldName]) => oldName.toLowerCase() === name.toLowerCase())
      if (found) out[name] = found[1]
      continue
    }
    out[name] = value
  }
  return out
}

function maskAi(ai: AiSettings) {
  return {
    ...ai,
    providers: ai.providers.map((p) => ({
      ...p,
      apiKey: maskApiKey(p.apiKey),
      defaultHeaders: maskDefaultHeaders(p.defaultHeaders),
    })),
  }
}

/** 掩码/空串 → 保留旧密钥；其余视为新密钥明文写入。 */
function resolveApiKey(incoming: string, previous: string | undefined): string {
  if (!incoming || incoming.startsWith(MASK)) return previous ?? ''
  return incoming
}

function normalizeBaseUrl(value: string): string {
  return value.trim().replace(/\/+$/, '')
}

function mergeProviders(incoming: AiSettings['providers'], previous: AiSettings['providers']): AiSettings['providers'] {
  return incoming.map((provider) => {
    const old = previous.find((p) => p.id === provider.id)
    // 掩码固定头同样代表沿用的旧凭据：换了协议或根地址就不允许把旧敏感头带过去。
    // 同连接才从旧条目恢复掩码；新地址只能携带本次提交的明文头。
    const sameConnection = old !== undefined
      && provider.protocol === old.protocol
      && normalizeBaseUrl(provider.baseUrl) === normalizeBaseUrl(old.baseUrl)
    return {
      ...provider,
      apiKey: resolveApiKey(provider.apiKey, old?.apiKey),
      defaultHeaders: mergeDefaultHeaders(provider.defaultHeaders, sameConnection ? old?.defaultHeaders : undefined),
    }
  })
}

/**
 * 掩码/空密钥表示“沿用旧密钥”，因此它只能继续用于原来的协议与根地址。
 * 否则拿到 GET 掩码的调用者可以先把服务商改绑到自己的地址，再借测试/对话把库内真钥发走。
 * 要更换连接地址必须重新提交明文密钥（或先删除旧服务商）。
 */
function rebindsSavedConnectionWithoutNewKey(
  provider: AiSettings['providers'][number],
  previous: AiSettings['providers'],
): boolean {
  const old = previous.find((item) => item.id === provider.id)
  if (!old?.apiKey) return false
  const incomingKey = provider.apiKey.trim()
  if (incomingKey && !incomingKey.startsWith(MASK)) return false
  return provider.protocol !== old.protocol || normalizeBaseUrl(provider.baseUrl) !== normalizeBaseUrl(old.baseUrl)
}

const testCapabilitiesSchema = z.object({
  streaming: z.boolean().optional(),
  usage: z.boolean().optional(),
  reasoning: z.boolean().optional(),
  jsonSchema: z.boolean().optional(),
  maxTokensField: z.enum(['max_completion_tokens', 'max_tokens']).optional(),
})

const testBodySchema = z.object({
  providerId: z.string().optional(),
  modelId: z.string().optional(),
  // 未保存前的临时测试（添加 provider 对话框里直接测）
  protocol: z.enum(['openai-completions', 'anthropic-messages']).optional(),
  baseUrl: z.string().url().optional(),
  apiKey: z.string().optional(),
  /** 要探测的上游模型名；已保存服务商缺省取所选/首个已保存模型，不再使用假模型 'test' */
  model: z.string().optional(),
  /** 预设带来的固定请求头（OpenCode Go 必须带 x-opencode-session） */
  defaultHeaders: z.record(z.string(), z.string()).optional(),
  /** 表单中尚未保存的模型能力：用于按模型的 maxTokensField 等参数发测试请求 */
  capabilities: testCapabilitiesSchema.optional(),
  maxCompletionTokens: z.number().int().min(1).max(64000).optional(),
})

const modelsBodySchema = z.object({
  protocol: z.enum(['openai-completions', 'anthropic-messages']),
  baseUrl: z.string().url(),
  /** 可省略：已保存过的服务商只给 providerId，服务端用库里真实密钥 */
  apiKey: z.string().optional(),
  providerId: z.string().optional(),
  defaultHeaders: z.record(z.string(), z.string()).optional(),
})

const DEFAULT_TEST_CAPABILITIES: ModelCapabilities = {
  streaming: false,
  usage: false,
  reasoning: false,
  jsonSchema: false,
  maxTokensField: 'max_completion_tokens',
}

function findProvider(providerId: string | undefined): ProviderSetting | undefined {
  if (!providerId) return undefined
  return getSettings().ai.providers.find((provider) => provider.id === providerId)
}

/** 只有协议 + 规范化根地址完全一致时才视为同一个已保存连接（可复用库内密钥/固定头）。 */
function storedByConnection(protocol: string | undefined, baseUrl: string | undefined): ProviderSetting | undefined {
  if (!protocol || !baseUrl) return undefined
  const base = baseUrl.replace(/\/+$/, '')
  return getSettings().ai.providers.find((provider) => provider.protocol === protocol && provider.baseUrl.replace(/\/+$/, '') === base)
}

/** 掩码/空串一律落回库内真实密钥；明文视为用户要替换的新密钥。 */
function realKey(incoming: string | undefined, stored: { apiKey: string } | undefined): string {
  const value = incoming?.trim() ?? ''
  if (value && !value.startsWith(MASK)) return value
  return stored?.apiKey ?? ''
}

function resolveCapabilities(
  ...layers: Array<Partial<ModelCapabilities> | undefined>
): ModelCapabilities {
  return Object.assign({}, DEFAULT_TEST_CAPABILITIES, ...layers.filter(Boolean)) as ModelCapabilities
}

export const settingsRoute = new Hono()
  .get('/', async (c) => {
    const settings = getSettings()
    return c.json({ ai: maskAi(settings.ai), collector: settings.collector })
  })
  .put('/ai', async (c) => {
    const body = await c.req.json().catch(() => null)
    const parsed = aiSettingsSchema.safeParse(body)
    if (!parsed.success) return c.json({ error: '设置格式无效', detail: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).slice(0, 8) }, 400)
    const previousProviders = getSettings().ai.providers
    if (parsed.data.providers.some((provider) => rebindsSavedConnectionWithoutNewKey(provider, previousProviders))) {
      return c.json({
        ok: false,
        error: '设置格式无效',
        detail: ['修改已保存服务商的协议或 API 根地址时，请重新输入 API 密钥：留空或掩码只会保留原密钥，不能把原密钥改用到新地址。'],
      }, 400)
    }
    const merged: AiSettings = { ...parsed.data, providers: mergeProviders(parsed.data.providers, previousProviders) }
    const saved = await updateAiSettings(merged)
    return c.json({ ai: maskAi(saved) })
  })
  .put('/collector', async (c) => {
    const body = await c.req.json().catch(() => null)
    const parsed = collectorSettingsSchema.safeParse(body)
    if (!parsed.success) return c.json({ error: '设置格式无效', detail: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).slice(0, 8) }, 400)
    const saved = await updateCollectorSettings(parsed.data)
    return c.json({ collector: saved })
  })
  .post('/ai/test', async (c) => {
    const body = await c.req.json().catch(() => null)
    const parsed = testBodySchema.safeParse(body)
    if (!parsed.success) return c.json({ error: '参数无效' }, 400)
    const data = parsed.data

    // 已保存模型/服务商：连接配置、密钥、固定头一律使用库内值，绝不把库内密钥发往调用者给的地址。
    let savedEntry: ChatModelCatalogEntry | null = null
    if (data.modelId) {
      savedEntry = catalogEntry(data.modelId)
      if (!savedEntry) return c.json({ ok: false, error: '模型不存在，请刷新设置后重试。' }, 404)
      if (data.providerId && savedEntry.provider !== data.providerId) {
        return c.json({ ok: false, error: '所选模型不属于该服务商，请刷新设置后重试。' }, 400)
      }
    }
    const provider = savedEntry ? findProvider(savedEntry.provider) : findProvider(data.providerId)
    if (savedEntry && !provider) {
      return c.json({ ok: false, error: '服务商不存在，请保存后再试' }, 404)
    }
    if (data.providerId && !provider) {
      return c.json({ ok: false, error: '服务商不存在，请保存后再试' }, 404)
    }
    if (provider) {
      const apiKey = realKey(data.apiKey, provider)
      if (!apiKey) return c.json({ ok: false, error: '该服务商还没有保存密钥，请先填写并保存。' }, 400)
      const requested = data.model?.trim()
      const matched = requested ? provider.models.find((model) => model.model === requested) : provider.models[0]
      // 指定了 modelId 时以已保存模型为准，不允许用同一请求里的 model 改写探测目标与能力错配。
      const modelName = savedEntry ? savedEntry.model : (requested || matched?.model || '')
      if (!modelName) {
        return c.json({ ok: false, error: '尚未添加模型，请先拉取模型列表或添加自定义模型，再测试连通性。' }, 400)
      }
      const capabilities = resolveCapabilities(
        savedEntry ? savedEntry.capabilities : matched?.capabilities,
        data.capabilities,
      )
      return c.json(await pingModel({
        protocol: provider.protocol,
        baseUrl: provider.baseUrl,
        apiKey,
        model: modelName,
        defaultHeaders: provider.defaultHeaders,
        capabilities,
        maxCompletionTokens: data.maxCompletionTokens ?? (savedEntry ? savedEntry.maxCompletionTokens : matched?.maxCompletionTokens),
      }))
    }

    // 临时凭据：未保存的新卡片。只允许两种情况：显式提供了新明文密钥，或协议+根地址与库内已存条目完全一致时复用其密钥。
    if (!data.protocol || !data.baseUrl) {
      return c.json({ error: '缺少 protocol/baseUrl' }, 400)
    }
    const modelName = data.model?.trim()
    if (!modelName) {
      return c.json({ ok: false, error: '尚未填写模型名，请先导入或添加模型，再测试连通性。' }, 400)
    }
    const incomingKey = data.apiKey?.trim() ?? ''
    const stored = storedByConnection(data.protocol, data.baseUrl)
    const usingStoredKey = !incomingKey || incomingKey.startsWith(MASK)
    if (usingStoredKey && !stored?.apiKey) {
      return c.json({ ok: false, error: '请先填写 API 密钥。' }, 400)
    }
    const matched = stored?.models.find((model) => model.model === modelName)
    if (usingStoredKey && stored) {
      return c.json(await pingModel({
        protocol: stored.protocol,
        baseUrl: stored.baseUrl,
        apiKey: stored.apiKey,
        model: modelName,
        defaultHeaders: stored.defaultHeaders,
        capabilities: resolveCapabilities(matched?.capabilities ?? stored.models[0]?.capabilities, data.capabilities),
        maxCompletionTokens: data.maxCompletionTokens ?? matched?.maxCompletionTokens ?? stored.models[0]?.maxCompletionTokens,
      }))
    }
    const defaultHeaders = stored
      ? mergeDefaultHeaders(data.defaultHeaders ?? stored.defaultHeaders, stored.defaultHeaders)
      : mergeDefaultHeaders(data.defaultHeaders ?? {}, undefined)
    return c.json(await pingModel({
      protocol: data.protocol,
      baseUrl: data.baseUrl,
      apiKey: incomingKey,
      model: modelName,
      defaultHeaders,
      capabilities: resolveCapabilities(matched?.capabilities, data.capabilities),
      maxCompletionTokens: data.maxCompletionTokens ?? matched?.maxCompletionTokens,
    }))
  })
  .post('/ai/models', async (c) => {
    const parsed = modelsBodySchema.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) return c.json({ error: '参数无效' }, 400)
    const data = parsed.data

    // providerId 命中已保存服务商：完全采用库内连接配置与固定头，提交的 protocol/baseUrl/defaultHeaders 不参与请求。
    const byId = findProvider(data.providerId)
    const stored = byId ?? storedByConnection(data.protocol, data.baseUrl)
    let protocol = data.protocol
    let baseUrl = data.baseUrl
    let defaultHeaders: Record<string, string>
    let apiKey: string
    if (stored) {
      protocol = stored.protocol
      baseUrl = stored.baseUrl
      defaultHeaders = stored.defaultHeaders
      apiKey = realKey(data.apiKey, stored)
      if (!apiKey) return c.json({ ok: false, error: '请先填写 API 密钥。' }, 400)
    } else {
      const incoming = data.apiKey?.trim() ?? ''
      if (!incoming || incoming.startsWith(MASK)) {
        return c.json({ ok: false, error: '请先填写 API 密钥。' }, 400)
      }
      apiKey = incoming
      defaultHeaders = mergeDefaultHeaders(data.defaultHeaders ?? {}, undefined)
    }
    try {
      const models = await providerAdapter(protocol).listModels({
        baseUrl,
        apiKey,
        defaultHeaders,
      })
      return c.json({ models })
    } catch (error) {
      return c.json({ error: error instanceof Error ? error.message.slice(0, 200) : '拉取失败' }, 400)
    }
  })

async function pingModel(input: {
  protocol: 'openai-completions' | 'anthropic-messages'
  baseUrl: string
  apiKey: string
  model: string
  defaultHeaders: Record<string, string>
  capabilities: ModelCapabilities
  maxCompletionTokens?: number
}) {
  if (!input.apiKey) return { ok: false, error: '未配置密钥' }
  const probeMaxTokens = Math.min(Math.max(1, input.maxCompletionTokens ?? PROBE_MAX_TOKENS), PROBE_MAX_TOKENS)
  const started = Date.now()
  try {
    const outcome = await providerAdapter(input.protocol).completeChat({
      entry: {
        id: 'test', label: 'test', provider: 'test', protocol: input.protocol,
        baseUrl: input.baseUrl, apiKey: input.apiKey, model: input.model,
        enabled: true, maxCompletionTokens: probeMaxTokens,
        capabilities: input.capabilities,
        pricing: null, defaultHeaders: input.defaultHeaders,
      },
      messages: [{ role: 'user', content: '请回复：ok' }],
      maxCompletionTokens: probeMaxTokens,
      // 连通性测试没有会话语境：占位头展开为随机 UUID（网关只要求头存在）
      sessionKey: randomUUID(),
      signal: AbortSignal.timeout(20_000),
    })
    const latencyMs = Date.now() - started
    if (!outcome.ok) return { ok: false, latencyMs, model: input.model, error: `HTTP ${outcome.status}: ${outcome.bodySnippet}` }
    return { ok: true, latencyMs, model: input.model, reply: outcome.result.content.slice(0, 40) }
  } catch (error) {
    return { ok: false, latencyMs: Date.now() - started, model: input.model, error: error instanceof Error ? error.message.slice(0, 200) : '调用失败' }
  }
}
