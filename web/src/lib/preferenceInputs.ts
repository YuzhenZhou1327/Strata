export interface PreferenceNumberErrors {
  salaryMin: string | null
  experienceMin: string | null
}

export interface ParsedPreferenceNumbers {
  salaryMin: number | null
  experienceMin: number | null
  errors: PreferenceNumberErrors
}

export function formatPreferenceNumberInput(value: number | null | undefined): string {
  return value === null || value === undefined ? '' : String(value)
}

/**
 * 推荐设置里的两个可选数字字段。
 * 空串/纯空白表示未填写（null），不能经 Number('') 静默变成 0。
 */
export function parsePreferenceNumbers(
  salaryRaw: string,
  experienceRaw: string,
): ParsedPreferenceNumbers {
  const errors: PreferenceNumberErrors = { salaryMin: null, experienceMin: null }
  let salaryMin: number | null = null
  let experienceMin: number | null = null

  const salaryText = salaryRaw.trim()
  if (salaryText !== '') {
    const salary = Number(salaryText)
    if (!Number.isFinite(salary) || !Number.isInteger(salary) || salary < 0 || salary > 2_147_483_647) {
      errors.salaryMin = '请输入不小于 0 的整数金额（如 8000），或留空表示未填写。'
    } else {
      salaryMin = salary === 0 ? 0 : salary
    }
  }

  const experienceText = experienceRaw.trim()
  if (experienceText !== '') {
    const experience = Number(experienceText)
    if (!Number.isFinite(experience) || !Number.isInteger(experience) || experience < 0 || experience > 2_147_483_647) {
      errors.experienceMin = '请输入不小于 0 的整数年限（如 0、3、5），或留空表示未填写。'
    } else {
      experienceMin = experience === 0 ? 0 : experience
    }
  }

  return { salaryMin, experienceMin, errors }
}
