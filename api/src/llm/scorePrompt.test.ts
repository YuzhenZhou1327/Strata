import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PROMPT_VERSION, userPrompt, type ScorePrefsInput } from './scorePrompt'

const PREFS: ScorePrefsInput = {
  industries: ['人工智能', '商业化'],
  roles: ['AI 产品经理'],
  locations: ['上海'],
  salaryMin: 25000,
  keywordsInclude: ['Agent'],
  keywordsExclude: ['外包'],
  experienceMin: null,
  backgroundText: '虚构候选人背景',
}

test('目标行业进入评分 Prompt，其他偏好与 JD 保持完整', () => {
  const prompt = userPrompt({ title: '虚构岗位', company: '虚构公司', location: '上海', salaryMin: null, salaryMax: null, description: '虚构 JD' }, PREFS)
  assert.equal(PROMPT_VERSION, 'v1.4')
  assert.match(prompt, /目标行业：人工智能、商业化/)
  assert.match(prompt, /目标职能：AI 产品经理/)
  assert.match(prompt, /关键词（喜）：Agent/)
  assert.match(prompt, /虚构 JD/)
})

test('行业为空时不破坏 Prompt 结构', () => {
  const prompt = userPrompt({ title: '岗位', company: '公司', location: null, salaryMin: null, salaryMax: null, description: null }, { ...PREFS, industries: [] })
  assert.match(prompt, /目标行业：不限/)
})

test('经验字段按我的工作经验年限输出', () => {
  const job = { title: '岗位', company: '公司', location: null, salaryMin: null, salaryMax: null, description: null }
  assert.match(userPrompt(job, { ...PREFS, experienceMin: 3 }), /工作经验年限：3 年/)
  assert.match(userPrompt(job, PREFS), /工作经验年限：未填写/)
})
