import assert from 'node:assert/strict'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { after, test } from 'node:test'
import { Hono } from 'hono'
import { collectorSettingsDefaults, type CollectorSettings } from '../settings/schema'

const { collectionRoute, createCollectionRoute } = await import('./collection')

type Reply = { status?: number; body?: string; contentType?: string }
type SeenRequest = {
  method: string
  url: string
  contentType: string
  contentLength: string | undefined
  transferEncoding: string | undefined
  body: Record<string, unknown>
}

let reply: Reply = { status: 200, body: '{}' }
const seen: SeenRequest[] = []

// 本地 mock collector：真实走 HTTP，覆盖 API 的 undici 转发/超时/透传路径（不 mock 全局 fetch）。
const collector = http.createServer((req, res) => {
  let raw = ''
  req.on('data', (chunk) => { raw += chunk })
  req.on('end', () => {
    seen.push({
      method: req.method ?? '',
      url: req.url ?? '',
      contentType: String(req.headers['content-type'] ?? ''),
      contentLength: req.headers['content-length'] === undefined ? undefined : String(req.headers['content-length']),
      transferEncoding: req.headers['transfer-encoding'] === undefined ? undefined : String(req.headers['transfer-encoding']),
      body: raw ? JSON.parse(raw) as Record<string, unknown> : {},
    })
    const { status = 200, body = '', contentType = 'application/json; charset=utf-8' } = reply
    res.writeHead(status, { 'Content-Type': contentType })
    res.end(body)
  })
})
await new Promise<void>((resolve) => collector.listen(0, '127.0.0.1', resolve))
const collectorUrl = `http://127.0.0.1:${(collector.address() as AddressInfo).port}`
process.env.COLLECTOR_INTERNAL_URL = collectorUrl

const defaultApp = new Hono().route('/api/collection', collectionRoute)

function appWith(overrides: Partial<CollectorSettings>): Hono {
  const settings: CollectorSettings = { ...collectorSettingsDefaults(), ...overrides }
  return new Hono().route('/api/collection', createCollectionRoute(() => settings))
}

function reset(next: Reply): void {
  reply = next
  seen.length = 0
}

function postSetup(target: Hono, body?: string) {
  return target.request('/api/collection/boss/setup', {
    method: 'POST',
    ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body }),
  })
}

after(async () => {
  collector.closeAllConnections()
  await new Promise<void>((resolve) => collector.close(() => resolve()))
})

test('POST /boss/setup 缺省 body：用当前设置 bossBrowser（默认 auto）转发，等待上限 270s', async () => {
  const result = {
    ok: true,
    message: '已打开 BOSS 登录窗口，请在弹出的浏览器中完成登录',
    browser: 'edge',
    profileDir: 'C:\\Users\\me\\AppData\\Roaming\\strata\\boss-profile',
    copiedLoginState: true,
  }
  reset({ status: 200, body: JSON.stringify(result) })
  const response = await postSetup(defaultApp)
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), result)
  assert.equal(seen.length, 1)
  assert.equal(seen[0].method, 'POST')
  assert.equal(seen[0].url, '/boss/setup')
  assert.match(seen[0].contentType, /^application\/json/)
  // collector 只接受定长请求体（Content-Length），不能变成 chunked。
  assert.equal(seen[0].transferEncoding, undefined)
  assert.equal(seen[0].contentLength, String(Buffer.byteLength(JSON.stringify({ browser: 'auto', timeoutSec: 270, copyLoginState: true }))))
  assert.deepEqual(seen[0].body, { browser: 'auto', timeoutSec: 270, copyLoginState: true })
})

test('缺省 browser 取当前设置的 bossBrowser（而非写死 auto）；空 body / {} / null 都按缺省处理', async () => {
  const app = appWith({ bossBrowser: 'chrome' })
  for (const body of [undefined, '{}', 'null']) {
    reset({ status: 200, body: JSON.stringify({ ok: true, message: 'ok', browser: 'chrome', profileDir: 'x', copiedLoginState: true }) })
    const response = await postSetup(app, body)
    assert.equal(response.status, 200)
    assert.deepEqual(seen[0].body, { browser: 'chrome', timeoutSec: 270, copyLoginState: true })
  }
})

test('指定 browser 覆盖当前设置；auto/edge/chrome 三个合法值都原样转发', async () => {
  const app = appWith({ bossBrowser: 'edge' })
  for (const browser of ['auto', 'edge', 'chrome']) {
    reset({ status: 200, body: JSON.stringify({ ok: true, message: 'ok', browser, profileDir: 'x', copiedLoginState: true }) })
    const response = await postSetup(app, JSON.stringify({ browser }))
    assert.equal(response.status, 200)
    assert.deepEqual(seen[0].body, { browser, timeoutSec: 270, copyLoginState: true })
  }
})

test('调用方不能覆盖 timeoutSec / copyLoginState 等内部参数', async () => {
  reset({ status: 200, body: JSON.stringify({ ok: true, message: 'ok', browser: 'edge', profileDir: 'x', copiedLoginState: true }) })
  const response = await postSetup(defaultApp, JSON.stringify({ browser: 'edge', timeoutSec: 600, copyLoginState: false, cdpPort: 9223 }))
  assert.equal(response.status, 200)
  assert.deepEqual(seen[0].body, { browser: 'edge', timeoutSec: 270, copyLoginState: true })
})

test('collector 200 ok:false（登录超时/取消/浏览器起不来）状态码与 JSON 原样透传', async () => {
  const result = {
    ok: false,
    message: '等待 BOSS 登录超时（270 秒），请重试',
    browser: null,
    profileDir: 'C:\\Users\\me\\AppData\\Roaming\\strata\\boss-profile',
    copiedLoginState: false,
  }
  reset({ status: 200, body: JSON.stringify(result) })
  const response = await postSetup(defaultApp, JSON.stringify({ browser: 'edge' }))
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), result)
  assert.deepEqual(seen[0].body, { browser: 'edge', timeoutSec: 270, copyLoginState: true })
})

test('collector 409（任务运行中/已有登录窗口）状态码与错误透传', async () => {
  const result = { ok: false, error: '采集任务运行中，请等待本轮采集结束后再打开 BOSS 登录窗口' }
  reset({ status: 409, body: JSON.stringify(result) })
  const response = await postSetup(defaultApp)
  assert.equal(response.status, 409)
  assert.deepEqual(await response.json(), result)
})

test('collector 400/500 透传；超长错误详情截断后才透出', async () => {
  const invalid = { ok: false, error: '浏览器类型无效：仅支持 auto、edge、chrome' }
  reset({ status: 400, body: JSON.stringify(invalid) })
  const badRequest = await postSetup(defaultApp, JSON.stringify({ browser: 'edge' }))
  assert.equal(badRequest.status, 400)
  assert.deepEqual(await badRequest.json(), invalid)

  const longError = `打开 BOSS 登录窗口失败：RuntimeError: ${'x'.repeat(800)}`
  reset({ status: 500, body: JSON.stringify({ ok: false, error: longError }) })
  const failed = await postSetup(defaultApp)
  assert.equal(failed.status, 500)
  const body = await failed.json()
  assert.equal(body.ok, false)
  assert.equal(body.error.length, 361)
  assert.ok(body.error.startsWith('打开 BOSS 登录窗口失败：RuntimeError: '))
  assert.ok(body.error.endsWith('…'))
})

test('collector 不可达 → 502 采集服务不可用（中文可读、详情截断）', async () => {
  const probe = http.createServer()
  await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve))
  const deadPort = (probe.address() as AddressInfo).port
  await new Promise<void>((resolve) => probe.close(() => resolve()))
  const original = process.env.COLLECTOR_INTERNAL_URL
  process.env.COLLECTOR_INTERNAL_URL = `http://127.0.0.1:${deadPort}`
  try {
    const response = await postSetup(defaultApp)
    assert.equal(response.status, 502)
    const body = await response.json()
    assert.equal(body.ok, false)
    assert.equal(body.code, 'COLLECTOR_UNAVAILABLE')
    assert.match(body.error, /^采集服务不可用：/)
    assert.match(body.error, /ECONNREFUSED|connect/)
    assert.ok(body.error.length < 200, `错误详情应截断，实际 ${body.error.length} 字符`)
  } finally {
    process.env.COLLECTOR_INTERNAL_URL = original
  }
})

test('非法 browser → 400，且不访问 collector', async () => {
  reset({ status: 200, body: JSON.stringify({ ok: true, message: 'ok', browser: 'auto', profileDir: 'x', copiedLoginState: true }) })
  for (const body of [{ browser: 'firefox' }, { browser: '' }, { browser: ' auto ' }, { browser: 123 }, { browser: null }]) {
    const response = await postSetup(defaultApp, JSON.stringify(body))
    assert.equal(response.status, 400)
    const payload = await response.json()
    assert.equal(payload.ok, false)
    assert.equal(payload.error, '浏览器类型无效：仅支持 auto、edge、chrome。')
  }
  assert.equal(seen.length, 0)
})

test('请求体不是 JSON 对象 → 400，且不访问 collector', async () => {
  reset({ status: 200, body: JSON.stringify({ ok: true, message: 'ok', browser: 'auto', profileDir: 'x', copiedLoginState: true }) })
  const cases: { body: string; error: string }[] = [
    { body: '{bad json', error: '请求体不是有效的 JSON' },
    { body: '[]', error: '请求体必须为 JSON 对象' },
    { body: '"edge"', error: '请求体必须为 JSON 对象' },
    { body: '123', error: '请求体必须为 JSON 对象' },
  ]
  for (const item of cases) {
    const response = await postSetup(defaultApp, item.body)
    assert.equal(response.status, 400)
    const payload = await response.json()
    assert.equal(payload.ok, false)
    assert.equal(payload.error, item.error)
  }
  assert.equal(seen.length, 0)
})

test('collector 返回非 JSON / 非对象 → 502 可读错误，不透出原始错误页或堆栈', async () => {
  reset({ status: 500, body: '<html><body>Internal Server Error</body></html>', contentType: 'text/html' })
  const html = await postSetup(defaultApp)
  assert.equal(html.status, 502)
  const htmlBody = await html.json()
  assert.equal(htmlBody.ok, false)
  assert.match(htmlBody.error, /采集服务响应异常（HTTP 500）/)
  assert.ok(!htmlBody.error.includes('<html>'))

  reset({ status: 200, body: 'not-json', contentType: 'text/plain' })
  const text = await postSetup(defaultApp)
  assert.equal(text.status, 502)
  const textBody = await text.json()
  assert.equal(textBody.ok, false)
  assert.match(textBody.error, /采集服务响应异常：无法解析 BOSS 登录结果（HTTP 200）/)

  reset({ status: 200, body: '[]' })
  const array = await postSetup(defaultApp)
  assert.equal(array.status, 502)
  assert.equal((await array.json()).ok, false)
})
