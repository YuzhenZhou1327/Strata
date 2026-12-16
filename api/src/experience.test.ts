import assert from 'node:assert/strict'
import { test } from 'node:test'
import { extractMinYears } from './experience'

test('年限提取：范围取下限、年以上/及以上/或以上，支持空格与连接符', () => {
  assert.equal(extractMinYears('3-5年工作经验'), 3)
  assert.equal(extractMinYears('要求 5 年以上经验'), 5)
  assert.equal(extractMinYears('3年及以上相关经验'), 3)
  assert.equal(extractMinYears('2 年或以上'), 2)
  assert.equal(extractMinYears('0-2年，可接受应届'), 0)
  assert.equal(extractMinYears('1至3年经验'), 1)
  assert.equal(extractMinYears('3~5年经验'), 3)
})

test('年限提取：只认 1–2 位且 0–40，跳过四位年份与越界范围', () => {
  assert.equal(extractMinYears('2020-2023年期间负责项目'), null)
  assert.equal(extractMinYears('毕业于2021年，负责产品设计'), null)
  assert.equal(extractMinYears('41年以上经验'), null)
  assert.equal(extractMinYears('5-3年经验'), null)
  assert.equal(extractMinYears('100年经验'), null)
  assert.equal(extractMinYears('40年以上经验'), 40)
})

test('年限提取：按中英文标点分句，偏好/加分整句跳过，多命中取最大下限', () => {
  assert.equal(extractMinYears('1-3年经验；3年以上优先'), 1)
  assert.equal(extractMinYears('1-3年经验，5年以上者加分'), 1)
  assert.equal(extractMinYears('1-3年经验.5年以上 preferred'), 1)
  assert.equal(extractMinYears('1-3年经验，5年以上更佳！'), 1)
  assert.equal(extractMinYears('1-3年经验,5年以上plus'), 1)
  assert.equal(extractMinYears('2年以上经验\n5年以上经验'), 5)
  assert.equal(extractMinYears('3-5年经验，2年及以上经验，1年经验'), 3)
  assert.equal(extractMinYears('2年经验（prefer 3年）'), null)
})

test('年限提取：明确无经验要求短语整段返回 null（忽略空格）', () => {
  for (const phrase of ['经验不限', '工作经验不限', '不限经验', '不限工作经验', '无经验要求', '无工作经验要求', '无需经验', '无需工作经验']) {
    assert.equal(extractMinYears(`岗位要求：${phrase}，3年以上经验也可`), null, phrase)
  }
  assert.equal(extractMinYears('经验 不限，负责产品'), null)
  assert.equal(extractMinYears(''), null)
  assert.equal(extractMinYears('负责产品规划与用户研究'), null)
})
