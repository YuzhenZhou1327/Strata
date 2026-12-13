import assert from 'node:assert/strict'
import { test } from 'node:test'
import { belongsToTab, filterJobs } from '../src/lib/jobFilters'
import type { JobWithStatus } from '../src/types'

function job(id: string, status: JobWithStatus['status'], title = '岗位'): JobWithStatus {
  return { id, status, title, company: '公司', location: '上海', collectedAt: '2026-12-10T00:00:00Z' } as JobWithStatus
}

test('推荐岗位仅含未打标岗位，当次反馈以来源 Tab 暂存', () => {
  const fresh = job('1', 'new')
  const interested = job('2', 'interested')
  assert.equal(belongsToTab(fresh, 'recommended'), true)
  assert.equal(belongsToTab(interested, 'recommended'), false)
  const held = new Map([['1', 'recommended']])
  assert.equal(belongsToTab({ ...fresh, status: 'interested' }, 'recommended', held), true)
  assert.equal(belongsToTab({ ...fresh, status: 'interested' }, 'interested', held), false)
})

test('瞬时筛选只匹配标题公司、城市与采集时间', () => {
  const rows = [job('1', 'new', 'AI 产品经理'), { ...job('2', 'new', '数据分析师'), company: '远端公司', location: '远程', collectedAt: '2026-11-01T00:00:00Z' } as JobWithStatus]
  assert.deepEqual(filterJobs(rows, { query: 'AI', city: 'all', range: 'all' }).map((row) => row.id), ['1'])
  assert.deepEqual(filterJobs(rows, { query: '远端', city: '远程', range: 'all' }).map((row) => row.id), ['2'])
  assert.deepEqual(filterJobs(rows, { query: '', city: 'all', range: '30' }, new Date('2026-12-12T00:00:00Z')).map((row) => row.id), ['1'])
  const older = [rows[1]]
  assert.deepEqual(filterJobs(older, { query: '', city: 'all', range: '7' }, new Date('2026-12-12T00:00:00Z')), [])
  assert.deepEqual(filterJobs(older, { query: '', city: 'all', range: 'all' }, new Date('2026-12-12T00:00:00Z')).map((row) => row.id), ['2'])
})
