import type { Prefs } from './scoring'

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

export interface EligibilityJob {
  title: string
  location: string | null
  description: string | null
}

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
  if (locations.some((location) => location && job.location!.includes(location))) return true
  if (locations.includes('远程')) {
    if (NON_DOMESTIC_REMOTE_LOCATION.test(job.location)) return false
    const text = `${job.location} ${job.title}`.toLowerCase()
    return text.includes('远程') || text.includes('remote')
  }
  return false
}

export function isJobEligible(job: EligibilityJob, prefs: Prefs): boolean {
  return isRoleEligible(job, prefs) && isLocationEligible(job, prefs.locations)
}
