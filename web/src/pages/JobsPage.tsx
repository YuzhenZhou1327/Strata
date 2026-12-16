import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Inbox, Search, Settings2 } from 'lucide-react'
import { EmptyState } from '@/components/EmptyState'
import { CollectionControl } from '@/components/CollectionControl'
import { JobDetailsPanel } from '@/components/JobDetailsPanel'
import { JobListItem } from '@/components/JobListItem'
import { JobRow } from '@/components/JobRow'
import { PageLoadError } from '@/components/PageLoadError'
import { PreferencesDrawer } from '@/components/PreferencesDrawer'
import { ReportCard } from '@/components/reports/ReportCard'
import { ReportDetail } from '@/components/reports/ReportDetail'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { belongsToTab, filterJobs, type JobsTab, type TimeRange } from '@/lib/jobFilters'
import { groupAllJobs } from '@/lib/jobSorting'
import { useRepository } from '@/lib/repository'
import type { FeedbackAction, JobWithStatus } from '@/types'

const tabs: { value: JobsTab; label: string }[] = [
  { value: 'recommended', label: '推荐岗位' }, { value: 'interested', label: '感兴趣' },
  { value: 'applied', label: '已投递' }, { value: 'pass', label: '不合适' },
]

export default function JobsPage() {
  const repo = useRepository()
  const [content, setContent] = useState<HTMLDivElement | null>(null)
  const [desktop, setDesktop] = useState(false)
  const [searchParams, setSearchParams] = useSearchParams()
  const [tab, setTab] = useState<JobsTab>('recommended')
  const [sort, setSort] = useState<'score' | 'time'>('score')
  const [jobs, setJobs] = useState<JobWithStatus[]>([])
  const [hiddenJobs, setHiddenJobs] = useState(0)
  const [loaded, setLoaded] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [city, setCity] = useState('all')
  const [range, setRange] = useState<TimeRange>('all')
  const [selectedJob, setSelectedJob] = useState<JobWithStatus | null>(null)
  const [heldFrom, setHeldFrom] = useState<Map<string, JobsTab>>(new Map())
  const [drawerOpen, setDrawerOpen] = useState(searchParams.get('pref') === 'open')
  const [reportId, setReportId] = useState<string | null>(null)
  const [basisSignal, setBasisSignal] = useState(0)
  const returnScroll = useRef(0)
  const requestSequence = useRef(0)
  const preserveOrderRef = useRef(false)
  const focusId = searchParams.get('focus')
  const focusAction = searchParams.get('action') as FeedbackAction | null

  useEffect(() => {
    if (!content) return
    const media = window.matchMedia('(min-width: 1024px)')
    const update = () => setDesktop(media.matches && content.clientWidth >= 560)
    const observer = new ResizeObserver(update)
    observer.observe(content)
    media.addEventListener('change', update)
    update()
    return () => {
      observer.disconnect()
      media.removeEventListener('change', update)
    }
  }, [content])

  const reload = useCallback(async () => {
    const requestId = ++requestSequence.current
    try {
      const [list, hidden] = await Promise.all([
        repo.listJobs(undefined, sort),
        repo.countHiddenJobs().catch(() => 0),
      ])
      if (requestId !== requestSequence.current) return
      const preserveOrder = preserveOrderRef.current
      preserveOrderRef.current = false
      const byId = new Map(list.map((job) => [job.id, job]))
      setJobs((current) => preserveOrder && current.length ? current.map((job) => byId.get(job.id) ?? job) : groupAllJobs(list, sort))
      setHiddenJobs(hidden)
      setLoadError(null)
      setLoaded(true)
    } catch (error) {
      if (requestId !== requestSequence.current) return
      preserveOrderRef.current = false
      setLoadError(error instanceof Error ? error.message : '岗位加载失败，请重试')
      setLoaded(true)
    }
  }, [repo, sort])

  useEffect(() => { void reload() }, [reload])
  useEffect(() => {
    if (!focusId) return
    const inList = jobs.find((job) => job.id === focusId)
    if (inList) setSelectedJob(inList)
    else void repo.getJob(focusId).then(setSelectedJob)
  }, [focusId, jobs, repo])
  useEffect(() => {
    setSelectedJob((current) => current ? jobs.find((job) => job.id === current.id) ?? current : current)
  }, [jobs])
  useEffect(() => { if (searchParams.get('pref') === 'open') setDrawerOpen(true) }, [searchParams])

  const handleFeedback = async (jobId: string, action: FeedbackAction, reason: string | null, comment: string) => {
    preserveOrderRef.current = true
    setHeldFrom((current) => new Map(current).set(jobId, tab))
    try {
      await repo.addFeedback(jobId, action, reason, comment)
    } catch (error) {
      preserveOrderRef.current = false
      setHeldFrom((current) => { const next = new Map(current); next.delete(jobId); return next })
      throw error
    }
  }

  const counts = useMemo(() => Object.fromEntries(tabs.map((item) => [item.value, jobs.filter((job) => belongsToTab(job, item.value, heldFrom)).length])) as Record<JobsTab, number>, [jobs, heldFrom])
  const tabJobs = useMemo(() => jobs.filter((job) => belongsToTab(job, tab, heldFrom)), [jobs, tab, heldFrom])
  const visibleJobs = useMemo(() => filterJobs(tabJobs, { query, city, range }), [tabJobs, query, city, range])
  const cities = useMemo(() => [...new Set(jobs.map((job) => job.location).filter((value): value is string => Boolean(value)))].sort(), [jobs])
  const changeDrawer = (open: boolean) => {
    setDrawerOpen(open)
    if (!open && searchParams.has('pref')) { const next = new URLSearchParams(searchParams); next.delete('pref'); setSearchParams(next, { replace: true }) }
  }
  const closeDetails = () => { setSelectedJob(null); if (focusId) setSearchParams({}, { replace: true }) }
  const filtersActive = Boolean(query || city !== 'all' || range !== 'all')
  const filteredOut = filtersActive && tabJobs.length > 0 && visibleJobs.length === 0
  const clearFilters = () => { setQuery(''); setCity('all'); setRange('all') }

  if (reportId) return <ReportDetail reportId={reportId} onBack={() => { setReportId(null); requestAnimationFrame(() => window.scrollTo({ top: returnScroll.current })) }} onAdjust={() => { setReportId(null); setBasisSignal((value) => value + 1) }} />

  return (
    <div ref={setContent} className="space-y-4">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-4">
        <Tabs className="min-w-0" value={tab} onValueChange={(value) => { setTab(value as JobsTab); setSelectedJob(null) }}>
          <TabsList className="h-auto max-w-full flex-wrap">{tabs.map((item) => <TabsTrigger className="max-sm:gap-1 max-sm:px-1.5 max-sm:text-xs" key={item.value} value={item.value}>{item.label}<span className="text-xs tabular-nums">{counts[item.value] ?? 0}</span></TabsTrigger>)}</TabsList>
        </Tabs>
        <CollectionControl onCompleted={reload} settings={<Button variant="outline" onClick={() => setDrawerOpen(true)}><Settings2 />推荐设置</Button>}>
          <div className="flex w-full min-w-0 flex-wrap items-center gap-2 rounded-lg border bg-card p-2">
            <div className="relative min-w-0 flex-[1_1_9rem] max-sm:basis-full"><Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" /><Input aria-label="搜索岗位" className="border-0 bg-muted/60 pl-8 shadow-none" placeholder="搜索岗位或公司" value={query} onChange={(event) => setQuery(event.target.value)} /></div>
            <Select value={city} onValueChange={(value) => { if (value) setCity(value) }}><SelectTrigger aria-label="城市筛选" className="w-28 sm:w-32"><SelectValue>{(value: string) => value === 'all' ? '全部城市' : value}</SelectValue></SelectTrigger><SelectContent><SelectItem value="all">全部城市</SelectItem>{cities.map((item) => <SelectItem key={item} value={item}>{item}</SelectItem>)}</SelectContent></Select>
            <Select value={range} onValueChange={(value) => setRange(value as TimeRange)}><SelectTrigger aria-label="时间筛选" className="w-28 sm:w-32"><SelectValue>{(value: string) => ({ all: '全部时间', '7': '近 7 天', '30': '近 30 天', '90': '近 90 天' } as Record<string, string>)[value]}</SelectValue></SelectTrigger><SelectContent><SelectItem value="all">全部时间</SelectItem><SelectItem value="7">近 7 天</SelectItem><SelectItem value="30">近 30 天</SelectItem><SelectItem value="90">近 90 天</SelectItem></SelectContent></Select>
            <div className="flex items-center gap-1 text-sm">{([{ value: 'score', label: '按匹配分' }, { value: 'time', label: '按时间' }] as const).map((item) => <button key={item.value} type="button" aria-pressed={sort === item.value} onClick={() => setSort(item.value)} className={`rounded-md px-2 py-1 ${sort === item.value ? 'bg-accent font-medium text-accent-foreground' : 'text-muted-foreground hover:bg-muted'}`}>{item.label}</button>)}</div>
            {filtersActive && <button type="button" className="rounded-md px-2 py-1 text-xs text-primary hover:bg-accent" onClick={clearFilters}>清除筛选 ×</button>}
          </div>
        </CollectionControl>
      </div>
      {hiddenJobs > 0 && (
        <p className="flex flex-wrap items-center gap-1 text-xs text-amber-700" role="status">
          另有 {hiddenJobs} 个已采集岗位与当前偏好（目标城市 / 目标职能 / 包含关键词）不符，已按偏好隐藏。
          <button type="button" className="underline underline-offset-2" onClick={() => setDrawerOpen(true)}>调整推荐设置</button>
        </p>
      )}
      {tab === 'interested' && <ReportCard refreshKey={jobs.map((job) => `${job.id}:${job.status}:${job.collectedAt}`).join('|')} basisSignal={basisSignal} onOpenReport={(id) => { returnScroll.current = window.scrollY; setReportId(id) }} />}
      {!desktop && focusId && selectedJob && <div className="rounded-lg border-2 border-primary/40 bg-card"><div className="px-4 pt-2 text-xs text-muted-foreground">已定位到此岗位</div><JobRow job={selectedJob} onFeedback={handleFeedback} defaultExpanded initialAction={focusAction} /></div>}
      <div className={desktop ? 'grid grid-cols-[minmax(0,1fr)_min(50%,380px)] items-start gap-4' : ''}>
        <div>
          <div className="mb-2 text-right text-xs text-muted-foreground tabular-nums">当前显示 {visibleJobs.length} 条</div>
          {loadError ? (
            <PageLoadError className="rounded-lg border border-destructive/20 bg-card" title="岗位加载失败" detail={loadError} onRetry={() => { setLoaded(false); setLoadError(null); void reload() }} />
          ) : visibleJobs.length === 0 ? (!loaded ? <p className="py-16 text-center text-sm text-muted-foreground">加载中…</p> : <EmptyState
            icon={Inbox}
            title={filteredOut ? '当前筛选条件下没有匹配岗位' : filtersActive ? '没有符合筛选条件的岗位' : `没有「${tabs.find((item) => item.value === tab)?.label}」`}
            description={filteredOut ? '清除筛选后可恢复当前分组中的岗位。' : tab === 'recommended' ? '调整推荐设置，或点击「获取最新岗位」。' : '清除筛选或切换其他状态查看。'}
            actionLabel={filteredOut ? '清除筛选' : tab === 'recommended' ? '打开推荐设置' : '查看推荐岗位'}
            onAction={() => filteredOut ? clearFilters() : tab === 'recommended' ? setDrawerOpen(true) : setTab('recommended')}
          />) : (
            <div className="rounded-lg border bg-card">{visibleJobs.map((job) => desktop ? <JobListItem key={job.id} job={job} selected={selectedJob?.id === job.id} dimmed={heldFrom.has(job.id)} onSelect={() => setSelectedJob(job)} /> : <JobRow key={job.id} job={job} onFeedback={handleFeedback} />)}</div>
          )}
        </div>
        {desktop && (selectedJob ? <JobDetailsPanel job={selectedJob} initialAction={focusAction} onFeedback={handleFeedback} onClose={closeDetails} /> : <aside className="sticky top-20 rounded-lg border border-dashed p-10 text-center text-sm text-muted-foreground">选择左侧岗位查看完整详情</aside>)}
      </div>
      <PreferencesDrawer open={drawerOpen} onOpenChange={changeDrawer} />
    </div>
  )
}
