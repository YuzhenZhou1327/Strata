import { serve } from '@hono/node-server'
import { migrate } from 'drizzle-orm/postgres-js/migrator'
import { Hono } from 'hono'
import { db } from './db'
import { migrationsFolder } from './migrations-folder'
import { attachmentsRoute } from './routes/attachments'
import { aiRoute } from './routes/ai'
import { collectionRoute } from './routes/collection'
import { internalRoute } from './routes/internal'
import { inspirationsRoute } from './routes/inspirations'
import { jobsRoute } from './routes/jobs'
import { facetsRoute, materialsRoute } from './routes/materials'
import { preferencesRoute } from './routes/preferences'
import { questionsRoute } from './routes/questions'
import { exportRoute } from './routes/export'
import { reportsRoute } from './routes/reports'
import { settingsRoute } from './routes/settings'
import { loadSettings } from './settings/store'

const app = new Hono()

app.onError((err, c) => {
  console.error(err)
  return c.json({ error: err.message }, 500)
})

app.get('/api/health', (c) => c.json({ ok: true }))

app.route('/api/jobs', jobsRoute)
app.route('/api/collection', collectionRoute)
app.route('/api/inspirations', inspirationsRoute)
app.route('/api/materials', materialsRoute)
app.route('/api/materials', attachmentsRoute)
app.route('/api/facets', facetsRoute)
app.route('/api/questions', questionsRoute)
app.route('/api/preferences', preferencesRoute)
app.route('/api/ai', aiRoute)
app.route('/api/reports', reportsRoute)
app.route('/api/export', exportRoute)
app.route('/api/settings', settingsRoute)
app.route('/internal', internalRoute)

await migrate(db, { migrationsFolder })
await loadSettings()

const port = Number(process.env.PORT ?? 3001)
serve({ fetch: app.fetch, port }, (info) => {
  console.log(`api listening on :${info.port}`)
})
