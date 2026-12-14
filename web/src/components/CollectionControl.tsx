import { type ReactNode, useEffect, useRef, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { getCollection, getLatestCollection, startCollection, type CollectionRun, type CollectionSource } from '@/lib/collectionApi'

const unfinished = new Set(['partial', 'failed', 'unsupported', 'config_error'])
const sourceStatus: Record<CollectionSource['status'], string> = {
  success: '已完成', empty: '未解析到匹配岗位', partial: '部分完成', failed: '请求失败', unsupported: '需要专用解析器', disabled: '已停用', config_error: '配置错误',
}

function summary(run: CollectionRun): string {
  if (run.status === 'running') return '采集中…（可在下方查看各来源进度，完成后会自动刷新列表）'
  if (run.status === 'all_disabled') return '所有来源已停用：请到 设置 → 采集配置 勾选「已启用」，或先保存一次采集设置。'
  if (run.status === 'config_error') return `采集配置无效：${run.error ?? '请到 设置 → 采集配置 检查城市与频率设置'}`
  if (run.status === 'failed') {
    return `${run.error ?? '采集失败'} · 排查建议：确认网络/代理可用；到 设置 → 采集配置 把城市减少到一个、翻页数调小后重试；仍未解决请重启应用。`
  }
  const completion = run.inserted ? `新增 ${run.inserted} 个岗位` : '没有新增岗位'
  const prefix = run.demo ? `模拟采集完成，${completion}` : run.inserted ? completion : `采集完成，${completion}`
  const failed = run.sources.filter((source) => unfinished.has(source.status)).length
  const scoring = run.scoring?.status === 'started' ? '，评分仍在进行' : run.scoring?.status === 'busy' ? '，评分任务忙，可稍后重试评分' : run.scoring?.status === 'failed' ? '，评分未能启动' : ''
  const allEmpty = !run.inserted && run.sources.length > 0 && run.sources.every((source) => source.status === 'empty')
  const hint = allEmpty ? ' · 可能是关键词过窄或该城市暂无匹配；可在 设置 → 采集配置 调整城市，并到 推荐设置 放宽职能关键词' : ''
  return `${prefix}${failed ? `，${failed} 个来源未完成` : ''}${scoring}${hint}`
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
  return (
    <>
      <div className="ml-auto flex shrink-0 items-center gap-2">
        {settings}
        <Button variant="default" onClick={() => void start()} disabled={run?.status === 'running'}><RefreshCw className={run?.status === 'running' ? 'animate-spin' : ''} />{run?.status === 'running' ? '采集中…' : '获取最新岗位'}</Button>
      </div>
      {children}
      {(run || error) && <div className="w-full px-1 text-xs text-muted-foreground" role="status">
        {error ?? (run ? summary(run) : '')}
        {run && run.status !== 'running' && sources.length > 0 && <details className="mt-1"><summary className="inline-flex cursor-pointer text-primary">查看详情</summary><ul className="mt-2 space-y-1 rounded-md border bg-muted/30 p-3">{sources.map((source, index) => <li key={`${source.kind}-${source.name}-${index}`}><span className="font-medium">{source.name}</span> · {sourceStatus[source.status]} · 命中 {source.extracted ?? 0}{source.inserted !== undefined ? ` · 新增 ${source.inserted}` : ''}{source.error ? ` · ${source.error}` : ''}</li>)}</ul></details>}
      </div>}
    </>
  )
}
