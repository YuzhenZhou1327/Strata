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
})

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
    // 已保存条目优先；否则用临时 protocol/baseUrl/apiKey
    if (parsed.data.providerId || parsed.data.modelId) {
      let entry = parsed.data.modelId ? catalogEntry(parsed.data.modelId) : undefined
      if (!entry && parsed.data.providerId) {
        // 只给 providerId 时测该服务商的第一个模型（服务商本身不是目录条目）
        const provider = getSettings().ai.providers.find((p) => p.id === parsed.data.providerId && p.enabled)
        const firstModel = provider?.models[0]
        if (firstModel) entry = catalogEntry(firstModel.id)
      }
      if (!entry) return c.json({ ok: false, error: '模型不存在（或该服务商下还没有已保存的模型）' }, 404)
      return c.json(await pingModel(entry.protocol, entry.baseUrl, entry.apiKey, entry.model, entry.defaultHeaders))
    }
    if (!parsed.data.protocol || !parsed.data.baseUrl || !parsed.data.apiKey) {
      return c.json({ error: '缺少 protocol/baseUrl/apiKey' }, 400)
    }
    return c.json(await pingModel(parsed.data.protocol, parsed.data.baseUrl, parsed.data.apiKey, 'test', {}))
  })
  .post('/ai/models', async (c) => {
    const body = await c.req.json().catch(() => null)
    const parsed = z.object({
      protocol: z.enum(['openai-completions', 'anthropic-messages']),
      baseUrl: z.string().url(),
      apiKey: z.string().min(1),
      // 保存前的临时拉取也可能带会话粘性头（如 OpenCode Go 的 x-opencode-session 占位符）
      defaultHeaders: z.record(z.string(), z.string()).optional(),
    }).safeParse(body)
    if (!parsed.success) return c.json({ error: '参数无效' }, 400)
    try {
      const models = await providerAdapter(parsed.data.protocol).listModels(parsed.data)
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
