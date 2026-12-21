import { useCallback, useEffect, useRef, useState } from 'react'
import { CircleAlert, CircleCheck, ExternalLink, LoaderCircle } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { CollectionApiError, setupBossLogin } from '@/lib/collectionApi'
import {
  BOSS_BROWSER_OPTIONS,
  COLLECTOR_NUMBER_LIMITS,
  bossBrowserLabel,
  collectorDraftToPayload,
  collectorToDraft,
  isBossBrowser,
  parseCityList,
  type CollectorDraft,
  type CollectorNumberField,
} from '@/lib/collectorSettingsRules'
import { getAppSettings, saveCollectorSettings, SettingsApiError } from '@/lib/settingsApi'

interface NumberField {
  field: CollectorNumberField
  label: string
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

/** BOSS 常用城市（中文名可直接被采集器匹配；其余城市可在输入框填中文名或 9 位城市码）。 */
const BOSS_CITY_OPTIONS = ['上海', '北京', '深圳', '杭州', '广州']

const LIEPIN_NUMBER_FIELDS: NumberField[] = [
  { field: 'pageSize', label: '每页条数' },
  { field: 'maxPagesPerKeyword', label: '每个关键词最多翻页' },
  { field: 'searchIntervalSec', label: '搜索间隔（秒）' },
  { field: 'detailIntervalSec', label: '详情间隔（秒）' },
  { field: 'detailCapPerRun', label: '单次运行详情上限' },
]

interface BossLoginFeedback {
  tone: 'ok' | 'error'
  text: string
  detail: string[]
}

export function CollectorSettingsSection({ onDirtyChange }: { onDirtyChange?: (dirty: boolean) => void }) {
  const [draft, setDraft] = useState<CollectorDraft | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState<{ tone: 'ok' | 'error'; text: string; detail: string[] } | null>(null)
  const [bossLoggingIn, setBossLoggingIn] = useState(false)
  const [bossLogin, setBossLogin] = useState<BossLoginFeedback | null>(null)
  // 登录窗口请求可能阻塞数分钟：用 ref 防连点（state 更新是异步的，快速双击可能重复提交）。
  const bossLoginPending = useRef(false)

  const load = useCallback(async () => {
    try {
      const settings = await getAppSettings()
      setDraft(collectorToDraft(settings.collector))
      setDirty(false)
      setMessage(null)
      setBossLogin(null)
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
    if ('bossBrowser' in patch || 'bossEnabled' in patch) setBossLogin(null)
    setDraft((current) => (current ? { ...current, ...patch } : current))
  }

  const save = async () => {
    if (!draft) return
    const { payload, problems } = collectorDraftToPayload(draft)
    if (problems.length) {
      setMessage({ tone: 'error', text: '无法保存采集设置：', detail: problems })
      return
    }
    setSaving(true)
    setMessage(null)
    try {
      const saved = await saveCollectorSettings(payload)
      setDraft(collectorToDraft(saved.collector))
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

  /**
   * 打开 BOSS 专用登录窗口：请求会一直挂起直到用户完成登录/超时（最长约 4 分半钟 / 270 秒）。
   * 这里只禁用按钮并展示等待态，不阻塞设置页其他操作；用 draft 的浏览器选择，无需先保存。
   */
  const openBossLogin = async () => {
    if (!draft || bossLoginPending.current) return
    bossLoginPending.current = true
    setBossLoggingIn(true)
    setBossLogin(null)
    try {
      const result = await setupBossLogin(draft.bossBrowser)
      if (result.ok) {
        const detail: string[] = []
        // 演示模式只返回 {ok, message}，不会真的打开浏览器/保存登录态：此时不追加真实登录说明。
        const hasRealLoginInfo = Boolean(result.browser || result.profileDir || result.copiedLoginState)
        if (result.browser) detail.push(`本次使用的浏览器：${bossBrowserLabel(result.browser)}`)
        if (result.copiedLoginState) detail.push('已从日常浏览器复制 BOSS 相关域名（zhipin.com / zhipin.cn / weizhipin.com / bosszhipin.com 及子域）的 Cookie 与解密所需 Local State 到专用 profile；未复制其他站点 Cookie、密码、历史或书签。')
        if (hasRealLoginInfo) detail.push('登录状态保存在专用 profile 中，后续采集会自动复用。')
        setBossLogin({
          tone: 'ok',
          text: result.message?.trim() || 'BOSS 登录完成，可以回到岗位流重新获取岗位。',
          detail,
        })
      } else {
        setBossLogin({
          tone: 'error',
          text: result.error?.trim() || result.message?.trim() || '打开 BOSS 登录窗口失败，请重试。',
          detail: [],
        })
      }
    } catch (error) {
      const detail: string[] = []
      if (error instanceof CollectionApiError && error.status === 409) {
        detail.push('等本轮采集结束后，再点一次「打开 BOSS 登录窗口」。')
      } else if (error instanceof CollectionApiError && error.status === 502) {
        detail.push('请确认采集服务已启动；桌面版可稍等几秒或重启应用后再试。')
      }
      setBossLogin({
        tone: 'error',
        text: error instanceof Error ? error.message : '打开 BOSS 登录窗口失败，请重试。',
        detail,
      })
    } finally {
      bossLoginPending.current = false
      setBossLoggingIn(false)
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

  const bossCities = parseCityList(draft.bossCities)
  const toggleBossCity = (city: string) => {
    const selected = bossCities.includes(city)
    update({ bossCities: (selected ? bossCities.filter((item) => item !== city) : [...bossCities, city]).join(', ') })
  }

  return (
    <section className="rounded-lg border p-4">
      <fieldset disabled={saving} className="m-0 min-w-0 border-0 p-0">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h4 className="text-sm font-medium">岗位采集</h4>
          <p className="mt-1 text-xs leading-relaxed text-muted-foreground">控制从猎聘与 BOSS 直聘采集岗位的频率与范围；改动保存后，下一次采集生效。</p>
        </div>
      </div>

      <div className="mt-3 space-y-3">
        <div className="space-y-3 rounded-md border bg-muted/20 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h5 className="text-sm font-medium">猎聘</h5>
              <p className="mt-0.5 text-xs text-muted-foreground">按猎聘城市码搜索；城市码不对外公开，常用城市可直接点选。</p>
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
          <div className="space-y-2">
            <Label>补充搜索城市（备用城市码）</Label>
            <div className="flex flex-wrap gap-1.5">
              {CITY_OPTIONS.map((option) => {
                const selected = parseCityList(draft.cities).includes(option.code)
                return (
                  <button
                    key={option.code}
                    type="button"
                    aria-pressed={selected}
                    className={`rounded-md border px-2.5 py-1 text-xs transition-colors ${selected ? 'border-primary bg-primary text-primary-foreground' : 'bg-card hover:border-primary'}`}
                    onClick={() => {
                      const current = parseCityList(draft.cities)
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
            {LIEPIN_NUMBER_FIELDS.map((config) => {
              const limits = COLLECTOR_NUMBER_LIMITS[config.field]
              return (
                <div key={config.field} className="space-y-1.5">
                  <Label htmlFor={`collector-${config.field}`}>{config.label}</Label>
                  <Input
                    id={`collector-${config.field}`}
                    type="number"
                    min={limits.min}
                    max={limits.max}
                    value={draft[config.field]}
                    onChange={(event) => update({ [config.field]: event.target.value })}
                  />
                  <p className="text-xs text-muted-foreground">取值 {limits.hint}。</p>
                </div>
              )
            })}
          </div>
        </div>

        <div className="space-y-3 rounded-md border bg-muted/20 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h5 className="text-sm font-medium">BOSS 直聘</h5>
              <p className="mt-0.5 text-xs text-muted-foreground">通过本机 Edge / Chrome 的专用窗口访问；首次需在专用窗口登录，之后持久复用。</p>
            </div>
            <label className="flex w-fit cursor-pointer items-center gap-2 text-sm">
              <input
                type="checkbox"
                className="size-4 accent-primary"
                checked={draft.bossEnabled}
                onChange={(event) => update({ bossEnabled: event.target.checked })}
              />
              {draft.bossEnabled ? '已启用' : '已停用'}
            </label>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="collector-boss-browser">本地浏览器</Label>
              <Select
                value={draft.bossBrowser}
                disabled={!draft.bossEnabled}
                onValueChange={(value) => {
                  if (isBossBrowser(value)) update({ bossBrowser: value })
                }}
              >
                <SelectTrigger id="collector-boss-browser" className="w-full">
                  <SelectValue>{(value: string) => bossBrowserLabel(value)}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {BOSS_BROWSER_OPTIONS.map((option) => (
                    <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">需要本机安装 Microsoft Edge 或 Google Chrome；选「自动」会按 Edge → Chrome 顺序探测。</p>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="collector-boss-max-pages">每个关键词最多翻页</Label>
              <Input
                id="collector-boss-max-pages"
                type="number"
                min={COLLECTOR_NUMBER_LIMITS.bossMaxPagesPerKeyword.min}
                max={COLLECTOR_NUMBER_LIMITS.bossMaxPagesPerKeyword.max}
                value={draft.bossMaxPagesPerKeyword}
                disabled={!draft.bossEnabled}
                onChange={(event) => update({ bossMaxPagesPerKeyword: event.target.value })}
              />
              <p className="text-xs text-muted-foreground">取值 {COLLECTOR_NUMBER_LIMITS.bossMaxPagesPerKeyword.hint}。</p>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="collector-boss-detail-cap">单轮详情配额</Label>
              <Input
                id="collector-boss-detail-cap"
                type="number"
                min={COLLECTOR_NUMBER_LIMITS.bossDetailCapPerRun.min}
                max={COLLECTOR_NUMBER_LIMITS.bossDetailCapPerRun.max}
                value={draft.bossDetailCapPerRun}
                disabled={!draft.bossEnabled}
                onChange={(event) => update({ bossDetailCapPerRun: event.target.value })}
              />
              <p className="text-xs text-muted-foreground">取值 {COLLECTOR_NUMBER_LIMITS.bossDetailCapPerRun.hint}。BOSS 页面节奏较慢，单轮详情数会直接影响耗时。</p>
            </div>
          </div>

          <div className="space-y-2">
            <Label>备用搜索城市（中文名或 9 位城市码）</Label>
            <div className="flex flex-wrap gap-1.5">
              {BOSS_CITY_OPTIONS.map((city) => {
                const selected = bossCities.includes(city)
                return (
                  <button
                    key={city}
                    type="button"
                    disabled={!draft.bossEnabled}
                    aria-pressed={selected}
                    className={`rounded-md border px-2.5 py-1 text-xs transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${selected ? 'border-primary bg-primary text-primary-foreground' : 'bg-card hover:border-primary'}`}
                    onClick={() => toggleBossCity(city)}
                  >
                    {city}
                  </button>
                )
              })}
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="collector-boss-cities" className="text-xs font-normal text-muted-foreground">其他城市（逗号分隔，可选）</Label>
              <Input
                id="collector-boss-cities"
                value={draft.bossCities}
                placeholder="如：上海, 成都, 101020100"
                disabled={!draft.bossEnabled}
                onChange={(event) => update({ bossCities: event.target.value })}
              />
              <p className="text-xs text-muted-foreground">
                采集时优先用「推荐设置 → 目标城市」里 BOSS 能识别的城市（按中文名自动匹配）；只有偏好里没有可用城市（例如只选了「远程」）时才用这里的城市兜底。部分城市可能未收录或受 BOSS 远程限制影响，搜不到时可换城市或填 9 位城市码再试。
              </p>
            </div>
          </div>

          <div className="rounded-md border bg-background p-3">
            <Button type="button" variant="outline" size="sm" onClick={() => void openBossLogin()} disabled={bossLoggingIn}>
              {bossLoggingIn ? <LoaderCircle className="animate-spin" /> : <ExternalLink />}
              {bossLoggingIn ? '正在打开 BOSS 登录窗口…' : '打开 BOSS 登录窗口'}
            </Button>
            {bossLoggingIn && (
              <p role="status" className="mt-2 flex items-start gap-1.5 text-xs leading-relaxed text-amber-700">
                <LoaderCircle className="mt-0.5 size-3.5 shrink-0 animate-spin" />
                <span>正在打开 BOSS 专用窗口，请在该窗口登录（最长约 4 分半钟 / 270 秒）… 登录完成后这里会显示结果，期间可继续操作其他设置。</span>
              </p>
            )}
            {bossLogin && !bossLoggingIn && (
              <div role={bossLogin.tone === 'error' ? 'alert' : 'status'} className={`mt-2 text-xs leading-relaxed ${bossLogin.tone === 'error' ? 'text-destructive' : 'text-emerald-600'}`}>
                <p className="flex items-start gap-1">
                  {bossLogin.tone === 'error' ? <CircleAlert className="mt-0.5 size-3.5 shrink-0" /> : <CircleCheck className="mt-0.5 size-3.5 shrink-0" />}
                  <span>{bossLogin.text}</span>
                </p>
                {bossLogin.detail.length > 0 && (
                  <ul className="mt-1 list-disc space-y-0.5 pl-5 text-muted-foreground">
                    {bossLogin.detail.map((item, index) => <li key={`${index}-${item}`}>{item}</li>)}
                  </ul>
                )}
              </div>
            )}
            <p className="mt-2 text-xs leading-relaxed text-muted-foreground">
              使用独立专用浏览器 profile 与窗口（不会启动、操作或关闭你的日常浏览器）；登录一次后持久复用；不采集、上传或保存账号密码。仅当日常浏览器未运行且专用 profile 尚无 BOSS 登录态时，首次会尝试读取日常浏览器的 Cookies 库与 Local State，只保留 BOSS 相关域名（zhipin.com / zhipin.cn / weizhipin.com / bosszhipin.com 及子域）的 Cookie 写入专用 profile；不会复制其他站点 Cookie、密码、历史或书签。
            </p>
          </div>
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
