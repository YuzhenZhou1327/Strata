// 岗位 JD 最低经验年限提取。规则与 collector/src/match.py 的 extract_min_years 保持一致：
// - 「3-5年」取 3（0≤X≤Y≤40）；「3年以上/3年及以上/3年或以上」取 3；
// - 只认 1–2 位数字、0–40 范围，跳过「2020-2023年」这类四位年份；
// - 按中英文标点/换行分句，含偏好词的整句跳过；明确无经验要求的短语整段返回 null；
// - 多个命中取最大下限。

const NO_EXPERIENCE_PHRASES = [
  '经验不限',
  '工作经验不限',
  '不限经验',
  '不限工作经验',
  '无经验要求',
  '无工作经验要求',
  '无需经验',
  '无需工作经验',
] as const

const PREFERRED_CLAUSE = /优先|加分|更佳|preferred|prefer|plus/i
const CLAUSE_SPLIT = /[，,；;。.？?！!\r\n]+/
const RANGE_YEARS = /(?<!\d)(\d{1,2})(?!\d)\s*(?:-|~|—|–|到|至)\s*(\d{1,2})(?!\d)\s*年/g
const MIN_YEARS = /(?<!\d)(\d{1,2})(?!\d)\s*年\s*(?:及以上|或以上|以上)/g

export function extractMinYears(text: string): number | null {
  if (!text) return null
  const compact = String(text).replace(/\s+/g, '')
  if (NO_EXPERIENCE_PHRASES.some((phrase) => compact.includes(phrase))) return null
  let best: number | null = null
  for (const clause of String(text).split(CLAUSE_SPLIT)) {
    if (!clause.trim() || PREFERRED_CLAUSE.test(clause)) continue
    for (const match of clause.matchAll(RANGE_YEARS)) {
      const low = Number(match[1])
      const high = Number(match[2])
      if (low > 40 || high > 40 || low > high) continue
      best = best === null ? low : Math.max(best, low)
    }
    for (const match of clause.matchAll(MIN_YEARS)) {
      const value = Number(match[1])
      if (value > 40) continue
      best = best === null ? value : Math.max(best, value)
    }
  }
  return best
}
