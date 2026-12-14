import { Hono } from 'hono'
import { getSettings } from '../settings/store'

const collectorUrl = process.env.COLLECTOR_INTERNAL_URL ?? 'http://127.0.0.1:8787'

async function proxy(path: string, init?: RequestInit): Promise<Response> {
  try {
    return await fetch(`${collectorUrl}${path}`, init)
  } catch {
    return Response.json({ error: '采集服务未启动，请重启应用后重试。', code: 'COLLECTOR_UNAVAILABLE' }, { status: 503 })
  }
}

/** 设置中心的采集参数 → collector 运行时配置（POST /runs 注入，配置文件仅兜底）。 */
function collectorConfigPayload() {
  const collector = getSettings().collector
  return {
    config: {
      rate_limit: {
        search_interval_sec: collector.searchIntervalSec,
        detail_interval_sec: collector.detailIntervalSec,
        detail_cap_per_run: collector.detailCapPerRun,
      },
      liepin: {
        enabled: collector.enabled,
        cities: collector.cities,
        page_size: collector.pageSize,
        max_pages_per_keyword: collector.maxPagesPerKeyword,
      },
    },
  }
}

export const collectionRoute = new Hono()
  .post('/runs', async (c) => {
    const response = await proxy('/runs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(collectorConfigPayload()),
    })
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
