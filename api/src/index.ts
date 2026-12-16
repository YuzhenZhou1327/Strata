import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { serve } from '@hono/node-server'
import { EnvHttpProxyAgent, setGlobalDispatcher } from 'undici'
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
import { API_HOSTNAME } from './serverConfig'

// 桌面主进程注入系统代理（HTTPS_PROXY）时让 AI 上游请求走代理；
// NO_PROXY 由主进程带上（本地 127.0.0.1 回环不走代理）。
const proxyEnv = process.env.HTTPS_PROXY ?? process.env.https_proxy ?? process.env.HTTP_PROXY ?? process.env.http_proxy
if (proxyEnv) {
  setGlobalDispatcher(new EnvHttpProxyAgent())
  console.log(`[api] 上游请求走系统代理：${proxyEnv}`)
}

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

// 桌面版单源托管：Electron 主进程通过 WEB_DIST_DIR 指向打包好的 web 产物，
// api 同时提供 SPA 页面与 /api/*，渲染进程无需跨源。未设置时（开发/测试）不生效。
const webDistDir = process.env.WEB_DIST_DIR?.trim()
if (webDistDir) {
  const contentTypes: Record<string, string> = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.ico': 'image/x-icon',
    '.woff2': 'font/woff2',
    '.txt': 'text/plain; charset=utf-8',
  }
  const resolvedRoot = path.resolve(webDistDir)
  app.get('*', async (c) => {
    const rel = decodeURIComponent(new URL(c.req.url, 'http://local').pathname)
    if (rel.startsWith('/api/')) return c.notFound()
    let file = rel === '/' ? path.join(resolvedRoot, 'index.html') : path.resolve(resolvedRoot, '.' + rel)
    if (!file.startsWith(resolvedRoot + path.sep) && file !== resolvedRoot) return c.notFound()
    try {
      const info = await stat(file)
      if (!info.isFile()) throw new Error('not a file')
    } catch {
      // 静态文件不存在一律回退到 SPA 入口（前端路由）
      file = path.join(resolvedRoot, 'index.html')
    }
    const ext = path.extname(file)
    const body = await readFile(file)
    return new Response(body, {
      headers: {
        'Content-Type': contentTypes[ext] ?? 'application/octet-stream',
        'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=86400',
      },
    })
  })
}

await migrate(db, { migrationsFolder })
await loadSettings()

const port = Number(process.env.PORT ?? 3001)
serve({ fetch: app.fetch, port, hostname: API_HOSTNAME }, (info) => {
  console.log(`api listening on http://${API_HOSTNAME}:${info.port}`)
})
