import type { CollectionRun } from './collectionApi'

/**
 * 采集结果提示。
 * 搜索范围降级（偏好不可用、城市未映射、使用备用城市/默认词）即使本轮有新增也必须展示；
 * 「为什么没有新增」的诊断提示才只在 inserted 为空时展示。
 */
export function hintsFor(run: CollectionRun): string[] {
  if (run.status === 'running' || run.demo) return []
  const hints: string[] = []
  const search = run.search
  if (search?.keywordFallback) {
    hints.push('未填「目标职能」或「包含关键词」，本轮用的是内置默认词「产品经理」搜索——去 推荐设置 填写目标职能后重试。')
  }
  if (search?.unmappedLocations?.length) {
    hints.push(`目标城市「${search.unmappedLocations.join('、')}」未收录对应猎聘城市码，已尝试用 设置 → 数据管理 → 岗位采集 里的备用城市码补搜；若仍搜不到请检查城市码。`)
  }
  if (search?.citySource === 'config' && search.keywords) {
    hints.push('偏好里没有可搜索的城市（例如只选了「远程」），本轮用的是 设置 → 数据管理 → 岗位采集 里的备用城市。')
  }
  if (run.preferencesAvailable === false) {
    hints.push('偏好不可用，本轮未按偏好筛选（结果可能偏宽），请检查求职偏好后重试。')
  }
  if (run.inserted) return hints

  const reasons = run.filterReasons ?? {}
  if (reasons['城市不匹配']) {
    hints.push('有岗位因「城市不匹配」被过滤：确认 推荐设置 → 目标城市 已包含想搜的城市（未收录的城市请到 设置 → 数据管理 → 岗位采集 补城市码）。')
  }
  if (reasons['职能方向不匹配'] || reasons['职能方向不匹配（工程类标题）']) {
    hints.push('有岗位因「职能方向不匹配」被过滤：岗位标题需要命中 推荐设置 → 目标职能 或 包含关键词（它们同时决定搜索词）。')
  }
  if (run.alreadyKnown) hints.push(`其中 ${run.alreadyKnown} 条岗位之前已采集过（本次不重复入库）。`)
  if (run.searched === 0) {
    hints.push('搜索接口没有返回结果：关键词可能过窄，或该城市暂无匹配，可放宽目标职能/换城市再试。')
  }
  return hints
}
