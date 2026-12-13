import { and, desc, eq, sql } from 'drizzle-orm'
import { Hono } from 'hono'
import { z } from 'zod'
import { inspirations } from '../../../db/schema'
import { db } from '../db'
import { inspirationContentSchema } from '../inspirations/content'

const saveSchema = z.object({
  id: z.string().uuid(),
  title: z.string().trim().max(200),
  content: inspirationContentSchema,
  expectedVersion: z.number().int().positive().optional(),
})

export const inspirationsRoute = new Hono()
  .get('/', async (c) => {
    const rows = await db
      .select()
      .from(inspirations)
      .orderBy(desc(inspirations.updatedAt), desc(inspirations.id))
    return c.json(rows)
  })
  .get('/:id', async (c) => {
    const [row] = await db.select().from(inspirations).where(eq(inspirations.id, c.req.param('id')))
    return row ? c.json(row) : c.json({ error: 'inspiration not found' }, 404)
  })
  .post('/', async (c) => {
    const parsed = saveSchema.safeParse(await c.req.json())
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? '内容格式不支持' }, 400)
    const input = parsed.data
    const [existing] = await db.select().from(inspirations).where(eq(inspirations.id, input.id))
    if (!existing) {
      if (input.expectedVersion !== undefined) {
        return c.json({ error: 'VERSION_CONFLICT', current: null }, 409)
      }
      try {
        const [created] = await db.insert(inspirations).values({
          id: input.id,
          title: input.title,
          content: input.content,
        }).returning()
        return c.json(created, 201)
      } catch (error) {
        const [current] = await db.select().from(inspirations).where(eq(inspirations.id, input.id))
        if (current) return c.json(current, 200)
        throw error
      }
    }
    if (input.expectedVersion !== existing.version) {
      return c.json({ error: 'VERSION_CONFLICT', current: existing }, 409)
    }
    const [updated] = await db
      .update(inspirations)
      .set({
        title: input.title,
        content: input.content,
        version: sql`${inspirations.version} + 1`,
        updatedAt: new Date(),
      })
      .where(and(eq(inspirations.id, input.id), eq(inspirations.version, input.expectedVersion)))
      .returning()
    if (!updated) {
      const [current] = await db.select().from(inspirations).where(eq(inspirations.id, input.id))
      return c.json({ error: 'VERSION_CONFLICT', current }, 409)
    }
    return c.json(updated)
  })
  .delete('/:id', async (c) => {
    await db.delete(inspirations).where(eq(inspirations.id, c.req.param('id')))
    return c.json({ ok: true })
  })
