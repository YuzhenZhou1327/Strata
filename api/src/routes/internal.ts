import { Hono } from 'hono'
import { z } from 'zod'
import { preferences } from '../../../db/schema'
import { db } from '../db'
import { runScoring, scoreRunState } from '../llm/scorer'
import type { Prefs } from '../scoring'

const scoreSchema = z.object({
  jobIds: z.array(z.string().uuid()).optional(),
  sinceDays: z.number().int().min(1).max(365).optional(),
  all: z.boolean().optional(),
  async: z.boolean().optional(),
})

export async function loadPrefs(): Promise<Prefs> {
  const [row] = await db.select().from(preferences).limit(1)
  return {
    industries: row?.industries ?? [],
    roles: row?.roles ?? [],
    locations: row?.locations ?? [],
    salaryMin: row?.salaryMin ?? null,
    keywordsInclude: row?.keywordsInclude ?? [],
    keywordsExclude: row?.keywordsExclude ?? [],
    experienceMin: row?.experienceMin ?? null,
    backgroundText: row?.backgroundText ?? null,
  }
}

export const internalRoute = new Hono()
  .post('/score', async (c) => {
    const body = await c.req.json().catch(() => ({}))
    const parsed = scoreSchema.safeParse(body)
    if (!parsed.success) return c.json({ error: parsed.error.issues }, 400)
    const prefs = await loadPrefs()
    const result = await runScoring(prefs, parsed.data)
    return c.json(result, result.mode === 'busy' ? 409 : 200)
  })

  .get('/score/status', (c) => c.json(scoreRunState()))

  .post('/validate-jobs', async (c) => {
    const body = await c.req.json().catch(() => ({}))
    const parsed = z.object({ jobIds: z.array(z.string().uuid()).max(500).optional() }).safeParse(body)
    if (!parsed.success) return c.json({ error: parsed.error.issues }, 400)
    const { validateJobs } = await import('../jobValidation')
    try {
      return c.json(await validateJobs(parsed.data))
    } catch (error) {
      if (error instanceof Error && error.message === 'JOB_VALIDATION_BUSY') {
        return c.json({ error: 'JOB_VALIDATION_BUSY' }, 409)
      }
      throw error
    }
  })
