import { useCallback, useEffect, useRef, useState } from 'react'
import { Check, Database, Download, Info, RotateCcw, Settings, Sparkles } from 'lucide-react'
import { LogoMark } from '@/components/LogoMark'
import { AiSettingsGroup } from '@/components/settings/AiSettingsGroup'
import { CollectorSettingsSection } from '@/components/settings/CollectorSettingsSection'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { API_BASE } from '@/lib/apiRepository'
import { MODE_LABELS, MODULE_LABELS, useWorkbench, type ModuleId, type WorkbenchMode } from '@/lib/workbench'
import { cn } from '@/lib/utils'

const groups = [
  { id: 'workbench', label: '工作台', icon: Settings },
  { id: 'data', label: '数据管理', icon: Database },
  { id: 'ai', label: 'AI 设置', icon: Sparkles },
  { id: 'about', label: '关于', icon: Info },
] as const

export type SettingsGroup = (typeof groups)[number]['id']

function exportDate() {
  const now = new Date()
  return `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`
}

export function SettingsDialog({
  open,
  onOpenChange,
  initialGroup = 'workbench',
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  initialGroup?: SettingsGroup
}) {
  const { settings, updateSettings, applyPreset, resetSettings } = useWorkbench()
  const [group, setGroup] = useState<SettingsGroup>('workbench')
  const [exporting, setExporting] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const dirtyGroups = useRef({ ai: false, data: false })
  const setAiDirty = useCallback((dirty: boolean) => { dirtyGroups.current.ai = dirty }, [])
  const setDataDirty = useCallback((dirty: boolean) => { dirtyGroups.current.data = dirty }, [])
  const hasUnsavedDraft = () => dirtyGroups.current.ai || dirtyGroups.current.data

  useEffect(() => {
    if (!open) {
      dirtyGroups.current = { ai: false, data: false }
      return
    }
    dirtyGroups.current = { ai: false, data: false }
    setGroup(initialGroup)
    setMessage(null)
  }, [open, initialGroup])

  const requestGroupChange = (next: SettingsGroup) => {
    if (next === group) return
    if (hasUnsavedDraft() && !window.confirm('当前设置有未保存的修改，切换分组后这些修改将丢失。确定放弃并切换吗？')) return
    dirtyGroups.current = { ai: false, data: false }
    setGroup(next)
  }

  const requestOpenChange = (nextOpen: boolean) => {
    if (!nextOpen && hasUnsavedDraft() && !window.confirm('当前设置有未保存的修改，关闭后这些修改将丢失。确定放弃并关闭吗？')) return
    dirtyGroups.current = { ai: false, data: false }
    onOpenChange(nextOpen)
  }

  const exportData = async () => {
    setExporting(true)
    setMessage(null)
    try {
      const response = await fetch(`${API_BASE}/export`)
      if (!response.ok) throw new Error('导出失败，请重试')
      const blob = await response.blob()
      const url = URL.createObjectURL(blob)
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = `strata-export-${exportDate()}.json`
      anchor.click()
      URL.revokeObjectURL(url)
      setMessage('导出已开始。附件文件本体不包含在 JSON 中。')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '导出失败，请重试')
    } finally {
      setExporting(false)
    }
  }

  const visibleHomes = (Object.keys(settings.modules) as ModuleId[]).filter((id) => settings.modules[id])

  return (
    <Dialog open={open} onOpenChange={requestOpenChange}>
      <DialogContent className="flex h-[min(720px,90dvh)] max-w-3xl flex-col gap-0 overflow-hidden p-0 sm:max-w-3xl max-sm:h-dvh max-sm:max-w-none max-sm:rounded-none">
        <DialogHeader className="shrink-0 border-b px-6 py-5 pr-12">
          <DialogTitle className="text-lg">设置</DialogTitle>
          <DialogDescription>管理工作台显示、AI 服务商与岗位采集参数。</DialogDescription>
        </DialogHeader>
        <div className="grid min-h-0 flex-1 grid-cols-[150px_minmax(0,1fr)] max-sm:grid-cols-[104px_minmax(0,1fr)]">
          <nav className="space-y-1 border-r bg-muted/40 p-3" aria-label="设置分组">
            {groups.map((item) => (
              <button
                key={item.id}
                type="button"
                className={cn('flex w-full items-center gap-2 rounded-md px-3 py-2.5 text-left text-sm max-sm:px-2', group === item.id ? 'bg-card font-medium text-foreground shadow-sm' : 'text-muted-foreground hover:bg-card/60')}
                onClick={() => requestGroupChange(item.id)}
              >
                <item.icon className="size-4 shrink-0" />{item.label}
              </button>
            ))}
          </nav>
          <div className="overflow-y-auto p-6 max-sm:p-4">
            {group === 'workbench' && (
              <div className="space-y-7">
                <section>
                  <h3 className="font-semibold">工作模式</h3>
                  <p className="mt-1 text-xs text-muted-foreground">只改变当前设备的显示，不影响后台采集和推荐。</p>
                  <div className="mt-3 grid grid-cols-3 gap-2 max-sm:grid-cols-1">
                    {(Object.keys(MODE_LABELS) as WorkbenchMode[]).map((mode) => (
                      <button key={mode} type="button" onClick={() => applyPreset(mode)} className={cn('rounded-lg border p-3 text-left hover:border-primary', settings.mode === mode && 'border-primary bg-accent')}>
                        <span className="flex items-center justify-between text-sm font-medium">{MODE_LABELS[mode]}{settings.mode === mode && <Check className="size-4 text-primary" />}</span>
                        <span className="mt-1 block text-xs text-muted-foreground">{mode === 'daily' ? '资产沉淀视图：项目库、灵感库、历史对话' : mode === 'personal' ? '完整工作台' : '聚焦岗位与面试'}</span>
                      </button>
                    ))}
                  </div>
                </section>
                <section>
                  <h3 className="font-semibold">模块显隐</h3>
                  <div className="mt-3 divide-y rounded-lg border">
                    {(Object.keys(MODULE_LABELS) as ModuleId[]).map((id) => (
                      <label key={id} className="flex cursor-pointer items-center justify-between px-3 py-2.5 text-sm">
                        {MODULE_LABELS[id]}
                        <input type="checkbox" className="size-4 accent-primary" checked={settings.modules[id]} onChange={(event) => updateSettings({ modules: { ...settings.modules, [id]: event.target.checked } })} />
                      </label>
                    ))}
                  </div>
                </section>
                <section className="grid gap-4 sm:grid-cols-2">
                  <div className="space-y-2">
                    <Label>默认首页</Label>
                    <Select value={settings.defaultHome} onValueChange={(value) => { if (value) updateSettings({ defaultHome: value }) }}>
                      <SelectTrigger className="w-full"><SelectValue>{(value: string) => MODULE_LABELS[value.slice(1) as ModuleId]}</SelectValue></SelectTrigger>
                      <SelectContent>{visibleHomes.map((id) => <SelectItem key={id} value={`/${id}`}>{MODULE_LABELS[id]}</SelectItem>)}</SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-2">
                    <Label>启动行为</Label>
                    <Select value={settings.startup} onValueChange={(value) => updateSettings({ startup: value as 'restore' | 'fixed' })}>
                      <SelectTrigger className="w-full"><SelectValue>{(value: string) => value === 'fixed' ? '固定默认首页' : '恢复上次页面'}</SelectValue></SelectTrigger>
                      <SelectContent><SelectItem value="restore">恢复上次页面</SelectItem><SelectItem value="fixed">固定默认首页</SelectItem></SelectContent>
                    </Select>
                  </div>
                </section>
                <Button variant="outline" onClick={resetSettings}><RotateCcw />恢复默认</Button>
              </div>
            )}
            {group === 'data' && (
              <div className="space-y-5">
                <div><h3 className="font-semibold">数据管理</h3><p className="mt-1 text-sm text-muted-foreground">数据保存在本机用户目录，可随时导出带走</p></div>
                <section className="rounded-lg border p-4">
                  <h4 className="text-sm font-medium">全量数据导出</h4>
                  <p className="mt-1 text-xs leading-relaxed text-muted-foreground">导出岗位、反馈、偏好、项目、问题、灵感、会话与简历方向报告。附件仅保留名称、大小和 MIME 元信息，不包含文件本体。</p>
                  <Button className="mt-4" onClick={() => void exportData()} disabled={exporting}><Download />{exporting ? '正在导出…' : '导出 JSON'}</Button>
                  {message && <p role="status" className="mt-3 text-xs text-muted-foreground">{message}</p>}
                </section>
                <CollectorSettingsSection onDirtyChange={setDataDirty} />
                <section className="rounded-lg border bg-muted/50 p-4 opacity-70"><h4 className="text-sm font-medium">回收站 · 规划中</h4><p className="mt-1 text-xs text-muted-foreground">暂不提供恢复已删除内容的功能。</p></section>
              </div>
            )}
            {group === 'ai' && <AiSettingsGroup onDirtyChange={setAiDirty} />}
            {group === 'about' && (
              <div className="space-y-5">
                <div className="strata-rail w-fit rounded-lg bg-sidebar px-4 py-3"><LogoMark /><p className="mt-1 text-xs text-muted-foreground">不积跬步，无以至千里。</p></div>
                <div><h3 className="font-semibold">Strata 跬步</h3><p className="mt-1 text-sm text-muted-foreground">长期职业资产积累与管理工作台</p></div>
                <p className="text-xs text-muted-foreground">版本 IA 1.0 · 桌面本地运行，数据不离开本机</p>
                <section><h4 className="text-sm font-medium">更新记录</h4><ul className="mt-2 space-y-2 text-xs text-muted-foreground"><li>2026-12-12 · 新导航、工作模式、岗位主从布局与数据导出</li><li>2026-12-12 · Strata 墨绿品牌视觉</li></ul></section>
              </div>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
