import { and, desc, eq } from 'drizzle-orm'
import { Hono } from 'hono'
import { z } from 'zod'
import { aiMessageSaves, interviewQuestions } from '../../../db/schema'
import { db } from '../db'

const questionSchema = z.object({
  id: z.string().uuid(),
  category: z.string().nullable(),
  question: z.string().min(1),
  answerDraft: z.string().nullable(),
  linkedMaterialId: z.string().uuid().nullable(),
  confidence: z.number().int().min(1).max(5).nullable(),
  updatedAt: z.string(),
})

export const questionsRoute = new Hono()
  // listQuestions()
  .get('/', async (c) => {
    const rows = await db
      .select({ question: interviewQuestions, source: aiMessageSaves })
      .from(interviewQuestions)
      .leftJoin(aiMessageSaves, and(
        eq(aiMessageSaves.targetType, 'question'),
        eq(aiMessageSaves.targetId, interviewQuestions.id),
      ))
      .orderBy(desc(interviewQuestions.updatedAt))
    return c.json(rows.map(({ question, source }) => ({ ...question, aiSource: source })))
  })

  // saveQuestion(q)：按 id upsert
  .post('/', async (c) => {
    const parsed = questionSchema.safeParse(await c.req.json())
    if (!parsed.success) return c.json({ error: parsed.error.issues }, 400)
    const q = parsed.data
    const [saved] = await db
      .insert(interviewQuestions)
      .values({ ...q, updatedAt: new Date() })
      .onConflictDoUpdate({
        target: interviewQuestions.id,
        set: {
          category: q.category,
          question: q.question,
          answerDraft: q.answerDraft,
          linkedMaterialId: q.linkedMaterialId,
          confidence: q.confidence,
          updatedAt: new Date(),
        },
      })
      .returning()
    return c.json(saved)
  })

  // deleteQuestion(id)：同时清理 AI 保存来源，保留其他问题与素材
  .delete('/:id', async (c) => {
    const id = z.string().uuid().safeParse(c.req.param('id'))
    if (!id.success) return c.json({ error: 'invalid question id' }, 400)
    const deleted = await db.transaction(async (tx) => {
      await tx.delete(aiMessageSaves).where(and(
        eq(aiMessageSaves.targetType, 'question'),
        eq(aiMessageSaves.targetId, id.data),
      ))
      return tx.delete(interviewQuestions).where(eq(interviewQuestions.id, id.data)).returning({ id: interviewQuestions.id })
    })
    if (!deleted.length) return c.json({ error: 'question not found' }, 404)
    return c.json({ ok: true })
  })
