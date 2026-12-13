import { Hono } from 'hono'
import {
  conversations,
  feedbackEvents,
  inspirations,
  interviewQuestions,
  jobs,
  materials,
  messages,
  preferences,
  resumeStrategyReports,
} from '../../../db/schema'
import { db } from '../db'

function exportDate() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date()).replaceAll('-', '')
}

export const exportRoute = new Hono()
  .get('/', async (c) => {
    const [jobRows, feedbackRows, preferenceRows, materialRows, questionRows, inspirationRows, conversationRows, messageRows, reportRows] = await Promise.all([
      db.select().from(jobs),
      db.select().from(feedbackEvents),
      db.select().from(preferences),
      db.select().from(materials),
      db.select().from(interviewQuestions),
      db.select().from(inspirations),
      db.select().from(conversations),
      db.select().from(messages),
      db.select().from(resumeStrategyReports),
    ])
    const payload = {
      format: 'strata-export',
      version: 1,
      exportedAt: new Date().toISOString(),
      data: {
        jobs: jobRows,
        feedback_events: feedbackRows,
        preferences: preferenceRows,
        materials: materialRows,
        interview_questions: questionRows,
        inspirations: inspirationRows,
        conversations: conversationRows.map((conversation) => ({
          ...conversation,
          messages: messageRows.filter((message) => message.conversationId === conversation.id),
        })),
        resume_strategy_reports: reportRows,
      },
    }
    c.header('Content-Type', 'application/json; charset=utf-8')
    c.header('Content-Disposition', `attachment; filename="strata-export-${exportDate()}.json"`)
    return c.body(JSON.stringify(payload, null, 2))
  })
