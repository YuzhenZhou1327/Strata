import { type ReactNode, useEffect, useRef, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { getCollection, getLatestCollection, startCollection, type CollectionRun, type CollectionSource } from '@/lib/collectionApi'

const unfinished = new Set(['partial', 'failed', 'unsupported', 'config_error'])
const sourceStatus: Record<CollectionSource['status'], string> = {
  success: '已完成', empty: '未解析到匹配岗位', partial: '部分完成', failed: '请求失败', unsupported: '需要专用解析器', disabled: '已停用', config_error: '配置错误',
}

function searchText(run: CollectionRun): string {
  const s = run.search
  if (!s) return '未知搜索范围'
  const cities = (s.cityNames?.length ? s.cityNames : s.cities ?? []).join('、')
  return `搜索「${s.keywords.join('、')}」× ${cities || '（未指定城市）'}`
}

function reasonText(run: CollectionRun): string {
  const entries = Object.entries(run.filterReasons ?? {}).sort((a, b) => b[1] - a[1])
  const parts = entries.map(([reason, count]) => `${reason} ${count}`)
  if (run.alreadyKnown) parts.push(`已采集过 ${run.alreadyKnown}`)
  return parts.join('、')
}

function summary(run: CollectionRun): string {
  if (run.status === 'running') return '采集中…（可在下方查看各来源进度，完成后会自动刷新列表）'
  if (run.status === 'all_disabled') return '所有来源已停用：请到 设置 → 采集配置 勾选「已启用」，或先保存一次采集设置。'
  if (run.status === 'config_error') return `采集配置无效：${run.error ?? '请到 设置 → 采集配置 检查城市与频率设置'}`
  if (run.status === 'failed') {
    return `${run.error ?? '采集失败'} · 排查建议：确认网络/代理可用；到 设置 → 采集配置 把城市减少到一个、翻页数调小后重试；仍未解决请重启应用。`
  }
  const failed = run.sources.filter((source) => unfinished.has(source.status)).length
  const scoring = run.scoring?.status === 'started' ? '，评分仍在进行' : run.scoring?.status === 'busy' ? '，评分任务忙，可稍后重试评分' : run.scoring?.status === 'failed' ? '，评分未能启动' : ''
  const failedText = failed ? `，${failed} 个来源未完成` : ''
  if (run.inserted) return `采集完成，新增 ${run.inserted} 个岗位${failedText}${scoring}`

  // 新版报告带搜索范围/候选数/过滤原因：把「为什么没有新增」直接讲清楚。
  // 旧版（或 demo）没有这些字段时退回简短文案。
  if (!run.demo && run.searched !== undefined) {
    const reasons = reasonText(run)
    if (run.searched === 0) return `采集完成，没有搜到岗位：${searchText(run)}${failedText}${scoring}`
    return `采集完成，没有新增岗位：${searchText(run)}，取到 ${run.searched} 条候选${reasons ? `，全部被过滤或已采集过（${reasons}）` : ''}${failedText}${scoring}`
  }
  const completion = '没有新增岗位'
  const allEmpty = run.sources.length > 0 && run.sources.every((source) => source.status === 'empty')
  const hint = allEmpty ? ' · 可能是关键词过窄或该城市暂无匹配；可在 设置 → 采集配置 调整城市，并到 推荐设置 放宽职能关键词' : ''
  return `采集完成，${completion}${failedText}${scoring}${hint}`
}

/** 「没有新增」时告诉用户下一步该改哪里，而不是让人猜是没采到还是配置错。 */
function hintsFor(run: CollectionRun): string[] {
  if (run.status === 'running' || run.inserted || run.demo) return []
  const hints: string[] = []
  const search = run.search
  if (search?.keywordFallback) hints.push('未填「目标职能」或「包含关键词」，本轮用的是内置默认词「产品经理」搜索——去 推荐设置 填写目标职能后重试。')
  if (search?.unmappedLocations?.length) hints.push(`目标城市「${search.unmappedLocations.join('、')}」暂未收录对应猎聘城市码，未参与搜索；到 设置 → 采集配置 手动补上城市码。`)
  if (search?.citySource === 'config' && search.keywords) hints.push('偏好里没有可搜索的城市（例如只选了「远程」），本轮用的是 设置 → 采集配置 里的备用城市。')
  if (run.preferencesAvailable === false) hints.push('本轮未能读取求职偏好，未做偏好筛选（结果可能偏宽），请检查后重试。')
  const reasons = run.filterReasons ?? {}
  if (reasons['城市不匹配']) hints.push('有岗位因「城市不匹配」被过滤：确认 推荐设置 → 目标城市 已包含想搜的城市（未收录的城市请到 设置 → 采集配置 补城市码）。')
  if (reasons['职能方向不匹配'] || reasons['职能方向不匹配（工程类标题）']) hints.push('有岗位因「职能方向不匹配」被过滤：岗位标题需要命中 推荐设置 → 目标职能 或 包含关键词（它们同时决定搜索词）。')
  if (run.alreadyKnown) hints.push(`其中 ${run.alreadyKnown} 条岗位之前已采集过（本次不重复入库）。`)
  if (run.searched === 0) hints.push('搜索接口没有返回结果：关键词可能过窄，或该城市暂无匹配，可放宽目标职能/换城市再试。')
  return hints
}

export function CollectionControl({ onCompleted, settings, children }: { settings: ReactNode; children: ReactNode; onCompleted: () => void | Promise<void> }) {
  const [run, setRun] = useState<CollectionRun | null>(null)
  const [error, setError] = useState<string | null>(null)
  const active = useRef(false)
  const notified = useRef<string | null>(null)
  const completion = useRef(onCompleted)
  useEffect(() => {
    completion.current = onCompleted
  }, [onCompleted])

  const apply = (next: CollectionRun) => {
    setRun(next)
    if (next.status === 'running') active.current = true
    if (next.status !== 'running' && active.current && notified.current !== next.id) {
      notified.current = next.id
      active.current = false
      void completion.current()
    }
  }

  useEffect(() => {
    void getLatestCollection().then((latest) => {
      if (latest?.status === 'running') apply(latest)
    }).catch(() => undefined)
  }, [])

  useEffect(() => {
    if (run?.status !== 'running') return
    const timer = window.setTimeout(() => {
      void getCollection(run.id).then(apply).catch((cause) => {
        setRun(null)
        setError(cause instanceof Error ? cause.message : '采集状态读取失败，请重试')
      })
    }, 1000)
    return () => window.clearTimeout(timer)
  }, [run])

  const start = async () => {
    setError(null)
    try {
      active.current = true
      apply(await startCollection())
    } catch (cause) {
      active.current = false
      setError(cause instanceof Error ? cause.message : '采集启动失败')
    }
  }

  const sources = run?.sources ?? []
  const hints = run ? hintsFor(run) : []
  const reasons = run ? Object.entries(run.filterReasons ?? {}).sort((a, b) => b[1] - a[1]) : []
  return (
    <>
      <div className="ml-auto flex shrink-0 items-center gap-2">
        {settings}
        <Button variant="default" onClick={() => void start()} disabled={run?.status === 'running'}><RefreshCw className={run?.status === 'running' ? 'animate-spin' : ''} />{run?.status === 'running' ? '采集中…' : '获取最新岗位'}</Button>
      </div>
      {children}
      {(run || error) && <div className="w-full px-1 text-xs text-muted-foreground" role="status">
        {error ?? (run ? summary(run) : '')}
        {hints.length > 0 && (
          <ul className="mt-1 list-disc space-y-0.5 pl-4 text-amber-700">
            {hints.map((hint) => <li key={hint}>{hint}</li>)}
          </ul>
        )}
        {run && run.status !== 'running' && (sources.length > 0 || run.search) && (
          <details className="mt-1">
            <summary className="inline-flex cursor-pointer text-primary">查看详情</summary>
            <div className="mt-2 space-y-2 rounded-md border bg-muted/30 p-3">
              {run.search && (
                <p>
                  搜索范围：{run.search.keywords.join('、')}（{run.search.keywordFallback ? '内置默认词' : '来自偏好'}） ×{' '}
                  {(run.search.cityNames?.length ? run.search.cityNames : run.search.cities).join('、') || '未指定'}（
                  {run.search.citySource === 'preferences' ? '来自推荐设置的目标城市' : '来自采集配置的备用城市'}）
                </p>
              )}
              {run.searched !== undefined && (
                <p>候选 {run.searched} 条{run.alreadyKnown ? `，已采集过 ${run.alreadyKnown} 条` : ''}{run.filtered ? `，过滤 ${run.filtered} 条` : ''}</p>
              )}
              {reasons.length > 0 && <p>过滤原因：{reasons.map(([reason, count]) => `${reason} ${count}`).join('、')}</p>}
              {sources.length > 0 && (
                <ul className="space-y-1">
                  {sources.map((source, index) => (
                    <li key={`${source.kind}-${source.name}-${index}`}>
                      <span className="font-medium">{source.name}</span> · {sourceStatus[source.status]} · 命中 {source.extracted ?? 0}
                      {source.inserted !== undefined ? ` · 新增 ${source.inserted}` : ''}{source.error ? ` · ${source.error}` : ''}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </details>
        )}
      </div>}
    </>
  )
}
