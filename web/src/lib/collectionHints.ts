import type { CollectionRun } from './collectionApi'

/** BOSS 未登录/需安全验证时的可操作提示（与设置页按钮文案一致）。 */
const BOSS_NEEDS_LOGIN_HINT = 'BOSS 直聘需要登录：请到 设置 → 数据管理 → 岗位采集 → BOSS 直聘 点「打开 BOSS 登录窗口」，在专用窗口完成登录后重新获取；若提示安全验证，请在窗口内完成验证后重试。'

const BOSS_CITY_HINT_PREFIX = 'BOSS 直聘未收录或不支持城市'

/** BOSS 失败原因 → 可操作提示：先区分城市配置、浏览器未安装、CDP/端口/专用窗口冲突，再给通用建议。 */
function bossFailureHint(error: string | null | undefined): string {
  const reason = error?.trim() ?? ''
  const detail = reason ? `：${reason}` : ''
  if (/没有可用的搜索城市/.test(reason)) {
    return `BOSS 直聘没有可用的搜索城市${detail}。请到 推荐设置 → 目标城市 填写 BOSS 能识别的中文城市名，或到 设置 → 数据管理 → 岗位采集 → BOSS 直聘 的备用搜索城市里填中文城市名或 9 位城市码后重试。`
  }
  if (/未找到可用|请先安装/.test(reason)) {
    return `BOSS 直聘采集失败${detail}。请安装 Microsoft Edge 或 Google Chrome 后重试，并在 设置 → 数据管理 → 岗位采集 → BOSS 直聘 里确认「本地浏览器」选择。`
  }
  if (/CDP|9222|端口|profile|未就绪|占用|专用窗口/i.test(reason)) {
    return `BOSS 直聘浏览器/CDP 未就绪${detail}。请关闭占用 CDP 端口（默认 9222）的浏览器或专用 BOSS 窗口后重试；确认本机已安装 Microsoft Edge 或 Google Chrome，并在 设置 → 数据管理 → 岗位采集 → BOSS 直聘 里确认「本地浏览器」选择；仍失败可重启应用。`
  }
  return `BOSS 直聘采集失败${detail}。请确认本机已安装 Microsoft Edge 或 Google Chrome，并在 设置 → 数据管理 → 岗位采集 → BOSS 直聘 里确认「本地浏览器」选择后重试；仍失败可重启应用。`
}

/**
 * 采集结果提示。
 * 搜索范围降级（偏好不可用、城市未映射、使用备用城市/默认词）即使本轮有新增也必须展示；
 * 「为什么没有新增」的诊断提示才只在 inserted 为空时展示。
 *
 * 双来源约定：有启用的猎聘时顶层 run.search 是猎聘的搜索计划（两源都启用时也是猎聘 plan），
 * 只有 BOSS 启用时顶层 run.search 才是 BOSS 的计划；BOSS 自己的计划在 sources[].search。
 * 因此城市未收录等提示按来源分别生成；BOSS 未启用（disabled）时不会出现任何 BOSS 提示。
 */
export function hintsFor(run: CollectionRun): string[] {
  if (run.status === 'running' || run.demo) return []
  const hints: string[] = []
  const search = run.search
  // kind 是契约字段；对缺 kind 的旧/异常报告再按名称兜底，避免把 BOSS 报告误当猎聘。
  const liepin = run.sources.find((source) => source.kind === 'liepin' || (!source.kind && (source.name ?? '').includes('猎聘')))
  const boss = run.sources.find((source) => source.kind === 'boss' || (!source.kind && /boss/i.test(source.name ?? '')))
  const bossActive = Boolean(boss && boss.status !== 'disabled')
  // 旧报告没有 kind/来源条目时按猎聘单源处理，保持原有提示不变。
  const liepinActive = liepin ? liepin.status !== 'disabled' : !bossActive
  const liepinPlan = liepinActive ? (liepin?.search ?? search) : undefined
  const bossPlan = bossActive ? (boss?.search ?? (liepinActive ? undefined : search)) : undefined

  if (search?.keywordFallback) {
    hints.push('未填「目标职能」或「包含关键词」，本轮用的是内置默认词「产品经理」搜索——去 推荐设置 填写目标职能后重试。')
  }
  const liepinUnmapped = liepinPlan?.unmappedLocations ?? []
  if (liepinUnmapped.length) {
    hints.push(`目标城市「${liepinUnmapped.join('、')}」未收录对应猎聘城市码，已尝试用 设置 → 数据管理 → 岗位采集 里的备用城市码补搜；若仍搜不到请检查城市码。`)
  }
  const bossUnmapped = Array.from(new Set([
    ...(bossPlan?.unmappedLocations ?? []),
    ...(bossPlan?.unsupportedCities ?? []),
  ]))
  if (bossUnmapped.length) {
    hints.push(`${BOSS_CITY_HINT_PREFIX}「${bossUnmapped.join('、')}」，本轮已跳过；可在 设置 → 数据管理 → 岗位采集 → BOSS 直聘 的备用搜索城市里换用其他城市或 9 位城市码。`)
  }
  if (search?.citySource === 'config') {
    if (liepinActive || !bossActive) {
      hints.push('偏好里没有可搜索的城市（例如只选了「远程」），本轮用的是 设置 → 数据管理 → 岗位采集 里的备用城市。')
    } else {
      hints.push('偏好里没有 BOSS 可用的城市（例如只选了「远程」），本轮用的是 设置 → 数据管理 → 岗位采集 → BOSS 直聘 里的备用城市。')
    }
  }
  if (run.preferencesAvailable === false) {
    hints.push('偏好不可用，本轮未按偏好筛选（结果可能偏宽），请检查求职偏好后重试。')
  }

  // BOSS 来源专属提示：只在 BOSS 启用时出现；needs_login 只按 source.status 判定，不匹配 error 文案。
  if (boss && bossActive) {
    if (boss.status === 'needs_login') {
      hints.push(BOSS_NEEDS_LOGIN_HINT)
    } else if (boss.status === 'failed') {
      hints.push(bossFailureHint(boss.error))
    } else if (boss.status === 'partial') {
      const reason = boss.error?.trim()
      hints.push(`BOSS 直聘本轮部分完成${reason ? `：${reason}` : ''}；可稍后重新获取补齐。`)
    }
  }
  // 限流/安全验证可能发生在部分完成或已入库之后，独立于 inserted 提示。
  if (run.rateLimited) {
    hints.push(bossActive
      ? '本轮触发了站点限流或安全验证，已提前停止；请稍后（建议间隔一段时间）再试，BOSS 直聘可同时降低每词页数或单轮详情配额。'
      : '本轮触发了站点限流，已提前停止；请稍后（建议间隔一段时间）再试，并适当降低每词页数或详情配额。')
  }
  if (run.inserted) return hints

  const reasons = run.filterReasons ?? {}
  if (reasons['城市不匹配']) {
    hints.push(liepinActive && bossActive
      ? '有岗位因「城市不匹配」被过滤：确认 推荐设置 → 目标城市 已包含想搜的城市；猎聘未收录的城市请到 设置 → 数据管理 → 岗位采集 补猎聘城市码，BOSS 直聘未收录或受限的城市可在 BOSS 直聘的备用搜索城市里换用中文名或 9 位城市码。'
      : liepinActive
        ? '有岗位因「城市不匹配」被过滤：确认 推荐设置 → 目标城市 已包含想搜的城市（未收录的城市请到 设置 → 数据管理 → 岗位采集 补城市码）。'
        : '有岗位因「城市不匹配」被过滤：确认 推荐设置 → 目标城市 已包含想搜的城市；BOSS 直聘按中文城市名匹配，搜不到时可到 设置 → 数据管理 → 岗位采集 → BOSS 直聘 调整备用搜索城市。')
  }
  if (reasons['职能方向不匹配'] || reasons['职能方向不匹配（工程类标题）']) {
    hints.push('有岗位因「职能方向不匹配」被过滤：岗位标题需要命中 推荐设置 → 目标职能 或 包含关键词（它们同时决定搜索词）。')
  }
  if (run.alreadyKnown) hints.push(`其中 ${run.alreadyKnown} 条岗位之前已采集过（本次不重复入库）。`)
  // 启用来源都因未登录/失败/配置错误没真正搜索时，别把 searched=0 误报成「关键词过窄」。
  const activeSources = run.sources.filter((source) => source.status !== 'disabled')
  const noSourceSearched = activeSources.length > 0 && activeSources.every((source) => source.status === 'needs_login' || source.status === 'failed' || source.status === 'config_error' || source.status === 'unsupported')
  if (run.searched === 0 && !noSourceSearched) {
    hints.push('搜索接口没有返回结果：关键词可能过窄，或该城市暂无匹配，可放宽目标职能/换城市再试。')
  }
  return hints
}
