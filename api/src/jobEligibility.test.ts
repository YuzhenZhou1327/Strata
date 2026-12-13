import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isJobEligible, isLocationEligible, isRoleEligible } from './jobEligibility'
import type { Prefs } from './scoring'

const PREFS: Prefs = {
  industries: [],
  roles: ['产品经理', '数据分析师'],
  locations: ['上海', '杭州', '远程'],
  salaryMin: 25000,
  keywordsInclude: ['AI', '大模型', 'Agent'],
  keywordsExclude: ['销售', '外包'],
  experienceMin: null,
  backgroundText: null,
}

test('工程类标题不能仅凭 JD 的 AI 关键词通过，目标职能标题保留', () => {
  const algorithm = { title: '大模型算法工程师', location: '上海', description: '负责 AI 和大模型研究' }
  assert.equal(isRoleEligible(algorithm, PREFS), false)
  assert.equal(isRoleEligible({ ...algorithm, title: '数据分析师（算法方向）' }, PREFS), true)
  assert.equal(isRoleEligible({ ...algorithm, title: 'AI 产品经理' }, PREFS), true)
  assert.equal(isRoleEligible({ ...algorithm, title: '商业数据分析师' }, PREFS), true)
  assert.equal(isRoleEligible({ ...algorithm, title: 'Data Analyst' }, PREFS), true)
  assert.equal(isRoleEligible({ ...algorithm, title: '数据分析（内容生态）' }, PREFS), true)
  assert.equal(isRoleEligible({ ...algorithm, title: '资深平台产品' }, PREFS), true)
  assert.equal(isRoleEligible({ ...algorithm, title: 'AI 应用工程师' }, PREFS), false)
  assert.equal(isRoleEligible({ ...algorithm, title: 'AI原生开发工程师' }, { ...PREFS, roles: [...PREFS.roles, 'AI原生'] }), false)
  assert.equal(isRoleEligible({ ...algorithm, title: 'AI 运营' }, PREFS), true)
  assert.equal(isRoleEligible({ title: 'Account Executive, Commercial', location: '上海', description: '负责 AI 产品数据分析' }, PREFS), false)
})

test('地点按当前偏好匹配，多城市只要包含可选城市即可', () => {
  assert.equal(isLocationEligible({ title: '岗位', location: '上海/深圳', description: '' }, PREFS.locations), true)
  assert.equal(isLocationEligible({ title: '岗位', location: '深圳、杭州', description: '' }, PREFS.locations), true)
  assert.equal(isLocationEligible({ title: '岗位', location: '深圳、北京', description: '' }, PREFS.locations), false)
  assert.equal(isLocationEligible({ title: 'Remote 岗位', location: '不限', description: '' }, PREFS.locations), true)
  assert.equal(isLocationEligible({ title: 'Account Executive', location: 'US - Remote', description: '' }, PREFS.locations), false)
  assert.equal(isLocationEligible({ title: '数据分析师', location: '中国 - Remote', description: '' }, PREFS.locations), true)
})

test('排除关键词优先于目标职能，地点与职能同时满足才算合格', () => {
  assert.equal(isJobEligible({ title: '数据分析师（销售）', location: '上海', description: '' }, PREFS), false)
  assert.equal(isJobEligible({ title: '数据分析师', location: '深圳、北京', description: '' }, PREFS), false)
  assert.equal(isJobEligible({ title: '数据分析师', location: '上海', description: '' }, PREFS), true)
})
