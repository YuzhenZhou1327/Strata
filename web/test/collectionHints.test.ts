import assert from 'node:assert/strict'
import { test } from 'node:test'
import { hintsFor } from '../src/lib/collectionHints'
import type { CollectionRun, CollectionSearch, CollectionSource } from '../src/lib/collectionApi'

const LIE_PIN_DISABLED: CollectionSource = { name: '猎聘', kind: 'liepin', status: 'disabled', extracted: 0, error: null }
const LIE_PIN_EMPTY: CollectionSource = { name: '猎聘', kind: 'liepin', status: 'empty', extracted: 0, error: null }
const LIE_PIN_SUCCESS: CollectionSource = { name: '猎聘', kind: 'liepin', status: 'success', extracted: 2, inserted: 2, error: null }

function bossPlan(overrides: Partial<CollectionSearch> = {}): CollectionSearch {
  return {
    keywords: ['产品经理'],
    keywordFallback: false,
    cities: ['上海'],
    cityNames: ['上海'],
    citySource: 'preferences',
    unmappedLocations: [],
    ...overrides,
  }
}

function bossSource(status: CollectionSource['status'], overrides: Partial<CollectionSource> = {}): CollectionSource {
  return { name: 'BOSS直聘', kind: 'boss', status, extracted: 0, error: null, ...overrides }
}

function run(overrides: Partial<CollectionRun> = {}): CollectionRun {
  return {
    id: 'run-1',
    status: 'completed',
    inserted: 0,
    searched: 0,
    preferencesAvailable: true,
    sources: [],
    ...overrides,
  }
}

test('仅 BOSS 启用且 needs_login：给出可操作登录提示，不误报搜索无结果', () => {
  const plan = bossPlan()
  const hints = hintsFor(run({
    status: 'completed_with_errors',
    searched: 0,
    search: plan,
    sources: [
      LIE_PIN_DISABLED,
      bossSource('needs_login', { error: 'BOSS 直聘登录状态已失效，请先打开登录窗口完成登录', search: plan }),
    ],
  }))
  const loginHint = hints.find((hint) => hint.includes('BOSS 直聘需要登录'))
  assert.ok(loginHint)
  assert.match(loginHint ?? '', /设置 → 数据管理 → 岗位采集 → BOSS 直聘/)
  assert.match(loginHint ?? '', /打开 BOSS 登录窗口/)
  assert.match(loginHint ?? '', /登录后重新获取/)
  // 未登录时本轮可能没发起搜索：不能出现「搜索接口没有返回结果」这种误导诊断。
  assert.equal(hints.some((hint) => hint.includes('搜索接口没有返回结果')), false)
  assert.equal(hints.some((hint) => hint.includes('猎聘')), false)
})

test('双源启用且 BOSS needs_login：保留猎聘新增，同时提示 BOSS 登录', () => {
  const plan = bossPlan()
  const hints = hintsFor(run({
    status: 'completed_with_errors',
    inserted: 2,
    searched: 3,
    search: plan,
    sources: [
      { ...LIE_PIN_SUCCESS, search: plan },
      bossSource('needs_login', { error: 'BOSS 直聘需要登录或在浏览器中完成安全验证后重试', search: plan }),
    ],
  }))
  assert.ok(hints.some((hint) => hint.includes('BOSS 直聘需要登录')))
  assert.ok(hints.some((hint) => hint.includes('打开 BOSS 登录窗口')))
})

test('BOSS 浏览器启动失败：提示检查 Edge/Chrome 与浏览器选择，并带上原因', () => {
  const plan = bossPlan()
  const hints = hintsFor(run({
    status: 'completed_with_errors',
    searched: 0,
    search: plan,
    sources: [
      LIE_PIN_DISABLED,
      bossSource('failed', { error: '浏览器启动失败', search: plan }),
    ],
  }))
  const failureHint = hints.find((hint) => hint.includes('BOSS 直聘采集失败'))
  assert.ok(failureHint)
  assert.match(failureHint ?? '', /浏览器启动失败/)
  assert.match(failureHint ?? '', /Microsoft Edge 或 Google Chrome/)
  assert.match(failureHint ?? '', /「本地浏览器」/)
  assert.equal(hints.some((hint) => hint.includes('搜索接口没有返回结果')), false)
})

test('仅 BOSS 启用：城市未收录提示使用 BOSS 口径，不写成猎聘城市码', () => {
  const plan = bossPlan({ cities: ['上海'], cityNames: ['上海'], unmappedLocations: ['拉萨'] })
  const hints = hintsFor(run({
    status: 'completed',
    searched: 3,
    search: plan,
    sources: [LIE_PIN_DISABLED, bossSource('success', { extracted: 1, inserted: 1, search: plan })],
  }))
  const cityHint = hints.find((hint) => hint.includes('BOSS 直聘未收录或不支持城市'))
  assert.ok(cityHint)
  assert.match(cityHint ?? '', /拉萨/)
  assert.match(cityHint ?? '', /备用搜索城市/)
  assert.equal(cityHint?.includes('猎聘'), false)
})

test('双源启用：猎聘与 BOSS 各自的城市未收录提示分开显示', () => {
  const liepinPlan = bossPlan({ cities: ['020'], cityNames: ['上海'], unmappedLocations: ['西安'] })
  const plan = bossPlan({ cities: ['上海'], cityNames: ['上海'], unmappedLocations: ['拉萨'] })
  const hints = hintsFor(run({
    status: 'completed',
    searched: 5,
    search: liepinPlan,
    sources: [
      { ...LIE_PIN_SUCCESS, search: liepinPlan },
      bossSource('success', { extracted: 1, inserted: 1, search: plan }),
    ],
  }))
  const liepinHint = hints.find((hint) => hint.includes('猎聘城市码'))
  assert.ok(liepinHint)
  assert.match(liepinHint ?? '', /西安/)
  const bossHint = hints.find((hint) => hint.includes('BOSS 直聘未收录或不支持城市'))
  assert.ok(bossHint)
  assert.match(bossHint ?? '', /拉萨/)
  assert.equal(bossHint?.includes('西安'), false)
})

test('仅 BOSS 启用且偏好无可用城市：提示 BOSS 备用城市兜底（4 键 plan 没有 keywords 也能提示）', () => {
  const plan: CollectionSearch = { cities: ['上海'], cityNames: ['上海'], citySource: 'config', unmappedLocations: [] }
  const hints = hintsFor(run({
    status: 'completed',
    searched: 3,
    search: plan,
    sources: [LIE_PIN_DISABLED, bossSource('success', { extracted: 1, inserted: 1, search: plan })],
  }))
  const cityHint = hints.find((hint) => hint.includes('偏好里没有 BOSS 可用的城市'))
  assert.ok(cityHint)
  assert.match(cityHint ?? '', /BOSS 直聘 里的备用城市/)
  assert.equal(hints.some((hint) => hint.includes('猎聘')), false)
})

test('BOSS 部分完成：提示原因并可稍后补齐', () => {
  const plan = bossPlan()
  const hints = hintsFor(run({
    status: 'completed_with_errors',
    searched: 3,
    search: plan,
    sources: [LIE_PIN_DISABLED, bossSource('partial', { error: '1 个请求未完成', search: plan })],
  }))
  const partialHint = hints.find((hint) => hint.includes('BOSS 直聘本轮部分完成'))
  assert.ok(partialHint)
  assert.match(partialHint ?? '', /1 个请求未完成/)
  assert.match(partialHint ?? '', /稍后重新获取补齐/)
})

test('BOSS 已停用时不出现任何 BOSS 提示（即使旧结构残留 search/error）', () => {
  const plan = bossPlan({ unmappedLocations: ['拉萨'] })
  const hints = hintsFor(run({
    status: 'completed',
    searched: 3,
    search: plan,
    sources: [
      { ...LIE_PIN_SUCCESS, search: plan },
      bossSource('disabled', { error: '旧结构残留', search: { ...plan, unmappedLocations: ['拉萨'] } }),
    ],
  }))
  assert.equal(hints.some((hint) => hint.includes('BOSS')), false)
})

test('旧报告（无来源条目）仍按猎聘口径提示城市未收录，保持向后兼容', () => {
  const hints = hintsFor(run({
    status: 'completed',
    inserted: 2,
    searched: 10,
    search: bossPlan({ unmappedLocations: ['西安'] }),
    sources: [],
  }))
  assert.ok(hints.some((hint) => hint.includes('未收录对应猎聘城市码')))
  assert.equal(hints.some((hint) => hint.includes('BOSS')), false)
})

test('猎聘搜索 0 条且 BOSS needs_login：仍提示搜索无结果（猎聘确实搜过）', () => {
  const plan = bossPlan()
  const hints = hintsFor(run({
    status: 'completed_with_errors',
    searched: 0,
    search: plan,
    sources: [
      { ...LIE_PIN_EMPTY, search: plan },
      bossSource('needs_login', { error: '登录状态失效', search: plan }),
    ],
  }))
  assert.ok(hints.some((hint) => hint.includes('BOSS 直聘需要登录')))
  assert.ok(hints.some((hint) => hint.includes('搜索接口没有返回结果')))
})

test('缺少 kind 的来源条目按名称兜底：BOSS 仍走 BOSS 提示，不被当成猎聘', () => {
  const plan = bossPlan({ cities: ['上海'], cityNames: ['上海'], unmappedLocations: ['拉萨'] })
  const legacyBoss = { name: 'BOSS直聘', status: 'needs_login', extracted: 0, error: null, search: plan } as unknown as CollectionSource
  const hints = hintsFor(run({
    status: 'completed_with_errors',
    searched: 0,
    search: plan,
    sources: [legacyBoss],
  }))
  assert.ok(hints.some((hint) => hint.includes('BOSS 直聘需要登录')))
  assert.ok(hints.some((hint) => hint.includes('BOSS 直聘未收录或不支持城市')))
  assert.equal(hints.some((hint) => hint.includes('猎聘')), false)
})

test('BOSS 未找到浏览器：提示安装 Edge/Chrome，而不是误导去关端口', () => {
  const plan = bossPlan()
  const hints = hintsFor(run({
    status: 'completed_with_errors',
    searched: 0,
    search: plan,
    sources: [
      LIE_PIN_DISABLED,
      bossSource('failed', { error: '未找到可用的 Chrome 或 Microsoft Edge 浏览器，请先安装 Chrome/Edge 后重试。', search: plan }),
    ],
  }))
  const hint = hints.find((item) => item.includes('BOSS 直聘采集失败'))
  assert.ok(hint)
  assert.match(hint ?? '', /请安装 Microsoft Edge 或 Google Chrome/)
  assert.equal(hint?.includes('9222'), false)
})

test('BOSS CDP/端口/profile 冲突：提示关闭占用端口的浏览器或专用窗口', () => {
  const plan = bossPlan()
  const hints = hintsFor(run({
    status: 'completed_with_errors',
    searched: 0,
    search: plan,
    sources: [
      LIE_PIN_DISABLED,
      bossSource('failed', { error: 'CDP 端口 9222 已被其他浏览器 profile 占用（期望专用 profile：C:\\Users\\demo\\boss-profile）', search: plan }),
    ],
  }))
  const hint = hints.find((item) => item.includes('浏览器/CDP 未就绪'))
  assert.ok(hint)
  assert.match(hint ?? '', /9222/)
  assert.match(hint ?? '', /专用 BOSS 窗口/)
  assert.match(hint ?? '', /Microsoft Edge 或 Google Chrome/)
  assert.equal(hints.some((item) => item.includes('搜索接口没有返回结果')), false)
})

test('BOSS 没有可用的搜索城市：提示城市配置而非浏览器', () => {
  const plan = bossPlan({ cities: [], cityNames: [], citySource: 'config', unmappedLocations: ['拉萨'] })
  const hints = hintsFor(run({
    status: 'completed_with_errors',
    searched: 0,
    search: plan,
    sources: [
      LIE_PIN_DISABLED,
      bossSource('failed', { error: 'BOSS 直聘没有可用的搜索城市：请检查偏好目标城市或采集配置 boss.cities 后重试。', search: plan }),
    ],
  }))
  const hint = hints.find((item) => item.includes('没有可用的搜索城市'))
  assert.ok(hint)
  assert.match(hint ?? '', /推荐设置 → 目标城市/)
  assert.match(hint ?? '', /备用搜索城市/)
  assert.equal(hint?.includes('9222'), false)
  // 城市未收录与备用城市兜底提示仍照常出现。
  assert.ok(hints.some((item) => item.includes('BOSS 直聘未收录或不支持城市')))
  assert.ok(hints.some((item) => item.includes('偏好里没有 BOSS 可用的城市')))
})

test('rateLimited：部分完成且有新增时仍提示限流，建议稍后重试', () => {
  const plan = bossPlan()
  const hints = hintsFor(run({
    status: 'completed_with_errors',
    inserted: 1,
    searched: 3,
    rateLimited: true,
    search: plan,
    sources: [
      { ...LIE_PIN_SUCCESS, search: plan },
      bossSource('partial', { error: '详情页触发限流：被重定向到安全验证/风控页', search: plan }),
    ],
  }))
  assert.ok(hints.some((item) => item.includes('本轮触发了站点限流或安全验证')))
  assert.ok(hints.some((item) => item.includes('BOSS 直聘本轮部分完成')))
  assert.ok(hints.some((item) => item.includes('降低每词页数或单轮详情配额')))
})

test('rateLimited 且仅猎聘启用：不出现 BOSS 字样', () => {
  const plan = bossPlan()
  const hints = hintsFor(run({
    status: 'completed',
    searched: 3,
    rateLimited: true,
    search: plan,
    sources: [
      { ...LIE_PIN_SUCCESS, search: plan },
      bossSource('disabled'),
    ],
  }))
  const hint = hints.find((item) => item.includes('本轮触发了站点限流'))
  assert.ok(hint)
  assert.equal(hint?.includes('BOSS'), false)
})

test('demo / running 不输出提示', () => {
  assert.deepEqual(hintsFor(run({ demo: true, search: bossPlan({ unmappedLocations: ['拉萨'] }), sources: [bossSource('needs_login')] })), [])
  assert.deepEqual(hintsFor(run({ status: 'running', sources: [bossSource('needs_login')] })), [])
})
