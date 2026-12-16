import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  isExperienceEligible,
  isFreshEligible,
  isJobEligible,
  isLocationEligible,
  isRoleEligible,
  isSalaryEligible,
} from './jobEligibility'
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
  // 旧偏好/API 里的猎聘城市码与空白名字规范化成城市名，和 collector 的规范一致
  assert.equal(isLocationEligible({ title: '数据分析师', location: '深圳·南山', description: '' }, ['050090']), true)
  assert.equal(isLocationEligible({ title: '数据分析师', location: '上海', description: '' }, [' 上海 ']), true)
  assert.equal(isLocationEligible({ title: '数据分析师', location: '深圳·南山', description: '' }, ['999999']), false)
})

test('排除关键词优先于目标职能，地点与职能同时满足才算合格', () => {
  assert.equal(isJobEligible({ title: '数据分析师（销售）', location: '上海', description: '' }, PREFS), false)
  assert.equal(isJobEligible({ title: '数据分析师', location: '深圳、北京', description: '' }, PREFS), false)
  assert.equal(isJobEligible({ title: '数据分析师', location: '上海', description: '' }, PREFS), true)
})

test('薪资下限、经验门槛、120 天时效与列表过滤使用同一判定', () => {
  const job = { title: '数据分析师', location: '上海', description: '', salaryMax: 25000, postedAt: '2026-08-18' }
  const now = new Date(2026, 11, 16, 12)
  // 薪资缺失/面议放行；明确低于下限拒绝；边界相等通过；0/下限为空不限制
  assert.equal(isSalaryEligible({ ...job, salaryMax: null }, PREFS), true)
  assert.equal(isSalaryEligible({ ...job, salaryMax: undefined }, PREFS), true)
  assert.equal(isSalaryEligible({ ...job, salaryMax: 24999 }, PREFS), false)
  assert.equal(isSalaryEligible({ ...job, salaryMax: 25000 }, PREFS), true)
  assert.equal(isSalaryEligible({ ...job, salaryMax: 1000 }, { ...PREFS, salaryMin: null }), true)
  assert.equal(isSalaryEligible({ ...job, salaryMax: 1000 }, { ...PREFS, salaryMin: 0 }), true)

  // 岗位最低要求 > 我的年限才拒绝；经验不限/提取不到放行；0 年有效
  const mineTwo = { ...PREFS, experienceMin: 2 }
  assert.equal(isExperienceEligible({ ...job, description: '要求3年以上经验' }, mineTwo), false)
  assert.equal(isExperienceEligible({ ...job, description: '要求2年以上经验' }, mineTwo), true)
  assert.equal(isExperienceEligible({ ...job, description: '1-3年经验' }, mineTwo), true)
  assert.equal(isExperienceEligible({ ...job, description: '经验不限' }, mineTwo), true)
  assert.equal(isExperienceEligible({ ...job, description: '2020-2023年负责项目' }, mineTwo), true)
  assert.equal(isExperienceEligible({ ...job, description: '1年以上经验' }, { ...PREFS, experienceMin: 0 }), false)
  assert.equal(isExperienceEligible({ ...job, description: '3年以上经验' }, { ...PREFS, experienceMin: 3 }), true)
  // 采集时落库的结构化年限优先于 JD；0 明确表示不限/应届，不能回退 JD 的「优先」误杀
  assert.equal(isExperienceEligible({ ...job, description: '任职要求：3年以上优先', minExperienceYears: 3 }, mineTwo), false)
  assert.equal(isExperienceEligible({ ...job, description: '3年以上经验', minExperienceYears: 0 }, mineTwo), true)
  assert.equal(isExperienceEligible({ ...job, description: '3年以上经验', minExperienceYears: null }, mineTwo), false)

  // 120 天边界按日历日；缺失/非法日期放行
  assert.equal(isFreshEligible({ ...job, postedAt: '2026-08-18' }, now), true)
  assert.equal(isFreshEligible({ ...job, postedAt: '2026-08-17' }, now), false)
  assert.equal(isFreshEligible({ ...job, postedAt: new Date(2026, 7, 18) }, now), true)
  assert.equal(isFreshEligible({ ...job, postedAt: '2026-02-30' }, now), true)
  assert.equal(isFreshEligible({ ...job, postedAt: null }, now), true)

  assert.equal(isJobEligible({ ...job, description: '3年以上经验' }, { ...mineTwo }), false)
  assert.equal(isJobEligible({ ...job, salaryMax: 20000 }, { ...mineTwo }), false)
  assert.equal(isJobEligible({ ...job, postedAt: '2026-01-01' }, { ...mineTwo }), false)
  assert.equal(isJobEligible({ ...job, description: '1-3年经验' }, { ...mineTwo, experienceMin: 3 }, now), true)
})
