import { Hono } from 'hono'

const collectorUrl = process.env.COLLECTOR_INTERNAL_URL ?? 'http://collector-service:8787'

async function proxy(path: string, init?: RequestInit): Promise<Response> {
  try {
    return await fetch(`${collectorUrl}${path}`, init)
  } catch {
    return Response.json({ error: '采集服务未启动。自部署请先运行 docker compose up -d --build，再点击获取最新岗位。', code: 'COLLECTOR_UNAVAILABLE' }, { status: 503 })
  }
}

export const collectionRoute = new Hono()
  .post('/runs', async (c) => {
    const response = await proxy('/runs', { method: 'POST' })
    return new Response(response.body, { status: response.status, headers: { 'Content-Type': response.headers.get('Content-Type') ?? 'application/json' } })
  })
  .get('/runs/latest', async () => {
    const response = await proxy('/runs/latest')
    return new Response(response.body, { status: response.status, headers: { 'Content-Type': response.headers.get('Content-Type') ?? 'application/json' } })
  })
  .get('/runs/:id', async (c) => {
    if (!/^[0-9a-f-]{36}$/i.test(c.req.param('id'))) return c.json({ error: '任务 ID 无效' }, 400)
    const response = await proxy(`/runs/${c.req.param('id')}`)
    return new Response(response.body, { status: response.status, headers: { 'Content-Type': response.headers.get('Content-Type') ?? 'application/json' } })
  })
