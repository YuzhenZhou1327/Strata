import type { Prefs } from './scoring'
import { extractMinYears } from './experience'

const NON_TARGET_TITLE_KEYWORDS = [
  '算法', '研发', '开发', '工程师', '架构师', '科学家', '研究员',
  '测试', '运维', '安全', '编译器', '硬件', '基础设施',
]
const DOMAIN_ONLY_ROLES = new Set(['ai native', 'ai 原生', 'ai原生'])
const ROLE_TITLE_SYNONYMS: Record<string, string[]> = {
  产品经理: ['产品经理', '平台产品', '用户产品', '营收产品', '产品专家', 'product manager'],
  数据分析师: ['数据分析师', '数据分析', 'data analyst'],
}
const NON_DOMESTIC_REMOTE_LOCATION = /\b(us|usa|united states|americas?|emea|europe|uk|canada|australia|singapore|japan|global)\b/i
/** 与 collector/src/cities.py 的 CITY_NAMES 保持一致：旧偏好/API 里允许直接存猎聘数字城市码。 */
const CITY_NAMES: Record<string, string> = {
  '010': '北京',
  '020': '上海',
  '050020': '广州',
  '050090': '深圳',
  '060020': '南京',
  '070020': '杭州',
}

function canonicalLocation(raw: string): string {
  const value = (raw ?? '').trim()
  return CITY_NAMES[value] ?? value
}

export interface EligibilityJob {
  title: string
  location: string | null
  description: string | null
  salaryMax?: number | null
  postedAt?: string | Date | null
  /** 采集时落库的结构化最低经验要求；0=不限/应届，null/缺省时从 JD 回退解析 */
  minExperienceYears?: number | null
}

/** 与 collector/src/match.py 的 MAX_POST_AGE_DAYS 保持一致。 */
export const MAX_POST_AGE_DAYS = 120

function hitAny(text: string, keywords: string[]): boolean {
  const low = text.toLowerCase()
  return keywords.some((keyword) => keyword && low.includes(keyword.toLowerCase()))
}

function roleKeywords(roles: string[]): string[] {
  return roles.flatMap((role) => ROLE_TITLE_SYNONYMS[role] ?? [role])
}

export function isRoleEligible(job: EligibilityJob, prefs: Prefs): boolean {
  const title = job.title || ''
  const description = job.description || ''
  if (hitAny(title, prefs.keywordsExclude) || hitAny(description, prefs.keywordsExclude)) return false
  const roles = roleKeywords(prefs.roles)
  const functionalRoles = roles.filter((role) => !DOMAIN_ONLY_ROLES.has(role.toLowerCase()))
  if (hitAny(title, NON_TARGET_TITLE_KEYWORDS) && !hitAny(title, functionalRoles)) return false
  if (hitAny(title, roles)) return true
  if (!prefs.roles.length && !prefs.keywordsInclude.length) return true
  return hitAny(title, prefs.keywordsInclude)
}

export function isLocationEligible(job: EligibilityJob, locations: string[]): boolean {
  if (!locations.length || !job.location) return true
  const normalized = [...new Set(locations.map(canonicalLocation))]
  if (normalized.some((location) => location && !/^\d+$/.test(location) && job.location!.includes(location))) return true
  if (normalized.includes('远程')) {
    if (NON_DOMESTIC_REMOTE_LOCATION.test(job.location)) return false
    const text = `${job.location} ${job.title}`.toLowerCase()
    return text.includes('远程') || text.includes('remote')
  }
  return false
}

/** 薪资下限：只拒绝明确低于下限的岗位；薪资缺失/面议放行（与 collector 的 truthy 判断一致）。 */
export function isSalaryEligible(job: EligibilityJob, prefs: Prefs): boolean {
  if (!prefs.salaryMin || !job.salaryMax) return true
  return job.salaryMax >= prefs.salaryMin
}

/** 岗位最低经验要求高于我的经验年限才拒绝；明确「经验不限」或提取不到放行，0 年有效。 */
export function isExperienceEligible(job: EligibilityJob, prefs: Prefs): boolean {
  if (prefs.experienceMin === null) return true
  const years = job.minExperienceYears ?? extractMinYears(job.description ?? '')
  return years === null || years <= prefs.experienceMin
}

function postedDayUtc(value: string | Date | null | undefined): number | null {
  if (value === null || value === undefined) return null
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null
    return Date.UTC(value.getFullYear(), value.getMonth(), value.getDate())
  }
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value.trim())
  if (!match) return null
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const utc = Date.UTC(year, month - 1, day)
  const check = new Date(utc)
  // 与 collector 的 date.fromisoformat 一致：非法日历日期解析失败 → 放行。
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return null
  return utc
}

/**
 * 120 天时效：仅比较日历日（岗位 postedAt 是 date），以本机本地「今天」的 0 点回溯 120 天。
 * 与 collector 的 date.today() - timedelta(days=120) 同口径，不受 DST/时分秒影响；缺失/非法日期放行。
 */
export function isFreshEligible(job: EligibilityJob, now: Date = new Date()): boolean {
  const posted = postedDayUtc(job.postedAt)
  if (posted === null) return true
  const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())
  return posted >= today - MAX_POST_AGE_DAYS * 86400000
}

/** 列表与 hidden-count 共用的完整偏好判定：职能、城市、薪资下限、经验门槛、120 天时效。 */
export function isJobEligible(job: EligibilityJob, prefs: Prefs, now: Date = new Date()): boolean {
  return (
    isRoleEligible(job, prefs)
    && isLocationEligible(job, prefs.locations)
    && isSalaryEligible(job, prefs)
    && isExperienceEligible(job, prefs)
    && isFreshEligible(job, now)
  )
}
