import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Lightbulb, LoaderCircle, Plus, Search, X } from 'lucide-react'
import { InspirationEditor } from '@/components/inspiration/InspirationEditor'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { deleteInspiration, listInspirations, saveInspiration } from '@/lib/inspirationApi'
import { cn, uuid } from '@/lib/utils'
import type { Inspiration } from '@/types'

type SaveState = 'idle' | 'saving' | 'saved' | 'error'
type Draft = {
  id: string
  title: string
  content: Record<string, unknown>
  version?: number
  dirty: boolean
  state: SaveState
  errorMessage?: string
  conflict?: Inspiration
  editorRevision?: number
}

const EMPTY_DOC = { type: 'doc', content: [{ type: 'paragraph' }] }

function textOf(node: unknown): string {
  if (!node || typeof node !== 'object') return ''
  const value = node as { type?: unknown; text?: unknown; content?: unknown }
  if (typeof value.text === 'string') return value.text
  const children = Array.isArray(value.content) ? value.content : []
  return children.map(textOf).filter(Boolean).join(value.type === 'doc' ? ' ' : '')
}

function displayTitle(draft: Draft) {
  return draft.title.trim() || '无标题灵感'
}

function displayTime(value: string) {
  const date = new Date(value)
  const now = new Date()
  const sameDay = date.toDateString() === now.toDateString()
  const yesterday = new Date(now)
  yesterday.setDate(now.getDate() - 1)
  const time = date.toTimeString().slice(0, 5)
  if (sameDay) return `今天 ${time}`
  if (date.toDateString() === yesterday.toDateString()) return `昨天 ${time}`
  return date.toLocaleDateString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' })
}

function sortItems(items: Inspiration[]) {
  return [...items].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id))
}

export default function InspirationsPage() {
  const navigate = useNavigate()
  const [items, setItems] = useState<Inspiration[]>([])
  const [drafts, setDrafts] = useState<Record<string, Draft>>({})
  const draftsRef = useRef<Record<string, Draft>>({})
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [search, setSearch] = useState('')
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [conflictId, setConflictId] = useState<string | null>(null)
  const [conflictSaving, setConflictSaving] = useState(false)
  const [pendingNavigation, setPendingNavigation] = useState<string | null>(null)
  const [leaveSaving, setLeaveSaving] = useState(false)
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>())
  const chains = useRef(new Map<string, Promise<void>>())
  const revisions = useRef(new Map<string, number>())
  const deleted = useRef(new Set<string>())
  const conflictCopies = useRef(new Map<string, string>())

  const updateDraft = useCallback((id: string, patch: Partial<Draft>) => {
    const current = draftsRef.current[id]
    if (!current) return
    draftsRef.current = { ...draftsRef.current, [id]: { ...current, ...patch } }
    setDrafts(draftsRef.current)
  }, [])

  const saveNow = useCallback((id: string) => {
    if (deleted.current.has(id)) return Promise.resolve()
    clearTimeout(timers.current.get(id))
    const previous = chains.current.get(id) ?? Promise.resolve()
    const next = previous.catch(() => undefined).then(async () => {
      const draft = draftsRef.current[id]
      if (!draft?.dirty || deleted.current.has(id)) return
      if (draft.version === undefined && !draft.title.trim() && !textOf(draft.content).trim()) {
        updateDraft(id, { dirty: false, state: 'idle' })
        return
      }
      const revision = revisions.current.get(id) ?? 0
      updateDraft(id, { state: 'saving', errorMessage: undefined })
      try {
        const saved = await saveInspiration({
          id,
          title: draft.title,
          content: draft.content,
          expectedVersion: draft.version,
        })
        if (deleted.current.has(id)) return
        const stillDirty = (revisions.current.get(id) ?? 0) !== revision
        updateDraft(id, {
          version: saved.version,
          dirty: stillDirty,
          state: stillDirty ? 'saving' : 'saved',
        })
        setItems((current) => sortItems([
          saved,
          ...current.filter((item) => item.id !== id),
        ]))
      } catch (cause) {
        if (deleted.current.has(id)) return
        const error = cause as Error & { status?: number; current?: Inspiration }
        if (error.status === 409) {
          updateDraft(id, {
            dirty: true,
            state: 'error',
            errorMessage: '检测到其他更新，本地内容仍保留，请先处理版本冲突',
            conflict: error.current,
          })
        } else {
          updateDraft(id, { state: 'error', errorMessage: error.message })
        }
      }
    })
    chains.current.set(id, next)
    return next
  }, [updateDraft])

  const markDirty = useCallback((id: string, patch: Partial<Draft>) => {
    revisions.current.set(id, (revisions.current.get(id) ?? 0) + 1)
    updateDraft(id, { ...patch, dirty: true, state: 'saving' })
    clearTimeout(timers.current.get(id))
    timers.current.set(id, setTimeout(() => void saveNow(id), 600))
  }, [saveNow, updateDraft])

  useEffect(() => {
    void (async () => {
      try {
        const rows = await listInspirations()
        const next = { ...Object.fromEntries(rows.map((row) => [row.id, {
          id: row.id,
          title: row.title,
          content: row.content,
          version: row.version,
          dirty: false,
          state: 'saved' as SaveState,
        }])), ...draftsRef.current }
        draftsRef.current = next
        setDrafts(next)
        setItems((current) => {
          const merged = new Map(rows.filter((row) => !deleted.current.has(row.id)).map((row) => [row.id, row]))
          for (const item of current) {
            if (deleted.current.has(item.id)) continue
            const existing = merged.get(item.id)
            if (!existing || existing.updatedAt < item.updatedAt) merged.set(item.id, item)
          }
          return sortItems([...merged.values()])
        })
        setSelectedId((current) => current ?? rows[0]?.id ?? null)
      } catch (cause) {
        setLoadError(cause instanceof Error ? cause.message : '灵感读取失败')
      } finally {
        setLoading(false)
      }
    })()
  }, [])

  useEffect(() => {
    const handleLink = (event: MouseEvent) => {
      const anchor = (event.target as HTMLElement).closest('a[href]') as HTMLAnchorElement | null
      if (!anchor || anchor.target === '_blank') return
      const hasUnsaved = Object.values(draftsRef.current).some((draft) => draft.dirty)
      if (!hasUnsaved) return
      event.preventDefault()
      event.stopPropagation()
      setPendingNavigation(anchor.href)
    }
    const handleUnload = (event: BeforeUnloadEvent) => {
      if (Object.values(draftsRef.current).some((draft) => draft.dirty)) {
        event.preventDefault()
        event.returnValue = ''
      }
    }
    document.addEventListener('click', handleLink, true)
    window.addEventListener('beforeunload', handleUnload)
    return () => {
      document.removeEventListener('click', handleLink, true)
      window.removeEventListener('beforeunload', handleUnload)
    }
  }, [])

  const selectDraft = (id: string) => {
    const current = selectedId ? draftsRef.current[selectedId] : null
    if (current?.dirty) void saveNow(current.id)
    setSelectedId(id)
  }

  const newDraft = () => {
    const existing = Object.values(draftsRef.current).find((draft) => !draft.dirty && !draft.title.trim() && !textOf(draft.content).trim())
    if (existing) {
      setSelectedId(existing.id)
      return
    }
    const id = uuid()
    const draft: Draft = { id, title: '', content: EMPTY_DOC, dirty: false, state: 'idle' }
    draftsRef.current = { ...draftsRef.current, [id]: draft }
    setDrafts(draftsRef.current)
    setSelectedId(id)
  }

  const deleteCurrent = async () => {
    if (!confirmDelete || deleting) return
    const id = confirmDelete
    const draft = draftsRef.current[id]
    setDeleting(true)
    deleted.current.add(id)
    clearTimeout(timers.current.get(id))
    try {
      const isBlankPlaceholder = draft && !draft.dirty && draft.version === undefined && !draft.title.trim() && !textOf(draft.content).trim()
      if (!isBlankPlaceholder) {
        await (chains.current.get(id) ?? Promise.resolve()).catch(() => undefined)
        await deleteInspiration(id)
      }
      const remaining = items.filter((item) => item.id !== id)
      setItems(remaining)
      const { [id]: _removed, ...rest } = draftsRef.current
      draftsRef.current = rest
      setDrafts(rest)
      setConfirmDelete(null)
      if (selectedId === id) setSelectedId(remaining[0]?.id ?? null)
    } catch {
      deleted.current.delete(id)
      setLoadError('删除失败，原条目和内容仍保留，请重试。')
    } finally {
      setDeleting(false)
    }
  }

  const loadRemoteConflict = async () => {
    if (!conflictId || conflictSaving) return
    const draft = draftsRef.current[conflictId]
    if (!draft?.conflict) return
    setConflictSaving(true)
    try {
      await (chains.current.get(conflictId) ?? Promise.resolve()).catch(() => undefined)
      const current = draftsRef.current[conflictId]
      if (!current?.conflict) return
      const copyId = conflictCopies.current.get(conflictId) ?? uuid()
      const previousCopy = draftsRef.current[copyId]
      const copy = await saveInspiration({
        id: copyId,
        title: `${current.title || '无标题灵感'}（本地副本）`,
        content: current.content,
        expectedVersion: previousCopy?.version,
      })
      conflictCopies.current.set(conflictId, copyId)
      draftsRef.current = { ...draftsRef.current, [copyId]: { ...copy, dirty: false, state: 'saved' } }
      setDrafts(draftsRef.current)
      setItems((currentItems) => sortItems([copy, ...currentItems.filter((item) => item.id !== copyId)]))
      const remote = current.conflict
      updateDraft(conflictId, {
        title: remote.title,
        content: remote.content,
        version: remote.version,
        dirty: false,
        state: 'saved',
        errorMessage: undefined,
        conflict: undefined,
        editorRevision: (current.editorRevision ?? 0) + 1,
      })
      setItems((currentItems) => currentItems.map((item) => item.id === conflictId ? remote : item))
      setConflictId(null)
    } catch (cause) {
      setLoadError(cause instanceof Error ? cause.message : '远端版本加载失败，本地内容仍保留。')
    } finally {
      setConflictSaving(false)
    }
  }

  const overwriteConflict = async () => {
    if (!conflictId || conflictSaving) return
    const draft = draftsRef.current[conflictId]
    if (!draft?.conflict) return
    setConflictSaving(true)
    try {
      await (chains.current.get(conflictId) ?? Promise.resolve()).catch(() => undefined)
      const current = draftsRef.current[conflictId]
      if (!current?.conflict) return
      const saved = await saveInspiration({
        id: conflictId,
        title: current.title,
        content: current.content,
        expectedVersion: current.conflict.version,
      })
      updateDraft(conflictId, {
        version: saved.version,
        dirty: false,
        state: 'saved',
        errorMessage: undefined,
        conflict: undefined,
        editorRevision: (current.editorRevision ?? 0) + 1,
      })
      setItems((currentItems) => sortItems([saved, ...currentItems.filter((item) => item.id !== conflictId)]))
      setConflictId(null)
    } catch (cause) {
      const error = cause as Error & { status?: number; current?: Inspiration }
      if (error.status === 409 && error.current) updateDraft(conflictId, { conflict: error.current })
      setLoadError('覆盖失败，本地内容和远端版本仍保留，请重新确认。')
    } finally {
      setConflictSaving(false)
    }
  }

  const leaveAfterRetry = async () => {
    setLeaveSaving(true)
    const ids = Object.values(draftsRef.current).filter((draft) => draft.dirty).map((draft) => draft.id)
    await Promise.all(ids.map((id) => saveNow(id)))
    const failed = ids.some((id) => draftsRef.current[id]?.state === 'error')
    setLeaveSaving(false)
    if (failed) {
      setPendingNavigation(null)
      return
    }
    if (pendingNavigation) navigate(pendingNavigation)
  }

  const discardAndLeave = () => {
    for (const draft of Object.values(draftsRef.current)) {
      if (draft.dirty) updateDraft(draft.id, { dirty: false, state: 'saved' })
    }
    if (pendingNavigation) navigate(pendingNavigation)
  }

  const selected = selectedId ? drafts[selectedId] : null
  const activeConflict = conflictId ? drafts[conflictId] : null
  const filtered = items.filter((item) => {
    const draft = drafts[item.id]
    const query = search.trim().toLowerCase()
    return !query || `${draft?.title ?? item.title}\n${textOf(draft?.content ?? item.content)}`.toLowerCase().includes(query)
  })

  return (
    <div className="hidden h-[calc(100vh-7rem)] flex-col gap-4 md:flex">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-[22px] font-semibold tracking-[-0.02em]">灵感库</h2>
          <p className="mt-1 text-sm text-muted-foreground">随手记下准备中的想法与表达</p>
        </div>
        <Button onClick={newDraft}><Plus />新建灵感</Button>
      </div>
      <div className="flex items-center justify-between text-sm">
        <span className="font-medium">全部灵感 {items.length}</span>
        <span className="text-xs text-muted-foreground">仅桌面端</span>
      </div>
      {loadError && <p role="alert" className="text-sm text-destructive">{loadError}</p>}
      {Object.values(drafts).some((draft) => draft.state === 'error') && (
        <div className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-800">
          有条灵感保存失败，内容仍保留。打开对应条目可重试，不会覆盖较新的修改。
        </div>
      )}

      <div className="flex min-h-0 flex-1 rounded-lg border bg-white">
        <aside className="flex w-[clamp(240px,24vw,280px)] shrink-0 flex-col border-r">
          <div className="relative border-b p-3">
            <Search className="pointer-events-none absolute top-1/2 left-6 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input aria-label="搜索灵感" className="pl-8" placeholder="搜索灵感…" value={search} onChange={(event) => setSearch(event.target.value)} />
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto">
            {loading ? (
              <p className="p-4 text-sm text-muted-foreground">加载中…</p>
            ) : filtered.length === 0 ? (
              <div className="p-6 text-center text-sm text-muted-foreground">
                {items.length === 0 ? '还没有灵感' : '没有找到相关灵感'}
                {search && <button type="button" className="mt-2 block w-full text-primary" onClick={() => setSearch('')}>清除搜索</button>}
              </div>
            ) : filtered.map((item) => {
              const draft = drafts[item.id]
              return (
                <button
                  key={item.id}
                  type="button"
                  className={cn(
                    'block w-full border-b px-4 py-3 text-left transition-colors hover:bg-slate-50',
                    selectedId === item.id && 'border-l-2 border-l-primary bg-accent',
                  )}
                  onClick={() => selectDraft(item.id)}
                >
                  <span className="block truncate text-[15px] font-semibold">{displayTitle(draft ?? item)}</span>
                  <span className="mt-1 line-clamp-2 text-[13px] text-muted-foreground">{textOf(draft?.content ?? item.content) || '暂无正文'}</span>
                  <span className="mt-1.5 block text-xs text-muted-foreground">{displayTime(item.updatedAt)}</span>
                  {draft?.state === 'error' && <span className="mt-1 block text-xs text-amber-700">保存失败 · 打开后可重试</span>}
                </button>
              )
            })}
          </div>
        </aside>

        <section className="flex min-h-0 min-w-0 flex-1">
          {Object.values(drafts).map((draft) => (
            <div key={`${draft.id}:${draft.editorRevision ?? 0}`} className={cn('mx-auto flex h-full min-h-0 w-full max-w-[808px] flex-col px-6 py-8', selectedId !== draft.id && 'hidden')}>
              <InspirationEditor
                inspirationId={draft.id}
                title={draft.title}
                content={draft.content}
                state={draft.state}
                errorMessage={draft.errorMessage}
                hasConflict={Boolean(draft.conflict)}
                autoFocus={!draft.title && !textOf(draft.content)}
                onTitleChange={(value) => markDirty(draft.id, { title: value })}
                onContentChange={(value) => markDirty(draft.id, { content: value })}
                onRetry={() => { if (draft.conflict) setConflictId(draft.id); else void saveNow(draft.id) }}
                onDelete={() => setConfirmDelete(draft.id)}
              />
            </div>
          ))}
          {!selected && (
            <div className="flex h-full flex-col items-center justify-center p-8 text-center">
              <Lightbulb className="size-7 text-muted-foreground" />
              <p className="mt-3 text-base font-semibold">还没有灵感</p>
              <p className="mt-1 text-sm text-muted-foreground">先记下一句话，标题可以晚点再想。</p>
              <Button className="mt-4" onClick={newDraft}><Plus />新建灵感</Button>
            </div>
          )}
        </section>
      </div>

      <AlertDialog open={confirmDelete !== null} onOpenChange={(open) => { if (!open) setConfirmDelete(null) }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>删除这条灵感？</AlertDialogTitle>
            <AlertDialogDescription>删除后无法恢复。{confirmDelete ? displayTitle(drafts[confirmDelete]) : ''}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>取消</AlertDialogCancel>
            <AlertDialogAction className="bg-destructive text-white hover:bg-destructive/90" disabled={deleting} onClick={() => void deleteCurrent()}>
              {deleting ? <LoaderCircle className="animate-spin" /> : <X />}删除
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={activeConflict !== null} onOpenChange={(open) => { if (!open) setConflictId(null) }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>检测到其他更新</AlertDialogTitle>
            <AlertDialogDescription>
              远端版本为 v{activeConflict?.conflict?.version}：{activeConflict?.conflict?.title || '无标题灵感'}。本地未保存内容仍保留，普通重试不会覆盖远端。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="max-h-48 overflow-y-auto rounded-md bg-muted p-3 text-sm whitespace-pre-wrap">
            {textOf(activeConflict?.conflict?.content) || '远端暂无正文'}
          </div>
          <AlertDialogFooter className="flex-col-reverse sm:flex-row sm:justify-end">
            <Button variant="ghost" disabled={conflictSaving} onClick={() => setConflictId(null)}>继续编辑</Button>
            <Button variant="outline" disabled={conflictSaving} onClick={() => void loadRemoteConflict()}>加载远端并保留本地副本</Button>
            <Button disabled={conflictSaving} onClick={() => void overwriteConflict()}>用我的内容覆盖远端</Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={pendingNavigation !== null} onOpenChange={(open) => { if (!open) setPendingNavigation(null) }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>还有内容未同步</AlertDialogTitle>
            <AlertDialogDescription>当前修改仍保留，请重试后离开。</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="flex-col-reverse sm:flex-row sm:justify-end">
            <Button variant="ghost" disabled={leaveSaving} onClick={discardAndLeave}>放弃修改并离开</Button>
            <Button variant="outline" disabled={leaveSaving} onClick={() => setPendingNavigation(null)}>继续编辑</Button>
            <Button disabled={leaveSaving} onClick={() => void leaveAfterRetry()}>{leaveSaving ? '正在重试…' : '重试后离开'}</Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
