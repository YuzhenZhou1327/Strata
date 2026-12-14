// 设置中心 REST（M1）：GET/PUT /api/settings/*、模型连通性测试与 /models 探测。
// 密钥不回传明文：GET 返回掩码（•••尾4位），PUT 收到掩码或空串表示保留原值。
import { randomUUID } from 'node:crypto'
import { Hono } from 'hono'
import { z } from 'zod'
import {
  aiSettingsSchema,
  collectorSettingsSchema,
  type AiSettings,
} from '../settings/schema'
import { getSettings, updateAiSettings, updateCollectorSettings } from '../settings/store'
import { catalogEntry } from '../ai/modelCatalog'
import { providerAdapter } from '../ai/providers'

const MASK = '•••'

function maskApiKey(key: string): string {
  return key ? MASK + key.slice(-4) : ''
}

function maskAi(ai: AiSettings) {
  return { ...ai, providers: ai.providers.map((p) => ({ ...p, apiKey: maskApiKey(p.apiKey) })) }
}

/** 掩码/空串 → 保留旧密钥；其余视为新密钥明文写入。 */
function resolveApiKey(incoming: string, previous: string | undefined): string {
  if (!incoming || incoming.startsWith(MASK)) return previous ?? ''
  return incoming
}

function mergeProviders(incoming: AiSettings['providers'], previous: AiSettings['providers']): AiSettings['providers'] {
  return incoming.map((provider) => {
    const old = previous.find((p) => p.id === provider.id)
    return { ...provider, apiKey: resolveApiKey(provider.apiKey, old?.apiKey) }
  })
}

const testBodySchema = z.object({
  providerId: z.string().optional(),
  modelId: z.string().optional(),
  // 未保存前的临时测试（添加 provider 对话框里直接测）
  protocol: z.enum(['openai-completions', 'anthropic-messages']).optional(),
  baseUrl: z.string().url().optional(),
  apiKey: z.string().optional(),
  /** 临时测试用哪个上游模型名；缺省 'test' */
  model: z.string().optional(),
  /** 预设带来的固定请求头（OpenCode Go 必须带 x-opencode-session） */
  defaultHeaders: z.record(z.string(), z.string()).optional(),
})

const modelsBodySchema = z.object({
  protocol: z.enum(['openai-completions', 'anthropic-messages']),
  baseUrl: z.string().url(),
  /** 可省略：已保存过的服务商只给 providerId，服务端用库里真实密钥 */
  apiKey: z.string().optional(),
  providerId: z.string().optional(),
  defaultHeaders: z.record(z.string(), z.string()).optional(),
})

/** 已存服务商：按 id 找；找不到再按 (协议, 根地址) 找（新建卡片沿用预设时也能复用密钥）。 */
function storedProvider(input: { providerId?: string; protocol?: string; baseUrl?: string }) {
  const providers = getSettings().ai.providers
  if (input.providerId) {
    const byId = providers.find((provider) => provider.id === input.providerId)
    if (byId) return byId
  }
  if (input.protocol && input.baseUrl) {
    const base = input.baseUrl.replace(/\/+$/, '')
    return providers.find((provider) => provider.protocol === input.protocol && provider.baseUrl.replace(/\/+$/, '') === base)
  }
  return undefined
}

/** 前端只拿得到掩码：掩码/空串一律落回库里真实密钥。 */
function realKey(incoming: string | undefined, stored: { apiKey: string } | undefined): string {
  const value = incoming?.trim() ?? ''
  if (value && !value.startsWith(MASK)) return value
  return stored?.apiKey ?? ''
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
    const merged: AiSettings = { ...parsed.data, providers: mergeProviders(parsed.data.providers, getSettings().ai.providers) }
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
    // 已保存条目优先：直接用库里的密钥与固定头（含 provider 未配置模型的新手场景）
    if (data.providerId || data.modelId) {
      const saved = data.modelId ? catalogEntry(data.modelId) : null
      const provider = storedProvider({ providerId: data.providerId ?? saved?.provider, protocol: data.protocol, baseUrl: data.baseUrl })
      if (saved && !provider) {
        return c.json(await pingModel(saved.protocol, saved.baseUrl, saved.apiKey, saved.model, saved.defaultHeaders))
      }
      if (!provider) return c.json({ ok: false, error: '服务商不存在，请保存后再试' }, 404)
      const modelName = data.model?.trim()
        || saved?.model
        || provider.models[0]?.model
        || 'test'
      const apiKey = realKey(data.apiKey, provider)
      if (!apiKey) return c.json({ ok: false, error: '该服务商还没有保存密钥，请先填写并保存。' }, 400)
      return c.json(await pingModel(provider.protocol, provider.baseUrl, apiKey, modelName, provider.defaultHeaders))
    }
    // 临时凭据：providerId 尚未分配的新卡片
    if (!data.protocol || !data.baseUrl) {
      return c.json({ error: '缺少 protocol/baseUrl' }, 400)
    }
    const stored = storedProvider({ protocol: data.protocol, baseUrl: data.baseUrl })
    const apiKey = realKey(data.apiKey, stored)
    if (!apiKey) return c.json({ ok: false, error: '请先填写 API 密钥。' }, 400)
    const defaultHeaders = data.defaultHeaders ?? stored?.defaultHeaders ?? {}
    return c.json(await pingModel(data.protocol, data.baseUrl, apiKey, data.model?.trim() || 'test', defaultHeaders))
  })
  .post('/ai/models', async (c) => {
    const parsed = modelsBodySchema.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) return c.json({ error: '参数无效' }, 400)
    const data = parsed.data
    const stored = storedProvider(data)
    const apiKey = realKey(data.apiKey, stored)
    if (!apiKey) return c.json({ error: '请先填写 API 密钥。' }, 400)
    try {
      const models = await providerAdapter(data.protocol).listModels({
        baseUrl: data.baseUrl,
        apiKey,
        defaultHeaders: data.defaultHeaders ?? stored?.defaultHeaders ?? {},
      })
      return c.json({ models })
    } catch (error) {
      return c.json({ error: error instanceof Error ? error.message.slice(0, 200) : '拉取失败' }, 400)
    }
  })

async function pingModel(
  protocol: 'openai-completions' | 'anthropic-messages',
  baseUrl: string,
  apiKey: string,
  model: string,
  defaultHeaders: Record<string, string>,
) {
  if (!apiKey) return { ok: false, error: '未配置密钥' }
  const started = Date.now()
  try {
    const outcome = await providerAdapter(protocol).completeChat({
      entry: {
        id: 'test', label: 'test', provider: 'test', protocol, baseUrl, apiKey, model,
        enabled: true, maxCompletionTokens: 8,
        capabilities: { streaming: false, usage: false, reasoning: false, jsonSchema: false, maxTokensField: 'max_completion_tokens' },
        pricing: null, defaultHeaders,
      },
      messages: [{ role: 'user', content: '请回复：ok' }],
      maxCompletionTokens: 8,
      // 连通性测试没有会话语境：占位头展开为随机 UUID（网关只要求头存在）
      sessionKey: randomUUID(),
      signal: AbortSignal.timeout(20_000),
    })
    const latencyMs = Date.now() - started
    if (!outcome.ok) return { ok: false, latencyMs, model, error: `HTTP ${outcome.status}: ${outcome.bodySnippet}` }
    return { ok: true, latencyMs, model, reply: outcome.result.content.slice(0, 40) }
  } catch (error) {
    return { ok: false, latencyMs: Date.now() - started, model, error: error instanceof Error ? error.message.slice(0, 200) : '调用失败' }
  }
}
