// 新手引导卡：真实模式首启动检测待办（AI 配置 / 求职偏好 / 采集岗位）。
// 三项全部完成后自动隐藏；任一未完成时展示，可手动收起（localStorage 记忆）。
import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { useLocation } from 'react-router-dom'
import { CircleCheck, CircleDot, X } from 'lucide-react'
import { getAppSettings } from '@/lib/settingsApi'
import { useRepository } from '@/lib/repository'

const DISMISS_KEY = 'strata.onboarding.dismissed.v1'

interface StepState {
  aiConfigured: boolean
  preferencesFilled: boolean
  jobsCollected: boolean
}

function isAllDone(state: StepState) {
  return state.aiConfigured && state.preferencesFilled && state.jobsCollected
}

function StepRow({ done, index, title, desc, action }: { done: boolean; index: number; title: string; desc: string; action?: ReactNode }) {
  return (
    <li className="flex items-start gap-2.5 py-1.5">
      {done
        ? <CircleCheck className="mt-0.5 size-4 shrink-0 text-emerald-600" />
        : <CircleDot className="mt-0.5 size-4 shrink-0 text-muted-foreground" />}
      <div className="min-w-0 flex-1">
        <p className={`text-sm ${done ? 'text-muted-foreground line-through' : 'font-medium'}`}>
          {index}. {title}
        </p>
        <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">{desc}</p>
      </div>
      {!done && action}
    </li>
  )
}

export function OnboardingBanner({ onOpenSettings }: { onOpenSettings: () => void }) {
  const repository = useRepository()
  const { pathname } = useLocation()
  const [dismissed, setDismissed] = useState(() => localStorage.getItem(DISMISS_KEY) === '1')
  const [state, setState] = useState<StepState | null>(null)

  const check = useCallback(async () => {
    try {
      const [settings, preferences, jobs, hiddenJobs] = await Promise.all([
        getAppSettings().catch(() => null),
        repository.getPreferences().catch(() => null),
        repository.listJobs().catch(() => null),
        repository.countHiddenJobs().catch(() => 0),
      ])
      setState({
        // 只认「AI 已启用 + 至少一个启用、有密钥且带可流式模型的服务商」；
        // 空密钥的占位服务商（旧版本首启遗留的 kimi）不算已配置。
        aiConfigured: Boolean(settings?.ai.enabled) && (settings?.ai.providers ?? []).some((provider) =>
          provider.enabled
          && Boolean(provider.apiKey?.trim())
          && provider.models.some((model) => Boolean(model.model?.trim()) && model.capabilities?.streaming !== false)),
        preferencesFilled: Boolean(preferences && (preferences.roles.length > 0 || preferences.backgroundText)),
        jobsCollected: Boolean(jobs && (jobs.length > 0 || hiddenJobs > 0)),
      })
    } catch {
      setState(null)
    }
  }, [repository])

  useEffect(() => {
    void check()
    const onRefresh = () => void check()
    window.addEventListener('strata:settings-saved', onRefresh)
    window.addEventListener('strata:jobs-collected', onRefresh)
    return () => {
      window.removeEventListener('strata:settings-saved', onRefresh)
      window.removeEventListener('strata:jobs-collected', onRefresh)
    }
  }, [check, pathname])

  if (dismissed || !state || isAllDone(state)) return null

  const dismiss = () => {
    localStorage.setItem(DISMISS_KEY, '1')
    setDismissed(true)
  }

  return (
    <section className="mx-auto w-full max-w-7xl px-6 pt-4 sm:px-8" aria-label="新手引导">
      <div className="rounded-lg border bg-card p-4 shadow-sm">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-semibold">欢迎使用 Strata 跬步 · 三步开始</h2>
          <button type="button" aria-label="收起引导" className="rounded-md p-1 text-muted-foreground hover:bg-muted" onClick={dismiss}>
            <X className="size-4" />
          </button>
        </div>
        <ol className="mt-2 grid gap-1 sm:grid-cols-3">
          <StepRow
            done={state.aiConfigured}
            index={1}
            title="配置 AI 服务商"
            desc="设置 → AI 设置：选预设填密钥，拉取模型列表勾选导入。"
            action={<button type="button" className="rounded-md border px-2 py-1 text-xs hover:bg-muted" onClick={onOpenSettings}>去配置</button>}
          />
          <StepRow
            done={state.preferencesFilled}
            index={2}
            title="填写求职偏好"
            desc="岗位流 → 推荐设置：填写目标职能或个人背景（也可补充意向城市与关键词）。"
            action={<a href="/jobs?pref=open" className="mt-0.5 rounded-md border px-2 py-1 text-xs hover:bg-muted">去填写</a>}
          />
          <StepRow
            done={state.jobsCollected}
            index={3}
            title="采集第一批岗位"
            desc="岗位流右上角「获取最新岗位」，按设置栏的城市与频率采集。"
            action={<a href="/jobs" className="mt-0.5 rounded-md border px-2 py-1 text-xs hover:bg-muted">去采集</a>}
          />
        </ol>
        <p className="mt-1 text-xs text-muted-foreground">所有数据只保存在本机；AI 功能不配置也不影响资料沉淀与记录。</p>
      </div>
    </section>
  )
}
