import { asc, eq, inArray } from 'drizzle-orm'
import { jobs } from '../../db/schema'
import { db } from './db'

const DEFAULT_DELAY_MS = 1500
const DEFAULT_TIMEOUT_MS = 10_000
const MAX_BODY_BYTES = 2_000_000

const offlinePatterns = [
  /(?:职位|岗位)(?:已|已经)?(?:不存在|下线|关闭|失效|撤下|停止招聘)/,
  /(?:job|position|role)\s+(?:is\s+)?(?:no longer available|not found|has expired|has been closed)/i,
  /no longer accepting applications/i,
]

type Inspection = {
  outcome: 'active' | 'archived' | 'skipped' | 'error'
  evidence: string
}

function visibleText(html: string): string {
  return html
    .replace(/<(script|style|noscript|svg)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim()
}

function offlineEvidence(text: string): string | null {
  for (const pattern of offlinePatterns) {
    const match = pattern.exec(text)
    if (match) return match[0]
  }
  return null
}

async function readLimitedText(response: Response): Promise<string> {
  if (!response.body) return ''
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let bytes = 0
  let text = ''
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    bytes += value.byteLength
    if (bytes > MAX_BODY_BYTES) {
      await reader.cancel()
      throw new Error('RESPONSE_TOO_LARGE')
    }
    text += decoder.decode(value, { stream: true })
  }
  return text + decoder.decode()
}

async function inspectJob(sourceUrl: string, timeoutMs: number): Promise<Inspection> {
  const url = new URL(sourceUrl)
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return { outcome: 'error', evidence: 'INVALID_URL_PROTOCOL' }
  }
  const response = await fetch(url, {
    redirect: 'manual',
    headers: {
      Accept: 'text/html,application/xhtml+xml',
      'User-Agent': 'NextCareer-JobValidator/1.0',
    },
    signal: AbortSignal.timeout(timeoutMs),
  })
  if (response.status === 404 || response.status === 410) {
    await response.body?.cancel()
    return { outcome: 'archived', evidence: `HTTP_${response.status}` }
  }
  if (response.status === 200) {
    const evidence = offlineEvidence(visibleText(await readLimitedText(response)))
    return evidence
      ? { outcome: 'archived', evidence: `PAGE_OFFLINE:${evidence}` }
      : { outcome: 'active', evidence: 'HTTP_200' }
  }
  await response.body?.cancel()
  if (response.status >= 500) return { outcome: 'error', evidence: `HTTP_${response.status}` }
  return { outcome: 'skipped', evidence: `HTTP_${response.status}` }
}

function errorEvidence(error: unknown): string {
  if (error instanceof Error) {
    if (error.name === 'TimeoutError' || error.name === 'AbortError') return 'TIMEOUT'
    if (error.message === 'RESPONSE_TOO_LARGE') return error.message
    if (error instanceof TypeError && error.message.includes('Invalid URL')) return 'INVALID_URL'
  }
  return 'FETCH_ERROR'
}

let running = false

export async function validateJobs(opts: {
  jobIds?: string[]
  delayMs?: number
  timeoutMs?: number
} = {}) {
  if (running) throw new Error('JOB_VALIDATION_BUSY')
  running = true
  try {
    const rows = opts.jobIds
      ? opts.jobIds.length
        ? await db.select().from(jobs).where(inArray(jobs.id, opts.jobIds)).orderBy(asc(jobs.id))
        : []
      : await db.select().from(jobs).orderBy(asc(jobs.id))
    const summary = {
      checked: 0,
      active: 0,
      archived: 0,
      restored: 0,
      stillArchived: 0,
      skipped: 0,
      error: 0,
    }
    const items: { jobId: string; outcome: string; evidence: string }[] = []
    const delayMs = opts.delayMs ?? DEFAULT_DELAY_MS
    const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS

    for (const [index, job] of rows.entries()) {
      let inspection: Inspection
      try {
        inspection = await inspectJob(job.sourceUrl, timeoutMs)
      } catch (error) {
        inspection = { outcome: 'error', evidence: errorEvidence(error) }
      }
      const checkedAt = new Date()
      let outcome: Inspection['outcome'] | 'restored' = inspection.outcome
      if (inspection.outcome === 'archived') {
        await db.update(jobs).set({
          archivedAt: job.archivedAt ?? checkedAt,
          archiveReason: inspection.evidence,
          lastCheckedAt: checkedAt,
        }).where(eq(jobs.id, job.id))
        if (job.archivedAt) summary.stillArchived += 1
        else summary.archived += 1
      } else if (inspection.outcome === 'active') {
        await db.update(jobs).set({
          archivedAt: null,
          archiveReason: null,
          lastCheckedAt: checkedAt,
        }).where(eq(jobs.id, job.id))
        if (job.archivedAt) {
          summary.restored += 1
          outcome = 'restored'
        } else {
          summary.active += 1
        }
      } else {
        await db.update(jobs).set({ lastCheckedAt: checkedAt }).where(eq(jobs.id, job.id))
        summary[inspection.outcome] += 1
      }
      summary.checked += 1
      items.push({ jobId: job.id, outcome, evidence: inspection.evidence })
      if (index < rows.length - 1 && delayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, delayMs))
      }
    }
    return { ...summary, items }
  } finally {
    running = false
  }
}
