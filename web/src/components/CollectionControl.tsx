import { type ReactNode, useEffect, useRef, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { hintsFor } from '@/lib/collectionHints'
import { getCollection, getLatestCollection, startCollection, type CollectionRun, type CollectionSearch, type CollectionSource } from '@/lib/collectionApi'

/** 只有「来源未完成」的统计用；needs_login 计入未完成，但不按普通失败展示（提示由 hintsFor 给出操作指引）。 */
const unfinished = new Set<CollectionSource['status']>(['partial', 'failed', 'unsupported', 'config_error', 'needs_login'])
const sourceStatus: Record<CollectionSource['status'], string> = {
  success: '已完成',
  empty: '未解析到匹配岗位',
  partial: '部分完成',
  failed: '请求失败',
  unsupported: '需要专用解析器',
  disabled: '已停用',
  config_error: '配置错误',
  needs_login: '需要登录',
}

/** 来源展示名：BOSS 在界面统一写作「BOSS 直聘」（报告里的 name 是「BOSS直聘」）。 */
function sourceLabel(source: CollectionSource): string {
  return source.kind === 'boss' || /boss/i.test(source.name ?? '') ? 'BOSS 直聘' : source.name
}

function keywordsText(search: CollectionSearch): string {
  return (search.keywords ?? []).join('、')
}

function citiesText(search: CollectionSearch): string {
  const cities = search.cityNames?.length ? search.cityNames : search.cities ?? []
  return cities.join('、') || '（未指定城市）'
}

function citySourceText(search: CollectionSearch): string {
  if (search.citySource === 'preferences') return '来自推荐设置的目标城市'
  if (search.citySource === 'config') return '来自岗位采集设置的备用城市'
  return ''
}

/** 一行搜索计划：猎聘带搜索词；BOSS 自己的计划可能只有城市（按可选字段容错）。 */
function planText(search: CollectionSearch): string {
  const keywordPart = keywordsText(search)
    ? `关键词 ${keywordsText(search)}（${search.keywordFallback ? '内置默认词' : '来自偏好'}） × `
    : ''
  const source = citySourceText(search)
  return `${keywordPart}城市 ${citiesText(search)}${source ? `（${source}）` : ''}`
}

function searchText(run: CollectionRun): string {
  const s = run.search
  if (!s) return '未知搜索范围'
  return keywordsText(s) ? `搜索「${keywordsText(s)}」× ${citiesText(s)}` : `搜索城市 ${citiesText(s)}`
}

function reasonText(run: CollectionRun): string {
  const entries = Object.entries(run.filterReasons ?? {}).sort((a, b) => b[1] - a[1])
  const parts = entries.map(([reason, count]) => `${reason} ${count}`)
  if (run.alreadyKnown) parts.push(`已采集过 ${run.alreadyKnown}`)
  return parts.join('、')
}

function summary(run: CollectionRun): string {
  if (run.status === 'running') return '采集中…（可在下方查看各来源进度，完成后会自动刷新列表）'
  if (run.status === 'all_disabled') return '所有来源已停用：请到 设置 → 数据管理 → 岗位采集 勾选猎聘或 BOSS 直聘的「已启用」，或先保存一次采集设置。'
  if (run.status === 'config_error') return `采集配置无效：${run.error ?? '请到 设置 → 数据管理 → 岗位采集 检查城市与频率设置'}`
  if (run.status === 'failed') {
    return `${run.error ?? '采集失败'} · 排查建议：确认网络/代理可用；到 设置 → 数据管理 → 岗位采集 把城市减少到一个、翻页数调小后重试；仍未解决请重启应用。`
  }
  // completed_with_errors 也在这里收尾：轮询只看 status === 'running'，不会因 needs_login 无限等待。
  const activeSources = run.sources.filter((source) => source.status !== 'disabled')
  const unfinishedSources = activeSources.filter((source) => unfinished.has(source.status))
  const needsLogin = unfinishedSources.filter((source) => source.status === 'needs_login')
  const otherUnfinished = unfinishedSources.length - needsLogin.length
  const needsLoginNames = Array.from(new Set(needsLogin.map(sourceLabel))).join('、')
  const unfinishedParts: string[] = []
  if (otherUnfinished) unfinishedParts.push(`${otherUnfinished} 个来源未完成`)
  if (needsLoginNames) unfinishedParts.push(`${needsLoginNames}需要登录`)
  const failedText = unfinishedParts.length ? `，${unfinishedParts.join('，')}` : ''
  const scoring = run.scoring?.status === 'started' ? '，评分仍在进行' : run.scoring?.status === 'busy' ? '，评分任务忙，可稍后重试评分' : run.scoring?.status === 'failed' ? '，评分未能启动' : ''
  if (run.inserted) return `采集完成，新增 ${run.inserted} 个岗位${failedText}${scoring}`

  // 新版报告带搜索范围/候选数/过滤原因：把「为什么没有新增」直接讲清楚。
  // 旧版（或 demo）没有这些字段时退回简短文案。
  if (!run.demo && run.searched !== undefined) {
    const reasons = reasonText(run)
    if (run.searched === 0) {
      // 需要登录时本轮可能根本没发起搜索：不要写成「没有搜到岗位」误导用户。
      if (needsLogin.length) return `采集完成，没有新增岗位${failedText}${scoring}`
      return `采集完成，没有搜到岗位：${searchText(run)}${failedText}${scoring}`
    }
    return `采集完成，没有新增岗位：${searchText(run)}，取到 ${run.searched} 条候选${reasons ? `，全部被过滤或已采集过（${reasons}）` : ''}${failedText}${scoring}`
  }
  const completion = '没有新增岗位'
  const allEmpty = activeSources.length > 0 && activeSources.every((source) => source.status === 'empty')
  const hint = allEmpty ? ' · 可能是关键词过窄或该城市暂无匹配；可在 设置 → 数据管理 → 岗位采集 调整城市，并到 推荐设置 放宽职能关键词' : ''
  return `采集完成，${completion}${failedText}${scoring}${hint}`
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
      void Promise.resolve()
        .then(() => completion.current())
        .catch(() => undefined)
        .finally(() => window.dispatchEvent(new CustomEvent('strata:jobs-collected')))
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
  const hasSourcePlan = sources.some((source) => source.search)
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
              {run.search && !hasSourcePlan && (
                <p>
                  搜索范围：{keywordsText(run.search) ? `${keywordsText(run.search)}（${run.search.keywordFallback ? '内置默认词' : '来自偏好'}） × ` : ''}
                  {citiesText(run.search)}{citySourceText(run.search) ? `（${citySourceText(run.search)}）` : ''}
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
                      <span className="font-medium">{sourceLabel(source)}</span> · {sourceStatus[source.status] ?? source.status} · 命中 {source.extracted ?? 0}
                      {source.inserted !== undefined ? ` · 新增 ${source.inserted}` : ''}{source.error ? ` · ${source.error}` : ''}
                      {source.search && (
                        <span className="block text-muted-foreground">搜索计划：{planText(source.search)}</span>
                      )}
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
