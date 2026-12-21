import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  BOSS_BROWSER_OPTIONS,
  COLLECTOR_NUMBER_LIMITS,
  DEFAULT_BOSS_SETTINGS,
  bossBrowserLabel,
  collectorDraftToPayload,
  collectorToDraft,
  isBossBrowser,
  isValidBossCity,
  parseCityList,
  validateCollectorSettings,
} from '../src/lib/collectorSettingsRules'
import type { CollectorSettings } from '../src/types'

function collector(overrides: Partial<CollectorSettings> = {}): CollectorSettings {
  return {
    enabled: true,
    cities: ['020'],
    pageSize: 40,
    maxPagesPerKeyword: 3,
    searchIntervalSec: 2,
    detailIntervalSec: 4,
    detailCapPerRun: 100,
    ...DEFAULT_BOSS_SETTINGS,
    ...overrides,
  }
}

test('BOSS 默认值与契约一致，浏览器选项完整', () => {
  assert.deepEqual(DEFAULT_BOSS_SETTINGS, {
    bossEnabled: true,
    bossBrowser: 'auto',
    bossCities: ['上海'],
    bossMaxPagesPerKeyword: 3,
    bossDetailCapPerRun: 15,
  })
  assert.deepEqual(BOSS_BROWSER_OPTIONS.map((option) => option.value), ['auto', 'edge', 'chrome'])
  assert.equal(isBossBrowser('auto'), true)
  assert.equal(isBossBrowser('edge'), true)
  assert.equal(isBossBrowser('chrome'), true)
  assert.equal(isBossBrowser('safari'), false)
  assert.equal(isBossBrowser(undefined), false)
  assert.match(bossBrowserLabel('edge'), /Edge/)
})

test('城市解析：中英文逗号分隔、去空白、去重', () => {
  assert.deepEqual(parseCityList(' 上海, 杭州，101020100 ,, 上海 '), ['上海', '杭州', '101020100'])
  assert.deepEqual(parseCityList(' , '), [])
  assert.equal(isValidBossCity('上海'), true)
  assert.equal(isValidBossCity('101020100'), true)
  assert.equal(isValidBossCity('010'), false)
  assert.equal(isValidBossCity('12345'), false)
  assert.equal(isValidBossCity('  '), false)
  // 「远程」不是 BOSS 可搜索城市；英文/中英混合也不是受支持的城市名。
  assert.equal(isValidBossCity('远程'), false)
  assert.equal(isValidBossCity('remote'), false)
  assert.equal(isValidBossCity('Shanghai'), false)
  assert.equal(isValidBossCity('上海abc'), false)
})

test('草稿转 payload：5 个新字段随保存提交，城市拆成数组', () => {
  const settings = collector({ bossBrowser: 'edge', bossCities: ['上海', '杭州', '101020100'], bossMaxPagesPerKeyword: 5, bossDetailCapPerRun: 30 })
  const draft = collectorToDraft(settings)
  assert.equal(draft.bossEnabled, true)
  assert.equal(draft.bossBrowser, 'edge')
  assert.equal(draft.bossCities, '上海, 杭州, 101020100')
  assert.equal(draft.bossMaxPagesPerKeyword, '5')
  assert.equal(draft.bossDetailCapPerRun, '30')

  const { payload, problems } = collectorDraftToPayload(draft)
  assert.deepEqual(problems, [])
  assert.deepEqual(payload, settings)
  assert.deepEqual(payload.bossCities, ['上海', '杭州', '101020100'])
  assert.equal(payload.bossBrowser, 'edge')
  assert.equal(payload.bossEnabled, true)
})

test('BOSS 关闭时仍校验并保留值，payload 带上 bossEnabled=false', () => {
  const draft = { ...collectorToDraft(collector()), bossEnabled: false, bossCities: '上海', bossMaxPagesPerKeyword: '3', bossDetailCapPerRun: '15' }
  const { payload, problems } = collectorDraftToPayload(draft)
  assert.deepEqual(problems, [])
  assert.equal(payload.bossEnabled, false)
  assert.deepEqual(payload.bossCities, ['上海'])

  const invalid = collectorDraftToPayload({ ...draft, bossCities: ' ', bossMaxPagesPerKeyword: '11', bossDetailCapPerRun: '0' })
  assert.ok(invalid.problems.some((problem) => problem.includes('BOSS 备用搜索城市至少填 1 个')))
  assert.ok(invalid.problems.some((problem) => problem.includes('BOSS 每个关键词最多翻页需为 1–10 的整数')))
  assert.ok(invalid.problems.some((problem) => problem.includes('BOSS 单轮详情配额需为 1–200 的整数')))
})

test('BOSS 数值范围与城市码格式校验：1..10、1..200、中文名或 9 位码', () => {
  const base = collectorToDraft(collector())
  const cases: { patch: Record<string, string>; expect: string }[] = [
    { patch: { bossMaxPagesPerKeyword: '0' }, expect: 'BOSS 每个关键词最多翻页需为 1–10 的整数' },
    { patch: { bossMaxPagesPerKeyword: '11' }, expect: 'BOSS 每个关键词最多翻页需为 1–10 的整数' },
    { patch: { bossMaxPagesPerKeyword: '2.5' }, expect: 'BOSS 每个关键词最多翻页需为 1–10 的整数' },
    { patch: { bossDetailCapPerRun: '0' }, expect: 'BOSS 单轮详情配额需为 1–200 的整数' },
    { patch: { bossDetailCapPerRun: '201' }, expect: 'BOSS 单轮详情配额需为 1–200 的整数' },
    { patch: { bossDetailCapPerRun: '' }, expect: 'BOSS 单轮详情配额需为 1–200 的整数' },
    { patch: { bossCities: '010' }, expect: 'BOSS 城市「010」无效' },
    { patch: { bossCities: '上海, 12345' }, expect: 'BOSS 城市「12345」无效' },
  ]
  for (const { patch, expect } of cases) {
    const { problems } = collectorDraftToPayload({ ...base, ...patch })
    assert.ok(problems.some((problem) => problem.includes(expect)), `期望包含「${expect}」，实际：${problems.join(' / ')}`)
  }
  // 边界值合法：1、10、200 与 9 位城市码。
  const boundary = collectorDraftToPayload({ ...base, bossMaxPagesPerKeyword: '10', bossDetailCapPerRun: '200', bossCities: '101020100' })
  assert.deepEqual(boundary.problems, [])
  assert.deepEqual(boundary.payload.bossCities, ['101020100'])
  assert.equal(COLLECTOR_NUMBER_LIMITS.bossMaxPagesPerKeyword.min, 1)
  assert.equal(COLLECTOR_NUMBER_LIMITS.bossMaxPagesPerKeyword.max, 10)
  assert.equal(COLLECTOR_NUMBER_LIMITS.bossDetailCapPerRun.min, 1)
  assert.equal(COLLECTOR_NUMBER_LIMITS.bossDetailCapPerRun.max, 200)
})

test('旧后端/旧存档缺 BOSS 字段时按默认值回填，不崩', () => {
  const legacy = {
    enabled: true,
    cities: ['010', '020'],
    pageSize: 40,
    maxPagesPerKeyword: 3,
    searchIntervalSec: 2,
    detailIntervalSec: 4,
    detailCapPerRun: 100,
  } as unknown as CollectorSettings
  const draft = collectorToDraft(legacy)
  assert.equal(draft.bossEnabled, true)
  assert.equal(draft.bossBrowser, 'auto')
  assert.equal(draft.bossCities, '上海')
  assert.equal(draft.bossMaxPagesPerKeyword, '3')
  assert.equal(draft.bossDetailCapPerRun, '15')
  assert.equal(draft.cities, '010, 020')
})

test('Demo 保存校验（validateCollectorSettings）覆盖 5 个 BOSS 字段与既有字段', () => {
  assert.deepEqual(validateCollectorSettings(collector()), [])
  assert.deepEqual(validateCollectorSettings(collector({ bossCities: ['101020100', '杭州'] })), [])

  const emptyBossCities = validateCollectorSettings(collector({ bossCities: [] }))
  assert.ok(emptyBossCities.some((problem) => problem.startsWith('bossCities:')))
  assert.ok(validateCollectorSettings(collector({ bossCities: [' '] })).some((problem) => problem.startsWith('bossCities:')))
  assert.ok(validateCollectorSettings(collector({ bossCities: ['010'] })).some((problem) => problem.startsWith('bossCities:')))

  const badBrowser = validateCollectorSettings(collector({ bossBrowser: 'safari' as CollectorSettings['bossBrowser'] }))
  assert.ok(badBrowser.some((problem) => problem.startsWith('bossBrowser:')))

  assert.ok(validateCollectorSettings(collector({ bossMaxPagesPerKeyword: 0 })).some((problem) => problem.startsWith('bossMaxPagesPerKeyword:')))
  assert.ok(validateCollectorSettings(collector({ bossMaxPagesPerKeyword: 11 })).some((problem) => problem.startsWith('bossMaxPagesPerKeyword:')))
  assert.ok(validateCollectorSettings(collector({ bossMaxPagesPerKeyword: 2.5 })).some((problem) => problem.startsWith('bossMaxPagesPerKeyword:')))
  assert.ok(validateCollectorSettings(collector({ bossDetailCapPerRun: 0 })).some((problem) => problem.startsWith('bossDetailCapPerRun:')))
  assert.ok(validateCollectorSettings(collector({ bossDetailCapPerRun: 201 })).some((problem) => problem.startsWith('bossDetailCapPerRun:')))
  assert.ok(validateCollectorSettings(collector({ bossEnabled: 'yes' as unknown as boolean })).some((problem) => problem.startsWith('bossEnabled:')))

  // 既有字段校验不回归。
  const legacyInvalid = validateCollectorSettings(collector({ cities: [], pageSize: 0, detailCapPerRun: 501 }))
  assert.ok(legacyInvalid.some((problem) => problem.startsWith('cities:')))
  assert.ok(legacyInvalid.some((problem) => problem.startsWith('pageSize:')))
  assert.ok(legacyInvalid.some((problem) => problem.startsWith('detailCapPerRun:')))
})
