import { useCallback, useEffect, useMemo, useState } from 'react'
import { CircleAlert, CircleCheck, LoaderCircle, Plus, RefreshCw, Trash2, Zap } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import {
  fetchProviderModels,
  getAppSettings,
  getBudgetStatus,
  saveAISettings,
  SettingsApiError,
  testModelConnection,
} from '@/lib/settingsApi'
import { cn } from '@/lib/utils'
import { CUSTOM_PRESET_ID, findPreset, PROVIDER_PRESETS, type ProviderPreset } from '@/lib/providerPresets'
import type {
  AIModelCapabilities,
  AIModelPricing,
  AIModelTestResult,
  AISettingsInput,
  BudgetStatus,
  MaxTokensField,
  ProviderProtocol,
} from '@/types'

/** 下拉里的哨兵值：跟随默认 / 未指定（保存时都转成 null）。 */
const FOLLOW = '__follow_default__'
const UNSET = '__unset__'

const PROTOCOLS: { value: ProviderProtocol; label: string }[] = [
  { value: 'openai-completions', label: 'OpenAI 兼容（/chat/completions）' },
  { value: 'anthropic-messages', label: 'Anthropic（/messages）' },
]

const PROTOCOL_LABELS: Record<string, string> = Object.fromEntries(
  PROTOCOLS.map((item) => [item.value, item.label]),
)

const MAX_TOKENS_FIELDS: { value: MaxTokensField; label: string }[] = [
  { value: 'max_completion_tokens', label: 'max_completion_tokens（OpenAI 新式）' },
  { value: 'max_tokens', label: 'max_tokens（兼容服务常用）' },
]

const MAX_TOKENS_FIELD_LABELS: Record<string, string> = Object.fromEntries(
  MAX_TOKENS_FIELDS.map((item) => [item.value, item.label]),
)

const PROVIDER_ID_PATTERN = /^[a-z0-9][a-z0-9-_]{0,39}$/
const MODEL_ID_PATTERN = /^[a-z0-9][a-z0-9-_]{0,79}$/
const HTTP_URL_PATTERN = /^https?:\/\/\S+$/

const EMPTY_PRICING: DraftPricing = {
  input: '',
  output: '',
  cacheHit: '',
  cacheWrite5m: '',
  cacheWrite1h: '',
}

/** 表单草稿：数字一律存字符串，避免输入过程中被 Number 规范化。 */
interface DraftPricing {
  input: string
  output: string
  cacheHit: string
  cacheWrite5m: string
  cacheWrite1h: string
}

interface DraftModel {
  /** 仅用于 React key，不提交 */
  key: string
  id: string
  label: string
  model: string
  maxCompletionTokens: string
  capabilities: AIModelCapabilities
  pricing: DraftPricing
}

interface DraftProvider {
  key: string
  id: string
  label: string
  protocol: ProviderProtocol
  baseUrl: string
  /** 用户新输入的密钥；空串表示保留服务器已存密钥 */
  apiKey: string
  /** 服务器下发的掩码，用于回写与测试已保存条目 */
  savedApiKey: string
  enabled: boolean
  defaultHeaders: Record<string, string>
  /** 来源预设建议的默认最大输出 token（拉取模型导入时用），不提交 */
  suggestedMaxTokens?: number
  models: DraftModel[]
}

interface AIDraft {
  enabled: boolean
  defaultModelId: string | null
  scoringModelId: string | null
  reportModelId: string | null
  dailyBudgetCny: string
  budgetEnforce: boolean
  providers: DraftProvider[]
}

interface TestState {
  loading: boolean
  result?: AIModelTestResult
  error?: string
}

interface ModelCandidate {
  /** 上游模型名（请求时填的 model） */
  id: string
  /** 上游给的人类可读名（可能没有） */
  label?: string
  contextWindow?: number
  maxOutputTokens?: number
  selected: boolean
}

interface PickerState {
  loading: boolean
  error?: string
  candidates?: ModelCandidate[]
}

let draftKeySeed = 0

function nextKey(prefix: string): string {
  draftKeySeed += 1
  return `${prefix}-${draftKeySeed}`
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : '请求失败，请重试'
}

/** 128000 → 128K，便于在模型列表里快速扫读。 */
function formatTokens(value: number): string {
  if (value >= 1000) {
    const k = value / 1000
    return `${Number.isInteger(k) ? k : k.toFixed(1)}K`
  }
  return String(value)
}

function nextProviderId(providers: DraftProvider[]): string {
  const taken = new Set(providers.map((provider) => provider.id))
  let index = 1
  while (taken.has(`provider-${index}`)) index += 1
  return `provider-${index}`
}

function nextModelId(taken: Set<string>): string {
  let index = 1
  while (taken.has(`model-${index}`)) index += 1
  return `model-${index}`
}

/** 模型名 → 全局唯一 slug：小写化，非 [a-z0-9-] 换成 '-'。 */
function uniqueModelId(name: string, taken: Set<string>): string {
  const base = name.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 72) || 'model'
  if (!taken.has(base)) return base
  let suffix = 2
  while (taken.has(`${base}-${suffix}`)) suffix += 1
  return `${base}-${suffix}`
}

/** 单次最大输出 token 的保守上限（schema 允许 1–64000）。 */
const MAX_OUTPUT_LIMIT = 64000

/**
 * 由上游 /models 的一条记录生成模型卡片草稿：
 * 显示名、上游名、最大输出与 max_tokens 字段都按上游信息与协议自动填好，用户不用手改。
 */
function modelFromInfo(
  info: { id: string; label?: string; contextWindow?: number; maxOutputTokens?: number },
  id: string,
  protocol: ProviderProtocol,
  fallbackMaxTokens: number,
): DraftModel {
  const suggested = info.maxOutputTokens
    ?? (info.contextWindow ? Math.min(Math.floor(info.contextWindow / 4), 8192) : fallbackMaxTokens)
  const maxCompletionTokens = Math.max(1, Math.min(suggested, MAX_OUTPUT_LIMIT))
  return {
    key: nextKey('model'),
    id,
    label: info.label?.trim() || info.id,
    model: info.id,
    maxCompletionTokens: String(maxCompletionTokens),
    capabilities: {
      streaming: true,
      usage: true,
      reasoning: false,
      jsonSchema: false,
      maxTokensField: protocol === 'anthropic-messages' ? 'max_tokens' : 'max_completion_tokens',
    },
    pricing: { ...EMPTY_PRICING },
  }
}

/** 已填服务商与哪个预设匹配（协议 + 根地址一致）：卡片上据此展示「获取密钥」入口。 */
function presetForProvider(provider: { protocol: string; baseUrl: string }): ProviderPreset | null {
  const base = provider.baseUrl.trim().replace(/\/+$/, '')
  return PROVIDER_PRESETS.find((preset) => preset.protocol === provider.protocol && preset.baseUrl === base) ?? null
}

function toDraft(ai: AISettingsInput): AIDraft {
  return {
    enabled: ai.enabled,
    defaultModelId: ai.defaultModelId,
    scoringModelId: ai.scoringModelId,
    reportModelId: ai.reportModelId,
    dailyBudgetCny: String(ai.dailyBudgetCny),
    budgetEnforce: ai.budgetEnforce,
    providers: ai.providers.map((provider) => ({
      key: nextKey('provider'),
      id: provider.id,
      label: provider.label,
      protocol: provider.protocol,
      baseUrl: provider.baseUrl,
      apiKey: '',
      savedApiKey: provider.apiKey,
      enabled: provider.enabled,
      defaultHeaders: provider.defaultHeaders ?? {},
      models: provider.models.map((model) => ({
        key: nextKey('model'),
        id: model.id,
        label: model.label,
        model: model.model,
        maxCompletionTokens: String(model.maxCompletionTokens),
        capabilities: { ...model.capabilities },
        pricing: model.pricing
          ? {
              input: String(model.pricing.input),
              output: String(model.pricing.output),
              cacheHit: String(model.pricing.cacheHit),
              cacheWrite5m: String(model.pricing.cacheWrite5m),
              cacheWrite1h: String(model.pricing.cacheWrite1h),
            }
          : { ...EMPTY_PRICING },
      })),
    })),
  }
}

function toPayload(draft: AIDraft): { payload: AISettingsInput; problems: string[] } {
  const problems: string[] = []
  const budget = Number(draft.dailyBudgetCny)
  if (draft.dailyBudgetCny.trim() === '' || !Number.isFinite(budget) || budget < 0 || budget > 10000) {
    problems.push('每日预算需为 0–10000 之间的数字（元）。')
  }
  const seenModelIds = new Set<string>()
  const providers = draft.providers.map((provider, providerIndex) => {
    const providerName = provider.label.trim() || `服务商 ${providerIndex + 1}`
    if (!PROVIDER_ID_PATTERN.test(provider.id)) {
      problems.push(`${providerName}：标识需匹配小写字母/数字/-/_，且以字母或数字开头（最长 40 位）。`)
    }
    if (!provider.label.trim()) problems.push(`服务商 ${providerIndex + 1}：名称不能为空。`)
    if (!HTTP_URL_PATTERN.test(provider.baseUrl.trim())) {
      problems.push(`${providerName}：API 根地址需以 http:// 或 https:// 开头。`)
    }
    const models = provider.models.map((model, modelIndex) => {
      const modelName = model.label.trim() || model.model.trim() || `模型 ${modelIndex + 1}`
      if (!MODEL_ID_PATTERN.test(model.id)) {
        problems.push(`${providerName} / ${modelName}：模型标识需匹配小写字母/数字/-/_，且以字母或数字开头（最长 80 位）。`)
      } else if (seenModelIds.has(model.id)) {
        problems.push(`${providerName} / ${modelName}：模型标识 ${model.id} 与其他模型重复。`)
      } else {
        seenModelIds.add(model.id)
      }
      if (!model.label.trim()) problems.push(`${providerName} / ${modelName}：显示名称不能为空。`)
      if (!model.model.trim()) problems.push(`${providerName} / ${modelName}：上游模型名不能为空。`)
      const maxTokens = Number(model.maxCompletionTokens)
      if (
        model.maxCompletionTokens.trim() === ''
        || !Number.isInteger(maxTokens)
        || maxTokens < 1
        || maxTokens > 64000
      ) {
        problems.push(`${providerName} / ${modelName}：最大输出 token 需为 1–64000 的整数。`)
      }
      const priceFields = [model.pricing.input, model.pricing.output, model.pricing.cacheHit, model.pricing.cacheWrite5m, model.pricing.cacheWrite1h]
      const filled = priceFields.filter((value) => value.trim() !== '')
      let pricing: AIModelPricing | null = null
      if (filled.length > 0 && filled.length < priceFields.length) {
        problems.push(`${providerName} / ${modelName}：价格五项需全部填写，或全部留空（留空 = 按保守估算计费）。`)
      } else if (filled.length === priceFields.length) {
        const numbers = priceFields.map((value) => Number(value))
        if (numbers.some((value) => !Number.isFinite(value) || value < 0)) {
          problems.push(`${providerName} / ${modelName}：价格需为不小于 0 的数字（元 / 百万 token）。`)
        } else {
          pricing = {
            input: numbers[0],
            output: numbers[1],
            cacheHit: numbers[2],
            cacheWrite5m: numbers[3],
            cacheWrite1h: numbers[4],
          }
        }
      }
      return {
        id: model.id,
        label: model.label.trim(),
        model: model.model.trim(),
        maxCompletionTokens: maxTokens,
        capabilities: { ...model.capabilities },
        pricing,
      }
    })
    return {
      id: provider.id,
      label: provider.label.trim(),
      protocol: provider.protocol,
      baseUrl: provider.baseUrl.trim(),
      apiKey: provider.apiKey.trim() || provider.savedApiKey,
      enabled: provider.enabled,
      defaultHeaders: provider.defaultHeaders,
      models,
    }
  })
  const knownIds = new Set(providers.flatMap((provider) => provider.models.map((model) => model.id)))
  const keep = (id: string | null) => (id && knownIds.has(id) ? id : null)
  return {
    payload: {
      enabled: draft.enabled,
      defaultModelId: keep(draft.defaultModelId),
      scoringModelId: keep(draft.scoringModelId),
      reportModelId: keep(draft.reportModelId),
      dailyBudgetCny: budget,
      budgetEnforce: draft.budgetEnforce,
      providers,
    },
    problems,
  }
}

function ToggleField({
  checked,
  onChange,
  label,
}: {
  checked: boolean
  onChange: (checked: boolean) => void
  label: string
}) {
  return (
    <label className="flex w-fit cursor-pointer items-center gap-2 text-sm">
      <input
        type="checkbox"
        className="size-4 accent-primary"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
      />
      {label}
    </label>
  )
}

function CheckField({
  checked,
  onChange,
  label,
}: {
  checked: boolean
  onChange: (checked: boolean) => void
  label: string
}) {
  return (
    <label className="flex cursor-pointer items-center gap-2 text-xs">
      <input
        type="checkbox"
        className="size-3.5 accent-primary"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
      />
      {label}
    </label>
  )
}

function ModelSelect({
  label,
  models,
  value,
  follow = false,
  onChange,
}: {
  label: string
  models: { id: string; label: string }[]
  value: string | null
  follow?: boolean
  onChange: (value: string | null) => void
}) {
  const emptyValue = follow ? FOLLOW : UNSET
  return (
    <div className="space-y-1.5">
      <Label>{label}</Label>
      <Select
        value={value ?? emptyValue}
        onValueChange={(raw) => {
          if (!raw) return
          onChange(raw === FOLLOW || raw === UNSET ? null : raw)
        }}
      >
        <SelectTrigger className="w-full">
          <SelectValue>
            {(current: string) => current === FOLLOW
              ? '跟随默认'
              : current === UNSET
                ? '未指定'
                : models.find((model) => model.id === current)?.label ?? current}
          </SelectValue>
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={emptyValue}>{follow ? '跟随默认' : '未指定'}</SelectItem>
          {models.map((model) => (
            <SelectItem key={model.id} value={model.id}>{model.label}</SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  )
}

const PRICE_FIELDS: { field: keyof DraftPricing; label: string }[] = [
  { field: 'input', label: '输入' },
  { field: 'output', label: '输出' },
  { field: 'cacheHit', label: '缓存命中' },
  { field: 'cacheWrite5m', label: '缓存写入（5 分钟）' },
  { field: 'cacheWrite1h', label: '缓存写入（1 小时）' },
]

function ModelCard({
  model,
  onChange,
  onRemove,
}: {
  model: DraftModel
  onChange: (patch: Partial<DraftModel>) => void
  onRemove: () => void
}) {
  const patchCapabilities = (patch: Partial<AIModelCapabilities>) => {
    onChange({ capabilities: { ...model.capabilities, ...patch } })
  }
  const setPrice = (field: keyof DraftPricing, value: string) => {
    const pricing = { ...model.pricing }
    pricing[field] = value
    onChange({ pricing })
  }
  const priceConfigured = PRICE_FIELDS.some(({ field }) => model.pricing[field].trim() !== '')

  return (
    <div className="rounded-md border p-3">
      <div className="flex items-start justify-between gap-2">
        <p className="min-w-0 truncate text-sm font-medium">
          {model.label.trim() || model.model.trim() || '未命名模型'}
        </p>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={`删除模型 ${model.label || model.id}`}
          onClick={onRemove}
        >
          <Trash2 />
        </Button>
      </div>
      <div className="mt-2 grid gap-3 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor={`${model.key}-label`}>显示名称</Label>
          <Input
            id={`${model.key}-label`}
            value={model.label}
            placeholder="如：Kimi 主力"
            onChange={(event) => onChange({ label: event.target.value })}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={`${model.key}-model`}>上游模型名</Label>
          <Input
            id={`${model.key}-model`}
            value={model.model}
            placeholder="如：deepseek-chat"
            onChange={(event) => onChange({ model: event.target.value })}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={`${model.key}-tokens`}>最大输出 token</Label>
          <Input
            id={`${model.key}-tokens`}
            type="number"
            min={1}
            max={64000}
            value={model.maxCompletionTokens}
            onChange={(event) => onChange({ maxCompletionTokens: event.target.value })}
          />
        </div>
        <div className="space-y-1.5">
          <Label>max_tokens 字段</Label>
          <Select
            value={model.capabilities.maxTokensField}
            onValueChange={(value) => {
              if (value) patchCapabilities({ maxTokensField: value as MaxTokensField })
            }}
          >
            <SelectTrigger className="w-full">
              <SelectValue>
                {(value: string) => MAX_TOKENS_FIELD_LABELS[value] ?? value}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              {MAX_TOKENS_FIELDS.map((field) => (
                <SelectItem key={field.value} value={field.value}>{field.label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>
      <div className="mt-3">
        <p className="text-xs font-medium text-muted-foreground">能力</p>
        <div className="mt-1.5 grid grid-cols-2 gap-1.5">
          <CheckField checked={model.capabilities.streaming} onChange={(checked) => patchCapabilities({ streaming: checked })} label="流式输出" />
          <CheckField checked={model.capabilities.usage} onChange={(checked) => patchCapabilities({ usage: checked })} label="返回用量" />
          <CheckField checked={model.capabilities.reasoning} onChange={(checked) => patchCapabilities({ reasoning: checked })} label="推理模型" />
          <CheckField checked={model.capabilities.jsonSchema} onChange={(checked) => patchCapabilities({ jsonSchema: checked })} label="JSON Schema" />
        </div>
      </div>
      <div className="mt-3">
        <p className="text-xs font-medium text-muted-foreground">价格（元 / 百万 token）</p>
        <div className="mt-1.5 grid grid-cols-2 gap-2 sm:grid-cols-3">
          {PRICE_FIELDS.map(({ field, label }) => (
            <div key={field} className="space-y-1">
              <Label
                htmlFor={`${model.key}-price-${field}`}
                className="text-xs font-normal text-muted-foreground"
              >
                {label}
              </Label>
              <Input
                id={`${model.key}-price-${field}`}
                type="number"
                min={0}
                step="0.01"
                placeholder="0"
                value={model.pricing[field]}
                onChange={(event) => setPrice(field, event.target.value)}
              />
            </div>
          ))}
        </div>
        {!priceConfigured && (
          <p className="mt-1.5 text-xs text-muted-foreground">未配置价格：按保守估算计费（不会因此拒绝调用）。</p>
        )}
      </div>
    </div>
  )
}

export function AiSettingsGroup() {
  const [draft, setDraft] = useState<AIDraft | null>(null)
  const [budget, setBudget] = useState<BudgetStatus | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState<{ tone: 'ok' | 'error'; text: string; detail: string[] } | null>(null)
  const [tests, setTests] = useState<Record<string, TestState>>({})
  const [pickers, setPickers] = useState<Record<string, PickerState>>({})
  const [showPresetPicker, setShowPresetPicker] = useState(false)
  const [focusProviderKey, setFocusProviderKey] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      const settings = await getAppSettings()
      setDraft(toDraft(settings.ai))
      setDirty(false)
      setMessage(null)
      setTests({})
      setPickers({})
      setBudget(await getBudgetStatus().catch(() => null))
    } catch (error) {
      setDraft(null)
      setLoadError(errorText(error))
    } finally {
      setLoading(false)
    }
  }, [])

  const retry = () => {
    setLoading(true)
    setLoadError(null)
    void load()
  }

  useEffect(() => {
    void load()
  }, [load])

  const updateDraft = (updater: (current: AIDraft) => AIDraft) => {
    setDirty(true)
    setMessage(null)
    setDraft((current) => (current ? updater(current) : current))
  }

  const patchProvider = (key: string, patch: Partial<DraftProvider>) => {
    updateDraft((current) => ({
      ...current,
      providers: current.providers.map((provider) => (provider.key === key ? { ...provider, ...patch } : provider)),
    }))
  }

  const patchModel = (providerKey: string, modelKey: string, patch: Partial<DraftModel>) => {
    updateDraft((current) => ({
      ...current,
      providers: current.providers.map((provider) => provider.key === providerKey
        ? { ...provider, models: provider.models.map((model) => (model.key === modelKey ? { ...model, ...patch } : model)) }
        : provider),
    }))
  }

  const addProvider = (presetId: string) => {
    const preset = findPreset(presetId)
    const key = nextKey('provider')
    updateDraft((current) => {
      // 同一预设重复添加时服务商 id 顺延（deepseek、deepseek-2…），避免保存冲突
      const taken = new Set(current.providers.map((provider) => provider.id))
      let id = preset?.id ?? nextProviderId(current.providers)
      let suffix = 2
      while (taken.has(id)) {
        id = `${preset?.id ?? 'provider'}-${suffix}`
        suffix += 1
      }
      return {
        ...current,
        providers: [
          ...current.providers,
          {
            key,
            id,
            label: preset?.label ?? '自定义服务商',
            protocol: preset?.protocol ?? 'openai-completions',
            baseUrl: preset?.baseUrl ?? '',
            apiKey: '',
            savedApiKey: '',
            enabled: true,
            defaultHeaders: preset?.defaultHeaders ? { ...preset.defaultHeaders } : {},
            suggestedMaxTokens: preset?.suggestedMaxCompletionTokens,
            models: [],
          },
        ],
      }
    })
    setShowPresetPicker(false)
    // 新增后把焦点给新卡片的密钥输入框：下一步就是粘贴密钥
    setFocusProviderKey(key)
  }

  useEffect(() => {
    if (!focusProviderKey) return
    const timer = window.setTimeout(() => {
      document.getElementById(`${focusProviderKey}-api-key`)?.focus()
      setFocusProviderKey(null)
    }, 30)
    return () => window.clearTimeout(timer)
  }, [focusProviderKey])

  const removeProvider = (provider: DraftProvider) => {
    const label = provider.label.trim() || provider.id || '未命名服务商'
    if (!window.confirm(`删除服务商「${label}」及其 ${provider.models.length} 个模型？点击「保存」后生效。`)) return
    updateDraft((current) => ({
      ...current,
      providers: current.providers.filter((item) => item.key !== provider.key),
    }))
  }

  const addModel = (providerKey: string) => {
    updateDraft((current) => {
      const taken = new Set(current.providers.flatMap((provider) => provider.models.map((model) => model.id)))
      return {
        ...current,
        providers: current.providers.map((provider) => provider.key === providerKey
          ? { ...provider, models: [...provider.models, modelFromInfo({ id: '', label: '' }, nextModelId(taken), provider.protocol, provider.suggestedMaxTokens ?? 2000)] }
          : provider),
      }
    })
  }

  const removeModel = (providerKey: string, modelKey: string) => {
    updateDraft((current) => ({
      ...current,
      providers: current.providers.map((provider) => provider.key === providerKey
        ? { ...provider, models: provider.models.filter((model) => model.key !== modelKey) }
        : provider),
    }))
  }

  const testProvider = async (provider: DraftProvider) => {
    const apiKey = provider.apiKey.trim()
    const baseUrl = provider.baseUrl.trim()
    setTests((current) => ({ ...current, [provider.key]: { loading: true } }))
    try {
      let result: AIModelTestResult
      if (!apiKey && provider.savedApiKey) {
        // 已保存密钥：服务端用库内真实密钥测，不需要用户重新粘贴
        result = await testModelConnection({ providerId: provider.id, model: provider.models[0]?.model })
      } else {
        if (!apiKey) throw new Error('请先填写 API 密钥。')
        if (!HTTP_URL_PATTERN.test(baseUrl)) throw new Error('请先填写有效的 API 根地址（http(s)://…）。')
        result = await testModelConnection({
          protocol: provider.protocol,
          baseUrl,
          apiKey,
          model: provider.models[0]?.model,
          defaultHeaders: provider.defaultHeaders,
        })
      }
      setTests((current) => ({ ...current, [provider.key]: { loading: false, result } }))
    } catch (error) {
      setTests((current) => ({ ...current, [provider.key]: { loading: false, error: errorText(error) } }))
    }
  }

  const loadModels = async (provider: DraftProvider) => {
    const apiKey = provider.apiKey.trim()
    const baseUrl = provider.baseUrl.trim()
    const fail = (error: string) => {
      setPickers((current) => ({ ...current, [provider.key]: { loading: false, error } }))
    }
    // 已保存过密钥就可以直接拉列表（服务端用库内密钥），不必重新输入
    const useSaved = !apiKey && Boolean(provider.savedApiKey)
    if (!apiKey && !useSaved) {
      fail('请先填写 API 密钥（拉取模型列表需要能访问上游）。')
      return
    }
    if (!HTTP_URL_PATTERN.test(baseUrl)) {
      fail('请先填写有效的 API 根地址（http(s)://…）。')
      return
    }
    setPickers((current) => ({ ...current, [provider.key]: { loading: true } }))
    try {
      const result = await fetchProviderModels({
        protocol: provider.protocol,
        baseUrl,
        ...(apiKey ? { apiKey } : {}),
        ...(useSaved ? { providerId: provider.id } : {}),
        defaultHeaders: provider.defaultHeaders,
      })
      const existing = new Set(provider.models.map((model) => model.model))
      const candidates = result.models
        .filter((model) => !existing.has(model.id))
        // 聚合网关（如 OpenCode Go）会把 embedding / rerank 一起列出来，它们不能对话，
        // 默认不勾选，避免用户一「全选」拿到一堆用不了的模型。
        .map((model) => ({ ...model, selected: !/embed|rerank/i.test(model.id) }))
      if (!candidates.length) {
        fail('上游没有返回可新增的模型（可能已全部导入）。')
        return
      }
      setPickers((current) => ({ ...current, [provider.key]: { loading: false, candidates } }))
    } catch (error) {
      fail(errorText(error))
    }
  }

  const toggleCandidate = (providerKey: string, id: string) => {
    setPickers((current) => {
      const picker = current[providerKey]
      if (!picker?.candidates) return current
      return {
        ...current,
        [providerKey]: {
          ...picker,
          candidates: picker.candidates.map((candidate) => candidate.id === id
            ? { ...candidate, selected: !candidate.selected }
            : candidate),
        },
      }
    })
  }

  const toggleAllCandidates = (providerKey: string, selected: boolean) => {
    setPickers((current) => {
      const picker = current[providerKey]
      if (!picker?.candidates) return current
      return {
        ...current,
        [providerKey]: {
          ...picker,
          candidates: picker.candidates.map((candidate) => ({ ...candidate, selected })),
        },
      }
    })
  }

  const addSelectedModels = (providerKey: string) => {
    const selected = pickers[providerKey]?.candidates?.filter((candidate) => candidate.selected) ?? []
    if (!selected.length) return
    updateDraft((current) => {
      const taken = new Set(current.providers.flatMap((provider) => provider.models.map((model) => model.id)))
      let importedFirst: string | null = null
      const providers = current.providers.map((provider) => {
        if (provider.key !== providerKey) return provider
        // 导入时清掉「还没填上游名」的占位卡片，避免一张空模型卡与导入结果并存
        const kept = provider.models.filter((model) => model.model.trim() !== '')
        const added = selected.map((candidate) => {
          const id = uniqueModelId(candidate.id, taken)
          taken.add(id)
          return modelFromInfo(candidate, id, provider.protocol, provider.suggestedMaxTokens ?? 2000)
        })
        importedFirst = added[0]?.id ?? importedFirst
        return { ...provider, models: [...kept, ...added] }
      })
      const allModels = providers.flatMap((provider) => provider.models)
      const defaultModelId = current.defaultModelId && allModels.some((model) => model.id === current.defaultModelId)
        ? current.defaultModelId
        : importedFirst ?? allModels[0]?.id ?? null
      return { ...current, providers, defaultModelId }
    })
    setPickers((current) => {
      const next = { ...current }
      delete next[providerKey]
      return next
    })
  }

  const save = async () => {
    if (!draft) return
    const { payload, problems } = toPayload(draft)
    if (problems.length) {
      setMessage({ tone: 'error', text: '无法保存，请先修正以下问题：', detail: problems.slice(0, 10) })
      return
    }
    setSaving(true)
    setMessage(null)
    try {
      const saved = await saveAISettings(payload)
      setDraft(toDraft(saved.ai))
      setDirty(false)
      setTests({})
      setPickers({})
      setMessage({ tone: 'ok', text: '已保存 AI 设置。', detail: [] })
      // 新手引导卡据此重查完成状态
      window.dispatchEvent(new CustomEvent('strata:settings-saved'))
      setBudget(await getBudgetStatus().catch(() => null))
    } catch (error) {
      if (error instanceof SettingsApiError) {
        setMessage({ tone: 'error', text: error.message, detail: error.detail })
      } else {
        setMessage({ tone: 'error', text: errorText(error), detail: [] })
      }
    } finally {
      setSaving(false)
    }
  }

  const reload = () => {
    if (dirty && !window.confirm('放弃未保存的修改并重新载入？')) return
    retry()
  }

  const modelOptions = useMemo(() => (draft?.providers ?? []).flatMap((provider) => provider.models.map((model) => ({
    id: model.id,
    label: `${provider.label.trim() || provider.id} / ${model.label.trim() || model.model.trim() || model.id}`,
  }))), [draft])

  /** 真正可用的模型：服务商启用 + 有密钥（新填或已保存）+ 至少一个模型。新手引导用同一口径。 */
  const availableModelCount = useMemo(() => (draft?.providers ?? [])
    .filter((provider) => provider.enabled && (provider.apiKey.trim() !== '' || provider.savedApiKey !== ''))
    .reduce((total, provider) => total + provider.models.filter((model) => model.model.trim()).length, 0), [draft])

  if (loading) {
    return (
      <div className="flex items-center gap-2 py-6 text-sm text-muted-foreground" role="status">
        <LoaderCircle className="size-4 animate-spin" />正在读取 AI 设置…
      </div>
    )
  }

  if (!draft) {
    return (
      <div className="space-y-3 py-4">
        <p role="alert" className="text-sm text-destructive">{loadError ?? '读取 AI 设置失败。'}</p>
        <Button variant="outline" onClick={retry}>重试</Button>
      </div>
    )
  }

  return (
    <div className="space-y-5">
      <div>
        <h3 className="font-semibold">AI 设置</h3>
        <p className="mt-1 text-sm text-muted-foreground">服务商、模型与预算都在这里配置，保存后立即生效。</p>
      </div>

      <section className="rounded-lg border p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h4 className="text-sm font-medium">AI 功能</h4>
            <p className="mt-1 text-xs leading-relaxed text-muted-foreground">关闭后隐藏对话入口；岗位评分与简历报告也不会再调用模型。</p>
          </div>
          <ToggleField
            checked={draft.enabled}
            onChange={(checked) => updateDraft((current) => ({ ...current, enabled: checked }))}
            label={draft.enabled ? '已启用' : '已停用'}
          />
        </div>
        {!draft.enabled && availableModelCount > 0 && (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900">
            <p>已经配好 {availableModelCount} 个可用模型，但 AI 功能还关着——对话与评分都不会生效。</p>
            <Button size="xs" variant="outline" onClick={() => updateDraft((current) => ({ ...current, enabled: true }))}>立即启用</Button>
          </div>
        )}
        {draft.providers.length > 0 && availableModelCount === 0 && (
          <p className="mt-3 text-xs text-muted-foreground">
            还没有「已保存密钥且导入了模型」的可用模型；下面配好后这里会提示。
          </p>
        )}
      </section>

      <section className="rounded-lg border p-4">
        <h4 className="text-sm font-medium">预算</h4>
        <p className="mt-1 text-xs leading-relaxed text-muted-foreground">按每次调用的 token 估算人民币费用，每天按 Asia/Shanghai 零点重新计数。</p>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="ai-daily-budget">每日预算上限（元）</Label>
            <Input
              id="ai-daily-budget"
              type="number"
              min={0}
              max={10000}
              step="0.1"
              value={draft.dailyBudgetCny}
              onChange={(event) => updateDraft((current) => ({ ...current, dailyBudgetCny: event.target.value }))}
            />
            <p className="text-xs text-muted-foreground">0 表示预算归零；勾选右侧拦截后不再发起新的模型调用。</p>
          </div>
          <div className="space-y-2">
            <Label>超出预算时</Label>
            <ToggleField
              checked={draft.budgetEnforce}
              onChange={(checked) => updateDraft((current) => ({ ...current, budgetEnforce: checked }))}
              label="暂停新的模型调用"
            />
            <p className="text-xs text-muted-foreground">不勾选时只在用量里提示，不阻断调用。</p>
          </div>
        </div>
        {budget ? (
          <dl className="mt-4 grid grid-cols-2 gap-px overflow-hidden rounded-md border bg-border text-xs sm:grid-cols-4">
            <div className="bg-card p-2.5"><dt className="text-muted-foreground">已花</dt><dd className="mt-0.5 font-medium">¥{budget.spentCny}</dd></div>
            <div className="bg-card p-2.5"><dt className="text-muted-foreground">预留</dt><dd className="mt-0.5 font-medium">¥{budget.reservedCny}</dd></div>
            <div className="bg-card p-2.5"><dt className="text-muted-foreground">今日上限</dt><dd className="mt-0.5 font-medium">¥{budget.limitCny}</dd></div>
            <div className="bg-card p-2.5"><dt className="text-muted-foreground">使用比例</dt><dd className="mt-0.5 font-medium">{budget.percent}%</dd></div>
          </dl>
        ) : (
          <p className="mt-3 text-xs text-muted-foreground">预算用量读取失败，不影响此处的设置编辑。</p>
        )}
        {budget?.exhausted && (
          <p role="alert" className="mt-2 flex items-center gap-1.5 text-xs text-destructive">
            <CircleAlert className="size-3.5" />今日预算已用尽，新的模型调用已被暂停。
          </p>
        )}
      </section>

      <section className="rounded-lg border p-4">
        <h4 className="text-sm font-medium">全局模型</h4>
        <p className="mt-1 text-xs leading-relaxed text-muted-foreground">默认模型用于 AI 对话；评分与简历报告可单独指定，跟随默认即用默认模型。</p>
        <div className="mt-3 grid gap-3 sm:grid-cols-3">
          <ModelSelect
            label="默认模型"
            models={modelOptions}
            value={draft.defaultModelId}
            onChange={(value) => updateDraft((current) => ({ ...current, defaultModelId: value }))}
          />
          <ModelSelect
            label="评分模型"
            models={modelOptions}
            value={draft.scoringModelId}
            follow
            onChange={(value) => updateDraft((current) => ({ ...current, scoringModelId: value }))}
          />
          <ModelSelect
            label="简历报告模型"
            models={modelOptions}
            value={draft.reportModelId}
            follow
            onChange={(value) => updateDraft((current) => ({ ...current, reportModelId: value }))}
          />
        </div>
        {modelOptions.length === 0 && (
          <p className="mt-2 text-xs text-muted-foreground">还没有模型，请先在下方服务商里添加或拉取模型。</p>
        )}
      </section>

      <section className="space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h4 className="text-sm font-medium">服务商与模型</h4>
            <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
              选一家服务商 → 粘贴密钥 → 拉取模型列表勾选导入。根地址、协议与必要请求头都按预设自动填好。
            </p>
          </div>
          <Button variant="outline" size="sm" onClick={() => setShowPresetPicker((open) => !open)}>
            <Plus />{showPresetPicker ? '收起' : '添加服务商'}
          </Button>
        </div>

        {(showPresetPicker || draft.providers.length === 0) && (
          <div className="rounded-lg border bg-muted/20 p-3">
            <p className="text-xs font-medium">选择服务商</p>
            <p className="mt-1 text-xs text-muted-foreground">点一下即刻创建，接着粘贴密钥即可。</p>
            <div className="mt-2 grid gap-1.5 sm:grid-cols-2 lg:grid-cols-3">
              {PROVIDER_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => addProvider(preset.id)}
                  className="flex min-w-0 flex-col items-start gap-0.5 rounded-md border bg-card px-3 py-2 text-left text-xs transition-colors hover:border-primary hover:bg-accent"
                >
                  <span className="truncate font-medium">{preset.label}</span>
                  <span className="truncate text-[11px] text-muted-foreground">
                    {preset.protocol === 'anthropic-messages' ? 'Anthropic 协议' : 'OpenAI 兼容'} · {new URL(preset.baseUrl).host}
                  </span>
                </button>
              ))}
              <button
                type="button"
                onClick={() => addProvider(CUSTOM_PRESET_ID)}
                className="flex min-w-0 flex-col items-start gap-0.5 rounded-md border border-dashed bg-card px-3 py-2 text-left text-xs transition-colors hover:border-primary hover:bg-accent"
              >
                <span className="truncate font-medium">自定义 / 自建网关</span>
                <span className="truncate text-[11px] text-muted-foreground">自己填协议与根地址</span>
              </button>
            </div>
            {draft.providers.length === 0 && (
              <p className="mt-2 text-xs text-muted-foreground">也可以先跳过：不配置 AI 不影响项目库、灵感库与岗位采集的使用。</p>
            )}
          </div>
        )}
        {draft.providers.map((provider) => {
          const test = tests[provider.key]
          const picker = pickers[provider.key]
          const selectedCount = picker?.candidates?.filter((candidate) => candidate.selected).length ?? 0
          return (
            <div key={provider.key} className="rounded-lg border p-4">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium">{provider.label.trim() || '未命名服务商'}</p>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    {provider.models.length} 个模型 · {provider.enabled ? '已启用' : '已停用'}
                    {provider.models.length === 0 && (provider.apiKey.trim() || provider.savedApiKey) && (
                      <span className="text-amber-700"> · 密钥已就绪，还需导入模型才能对话</span>
                    )}
                    {presetForProvider(provider) && (
                      <>
                        {' · '}
                        <a
                          href={presetForProvider(provider)!.keyUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="underline underline-offset-2 hover:text-foreground"
                        >
                          获取密钥
                        </a>
                      </>
                    )}
                  </p>
                </div>
                <div className="flex items-center gap-3">
                  <ToggleField
                    checked={provider.enabled}
                    onChange={(checked) => patchProvider(provider.key, { enabled: checked })}
                    label="启用"
                  />
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={`删除服务商 ${provider.label || provider.id}`}
                    onClick={() => removeProvider(provider)}
                  >
                    <Trash2 />
                  </Button>
                </div>
              </div>

              <details className="mt-3 rounded-md border bg-muted/20 px-3 py-2" open={!presetForProvider(provider)}>
                <summary className="cursor-pointer text-xs text-muted-foreground">高级：名称 · 标识 · 协议 · 根地址</summary>
                <div className="mt-3 grid gap-3 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <Label htmlFor={`${provider.key}-label`}>名称</Label>
                    <Input
                      id={`${provider.key}-label`}
                      value={provider.label}
                      placeholder="如：DeepSeek"
                      onChange={(event) => patchProvider(provider.key, { label: event.target.value })}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor={`${provider.key}-id`}>标识（id）</Label>
                    <Input
                      id={`${provider.key}-id`}
                      value={provider.id}
                      placeholder="如：deepseek"
                      onChange={(event) => patchProvider(provider.key, { id: event.target.value.trim().toLowerCase() })}
                    />
                    <p className="text-xs text-muted-foreground">小写字母、数字、- 或 _，全局唯一。</p>
                  </div>
                  <div className="space-y-1.5">
                    <Label>协议</Label>
                    <Select
                      value={provider.protocol}
                      onValueChange={(value) => {
                        if (value) patchProvider(provider.key, { protocol: value as ProviderProtocol })
                      }}
                    >
                      <SelectTrigger className="w-full">
                        <SelectValue>{(value: string) => PROTOCOL_LABELS[value] ?? value}</SelectValue>
                      </SelectTrigger>
                      <SelectContent>
                        {PROTOCOLS.map((protocol) => (
                          <SelectItem key={protocol.value} value={protocol.value}>{protocol.label}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor={`${provider.key}-base-url`}>API 根地址</Label>
                    <Input
                      id={`${provider.key}-base-url`}
                      value={provider.baseUrl}
                      placeholder="https://api.example.com/v1"
                      onChange={(event) => patchProvider(provider.key, { baseUrl: event.target.value })}
                    />
                    <p className="text-xs text-muted-foreground">
                      {provider.protocol === 'anthropic-messages'
                        ? 'Anthropic 填 https://api.anthropic.com 或 …/v1。'
                        : 'OpenAI 系填到 /v1 根地址，后端自动追加 /chat/completions。'}
                    </p>
                  </div>
                </div>
              </details>

              <div className="mt-3 space-y-1.5">
                <Label htmlFor={`${provider.key}-api-key`}>API 密钥</Label>
                <Input
                  id={`${provider.key}-api-key`}
                  type="password"
                  autoComplete="off"
                  value={provider.apiKey}
                  placeholder={provider.savedApiKey ? `已保存（${provider.savedApiKey}），留空即沿用` : '粘贴 API 密钥'}
                  onChange={(event) => patchProvider(provider.key, { apiKey: event.target.value })}
                />
                <p className="text-xs text-muted-foreground">
                  {provider.savedApiKey
                    ? '已保存密钥；直接点「测试连通性 / 拉取模型列表」即可用库内密钥，填写新值会覆盖。'
                    : '密钥只存在你自己的电脑里（本机 PostgreSQL），不会上传到任何第三方。'}
                </p>
                {presetForProvider(provider)?.keyUrl && !provider.savedApiKey && (
                  <a
                    href={presetForProvider(provider)!.keyUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-block text-xs text-primary underline underline-offset-2"
                  >
                    去 {provider.label} 控制台获取密钥 ↗
                  </a>
                )}
              </div>

              <div className="mt-3 flex flex-wrap items-center gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={Boolean(test?.loading)}
                  onClick={() => void testProvider(provider)}
                >
                  {test?.loading ? <LoaderCircle className="animate-spin" /> : <Zap />}测试连通性
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={Boolean(picker?.loading)}
                  onClick={() => void loadModels(provider)}
                >
                  {picker?.loading ? <LoaderCircle className="animate-spin" /> : <RefreshCw />}拉取模型列表
                </Button>
                {test?.result && (
                  <span className={cn('inline-flex items-center gap-1 text-xs', test.result.ok ? 'text-emerald-600' : 'text-destructive')}>
                    {test.result.ok ? <CircleCheck className="size-3.5" /> : <CircleAlert className="size-3.5" />}
                    {test.result.ok
                      ? `连通成功${test.result.latencyMs !== undefined ? ` · ${test.result.latencyMs} ms` : ''}${test.result.model ? ` · ${test.result.model}` : ''}`
                      : test.result.error ?? '测试失败'}
                  </span>
                )}
                {test?.error && (
                  <span className="inline-flex items-center gap-1 text-xs text-destructive">
                    <CircleAlert className="size-3.5" />{test.error}
                  </span>
                )}
                {picker?.error && (
                  <span className="inline-flex items-center gap-1 text-xs text-destructive">
                    <CircleAlert className="size-3.5" />{picker.error}
                  </span>
                )}
              </div>

              {picker?.candidates && (
                <div className="mt-3 rounded-md border bg-muted/30 p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-xs font-medium">选择要添加的模型（已选 {selectedCount} / {picker.candidates.length}）</p>
                    <div className="flex items-center gap-2">
                      <Button variant="ghost" size="xs" onClick={() => toggleAllCandidates(provider.key, true)}>全选</Button>
                      <Button variant="ghost" size="xs" onClick={() => toggleAllCandidates(provider.key, false)}>全不选</Button>
                      <Button variant="outline" size="xs" disabled={selectedCount === 0} onClick={() => addSelectedModels(provider.key)}>
                        添加选中
                      </Button>
                    </div>
                  </div>
                  <div className="mt-2 grid max-h-56 gap-1 overflow-y-auto sm:grid-cols-2">
                    {picker.candidates.map((candidate) => (
                      <label key={candidate.id} className="flex min-w-0 cursor-pointer items-center gap-2 text-xs">
                        <input
                          type="checkbox"
                          className="size-3.5 shrink-0 accent-primary"
                          checked={candidate.selected}
                          onChange={() => toggleCandidate(provider.key, candidate.id)}
                        />
                        <span className="min-w-0">
                          <span className="block truncate" title={candidate.id}>
                            {candidate.label && candidate.label !== candidate.id ? candidate.label : candidate.id}
                          </span>
                          <span className="block truncate text-[11px] text-muted-foreground" title={candidate.id}>
                            {candidate.label && candidate.label !== candidate.id ? `${candidate.id} · ` : ''}
                            {candidate.contextWindow ? `上下文 ${formatTokens(candidate.contextWindow)}` : '上下文未知'}
                            {candidate.maxOutputTokens ? ` · 最大输出 ${formatTokens(candidate.maxOutputTokens)}` : ''}
                          </span>
                        </span>
                      </label>
                    ))}
                  </div>
                </div>
              )}

              <div className="mt-4 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs font-medium text-muted-foreground">模型</p>
                  <Button variant="outline" size="sm" onClick={() => addModel(provider.key)}><Plus />自定义模型</Button>
                </div>
                {provider.models.length === 0 && (
                  <p className="rounded-md border border-dashed p-3 text-xs text-muted-foreground">
                    还没有模型。点上方「拉取模型列表」勾选导入最快；个别网关不提供列表时再用「自定义模型」。
                  </p>
                )}
                {provider.models.map((model) => (
                  <ModelCard
                    key={model.key}
                    model={model}
                    onChange={(patch) => patchModel(provider.key, model.key, patch)}
                    onRemove={() => removeModel(provider.key, model.key)}
                  />
                ))}
              </div>
            </div>
          )
        })}
      </section>

      <div className="sticky bottom-0 z-10 -mx-1 flex flex-wrap items-center justify-between gap-3 border-t bg-popover px-1 pt-3 pb-1">
        <div className="min-w-0 text-xs">
          {message ? (
            <div role={message.tone === 'error' ? 'alert' : 'status'} className={message.tone === 'error' ? 'text-destructive' : 'text-emerald-600'}>
              <p>{message.text}</p>
              {message.detail.length > 0 && (
                <ul className="mt-1 list-disc space-y-0.5 pl-4">
                  {message.detail.map((item, index) => <li key={`${index}-${item}`}>{item}</li>)}
                </ul>
              )}
            </div>
          ) : (
            <p className="text-muted-foreground">{dirty ? '有未保存的修改，点击保存后生效。' : '所有修改需点击保存后生效。'}</p>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Button variant="outline" disabled={saving} onClick={reload}>重新载入</Button>
          <Button disabled={saving || !dirty} onClick={() => void save()}>{saving ? '保存中…' : '保存'}</Button>
        </div>
      </div>
    </div>
  )
}
