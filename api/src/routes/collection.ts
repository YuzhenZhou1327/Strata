import { Hono } from 'hono'
import { z } from 'zod'
import { Agent, fetch as undiciFetch } from 'undici'
import { bossBrowserSchema, type BossBrowser, type CollectorSettings } from '../settings/schema'
import { getSettings } from '../settings/store'

const DEFAULT_COLLECTOR_URL = 'http://127.0.0.1:8787'

/** 每次现读环境变量：测试可为不同用例指向不同的本地 mock collector。 */
function collectorUrl(): string {
  return process.env.COLLECTOR_INTERNAL_URL ?? DEFAULT_COLLECTOR_URL
}

async function proxy(path: string, init?: RequestInit): Promise<Response> {
  try {
    return await fetch(`${collectorUrl()}${path}`, init)
  } catch {
    return Response.json({ error: '采集服务未启动，请重启应用后重试。', code: 'COLLECTOR_UNAVAILABLE' }, { status: 503 })
  }
}

/** 设置中心的采集参数 → collector 运行时配置（POST /runs 注入，配置文件仅兜底）。 */
export function collectorConfigPayload(collector: CollectorSettings = getSettings().collector) {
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
      // 不传 cdp_port：由 collector 默认 9222 决定，API 不持有浏览器调试端口配置。
      boss: {
        enabled: collector.bossEnabled,
        browser: collector.bossBrowser,
        cities: collector.bossCities,
        max_pages_per_keyword: collector.bossMaxPagesPerKeyword,
        detail_cap_per_run: collector.bossDetailCapPerRun,
      },
    },
  }
}

/**
 * BOSS 登录窗口（collector `/boss/setup`）会阻塞等待用户在浏览器里完成登录。
 * 总等待上限统一收紧到 270s：desktop 的 `app://` 转发在 Electron 主进程里用的是 Node 内置 fetch，
 * 其 undici 默认 headersTimeout 恰好是 300s（实测 300s 触发 HeadersTimeoutError）；留 30s 余量，
 * 保证登录超时也能以可读的 200 `{ok:false, message}` 回到前端，而不是被桌面端先断成 502。
 */
const BOSS_SETUP_TIMEOUT_SEC = 270
/** API 侧兜底：即使 collector 卡死也要在 330s 前结束等待，避免请求永久挂起。 */
const BOSS_SETUP_ABORT_MS = 330_000
/**
 * Node 内置 fetch 的 300s headersTimeout/bodyTimeout 会先于 330s 兜底触发，因此改用 `undici` 包的
 * fetch + 独立 Agent 放宽到 360s；不修改全局 dispatcher，AI 上游请求的代理设置不受影响。
 */
const BOSS_SETUP_HTTP_TIMEOUT_MS = 360_000
/** 透传给前端的 collector 错误详情上限：截断超长内容，避免把内部堆栈整段抛给前端。 */
const MAX_COLLECTOR_ERROR_CHARS = 360

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function parseJson(text: string): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(text) }
  } catch {
    return { ok: false }
  }
}

function clampText(value: string, max: number): string {
  const compact = value.replace(/\s+/g, ' ').trim()
  return compact.length <= max ? compact : `${compact.slice(0, max)}…`
}

/** 从 fetch 的网络错误里提取可读原因（连接拒绝/超时等），截断后供 502 文案使用。 */
function collectorFailureDetail(error: unknown): string {
  if (error instanceof Error && error.name === 'TimeoutError') {
    return '等待 BOSS 登录窗口响应超时，请查看采集服务日志后重试'
  }
  const cause = error instanceof Error ? error.cause : undefined
  const causeMessage = cause instanceof Error ? cause.message : ''
  const message = causeMessage || (error instanceof Error ? error.message : String(error ?? ''))
  return clampText(message, 160) || '请确认采集服务已启动后重试'
}

/** collector 的错误字段只做超长截断，其余字段原样透传（200 的 ok/message/browser/profileDir/copiedLoginState 不动）。 */
function clampErrorPayload(value: unknown): unknown {
  if (!isPlainObject(value) || typeof value.error !== 'string' || value.error.length <= MAX_COLLECTOR_ERROR_CHARS) return value
  return { ...value, error: `${value.error.slice(0, MAX_COLLECTOR_ERROR_CHARS)}…` }
}

/** 把 collector 的 HTTP 状态与 JSON 映射为 API 响应；解析失败归为 502 可读错误。 */
function bossSetupResponse(status: number, ok: boolean, text: string): Response {
  const parsed = parseJson(text)
  if (ok) {
    if (!parsed.ok || !isPlainObject(parsed.value) || typeof parsed.value.ok !== 'boolean') {
      console.warn(`[collection] collector /boss/setup 返回异常响应（HTTP ${status}）：${clampText(text, 200)}`)
      return Response.json({ ok: false, error: `采集服务响应异常：无法解析 BOSS 登录结果（HTTP ${status}），请查看采集服务日志后重试。` }, { status: 502 })
    }
    // 200 也包含预期内失败（登录超时/取消/浏览器起不来）：ok:false + message 原样透传，由前端展示。
    return Response.json(parsed.value, { status })
  }
  if (parsed.ok && isPlainObject(parsed.value)) {
    // 400（参数）/409（任务运行中或已有登录窗口）/500（未预期异常）的状态码与 JSON 原样透传。
    return Response.json(clampErrorPayload(parsed.value), { status })
  }
  // 非 JSON 错误体（崩溃/代理错误页等）只进服务端日志，不透传原始内容，避免把内部堆栈抛给前端。
  console.warn(`[collection] collector /boss/setup 返回非 JSON 响应（HTTP ${status}）：${clampText(text, 200)}`)
  return Response.json({ ok: false, error: `采集服务响应异常（HTTP ${status}），请查看采集服务日志后重试。` }, { status: 502 })
}

/** 转发到 collector 的 `/boss/setup`（阻塞等待登录，最长约 270s），透传状态与 JSON。 */
async function forwardBossSetup(browser: BossBrowser): Promise<Response> {
  const agent = new Agent({
    headersTimeout: BOSS_SETUP_HTTP_TIMEOUT_MS,
    bodyTimeout: BOSS_SETUP_HTTP_TIMEOUT_MS,
    connectTimeout: 10_000,
    // 登录窗口调用低频且阻塞时间长，用完即销毁连接池，不在进程里长期保留空闲 socket。
    keepAliveTimeout: 1,
    keepAliveMaxTimeout: 1,
  })
  try {
    const response = await undiciFetch(`${collectorUrl()}/boss/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        browser,
        timeoutSec: BOSS_SETUP_TIMEOUT_SEC,
        copyLoginState: true,
      }),
      signal: AbortSignal.timeout(BOSS_SETUP_ABORT_MS),
      dispatcher: agent,
    })
    const text = await response.text()
    return bossSetupResponse(response.status, response.ok, text)
  } catch (error) {
    return Response.json(
      { ok: false, error: `采集服务不可用：${collectorFailureDetail(error)}`, code: 'COLLECTOR_UNAVAILABLE' },
      { status: 502 },
    )
  } finally {
    await agent.destroy().catch(() => {})
  }
}

/** body 可空或 `{browser?: 'auto'|'edge'|'chrome'}`；未知字段（如 timeoutSec/copyLoginState）一律忽略，不能由调用方覆盖。 */
const bossSetupBodySchema = z.object({
  browser: bossBrowserSchema.optional(),
})

/**
 * 采集路由。`getCollector` 默认读设置中心当前快照；测试可注入固定设置验证 payload / 缺省 browser 映射。
 */
export function createCollectionRoute(getCollector: () => CollectorSettings = () => getSettings().collector) {
  return new Hono()
    .post('/runs', async (c) => {
      const response = await proxy('/runs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(collectorConfigPayload(getCollector())),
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
    .post('/boss/setup', async (c) => {
      const raw = await c.req.text()
      let body: unknown = {}
      if (raw.trim()) {
        try {
          body = JSON.parse(raw)
        } catch {
          return c.json({ ok: false, error: '请求体不是有效的 JSON' }, 400)
        }
      }
      // 空 body 与 JSON null 都视为缺省（使用当前设置的 bossBrowser）。
      if (body === null || body === undefined) body = {}
      if (!isPlainObject(body)) return c.json({ ok: false, error: '请求体必须为 JSON 对象' }, 400)
      const parsed = bossSetupBodySchema.safeParse(body)
      if (!parsed.success) {
        return c.json({ ok: false, error: '浏览器类型无效：仅支持 auto、edge、chrome。' }, 400)
      }
      return forwardBossSetup(parsed.data.browser ?? getCollector().bossBrowser)
    })
}

export const collectionRoute = createCollectionRoute()
