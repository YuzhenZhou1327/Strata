// Strata 桌面端 Electron 主进程。
// 职责：内嵌 PG 生命周期、api 子进程、单源加载渲染页面、优雅退出。
// 打包后数据全部落在系统 userData（取 package.json 的 name：strata-desktop，
// 即 win %APPDATA%\strata-desktop、mac ~/Library/Application Support/strata-desktop），
// 安装目录零写入。
import { app, BrowserWindow, Menu, dialog, protocol, session, shell } from 'electron'
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'

const isPackaged = app.isPackaged

// 固定 app:// origin：随机 api 端口下 http://127.0.0.1:<port> 每次启动都是新 origin，
// localStorage（工作台布局等客户端状态）会被整体清掉。注册特权 scheme 让
// app://strata 成为永久稳定的 origin，/api/* 由协议路由转发到本机 api。
const APP_ORIGIN = 'app://strata'
protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
])

// ---------------------------------------------------------------------------
// 日志：userData/logs/desktop.log
// 桌面版没有可看的 stdout：只写文件，且带轮转与上限，避免任何回显环路把硬盘写满。
// ---------------------------------------------------------------------------
const userData = app.getPath('userData')
const dbDir = path.join(userData, 'db')
const uploadsDir = path.join(userData, 'uploads')
const logsDir = path.join(userData, 'logs')
for (const dir of [dbDir, uploadsDir, logsDir]) mkdirSync(dir, { recursive: true })
const logFile = path.join(logsDir, 'desktop.log')
const rotatedLogFile = path.join(logsDir, 'desktop.old.log')
/** 单个日志文件上限；超过即轮转，只留一份旧档。 */
const LOG_MAX_BYTES = 8 * 1024 * 1024
/** 高于该值的旧档只可能是老版本失控写出的遗留文件，启动时直接清理。 */
const LOG_LEGACY_OLD_MAX_BYTES = LOG_MAX_BYTES * 2
let logBytes = 0

/**
 * 轮转日志：把当前文件改名成 desktop.old.log（覆盖上一份），重新开写。
 * 写入失败不影响主流程。
 */
function rotateLogFile(): void {
  try {
    rmSync(rotatedLogFile, { force: true })
  } catch {
    // 旧档删不掉不影响后续尝试
  }
  try {
    if (existsSync(logFile)) renameSync(logFile, rotatedLogFile)
  } catch {
    // 轮转失败时继续写当前文件；logBytes 仍需复位，避免每次写入都重试失败
  }
  logBytes = 0
}

/**
 * 启动时初始化：清理老版本可能留下的失控旧档；当前日志已超限则先轮转。
 * 运行期间 writeLogLine 会继续按大小轮转，避免长驻会话把日志写满磁盘。
 */
function initLogFile(): void {
  try {
    if (existsSync(rotatedLogFile) && statSync(rotatedLogFile).size > LOG_LEGACY_OLD_MAX_BYTES) {
      rmSync(rotatedLogFile, { force: true })
    }
    if (existsSync(logFile) && statSync(logFile).size >= LOG_MAX_BYTES) {
      rotateLogFile()
      // 刚轮转出的旧档若本身是失控的超大文件，不再保留。
      if (existsSync(rotatedLogFile) && statSync(rotatedLogFile).size > LOG_LEGACY_OLD_MAX_BYTES) {
        rmSync(rotatedLogFile, { force: true })
      }
    }
    logBytes = existsSync(logFile) ? statSync(logFile).size : 0
  } catch {
    logBytes = 0
  }
}

const debugToConsole = process.env.STRATA_DEBUG === '1' && Boolean(process.stdout.isTTY)

function writeLogLine(line: string): void {
  try {
    const payload = `${line}\n`
    const bytes = Buffer.byteLength(payload)
    if (logBytes > 0 && logBytes + bytes > LOG_MAX_BYTES) {
      rotateLogFile()
      if (existsSync(rotatedLogFile) && statSync(rotatedLogFile).size > LOG_LEGACY_OLD_MAX_BYTES) {
        rmSync(rotatedLogFile, { force: true })
      }
    }
    appendFileSync(logFile, payload)
    logBytes += bytes
  } catch {
    // 日志失败不阻断主流程
  }
}

function log(message: string): void {
  writeLogLine(`[${new Date().toISOString()}] ${message.replace(/\s+$/, '')}`)
  // 桌面进程的 stdout 宿主不可靠：socket 写失败以异步 EPIPE 冒泡，同步 try/catch
  // 拦不住，会与 uncaughtException 处理器互触发成死循环。因此只在交互式终端 +
  // STRAATA_DEBUG=1 时才回显。
  if (debugToConsole) {
    try {
      process.stdout.write(`${message}\n`)
    } catch {
      // 忽略控制台故障
    }
  }
}

// 未捕获异常：先落日志，避免整窗闪退。必须防重入——处理器自身写日志时报错会再次
// 触发 uncaughtException，形成指数级刷盘；同时限制同一错误的记录次数。
let handlingFatal = false
const fatalCounter = new Map<string, number>()

process.on('uncaughtException', (error) => {
  if (handlingFatal) return
  handlingFatal = true
  try {
    const text = error instanceof Error ? (error.stack ?? error.message) : String(error)
    const fingerprint = text.split('\n').slice(0, 2).join('|').slice(0, 160)
    const seen = (fatalCounter.get(fingerprint) ?? 0) + 1
    fatalCounter.set(fingerprint, seen)
    if (seen <= 3) writeLogLine(`[${new Date().toISOString()}] 未捕获异常（第 ${seen} 次）：${text}`)
    else if (seen === 4) writeLogLine(`[${new Date().toISOString()}] 同类未捕获异常已重复出现，后续不再记录：${fingerprint}`)
  } finally {
    handlingFatal = false
  }
})

// ---------------------------------------------------------------------------
// app:// 协议路由：/api/* 转发本机 api 子进程，其余走 webDist 静态文件
// ---------------------------------------------------------------------------
let apiOrigin = ''

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
}

/**
 * 长阻塞接口转发：Node 内置 fetch（undici）默认 headersTimeout/bodyTimeout = 300s，
 * BOSS 登录窗口在 collector 侧最多阻塞 timeoutSec（API 固定发 270s，collector 默认 270s），
 * 经 API 转发回来会踩 300s 线，前端会先看到 502 而不是登录成功/超时提示。
 * 这里改用 node:http 直连本机 api（不设超时，超时由 collector/API 的 270s/330s 兜底）。
 * 仅用于 /api/collection/boss/setup 这类小体量 JSON 请求（缓冲请求/响应体）；
 * 其余 /api/* 仍走 fetch 以保留 SSE 流式透传。
 */
function forwardLongRunningApiRequest(request: Request, target: string): Promise<Response> {
  return (async () => {
    const targetUrl = new URL(target)
    const headers: Record<string, string> = {}
    request.headers.forEach((value, key) => {
      // 与 fetch 转发同样去掉 host/origin/referer；长度由本函数按实际请求体重算，
      // 连接头与压缩协商交给 node:http 自己处理（响应体缓冲后原样返回）。
      if (['host', 'origin', 'referer', 'content-length', 'connection', 'accept-encoding'].includes(key)) return
      headers[key] = value
    })
    let body: Buffer | undefined
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      try {
        body = Buffer.from(await request.arrayBuffer())
      } catch {
        body = undefined
      }
      headers['content-length'] = String(body?.length ?? 0)
    }
    return await new Promise<Response>((resolve) => {
      const fail = (error: unknown) => {
        log(`api 转发失败 ${targetUrl.pathname}：${String(error)}`)
        resolve(
          new Response(JSON.stringify({ error: '本地服务暂时不可用' }), {
            status: 502,
            headers: { 'Content-Type': 'application/json; charset=utf-8' },
          }),
        )
      }
      const upstream = http.request(
        targetUrl,
        { method: request.method, headers },
        (upstreamResponse) => {
          const chunks: Buffer[] = []
          upstreamResponse.on('data', (chunk: Buffer | string) => {
            chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk)
          })
          upstreamResponse.on('error', fail)
          upstreamResponse.on('end', () => {
            const responseHeaders = new Headers()
            for (const [key, value] of Object.entries(upstreamResponse.headers)) {
              if (value === undefined) continue
              // 响应体已缓冲，重新按实际字节数给长度；跳过逐跳头避免 Response 与原始分块冲突。
              if (['transfer-encoding', 'connection', 'keep-alive', 'content-length'].includes(key)) continue
              if (Array.isArray(value)) {
                for (const item of value) responseHeaders.append(key, item)
              } else {
                responseHeaders.set(key, value)
              }
            }
            const responseBody = Buffer.concat(chunks)
            responseHeaders.set('content-length', String(responseBody.length))
            resolve(
              new Response(responseBody, {
                status: upstreamResponse.statusCode ?? 502,
                headers: responseHeaders,
              }),
            )
          })
        },
      )
      upstream.on('error', fail)
      upstream.end(body)
    })
  })()
}

function installAppProtocol(webDist: string) {
  const normalizedRoot = path.resolve(webDist)
  protocol.handle('app', (request) => {
    const url = new URL(request.url)
    let pathname: string
    try {
      pathname = decodeURIComponent(url.pathname)
    } catch {
      return new Response('Bad Request', { status: 400 })
    }
    if (pathname.startsWith('/api/')) {
      const target = `${apiOrigin}${pathname}${url.search}`
      // BOSS 登录窗口是唯一可能阻塞数分钟的接口：绕开 Node fetch 的 300s 默认超时，避免误报 502。
      if (pathname.replace(/\/+$/, '') === '/api/collection/boss/setup') {
        return forwardLongRunningApiRequest(request, target)
      }
      // 转发到本机 api：保留方法/头/流式 body（AI 对话 SSE 依赖流式透传）。
      const headers = new Headers(request.headers)
      headers.delete('host')
      headers.delete('origin')
      headers.delete('referer')
      return fetch(target, {
        method: request.method,
        headers,
        body: request.body ?? undefined,
        ...(request.body ? { duplex: 'half' } : {}),
      }).catch((error) => {
        log(`api 转发失败 ${pathname}：${String(error)}`)
        return new Response(JSON.stringify({ error: '本地服务暂时不可用' }), {
          status: 502,
          headers: { 'Content-Type': 'application/json; charset=utf-8' },
        })
      })
    }
    const relative = pathname.replace(/^\/+/, '')
    const candidate = path.resolve(normalizedRoot, relative)
    const rel = path.relative(normalizedRoot, candidate)
    let file = path.join(normalizedRoot, 'index.html')
    if (rel && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel)) {
      try {
        if (statSync(candidate, { throwIfNoEntry: false })?.isFile()) file = candidate
      } catch {
        // 非法路径按 SPA 路由回退首页
      }
    }
    // SPA 无路由：路径缺失、越界或非常规扩展一律回首页
    const type = MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream'
    return new Response(readFileSync(file), { status: 200, headers: { 'Content-Type': type } })
  })
}

// ---------------------------------------------------------------------------
// 全局句柄
// ---------------------------------------------------------------------------
interface LocalPgInstance {
  stop(): Promise<void>
}

let pg: LocalPgInstance | null = null
let apiChild: ChildProcess | null = null
let collectorChild: ChildProcess | null = null
let mainWindow: BrowserWindow | null = null
let backendStartup: Promise<string> | null = null
let shuttingDown = false
let teardownPromise: Promise<void> | null = null

/** 启动途中被退出流程取消时抛出，区别于真正的启动失败（不应弹错误框）。 */
class StartupCancelledError extends Error {
  constructor(stage: string) {
    super(`应用正在退出，已取消${stage}`)
    this.name = 'StartupCancelledError'
  }
}

function ensureStartupActive(stage: string): void {
  if (shuttingDown) throw new StartupCancelledError(stage)
}

// 单实例：重复启动时聚焦已有窗口，避免双开两个内嵌 PG。
if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  // 拿到单实例锁后才做启动轮转，避免第二个实例退出时改动主实例正在写的日志。
  initLogFile()
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.focus()
    }
  })
}

// ---------------------------------------------------------------------------
// 工具
// ---------------------------------------------------------------------------
function listenOnEphemeralPort(): Promise<net.Server> {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject)
      resolve(server)
    })
  })
}

/**
 * 同时占用 N 个临时端口再统一释放，保证本次分配到的端口互不相同。
 * 逐个 listen/close 会先释放再取下一个，系统可能把刚释放的 ephemeral 端口复用给 api/collector。
 */
async function allocateDistinctPorts(count: number): Promise<number[]> {
  const servers: net.Server[] = []
  try {
    for (let i = 0; i < count; i++) servers.push(await listenOnEphemeralPort())
    return servers.map((server) => {
      const address = server.address()
      if (typeof address !== 'object' || address === null) throw new Error('无法获取本地端口')
      return address.port
    })
  } finally {
    await Promise.all(
      servers.map(
        (server) =>
          new Promise<void>((resolve) => {
            server.close(() => resolve())
          }),
      ),
    )
  }
}

async function waitForHttp(url: string, timeoutMs: number, isCancelled?: () => boolean): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (isCancelled?.()) throw new StartupCancelledError('等待本地服务就绪')
    const controller = new AbortController()
    const requestTimer = setTimeout(() => controller.abort(), 1500)
    try {
      const response = await fetch(url, { signal: controller.signal })
      if (response.ok) return
    } catch {
      // 尚未就绪
    } finally {
      clearTimeout(requestTimer)
    }
    if (isCancelled?.()) throw new StartupCancelledError('等待本地服务就绪')
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  throw new Error(`等待本地服务超时：${url}`)
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label}超时（${timeoutMs}ms）`)), timeoutMs)
    promise.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error) => {
        clearTimeout(timer)
        reject(error)
      },
    )
  })
}

/** 统一把抛出的东西变成可读文本（embedded-postgres 进程早退时 reject() 不带参数）。 */
function describeError(error: unknown): string {
  if (error instanceof Error) return error.stack ?? error.message
  if (error && typeof error === 'object') {
    const message = (error as { message?: unknown }).message
    if (message) return String(message)
    try {
      const json = JSON.stringify(error)
      if (json && json !== '{}') return json
    } catch {
      // 继续走兜底
    }
  }
  return typeof error === 'undefined' ? '未知错误（无错误详情）' : String(error)
}

function killProcessTree(pid: number) {
  try {
    if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(pid), '/f', '/t'], { stdio: 'ignore' })
    else process.kill(pid, 'SIGKILL')
  } catch {
    // 尽力而为
  }
}

/** 结束已 spawn 的子进程；Windows 用 taskkill /T /F 清理整棵进程树（uv/collector 可能带子进程）。 */
function terminateChild(child: ChildProcess | null): void {
  if (!child) return
  try {
    if (process.platform === 'win32' && child.pid) {
      killProcessTree(child.pid)
    } else if (child.exitCode === null && child.signalCode === null) {
      child.kill()
    }
  } catch {
    // 已退出
  }
}

/** 等一组 pid 全部消失（最多 maxMs）。返回是否全部消失。 */
function waitForPidsGone(pids: number[], maxMs: number): boolean {
  const deadline = Date.now() + maxMs
  for (const pid of pids) {
    for (;;) {
      let alive = true
      try {
        process.kill(pid, 0)
      } catch {
        alive = false
      }
      if (!alive) break
      if (Date.now() >= deadline) return false
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 150)
    }
  }
  return true
}

/** 命令行中是否把 target 作为独立路径参数（空白/引号/行首尾为界），避免把 `db` 误配到 `db2`。 */
function commandContainsPathToken(command: string, target: string): boolean {
  const haystack = command.toLowerCase()
  const needle = target.toLowerCase()
  if (!needle) return false
  const isBoundary = (char: string | undefined) => char === undefined || char === '' || /[\s"']/.test(char)
  let from = 0
  for (;;) {
    const index = haystack.indexOf(needle, from)
    if (index < 0) return false
    const before = index === 0 ? '' : haystack[index - 1]
    const after = haystack[index + needle.length]
    if (isBoundary(before) && isBoundary(after)) return true
    from = index + 1
  }
}

function processIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/**
 * 找命令行里带本数据目录的 postgres 主进程 PID。
 * 不依赖 postmaster.pid：新实例启动失败时 PG 会把上一个孤儿写的 pid 文件删掉，
 * 光看 pid 文件就漏掉了真正占着共享内存的 postmaster（FATAL: pre-existing
 * shared memory block is still in use）。
 * Windows 脚本输出编码强制 UTF-8 且只输出纯 ASCII 的 PID（含中文用户名的数据目录也能匹配）；
 * macOS/Linux 只接受 postgres/postmaster 主进程且数据目录必须是完整路径参数。
 */
function findDataDirPostgresPids(): number[] {
  try {
    if (process.platform === 'win32') {
      // 脚本写临时文件再 -File 执行：避免 -Command 传参时内嵌引号被 Windows 剥掉。
      const scriptFile = path.join(tmpdir(), `strata-pg-scan-${process.pid}.ps1`)
      const script = [
        '$ErrorActionPreference = "Stop"',
        'try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false) } catch {}',
        'try {',
        '  $d = [string]$env:STRATA_PG_DATA_DIR',
        '  if ([string]::IsNullOrEmpty($d)) { exit 0 }',
        "  $f = $d.Replace('\\', '/')",
        '  $matched = @{}',
        "  Get-CimInstance Win32_Process -Filter 'Name=''postgres.exe''' | ForEach-Object {",
        '    $line = [string]$_.CommandLine',
        '    if ($line.Length -gt 0) {',
        '      $hit = $false',
        '      foreach ($p in @($d, $f)) {',
        '        $idx = 0',
        '        while (($idx = $line.IndexOf($p, $idx, [StringComparison]::OrdinalIgnoreCase)) -ge 0) {',
        '          $before = $idx -eq 0 -or [char]::IsWhiteSpace($line[$idx - 1]) -or $line[$idx - 1] -eq [char]34 -or $line[$idx - 1] -eq [char]39',
        '          $end = $idx + $p.Length',
        '          $after = $end -ge $line.Length -or [char]::IsWhiteSpace($line[$end]) -or $line[$end] -eq [char]34 -or $line[$end] -eq [char]39',
        '          if ($before -and $after) { $hit = $true; break }',
        '          $idx += 1',
        '        }',
        '        if ($hit) { break }',
        '      }',
        '      if ($hit) { $matched[[int]$_.ProcessId] = [int]$_.ParentProcessId }',
        '    }',
        '  }',
        '  $childIds = @{}',
        '  foreach ($entry in $matched.GetEnumerator()) {',
        '    $procId = [int]$entry.Key',
        '    $parentId = [int]$entry.Value',
        '    if ($parentId -ne $procId -and $matched.ContainsKey($parentId)) { $childIds[$procId] = $true }',
        '  }',
        '  foreach ($entry in $matched.GetEnumerator()) {',
        '    $procId = [int]$entry.Key',
        '    if (-not $childIds.ContainsKey($procId)) { [Console]::Out.WriteLine([string]$procId) }',
        '  }',
        '} catch { exit 1 }',
      ].join('\r\n')
      writeFileSync(scriptFile, script, 'utf8')
      let stdout = ''
      let scanError = ''
      try {
        const result = spawnSync(
          'powershell.exe',
          ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptFile],
          {
            encoding: 'utf8',
            windowsHide: true,
            timeout: 15_000,
            env: { ...process.env, STRATA_PG_DATA_DIR: dbDir },
          },
        )
        if (result.error) scanError = describeError(result.error)
        else if (result.status !== 0) {
          const stderr = String(result.stderr ?? '').trim().slice(0, 300)
          scanError = `powershell 退出码 ${String(result.status)}${stderr ? `：${stderr}` : ''}`
        }
        stdout = String(result.stdout ?? '')
      } finally {
        rmSync(scriptFile, { force: true })
      }
      if (scanError) log(`扫描残留 postgres 进程失败：${scanError}`)
      const pids = new Set<number>()
      for (const line of stdout.split(/\r?\n/)) {
        const trimmed = line.trim()
        if (!/^\d+$/.test(trimmed)) continue
        const pid = Number(trimmed)
        if (Number.isInteger(pid) && pid > 0 && pid !== process.pid) pids.add(pid)
      }
      return [...pids]
    }
    // -ww：macOS 的 ps 默认按终端宽度截断命令，数据目录参数在长路径末尾会被截掉。
    const result = spawnSync('ps', ['-axww', '-o', 'pid=,command='], { encoding: 'utf8', timeout: 15_000 })
    if (result.error) {
      log(`扫描残留 postgres 进程失败（ps）：${describeError(result.error)}`)
      return []
    }
    if (result.status !== 0) {
      log(`扫描残留 postgres 进程失败（ps 退出码 ${String(result.status)}）`)
      return []
    }
    const output = String(result.stdout ?? '')
    const targets = [dbDir, dbDir.replace(/\\/g, '/')]
    const pids = new Set<number>()
    for (const line of output.split(/\r?\n/)) {
      const match = /^\s*(\d+)\s+(.*)$/.exec(line)
      if (!match) continue
      const pid = Number(match[1])
      const command = match[2].trim()
      if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) continue
      // 只认主进程；`postgres: checkpointer` 等子进程、命令行恰好带路径的普通进程都不能杀。
      if (!/(^|[\s"'/])(?:postgres|postmaster)(?=\s|$)/i.test(command)) continue
      if (!targets.some((target) => commandContainsPathToken(command, target))) continue
      pids.add(pid)
    }
    return [...pids]
  } catch (error) {
    log(`扫描残留 postgres 进程异常：${describeError(error)}`)
    return []
  }
}

/**
 * 上一次异常退出可能留下孤儿 postmaster（占住数据目录锁/共享内存，新实例起不来）。
 * 仅回收命令行已确认匹配本数据目录的 postgres 主进程；postmaster.pid 中的 PID 只用于校验，
 * 不再直接采信（PID 可能已被系统复用，杀掉会误伤无关进程）。
 */
function recoverOrphanPostgres() {
  const confirmed = new Set<number>(findDataDirPostgresPids())
  let pidFilePid: number | null = null
  try {
    const raw = readFileSync(path.join(dbDir, 'postmaster.pid'), 'utf8').split(/\r?\n/, 1)[0]?.trim() ?? ''
    if (/^\d+$/.test(raw)) pidFilePid = Number(raw)
  } catch {
    // 没有 pid 文件
  }
  const alive = [...confirmed].filter((pid) => pid !== process.pid && processIsAlive(pid))
  if (alive.length === 0) {
    if (pidFilePid !== null && pidFilePid !== process.pid && !confirmed.has(pidFilePid) && processIsAlive(pidFilePid)) {
      log(`postmaster.pid 指向 PID ${pidFilePid}，但它不是命令行匹配当前数据目录的 postgres 主进程；已跳过以免 PID 复用误杀`)
    }
    return
  }
  log(`发现残留 postgres 主进程 pid=${alive.join(',')}（数据目录 ${dbDir}），正在回收`)
  for (const pid of alive) killProcessTree(pid)
  if (!waitForPidsGone(alive, 5000)) log('残留 postgres 回收超时，继续启动流程')
}

// ---------------------------------------------------------------------------
// 数据库凭据：与 userData/db 的持久集群配对，只生成一次。
// 密码文件与数据目录同处 userData（同一信任域；api 仅监听 127.0.0.1）。
// ---------------------------------------------------------------------------
interface DbCredentials {
  user: string
  password: string
}

function loadDbCredentials(defaultUser: string): DbCredentials {
  const file = path.join(userData, 'db-credentials.json')
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as DbCredentials
    if (parsed.user && parsed.password) return parsed
  } catch {
    // 首次启动或文件损坏：重新生成
  }
  const fresh: DbCredentials = { user: defaultUser, password: randomUUID().replace(/-/g, '') }
  try {
    writeFileSync(file, JSON.stringify(fresh, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 })
  } catch (error) {
    log(`凭据文件写入失败：${String(error)}`)
  }
  return fresh
}

/** 采集 sidecar：打包态用内置 exe；开发态尽力用 uv 跑源码，缺 Python 则跳过（不影响主功能）。 */
function startCollector(apiPort: number, collectorPort: number, proxyUrl: string | null) {
  const baseEnv = {
    ...process.env,
    API_BASE: `http://127.0.0.1:${apiPort}`,
    COLLECTOR_HOST: '127.0.0.1',
    COLLECTOR_PORT: String(collectorPort),
    // BOSS 直聘专用浏览器 profile（登录态）固定落在 userData 下：userData 是绝对路径，
    // dev 与打包态都生效，升级/重装不丢登录且不写安装目录。
    STRATA_BOSS_PROFILE_DIR: path.join(userData, 'boss-profile'),
    // 关键：宿主环境里的 NO_PROXY 可能带 IPv6 字面量（如 [::1]），httpx 解析会直接抛
    // InvalidURL: Invalid port——历史表现就是「采集执行失败」且日志无从查起。
    // 这里统一覆盖成只含回环名字的安全值（Windows env 大小写不敏感，两条都要写）。
    NO_PROXY: '127.0.0.1,localhost',
    no_proxy: '127.0.0.1,localhost',
    ...(proxyUrl ? { HTTPS_PROXY: proxyUrl, HTTP_PROXY: proxyUrl, https_proxy: proxyUrl, http_proxy: proxyUrl } : {}),
  }
  if (!proxyUrl) {
    // 没有系统代理时清掉宿主可能遗留的代理变量，避免采集器把本机请求也送进代理
    for (const key of ['HTTPS_PROXY', 'HTTP_PROXY', 'ALL_PROXY', 'https_proxy', 'http_proxy', 'all_proxy'] as const) {
      delete (baseEnv as Record<string, unknown>)[key]
    }
  }
  let command: string
  let args: string[]
  let cwd: string
  let shell = false
  if (isPackaged) {
    // PyInstaller onedir 在 Windows 产出 strata-collector.exe，在 macOS/Linux 产出无扩展名的 strata-collector。
    const binary = process.platform === 'win32' ? 'strata-collector.exe' : 'strata-collector'
    const exe = path.join(process.resourcesPath, 'collector', binary)
    if (!existsSync(exe)) {
      log(`采集 sidecar 缺失：${exe}；请重新安装 Strata（或检查文件是否被杀毒软件隔离），岗位采集将不可用`)
      return
    }
    command = exe
    args = []
    cwd = path.dirname(exe)
  } else {
    const collectorRoot = path.join(import.meta.dirname, '..', '..', 'collector')
    command = 'uv'
    args = [
      'run', '--with-requirements', path.join(collectorRoot, 'requirements.txt'),
      'python', path.join(collectorRoot, 'service_main.py'),
    ]
    cwd = collectorRoot
    shell = process.platform === 'win32'
  }
  const modeLabel = isPackaged ? '打包态' : '开发态（可忽略）'
  let child: ChildProcess
  try {
    child = spawn(command, args, {
      cwd,
      env: baseEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      shell,
    })
  } catch (error) {
    log(`采集服务启动失败（${modeLabel}）：${describeError(error)}`)
    return
  }
  collectorChild = child
  let stderrTail = ''
  let failureReported = false
  const tailText = () => stderrTail.trim().slice(-1000)
  const tailSuffix = () => (tailText() ? `；stderr 尾部：${tailText()}` : '')
  // 打包态与开发态统一注册 error/exit 监听：spawn 子进程没有 error 监听会直接触发主进程未捕获异常。
  child.stdout?.on('data', (chunk) => log(`collector: ${String(chunk).trim()}`))
  child.stderr?.on('data', (chunk) => {
    const text = String(chunk)
    stderrTail = `${stderrTail}${text}`.slice(-2000)
    log(`collector stderr: ${text.trim()}`)
  })
  child.once('error', (error) => {
    failureReported = true
    if (collectorChild === child) collectorChild = null
    log(`采集服务启动/运行失败（${modeLabel}）：${describeError(error)}${tailSuffix()}`)
  })
  child.once('exit', (code, signal) => {
    if (collectorChild === child) collectorChild = null
    if (shuttingDown || failureReported) return
    log(`采集服务退出（${modeLabel}，code=${String(code)}，signal=${String(signal)}）${tailSuffix()}；岗位采集将不可用，请重启应用`)
  })
  log(`采集 sidecar 启动（${modeLabel}）：127.0.0.1:${collectorPort}`)
  void waitForHttp(`http://127.0.0.1:${collectorPort}/health`, 15_000, () => shuttingDown || collectorChild !== child)
    .then(() => {
      if (!shuttingDown && collectorChild === child) log(`采集服务就绪：127.0.0.1:${collectorPort}`)
    })
    .catch((error) => {
      if (shuttingDown || collectorChild !== child || error instanceof StartupCancelledError) return
      log(`采集服务健康检查未通过（127.0.0.1:${collectorPort}）：${describeError(error)}${tailSuffix()}`)
    })
}

// ---------------------------------------------------------------------------
// 系统代理：Chromium 按 OS 设置解析（win 注册表 / mac scutil），注入 api 子进程。
// Node 的 fetch 不读系统代理，AI 上游在代理环境下会全部超时。
// resolveProxy 在个别配置下会给 DIRECT：Windows 再读 WinINET 注册表兜底。
// ---------------------------------------------------------------------------
/**
 * 环境变量里显式写明的代理优先（用户主动设的意图最强，也是 api 子进程原本就会读到的来源），
 * 再退回 Chromium/注册表探测——两边口径必须一致，否则主进程日志说「直连」、api 却在走代理。
 */
function proxyFromEnv(): string | null {
  const raw = process.env.HTTPS_PROXY ?? process.env.https_proxy
    ?? process.env.HTTP_PROXY ?? process.env.http_proxy
    ?? process.env.ALL_PROXY ?? process.env.all_proxy
  if (!raw || !raw.trim()) return null
  const value = raw.trim()
  // socks 代理 Node 的 undici 不直接支持，忽略以免把请求全部打挂
  if (/^socks/i.test(value)) return null
  return /^https?:\/\//i.test(value) ? value : `http://${value}`
}

async function resolveSystemProxy(): Promise<string | null> {
  const fromEnv = proxyFromEnv()
  if (fromEnv) return fromEnv
  const fromChromium = await session.defaultSession.resolveProxy('https://api.openai.com/v1/models').catch(() => '')
  const match = /PROXY\s+([^\s;]+)/i.exec(fromChromium)
  if (match) return `http://${match[1]}`
  if (process.platform === 'win32') {
    // reg query 无第三方依赖且同步毫秒级；ProxyEnable=1 时取 ProxyServer
    try {
      const enabled = spawnSync('reg', ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings', '/v', 'ProxyEnable'], { encoding: 'utf8' })
      if (!/0x1/i.test(String(enabled.stdout))) return null
      const server = spawnSync('reg', ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings', '/v', 'ProxyServer'], { encoding: 'utf8' })
      const found = /ProxyServer\s+REG_SZ\s+(\S+)/.exec(String(server.stdout))
      if (found) {
        // "host:port" 或 "http=host:port;https=host:port" 两种形态
        const https = /https=([^\s;]+)/.exec(found[1])
        return `http://${https ? https[1] : found[1]}`
      }
    } catch {
      // 注册表读取失败按无代理处理
    }
  }
  return null
}

// ---------------------------------------------------------------------------
// 后端栈：内嵌 PG + api 子进程
// ---------------------------------------------------------------------------
async function startBackend(): Promise<string> {
  ensureStartupActive('回收残留数据库进程前')
  recoverOrphanPostgres()
  ensureStartupActive('加载数据库模块前')
  const { startLocalPg, DEFAULT_USER } = await import('../db/localPg.mjs')
  ensureStartupActive('加载数据库模块后')
  const [pgPort, apiPort, collectorPort] = await allocateDistinctPorts(3)
  ensureStartupActive('分配端口后')
  const credentials = loadDbCredentials(DEFAULT_USER)
  const dbPassword = credentials.password

  log(`启动内嵌 PostgreSQL：127.0.0.1:${pgPort}（数据目录 ${dbDir}）`)
  let lastPgLog = ''
  const startPg = () =>
    startLocalPg({
      dataDir: dbDir,
      port: pgPort,
      user: credentials.user,
      password: dbPassword,
      databases: ['strata'],
      onLog: (message: unknown) => {
        const text = String(message).trim()
        if (text) lastPgLog = text.split(/\r?\n/).filter((line) => line.trim()).slice(-2).join(' | ')
        log(`pg: ${String(message)}`)
      },
      onError: (message: unknown) => log(`pg 错误: ${String(message)}`),
    })
  const adoptPg = async (instance: LocalPgInstance): Promise<void> => {
    if (!shuttingDown) {
      pg = instance
      return
    }
    // 启动途中应用已在退出：立即停掉这次刚启动的集群，避免 teardown 已超时后遗留孤儿 postmaster。
    pg = null
    try {
      await instance.stop()
    } catch (error) {
      log(`取消启动时停止 PostgreSQL 失败：${describeError(error)}`)
      recoverOrphanPostgres()
    }
    throw new StartupCancelledError('启动 PostgreSQL 后退出')
  }
  try {
    await adoptPg(await startPg())
  } catch (firstError) {
    if (firstError instanceof StartupCancelledError) throw firstError
    if (shuttingDown) throw new StartupCancelledError('启动 PostgreSQL 时退出')
    // embedded-postgres 进程早退时 reject() 不带参数，错误信息全靠 PG 日志；
    // 先回收任何还占着数据目录的残留 postgres（可能没留下 postmaster.pid）再重试一次。
    log(`内嵌 PostgreSQL 启动失败（${describeError(firstError)}；pg 日志：${lastPgLog || '无'}），回收残留后重试`)
    recoverOrphanPostgres()
    await new Promise((resolve) => setTimeout(resolve, 800))
    ensureStartupActive('重试启动 PostgreSQL 前')
    try {
      await adoptPg(await startPg())
    } catch (secondError) {
      if (secondError instanceof StartupCancelledError) throw secondError
      if (shuttingDown) throw new StartupCancelledError('重试启动 PostgreSQL 时退出')
      throw new Error(`内嵌 PostgreSQL 启动失败：${lastPgLog || describeError(secondError)}`)
    }
  }

  ensureStartupActive('启动 api 前')
  const apiBundle = path.join(import.meta.dirname, 'api.mjs')
  const webDist = isPackaged
    ? path.join(process.resourcesPath, 'web')
    : path.join(import.meta.dirname, '..', '..', 'web', 'dist')
  const migrationsDir = isPackaged
    ? path.join(process.resourcesPath, 'api-migrations')
    : path.join(import.meta.dirname, '..', '..', 'api', 'drizzle')

  log(`启动 api 子进程：127.0.0.1:${apiPort}`)
  const proxyUrl = await resolveSystemProxy()
  ensureStartupActive('探测系统代理后')
  if (proxyUrl) log(`系统代理 ${proxyUrl}（AI 上游走代理，本地回环直连）`)
  else log('未检测到系统代理，AI 上游直连')
  const child = spawn(process.execPath, [apiBundle], {
    cwd: path.dirname(apiBundle),
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      NODE_ENV: 'production',
      DATABASE_URL: `postgres://${credentials.user}:${dbPassword}@127.0.0.1:${pgPort}/strata`,
      UPLOAD_DIR: uploadsDir,
      PORT: String(apiPort),
      WEB_DIST_DIR: webDist,
      MIGRATIONS_DIR: migrationsDir,
      COLLECTOR_INTERNAL_URL: `http://127.0.0.1:${collectorPort}`,
      // 本地回环绝不走代理（api→collector 同机调用）
      NO_PROXY: '127.0.0.1,localhost', no_proxy: '127.0.0.1,localhost',
      ...(proxyUrl ? { HTTPS_PROXY: proxyUrl, HTTP_PROXY: proxyUrl } : {}),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  })
  apiChild = child
  child.stdout?.on('data', (chunk) => log(`api: ${String(chunk).trim()}`))
  child.stderr?.on('data', (chunk) => log(`api stderr: ${String(chunk).trim()}`))
  child.once('error', (error) => {
    log(`api 子进程启动/运行失败：${describeError(error)}`)
  })
  child.once('exit', (code, signal) => {
    if (apiChild === child) apiChild = null
    if (!shuttingDown) log(`api 进程意外退出（code=${String(code)}，signal=${String(signal)}）`)
  })

  apiOrigin = `http://127.0.0.1:${apiPort}`
  installAppProtocol(webDist)

  ensureStartupActive('启动采集服务前')
  startCollector(apiPort, collectorPort, proxyUrl)

  const url = `http://127.0.0.1:${apiPort}`
  await waitForHttp(`${url}/api/health`, 60_000, () => shuttingDown)
  ensureStartupActive('等待 api 就绪后')
  log('api 就绪')
  return url
}

// ---------------------------------------------------------------------------
// 窗口
// ---------------------------------------------------------------------------
function createWindow(url: string) {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 700,
    title: 'Strata 跬步',
    autoHideMenuBar: true,
    show: false,
    // win/linux 窗口与任务栏图标；mac 由 bundle 的 icns 接管。
    // dev 时 getAppPath()=desktop/，打包后=resources/app/（files 已含 resources/icon.png）。
    icon: process.platform === 'darwin' ? undefined : path.join(app.getAppPath(), 'resources', 'icon.png'),
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  })
  mainWindow.once('ready-to-show', () => mainWindow?.show())
  mainWindow.loadURL(url)
  // 外链（投递链接等）交给系统默认浏览器打开（Electron 的 shell.openExternal）
  mainWindow.webContents.setWindowOpenHandler(({ url: target }) => {
    if (/^https?:\/\//i.test(target)) void shell.openExternal(target)
    return { action: 'deny' }
  })
  mainWindow.webContents.on('will-navigate', (event, target) => {
    if (target.startsWith(APP_ORIGIN)) return
    if (/^https?:\/\//i.test(target)) {
      event.preventDefault()
      void shell.openExternal(target)
    }
  })
  mainWindow.on('closed', () => {
    mainWindow = null
  })

  // macOS 保留系统菜单（复制粘贴等快捷键依赖菜单角色），其余平台隐藏。
  if (process.platform === 'darwin') {
    Menu.setApplicationMenu(
      Menu.buildFromTemplate([
        { role: 'appMenu' },
        { role: 'editMenu' },
        { role: 'windowMenu' },
      ]),
    )
  } else {
    mainWindow.removeMenu()
  }
}

// ---------------------------------------------------------------------------
// 生命周期
// ---------------------------------------------------------------------------
async function teardown(): Promise<void> {
  if (teardownPromise) return teardownPromise
  shuttingDown = true
  teardownPromise = (async () => {
    if (backendStartup) {
      let timedOut = false
      try {
        // 启动流程的每个长 await 后都会检查 shuttingDown，通常很快自行取消并落定；
        // 必须等它落定后再清理，防止它刚 spawn 的 api/collector 不在清理快照里成为孤儿。
        await withTimeout(backendStartup, 20_000, '等待后端启动结束')
      } catch (error) {
        if (error instanceof StartupCancelledError) {
          // 退出触发的正常取消，无需报错
        } else if (error instanceof Error && error.message.startsWith('等待后端启动结束超时')) {
          timedOut = true
          log(`等待后端启动结束超时（20s），转为强制回收：${error.message}`)
        } else {
          log(`等待后端启动结束失败：${describeError(error)}`)
        }
      }
      if (timedOut) recoverOrphanPostgres()
    }
    // 启动流程已落定或已超时，不会再有新的 spawn（各 spawn 前均有 shuttingDown 检查）；
    // 统一结束所有子进程（Windows 用 taskkill /T /F 清整棵进程树），再停内嵌 PG。
    terminateChild(apiChild)
    apiChild = null
    terminateChild(collectorChild)
    collectorChild = null
    const currentPg = pg
    pg = null
    if (currentPg) {
      try {
        await withTimeout(currentPg.stop(), 10_000, '等待 pg 停止')
      } catch (error) {
        log(`pg 正常停止失败（${describeError(error)}），回退强制回收`)
        recoverOrphanPostgres()
      }
    }
  })()
  return teardownPromise
}

app.whenReady().then(async () => {
  try {
    backendStartup = startBackend()
    await backendStartup
    if (shuttingDown) return
    createWindow(`${APP_ORIGIN}/`)
  } catch (error) {
    // 用户在启动途中退出：启动流程已被取消，退出由 will-quit 的 teardown 收尾，不弹错误框也不重复 quit。
    if (shuttingDown || error instanceof StartupCancelledError) return
    const detail = describeError(error)
    log(`启动失败：${detail}`)
    dialog.showErrorBox(
      'Strata 启动失败',
      `本地服务启动失败，请重试或反馈日志：\n${logFile}\n\n${detail}`,
    )
    app.quit()
  }
})

app.on('activate', () => {
  // mac 点 dock 图标时恢复窗口；后端由单实例锁保证只有一份。
  if (BrowserWindow.getAllWindows().length === 0 && mainWindow === null) {
    // 窗口已全部关闭时通常已在退出流程，这里不做复活
  }
})

app.on('window-all-closed', () => {
  // 单窗口应用：关闭即退出（含 mac，后端进程不应常驻）。
  app.quit()
})

app.on('will-quit', (event) => {
  if (shuttingDown) {
    // teardown 进行中：拦下 Electron 的立即退出，等同一个 Promise 完成后由 app.exit 收尾。
    event.preventDefault()
    return
  }
  if (!backendStartup && !pg && !apiChild && !collectorChild) return
  event.preventDefault()
  void teardown().then(
    () => app.exit(0),
    (error) => {
      log(`退出清理失败：${describeError(error)}`)
      app.exit(1)
    },
  )
})
