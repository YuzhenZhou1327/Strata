import { useEffect, useState } from 'react'
import { Plus, X } from 'lucide-react'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { SourceGuide } from '@/components/SourceGuide'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Textarea } from '@/components/ui/textarea'
import { formatPreferenceNumberInput, parsePreferenceNumbers } from '@/lib/preferenceInputs'
import { useRepository } from '@/lib/repository'
import type { Preferences } from '@/types'

const CITIES = ['上海', '北京', '杭州', '深圳', '广州', '远程']

function parseList(value: string) {
  return value.split(/[,，]/).map((item) => item.trim()).filter(Boolean)
}

function ChipInput({ label, values, onChange, placeholder, presets, hint }: { label: string; values: string[]; onChange: (values: string[]) => void; placeholder: string; presets?: string[]; hint?: string }) {
  const [input, setInput] = useState('')
  const add = (value: string) => {
    const next = value.trim()
    if (!next || values.some((item) => item.toLowerCase() === next.toLowerCase()) || values.length >= 20) return
    onChange([...values, next])
    setInput('')
  }
  return (
    <div className="space-y-2">
      <Label>{label}</Label>
      <div className="flex flex-wrap gap-1.5 rounded-md border p-2">
        {values.map((value) => <span key={value} className="inline-flex items-center gap-1 rounded-md bg-accent px-2 py-1 text-xs text-accent-foreground">{value}<button type="button" aria-label={`删除 ${value}`} onClick={() => onChange(values.filter((item) => item !== value))}><X className="size-3" /></button></span>)}
        <Input className="h-7 min-w-28 flex-1 border-0 p-0 shadow-none focus-visible:ring-0" value={input} placeholder={placeholder} onChange={(event) => setInput(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); add(input) } }} />
      </div>
      <p className="text-xs text-muted-foreground">回车添加，点击 ✕ 删除；最多 20 个。{hint ? ` ${hint}` : ''}</p>
      {presets && <div className="flex flex-wrap gap-1">{presets.filter((item) => !values.includes(item)).map((item) => <Button key={item} type="button" size="sm" variant="outline" onClick={() => add(item)}><Plus />{item}</Button>)}</div>}
    </div>
  )
}

export function PreferencesDrawer({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const repo = useRepository()
  const [original, setOriginal] = useState<Preferences | null>(null)
  const [form, setForm] = useState<Preferences | null>(null)
  const [industries, setIndustries] = useState('')
  const [roles, setRoles] = useState('')
  const [confirmClose, setConfirmClose] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [loadAttempt, setLoadAttempt] = useState(0)
  const [salaryMinInput, setSalaryMinInput] = useState('')
  const [experienceMinInput, setExperienceMinInput] = useState('')

  useEffect(() => {
    if (!open) {
      setOriginal(null)
      setForm(null)
      setLoadError(null)
      setSalaryMinInput('')
      setExperienceMinInput('')
      return
    }
    if (original) return
    setSaved(false)
    setError(null)
    setLoadError(null)
    // 读取失败必须落到界面上：以前没有 catch，请求一旦失败就永远停在「加载中…」
    void repo.getPreferences().then((prefs) => {
      setOriginal(prefs)
      setForm(prefs)
      setIndustries(prefs.industries.join(', '))
      setRoles(prefs.roles.join(', '))
      setSalaryMinInput(formatPreferenceNumberInput(prefs.salaryMin))
      setExperienceMinInput(formatPreferenceNumberInput(prefs.experienceMin))
    }).catch((cause: unknown) => {
      setLoadError(cause instanceof Error ? cause.message : '读取偏好失败，请重试')
    })
  }, [open, repo, original, loadAttempt])

  const comparable = (prefs: Preferences | null) => prefs ? JSON.stringify({ ...prefs, updatedAt: '' }) : ''
  const parsedNumbers = parsePreferenceNumbers(salaryMinInput, experienceMinInput)
  const numberInputsDirty = Boolean(original && (
    salaryMinInput !== formatPreferenceNumberInput(original.salaryMin)
    || experienceMinInput !== formatPreferenceNumberInput(original.experienceMin)
  ))
  const dirty = Boolean(form && original && (comparable(form) !== comparable(original) || industries !== original.industries.join(', ') || roles !== original.roles.join(', ') || numberInputsDirty))
  const requestClose = () => { if (saving) return; if (dirty) setConfirmClose(true); else onOpenChange(false) }
  const update = (patch: Partial<Preferences>) => { setForm((current) => current ? { ...current, ...patch } : current); setSaved(false) }
  const save = async () => {
    if (!form) return
    if (parsedNumbers.errors.salaryMin || parsedNumbers.errors.experienceMin) {
      setError('请先修正标红的数字字段，修改尚未保存。')
      return
    }
    setSaving(true)
    setError(null)
    try {
      const savedPrefs = await repo.savePreferences({
        ...form,
        industries: parseList(industries),
        roles: parseList(roles),
        salaryMin: parsedNumbers.salaryMin,
        experienceMin: parsedNumbers.experienceMin,
        backgroundText: form.backgroundText?.trim() || null,
      })
      setOriginal(savedPrefs)
      setForm(savedPrefs)
      setIndustries(savedPrefs.industries.join(', '))
      setRoles(savedPrefs.roles.join(', '))
      setSalaryMinInput(formatPreferenceNumberInput(savedPrefs.salaryMin))
      setExperienceMinInput(formatPreferenceNumberInput(savedPrefs.experienceMin))
      setSaved(true)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '保存失败，请重试')
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
      <Sheet open={open} onOpenChange={(next) => { if (!next) requestClose(); else onOpenChange(true) }}>
        <SheetContent className="w-full max-w-[480px]">
          <SheetHeader><SheetTitle>推荐设置</SheetTitle><SheetDescription>持久化偏好会影响后续筛选、评分与采集。</SheetDescription></SheetHeader>
          {loadError ? (
            <div className="space-y-3 p-4">
              <p role="alert" className="text-sm text-destructive">读取偏好失败：{loadError}</p>
              <p className="text-xs text-muted-foreground">若刚装好应用，后端可能还在初始化；稍等几秒重试即可。</p>
              <Button variant="outline" onClick={() => setLoadAttempt((value) => value + 1)}>重试</Button>
            </div>
          ) : !form ? <p className="p-4 text-sm text-muted-foreground">加载中…</p> : (
            <fieldset disabled={saving} className="m-0 min-w-0 flex-1 space-y-5 overflow-y-auto border-0 p-4">
              <section className="space-y-2"><div className="flex items-center justify-between"><Label>个人背景</Label><span className="text-xs text-muted-foreground">{form.backgroundText?.trim().length ?? 0} / 建议 300–500 字</span></div><Textarea className="min-h-36" value={form.backgroundText ?? ''} onChange={(event) => update({ backgroundText: event.target.value })} placeholder="教育背景、核心经历与量化成果、求职方向与偏好。" /></section>
              <ChipInput label="目标城市" values={form.locations} onChange={(locations) => update({ locations })} placeholder="＋添加城市" presets={CITIES} hint="这些城市直接决定采集搜索范围：猎聘会自动换成猎聘城市码，BOSS 直聘按中文城市名自动匹配；「远程」只参与地点筛选，不作为搜索城市。猎聘未收录的城市请在 设置 → 数据管理 → 岗位采集 里补猎聘城市码；BOSS 未收录或受限的城市可在 BOSS 直聘的备用搜索城市里换用其他城市或 9 位城市码。" />
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-2">
                  <Label htmlFor="preference-salary-min">薪资底线（元/月）</Label>
                  <Input
                    id="preference-salary-min"
                    type="number"
                    min={0}
                    step={1}
                    value={salaryMinInput}
                    aria-invalid={Boolean(parsedNumbers.errors.salaryMin)}
                    aria-describedby="preference-salary-min-hint"
                    onChange={(event) => {
                      setSalaryMinInput(event.target.value)
                      setSaved(false)
                      setError(null)
                    }}
                  />
                  {parsedNumbers.errors.salaryMin ? (
                    <p id="preference-salary-min-hint" role="alert" className="text-xs text-destructive">{parsedNumbers.errors.salaryMin}</p>
                  ) : (
                    <p id="preference-salary-min-hint" className="text-xs text-muted-foreground">薪资上限低于该值的岗位会被过滤；留空表示不限。</p>
                  )}
                </div>
                <div className="space-y-2">
                  <Label htmlFor="preference-experience-min">我的工作经验年限（年）</Label>
                  <Input
                    id="preference-experience-min"
                    type="number"
                    min={0}
                    step={1}
                    value={experienceMinInput}
                    aria-invalid={Boolean(parsedNumbers.errors.experienceMin)}
                    aria-describedby="preference-experience-min-hint"
                    onChange={(event) => {
                      setExperienceMinInput(event.target.value)
                      setSaved(false)
                      setError(null)
                    }}
                  />
                  {parsedNumbers.errors.experienceMin ? (
                    <p id="preference-experience-min-hint" role="alert" className="text-xs text-destructive">{parsedNumbers.errors.experienceMin}</p>
                  ) : (
                    <p id="preference-experience-min-hint" className="text-xs text-muted-foreground">岗位的最低经验要求超过该值会被过滤（3 年经验可以投「3-5年」）；留空表示不限。</p>
                  )}
                </div>
              </div>
              <ChipInput label="包含关键词" values={form.keywordsInclude} onChange={(keywordsInclude) => update({ keywordsInclude })} placeholder="回车添加" hint="既作为采集搜索词，也要求岗位标题命中。" />
              <ChipInput label="排除关键词" values={form.keywordsExclude} onChange={(keywordsExclude) => update({ keywordsExclude })} placeholder="回车添加" hint="标题或 JD 命中即丢弃。" />
              <div className="grid grid-cols-2 gap-3"><div className="space-y-2"><Label>目标行业</Label><Input value={industries} onChange={(event) => { setIndustries(event.target.value); setSaved(false) }} placeholder="逗号分隔" /></div><div className="space-y-2"><Label>目标职能</Label><Input value={roles} onChange={(event) => { setRoles(event.target.value); setSaved(false) }} placeholder="逗号分隔" /><p className="text-xs text-muted-foreground">决定采集搜索词，并要求岗位标题命中。</p></div></div>
              <SourceGuide />
              <section className="rounded-lg border bg-muted/40 p-3"><h3 className="text-sm font-medium">推荐规则权重</h3><p className="mt-2 text-xs text-muted-foreground">LLM 主导匹配分 · 规则分降级 · 反馈调整</p><p className="mt-2 text-xs leading-relaxed text-muted-foreground">权重由『学习建议』根据你的反馈数据提案调整，确认后生效</p><Button className="mt-3" size="sm" variant="outline" disabled>学习建议 · 规划中</Button></section>
              {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
            </fieldset>
          )}
          <SheetFooter className="flex-col items-stretch gap-2"><p className="text-xs leading-relaxed text-muted-foreground">仅当偏好字段发生变化才会触发重评（近 60 天岗位，后台进行）</p><div className="flex justify-end gap-2"><Button variant="outline" disabled={saving} onClick={requestClose}>关闭</Button><Button onClick={() => void save()} disabled={!form || saving || !dirty}>{saving ? '保存中…' : saved ? '已保存' : '保存偏好'}</Button></div></SheetFooter>
        </SheetContent>
      </Sheet>
      <AlertDialog open={confirmClose} onOpenChange={setConfirmClose}><AlertDialogContent><AlertDialogHeader><AlertDialogTitle>放弃未保存的修改？</AlertDialogTitle><AlertDialogDescription>推荐设置尚未保存，关闭后修改将丢失。</AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><AlertDialogCancel>继续编辑</AlertDialogCancel><AlertDialogAction onClick={() => { setConfirmClose(false); onOpenChange(false) }}>放弃修改并关闭</AlertDialogAction></AlertDialogFooter></AlertDialogContent></AlertDialog>
    </>
  )
}
