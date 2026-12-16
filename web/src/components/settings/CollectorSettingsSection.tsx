import { useCallback, useEffect, useState } from 'react'
import { CircleAlert, CircleCheck, LoaderCircle } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { getAppSettings, saveCollectorSettings, SettingsApiError } from '@/lib/settingsApi'
import type { CollectorSettings } from '@/types'

interface CollectorDraft {
  enabled: boolean
  /** 逗号分隔的城市码，提交时拆成数组 */
  cities: string
  pageSize: string
  maxPagesPerKeyword: string
  searchIntervalSec: string
  detailIntervalSec: string
  detailCapPerRun: string
}

interface NumberField {
  field: keyof Omit<CollectorDraft, 'enabled' | 'cities'>
  label: string
  min: number
  max: number
  hint: string
}

/**
 * 已验证可用的猎聘城市码（逐个实测过搜索结果确实落在该城市）。
 * 猎聘的城市码不对外公开，让用户手填数字既难查又容易填错；
 * 常用城市做成可点选，其余走「其他城市码」兜底。
 */
const CITY_OPTIONS: { code: string; label: string }[] = [
  { code: '010', label: '北京' },
  { code: '020', label: '上海' },
  { code: '050020', label: '广州' },
  { code: '050090', label: '深圳' },
  { code: '060020', label: '南京' },
  { code: '070020', label: '杭州' },
]

const NUMBER_FIELDS: NumberField[] = [
  { field: 'pageSize', label: '每页条数', min: 1, max: 100, hint: '1–100' },
  { field: 'maxPagesPerKeyword', label: '每个关键词最多翻页', min: 1, max: 10, hint: '1–10' },
  { field: 'searchIntervalSec', label: '搜索间隔（秒）', min: 1, max: 60, hint: '1–60，间隔太短容易被风控' },
  { field: 'detailIntervalSec', label: '详情间隔（秒）', min: 1, max: 60, hint: '1–60' },
  { field: 'detailCapPerRun', label: '单次运行详情上限', min: 1, max: 500, hint: '1–500' },
]

function toDraft(collector: CollectorSettings): CollectorDraft {
  return {
    enabled: collector.enabled,
    cities: collector.cities.join(', '),
    pageSize: String(collector.pageSize),
    maxPagesPerKeyword: String(collector.maxPagesPerKeyword),
    searchIntervalSec: String(collector.searchIntervalSec),
    detailIntervalSec: String(collector.detailIntervalSec),
    detailCapPerRun: String(collector.detailCapPerRun),
  }
}

function parseCities(input: string): string[] {
  return input.split(/[,，]/).map((item) => item.trim()).filter(Boolean)
}

function toPayload(draft: CollectorDraft): { payload: CollectorSettings; problems: string[] } {
  const problems: string[] = []
  const cities = parseCities(draft.cities)
  if (!cities.length) problems.push('城市至少选 1 个（点上方城市名，或填写猎聘城市码）。')
  const numbers: Record<NumberField['field'], number> = {
    pageSize: 0,
    maxPagesPerKeyword: 0,
    searchIntervalSec: 0,
    detailIntervalSec: 0,
    detailCapPerRun: 0,
  }
  for (const config of NUMBER_FIELDS) {
    const raw = draft[config.field].trim()
    const value = Number(raw)
    if (raw === '' || !Number.isInteger(value) || value < config.min || value > config.max) {
      problems.push(`${config.label}需为 ${config.hint} 的整数。`)
    }
    numbers[config.field] = value
  }
  return {
    payload: {
      enabled: draft.enabled,
      cities,
      pageSize: numbers.pageSize,
      maxPagesPerKeyword: numbers.maxPagesPerKeyword,
      searchIntervalSec: numbers.searchIntervalSec,
      detailIntervalSec: numbers.detailIntervalSec,
      detailCapPerRun: numbers.detailCapPerRun,
    },
    problems,
  }
}

export function CollectorSettingsSection({ onDirtyChange }: { onDirtyChange?: (dirty: boolean) => void }) {
  const [draft, setDraft] = useState<CollectorDraft | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState<{ tone: 'ok' | 'error'; text: string; detail: string[] } | null>(null)

  const load = useCallback(async () => {
    try {
      const settings = await getAppSettings()
      setDraft(toDraft(settings.collector))
      setDirty(false)
      setMessage(null)
    } catch (error) {
      setDraft(null)
      setLoadError(error instanceof Error ? error.message : '读取采集设置失败，请重试。')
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

  useEffect(() => {
    onDirtyChange?.(dirty)
  }, [dirty, onDirtyChange])

  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange])

  const update = (patch: Partial<CollectorDraft>) => {
    setDirty(true)
    setMessage(null)
    setDraft((current) => (current ? { ...current, ...patch } : current))
  }

  const save = async () => {
    if (!draft) return
    const { payload, problems } = toPayload(draft)
    if (problems.length) {
      setMessage({ tone: 'error', text: '无法保存采集设置：', detail: problems })
      return
    }
    setSaving(true)
    setMessage(null)
    try {
      const saved = await saveCollectorSettings(payload)
      setDraft(toDraft(saved.collector))
      setDirty(false)
      setMessage({ tone: 'ok', text: '采集设置已保存。', detail: [] })
    } catch (error) {
      if (error instanceof SettingsApiError) {
        setMessage({ tone: 'error', text: error.message, detail: error.detail })
      } else {
        setMessage({ tone: 'error', text: error instanceof Error ? error.message : '保存失败，请重试。', detail: [] })
      }
    } finally {
      setSaving(false)
    }
  }

  if (loading) {
    return (
      <section className="rounded-lg border p-4">
        <div className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
          <LoaderCircle className="size-4 animate-spin" />正在读取采集设置…
        </div>
      </section>
    )
  }

  if (!draft) {
    return (
      <section className="rounded-lg border p-4">
        <h4 className="text-sm font-medium">岗位采集</h4>
        <p role="alert" className="mt-2 text-sm text-destructive">{loadError ?? '读取采集设置失败。'}</p>
        <Button className="mt-3" variant="outline" onClick={retry}>重试</Button>
      </section>
    )
  }

  return (
    <section className="rounded-lg border p-4">
      <fieldset disabled={saving} className="m-0 min-w-0 border-0 p-0">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h4 className="text-sm font-medium">岗位采集</h4>
          <p className="mt-1 text-xs leading-relaxed text-muted-foreground">控制从猎聘采集岗位的频率与范围；改动保存后，下一次采集生效。</p>
        </div>
        <label className="flex w-fit cursor-pointer items-center gap-2 text-sm">
          <input
            type="checkbox"
            className="size-4 accent-primary"
            checked={draft.enabled}
            onChange={(event) => update({ enabled: event.target.checked })}
          />
          {draft.enabled ? '已启用' : '已停用'}
        </label>
      </div>

      <div className="mt-3 space-y-3">
        <div className="space-y-2">
          <Label>补充搜索城市（备用城市码）</Label>
          <div className="flex flex-wrap gap-1.5">
            {CITY_OPTIONS.map((option) => {
              const selected = parseCities(draft.cities).includes(option.code)
              return (
                <button
                  key={option.code}
                  type="button"
                  aria-pressed={selected}
                  className={`rounded-md border px-2.5 py-1 text-xs transition-colors ${selected ? 'border-primary bg-primary text-primary-foreground' : 'bg-card hover:border-primary'}`}
                  onClick={() => {
                    const current = parseCities(draft.cities)
                    update({
                      cities: (selected ? current.filter((code) => code !== option.code) : [...current, option.code]).join(', '),
                    })
                  }}
                >
                  {option.label}
                </button>
              )
            })}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="collector-cities" className="text-xs font-normal text-muted-foreground">其他城市码（逗号分隔，可选）</Label>
            <Input
              id="collector-cities"
              value={draft.cities}
              placeholder="如：010, 020, 050020"
              onChange={(event) => update({ cities: event.target.value })}
            />
            <p className="text-xs text-muted-foreground">
              采集时优先搜「推荐设置 → 目标城市」里能识别的城市；这里填写的城市码用于补搜偏好里未收录的城市，或在偏好没有可用城市（例如只选了「远程」）时作为备用。推荐设置未收录的城市（如西安），在这里补它的猎聘城市码后会一并尝试搜索。
            </p>
          </div>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          {NUMBER_FIELDS.map((config) => (
            <div key={config.field} className="space-y-1.5">
              <Label htmlFor={`collector-${config.field}`}>{config.label}</Label>
              <Input
                id={`collector-${config.field}`}
                type="number"
                min={config.min}
                max={config.max}
                value={draft[config.field]}
                onChange={(event) => update({ [config.field]: event.target.value })}
              />
              <p className="text-xs text-muted-foreground">取值 {config.hint}。</p>
            </div>
          ))}
        </div>
      </div>

      <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 text-xs">
          {message ? (
            <div role={message.tone === 'error' ? 'alert' : 'status'} className={message.tone === 'error' ? 'text-destructive' : 'flex items-center gap-1 text-emerald-600'}>
              {message.tone === 'error'
                ? <p>{message.text}</p>
                : <p className="flex items-center gap-1"><CircleCheck className="size-3.5" />{message.text}</p>}
              {message.detail.length > 0 && (
                <ul className={message.tone === 'error' ? 'mt-1 list-disc space-y-0.5 pl-4' : ''}>
                  {message.detail.map((item, index) => <li key={`${index}-${item}`}>{item}</li>)}
                </ul>
              )}
            </div>
          ) : (
            <p className="text-muted-foreground">{dirty ? '有未保存的采集设置修改。' : '修改后点击右侧按钮保存。'}</p>
          )}
        </div>
        <Button disabled={saving || !dirty} onClick={() => void save()}>{saving ? '保存中…' : '保存采集设置'}</Button>
      </div>
      {message?.tone === 'error' && message.detail.length > 0 && (
        <p className="mt-2 flex items-center gap-1 text-xs text-muted-foreground">
          <CircleAlert className="size-3.5" />逐条修正后即可保存。
        </p>
      )}
      </fieldset>
    </section>
  )
}
