import { useEffect, useState } from 'react'
import { Check, Database, Download, Info, RotateCcw, Settings, Sparkles } from 'lucide-react'
import { LogoMark } from '@/components/LogoMark'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { API_BASE } from '@/lib/apiRepository'
import { useRepository } from '@/lib/repository'
import { MODE_LABELS, MODULE_LABELS, useWorkbench, type ModuleId, type WorkbenchMode } from '@/lib/workbench'
import { cn } from '@/lib/utils'
import type { AISettings } from '@/types'

const groups = [
  { id: 'workbench', label: '工作台', icon: Settings },
  { id: 'data', label: '数据管理', icon: Database },
  { id: 'ai', label: 'AI 设置', icon: Sparkles },
  { id: 'about', label: '关于', icon: Info },
] as const

type GroupId = (typeof groups)[number]['id']

function exportDate() {
  const now = new Date()
  return `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`
}

export function SettingsDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const repo = useRepository()
  const { settings, updateSettings, applyPreset, resetSettings } = useWorkbench()
  const [group, setGroup] = useState<GroupId>('workbench')
  const [ai, setAI] = useState<AISettings | null>(null)
  const [exporting, setExporting] = useState(false)
  const [message, setMessage] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    setGroup('workbench')
    setMessage(null)
    void repo.getAISettings().then(setAI).catch(() => setAI(null))
  }, [open, repo])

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
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex h-[min(720px,90dvh)] max-w-3xl flex-col gap-0 overflow-hidden p-0 sm:max-w-3xl max-sm:h-dvh max-sm:max-w-none max-sm:rounded-none">
        <DialogHeader className="shrink-0 border-b px-6 py-5 pr-12">
          <DialogTitle className="text-lg">设置</DialogTitle>
          <DialogDescription>管理这台设备上的工作台显示与数据。</DialogDescription>
        </DialogHeader>
        <div className="grid min-h-0 flex-1 grid-cols-[150px_minmax(0,1fr)] max-sm:grid-cols-[104px_minmax(0,1fr)]">
          <nav className="space-y-1 border-r bg-muted/40 p-3" aria-label="设置分组">
            {groups.map((item) => (
              <button
                key={item.id}
                type="button"
                className={cn('flex w-full items-center gap-2 rounded-md px-3 py-2.5 text-left text-sm max-sm:px-2', group === item.id ? 'bg-card font-medium text-foreground shadow-sm' : 'text-muted-foreground hover:bg-card/60')}
                onClick={() => setGroup(item.id)}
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
                <div><h3 className="font-semibold">数据管理</h3><p className="mt-1 text-sm text-muted-foreground">数据存在你自己的服务器上，可以随时导出带走</p></div>
                <section className="rounded-lg border p-4">
                  <h4 className="text-sm font-medium">全量数据导出</h4>
                  <p className="mt-1 text-xs leading-relaxed text-muted-foreground">导出岗位、反馈、偏好、项目、问题、灵感、会话与简历方向报告。附件仅保留名称、大小和 MIME 元信息，不包含文件本体。</p>
                  <Button className="mt-4" onClick={() => void exportData()} disabled={exporting}><Download />{exporting ? '正在导出…' : '导出 JSON'}</Button>
                  {message && <p role="status" className="mt-3 text-xs text-muted-foreground">{message}</p>}
                </section>
                <section className="rounded-lg border bg-muted/50 p-4 opacity-70"><h4 className="text-sm font-medium">回收站 · 规划中</h4><p className="mt-1 text-xs text-muted-foreground">暂不提供恢复已删除内容的功能。</p></section>
              </div>
            )}
            {group === 'ai' && (
              <div className="space-y-5">
                <div><h3 className="font-semibold">AI 设置</h3><p className="mt-1 text-sm text-muted-foreground">服务商与密钥由服务器环境变量统一管理。</p></div>
                <dl className="divide-y rounded-lg border text-sm">
                  <div className="flex justify-between gap-4 p-3"><dt className="text-muted-foreground">服务商</dt><dd>{ai?.provider ?? '读取中'}</dd></div>
                  <div className="flex justify-between gap-4 p-3"><dt className="text-muted-foreground">当前模型</dt><dd className="break-all text-right">{ai?.model ?? '读取中'}</dd></div>
                  <div className="flex justify-between gap-4 p-3"><dt className="text-muted-foreground">状态</dt><dd>{ai ? (ai.configured ? '已配置' : '未配置') : '读取中'}</dd></div>
                </dl>
                <p className="rounded-lg bg-muted p-3 text-xs leading-relaxed text-muted-foreground">历史对话保存在服务器数据库中，可在此设备的「历史对话」模块查看和继续。隐藏模块不会删除历史记录。</p>
              </div>
            )}
            {group === 'about' && (
              <div className="space-y-5">
                <div className="strata-rail w-fit rounded-lg bg-sidebar px-4 py-3"><LogoMark /><p className="mt-1 text-xs text-muted-foreground">不积跬步，无以至千里。</p></div>
                <div><h3 className="font-semibold">Strata 跬步</h3><p className="mt-1 text-sm text-muted-foreground">长期职业资产积累与管理工作台</p></div>
                <p className="text-xs text-muted-foreground">版本 IA 1.0 · 底层 NextCareer 兼容运行</p>
                <section><h4 className="text-sm font-medium">更新记录</h4><ul className="mt-2 space-y-2 text-xs text-muted-foreground"><li>2026-12-12 · 新导航、工作模式、岗位主从布局与数据导出</li><li>2026-12-12 · Strata 墨绿品牌视觉</li></ul></section>
              </div>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
