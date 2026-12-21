import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { CollectionApiError, setupBossLogin, startCollection } from '../src/lib/collectionApi'

type FetchCall = { url: string; init?: RequestInit }

function jsonResponse(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } })
}

function mockFetch(t: TestContext, handler: (url: string, init?: RequestInit) => Response | Promise<Response>): FetchCall[] {
  const calls: FetchCall[] = []
  const original = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    calls.push({ url, init })
    return handler(url, init)
  }) as typeof fetch
  t.after(() => {
    globalThis.fetch = original
  })
  return calls
}

test('setupBossLogin：POST /collection/boss/setup，带浏览器选择、不设超时/中止信号，解析成功响应', async (t) => {
  const calls = mockFetch(t, () => jsonResponse({
    ok: true,
    message: '登录成功',
    browser: 'edge',
    profileDir: 'C:\\Users\\demo\\boss-profile',
    copiedLoginState: true,
  }))
  const result = await setupBossLogin('edge')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, '/api/collection/boss/setup')
  assert.equal(calls[0].init?.method, 'POST')
  const headers = calls[0].init?.headers as Record<string, string> | undefined
  assert.equal(headers?.['Content-Type'], 'application/json')
  assert.deepEqual(JSON.parse(String(calls[0].init?.body)), { browser: 'edge' })
  // 后端最长阻塞约 270 秒等用户登录：不能带 AbortSignal/超时。
  assert.equal(calls[0].init?.signal, undefined)
  assert.deepEqual(result, {
    ok: true,
    message: '登录成功',
    browser: 'edge',
    profileDir: 'C:\\Users\\demo\\boss-profile',
    copiedLoginState: true,
  })
})

test('setupBossLogin：HTTP 200 但 ok=false（超时/取消）按结果返回，供组件展示 message', async (t) => {
  mockFetch(t, () => jsonResponse({
    ok: false,
    message: '等待登录超时，请重试',
    browser: 'chrome',
    profileDir: 'C:\\Users\\demo\\boss-profile',
    copiedLoginState: false,
  }))
  const result = await setupBossLogin('chrome')
  assert.equal(result.ok, false)
  assert.equal(result.message, '等待登录超时，请重试')
  assert.equal(result.browser, 'chrome')
  assert.equal(result.copiedLoginState, false)
})

test('setupBossLogin：409（采集任务运行中）抛出带 status 与可读 error 的 CollectionApiError', async (t) => {
  mockFetch(t, () => jsonResponse({ ok: false, error: '采集任务运行中，请等待本轮采集结束后再打开 BOSS 登录窗口' }, 409))
  await assert.rejects(() => setupBossLogin('auto'), (error: unknown) => {
    assert.ok(error instanceof CollectionApiError)
    assert.equal(error.status, 409)
    assert.equal(error.message, '采集任务运行中，请等待本轮采集结束后再打开 BOSS 登录窗口')
    return true
  })
})

test('setupBossLogin：502（采集服务不可用）使用响应 JSON 的 error；非 JSON 502 使用兜底文案', async (t) => {
  mockFetch(t, () => jsonResponse({ ok: false, error: '采集服务不可用：connect ECONNREFUSED' }, 502))
  await assert.rejects(() => setupBossLogin('auto'), (error: unknown) => {
    assert.ok(error instanceof CollectionApiError)
    assert.equal(error.status, 502)
    assert.equal(error.message, '采集服务不可用：connect ECONNREFUSED')
    return true
  })

  mockFetch(t, () => new Response('Bad Gateway', { status: 502 }))
  await assert.rejects(() => setupBossLogin('auto'), (error: unknown) => {
    assert.ok(error instanceof CollectionApiError)
    assert.equal(error.status, 502)
    assert.match(error.message, /采集服务不可用/)
    return true
  })
})

test('setupBossLogin：400 参数错误使用响应里的可读 error', async (t) => {
  mockFetch(t, () => jsonResponse({ ok: false, error: '浏览器类型无效：仅支持 auto、edge、chrome。' }, 400))
  await assert.rejects(() => setupBossLogin('auto'), (error: unknown) => {
    assert.ok(error instanceof CollectionApiError)
    assert.equal(error.status, 400)
    assert.match(error.message, /浏览器类型无效/)
    return true
  })
})

test('startCollection：任务运行中的 409 快照照常返回；等待 BOSS 登录的 409 抛出可读错误', async (t) => {
  const snapshot = { id: 'run-running', status: 'running', sources: [] }
  mockFetch(t, () => jsonResponse(snapshot, 409))
  const running = await startCollection()
  assert.equal(running.id, 'run-running')
  assert.equal(running.status, 'running')

  mockFetch(t, () => jsonResponse({ error: '正在等待 BOSS 登录，请登录完成后再开始采集', code: 'BOSS_SETUP_IN_PROGRESS' }, 409))
  await assert.rejects(() => startCollection(), (error: unknown) => {
    assert.ok(error instanceof CollectionApiError)
    assert.equal(error.status, 409)
    assert.equal(error.message, '正在等待 BOSS 登录，请登录完成后再开始采集')
    return true
  })
})

test('startCollection：202 返回采集运行快照', async (t) => {
  const snapshot = { id: 'run-new', status: 'running', sources: [] }
  const calls = mockFetch(t, () => jsonResponse(snapshot, 202))
  const started = await startCollection()
  assert.equal(calls[0].url, '/api/collection/runs')
  assert.equal(calls[0].init?.method, 'POST')
  assert.equal(started.id, 'run-new')
})
