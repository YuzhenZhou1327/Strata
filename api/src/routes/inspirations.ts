import { and, desc, eq, sql } from 'drizzle-orm'
import { Hono } from 'hono'
import { z } from 'zod'
import { inspirations } from '../../../db/schema'
import { db } from '../db'
import { inspirationContentSchema } from '../inspirations/content'
import { deleteInspirationAssets, getInspirationAsset, putInspirationAsset } from '../storage'

const IMAGE_TYPES = new Map([
  ['image/png', 'image/png'],
  ['image/jpeg', 'image/jpeg'],
  ['image/webp', 'image/webp'],
  ['image/gif', 'image/gif'],
])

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
  .post('/:id/assets', async (c) => {
    const body = await c.req.parseBody()
    const file = body.file
    if (!(file instanceof File)) return c.json({ error: '请选择图片文件' }, 400)
    if (file.size > 10 * 1024 * 1024) return c.json({ error: '图片不能超过 10 MB' }, 413)
    const contentType = IMAGE_TYPES.get(file.type)
    if (!contentType) return c.json({ error: '仅支持 PNG、JPEG、WebP 或 GIF 图片' }, 400)
    const name = await putInspirationAsset(c.req.param('id'), file.name, Buffer.from(await file.arrayBuffer()))
    return c.json({ url: `/api/inspirations/${c.req.param('id')}/assets/${name}` }, 201)
  })
  .get('/:id/assets/:name', async (c) => {
    const { id, name } = c.req.param()
    const data = await getInspirationAsset(id, name)
    if (!data) return c.json({ error: 'image not found' }, 404)
    const extension = name.split('.').pop()?.toLowerCase()
    const contentType = extension === 'png' ? 'image/png' : extension === 'webp' ? 'image/webp' : extension === 'gif' ? 'image/gif' : 'image/jpeg'
    c.header('Content-Type', contentType)
    c.header('Cache-Control', 'private, max-age=31536000, immutable')
    return c.body(new Uint8Array(data))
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
    await deleteInspirationAssets(c.req.param('id'))
    return c.json({ ok: true })
  })
