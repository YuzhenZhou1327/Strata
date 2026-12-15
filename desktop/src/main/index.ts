// Strata 桌面端 Electron 主进程。
// 职责：内嵌 PG 生命周期、api 子进程、单源加载渲染页面、优雅退出。
// 打包后数据全部落在系统 userData（取 package.json 的 name：strata-desktop，
// 即 win %APPDATA%\strata-desktop、mac ~/Library/Application Support/strata-desktop），
// 安装目录零写入。
import { app, BrowserWindow, Menu, dialog, protocol, session, shell } from 'electron'
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { BROWSER_PAGE_HTML, BROWSER_ROUTE } from './browserPage'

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

/**
 * 启动时轮转：装机用户的日志只增不减曾在异常回显环里涨到 800MB+。
 * 超限就把当前文件改名成 desktop.old.log（覆盖上一份），重新开写。
 */
function rotateLogIfNeeded(): void {
  try {
    if (existsSync(logFile) && statSync(logFile).size >= LOG_MAX_BYTES) {
      try {
        rmSync(rotatedLogFile, { force: true })
      } catch {
        // 旧档删不掉不影响继续写
      }
      renameSync(logFile, rotatedLogFile)
    }
    // 旧档也要有上限：老版本留下的失控文件（曾有 800MB）不会再被读取，
    // 留着只占磁盘，发现超限就直接删掉。
    if (existsSync(rotatedLogFile) && statSync(rotatedLogFile).size >= LOG_MAX_BYTES) {
      rmSync(rotatedLogFile, { force: true })
    }
  } catch {
    // 轮转失败不阻断主流程
  }
}

rotateLogIfNeeded()

const debugToConsole = process.env.STRATA_DEBUG === '1' && Boolean(process.stdout.isTTY)

function writeLogLine(line: string): void {
  try {
    appendFileSync(logFile, `${line}\n`)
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

function installAppProtocol(webDist: string) {
  protocol.handle('app', (request) => {
    const url = new URL(request.url)
    const pathname = decodeURIComponent(url.pathname)
    if (pathname.startsWith('/api/')) {
      // 转发到本机 api：保留方法/头/流式 body（AI 对话 SSE 依赖流式透传）。
      const headers = new Headers(request.headers)
      headers.delete('host')
      headers.delete('origin')
      headers.delete('referer')
      return fetch(`${apiOrigin}${pathname}${url.search}`, {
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
    if (pathname === BROWSER_ROUTE) {
      return new Response(BROWSER_PAGE_HTML, {
        status: 200,
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      })
    }
    const relative = pathname.replace(/^\/+/, '')
    const safe = path.normalize(relative).replace(/^([.][.][\\/])+/, '')
    let file = safe ? path.join(webDist, safe) : ''
    const normalizedRoot = path.normalize(webDist)
    if (!file.startsWith(normalizedRoot) || !statSync(file, { throwIfNoEntry: false })?.isFile()) {
      // SPA 无路由：路径缺失或非常规扩展一律回首页
      file = path.join(normalizedRoot, 'index.html')
    }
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

// 单实例：重复启动时聚焦已有窗口，避免双开两个内嵌 PG。
if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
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
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.listen(0, '127.0.0.1')
    server.once('listening', () => {
      const address = server.address()
      const port = typeof address === 'object' && address ? address.port : 0
      server.close(() => resolve(port))
    })
    server.once('error', reject)
  })
}

async function waitForHttp(url: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url)
      if (response.ok) return
    } catch {
      // 尚未就绪
    }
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

/**
 * 找命令行里带本数据目录的 postgres 进程。
 * 不依赖 postmaster.pid：新实例启动失败时 PG 会把上一个孤儿写的 pid 文件删掉，
 * 光看 pid 文件就漏掉了真正占着共享内存的 postmaster（FATAL: pre-existing
 * shared memory block is still in use）。
 */
function findDataDirPostgresPids(): number[] {
  try {
    let output = ''
    if (process.platform === 'win32') {
      // 脚本写临时文件再 -File 执行：避免 -Command 传参时内嵌引号被 Windows 剥掉。
      const scriptFile = path.join(tmpdir(), `strata-pg-scan-${process.pid}.ps1`)
      const script = [
        '$d = $env:STRATA_PG_DATA_DIR',
        "$f = $d.Replace('\\', '/')",
        "Get-CimInstance Win32_Process -Filter 'Name=''postgres.exe''' | ForEach-Object {",
        '  $line = [string]$_.CommandLine',
        '  if ($line.Length -gt 0 -and ($line.IndexOf($d, [StringComparison]::OrdinalIgnoreCase) -ge 0 -or $line.IndexOf($f, [StringComparison]::OrdinalIgnoreCase) -ge 0)) {',
        "    '{0} {1}' -f $_.ProcessId, $line",
        '  }',
        '}',
      ].join('\r\n')
      writeFileSync(scriptFile, script, 'utf8')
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
        output = String(result.stdout ?? '')
      } finally {
        rmSync(scriptFile, { force: true })
      }
    } else {
      const result = spawnSync('ps', ['-axo', 'pid=,command='], { encoding: 'utf8', timeout: 15_000 })
      output = String(result.stdout ?? '')
    }
    const pids = new Set<number>()
    const normalized = dbDir.replace(/\\/g, '/').toLowerCase()
    for (const line of output.split(/\r?\n/)) {
      const match = /^\s*(\d+)\s*(.*)$/.exec(line)
      if (!match) continue
      const command = match[2]
      if (command.toLowerCase().includes(dbDir.toLowerCase()) || command.toLowerCase().includes(normalized)) {
        const pid = Number(match[1])
        if (Number.isInteger(pid) && pid > 0) pids.add(pid)
      }
    }
    pids.delete(process.pid)
    return [...pids]
  } catch {
    return []
  }
}

/**
 * 上一次异常退出可能留下孤儿 postmaster（占住数据目录锁/共享内存，新实例起不来）。
 * 两路兜底：postmaster.pid（常规路径） + 按命令行扫数据目录（pid 文件被失败启动删掉时）。
 */
function recoverOrphanPostgres() {
  const pids = new Set<number>(findDataDirPostgresPids())
  try {
    const pid = Number(readFileSync(path.join(dbDir, 'postmaster.pid'), 'utf8').split(/\r?\n/, 1)[0])
    if (Number.isInteger(pid) && pid > 0) pids.add(pid)
  } catch {
    // 没有 pid 文件
  }
  const alive: number[] = []
  for (const pid of pids) {
    try {
      process.kill(pid, 0)
      alive.push(pid)
    } catch {
      // 已退出
    }
  }
  if (alive.length === 0) return
  log(`发现残留 postgres 进程 pid=${alive.join(',')}（数据目录 ${dbDir}），正在回收`)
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
  if (isPackaged) {
    const exe = path.join(process.resourcesPath, 'collector', 'strata-collector.exe')
    if (!existsSync(exe)) {
      log(`采集 sidecar 缺失：${exe}`)
      return
    }
    collectorChild = spawn(exe, [], { cwd: path.dirname(exe), env: baseEnv, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
  } else {
    const collectorRoot = path.join(import.meta.dirname, '..', '..', 'collector')
    collectorChild = spawn('uv', [
      'run', '--with-requirements', path.join(collectorRoot, 'requirements.txt'),
      'python', path.join(collectorRoot, 'service_main.py'),
    ], { cwd: collectorRoot, env: baseEnv, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, shell: process.platform === 'win32' })
    collectorChild.on('error', (error) => {
      log(`开发态采集服务未启动（可忽略）：${String(error)}`)
      collectorChild = null
    })
  }
  if (collectorChild) {
    collectorChild.stdout?.on('data', (chunk) => log(`collector: ${String(chunk).trim()}`))
    collectorChild.stderr?.on('data', (chunk) => log(`collector stderr: ${String(chunk).trim()}`))
    collectorChild.on('exit', (code) => {
      if (!shuttingDown) log(`采集服务退出（code=${code}）`)
    })
    log(`采集 sidecar 启动：127.0.0.1:${collectorPort}`)
  }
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
  recoverOrphanPostgres()
  const { startLocalPg, DEFAULT_USER } = await import('../db/localPg.mjs')
  const pgPort = await freePort()
  const apiPort = await freePort()
  const collectorPort = await freePort()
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
  try {
    pg = await startPg()
  } catch (firstError) {
    // embedded-postgres 进程早退时 reject() 不带参数，错误信息全靠 PG 日志；
    // 先回收任何还占着数据目录的残留 postgres（可能没留下 postmaster.pid）再重试一次。
    log(`内嵌 PostgreSQL 启动失败（${describeError(firstError)}；pg 日志：${lastPgLog || '无'}），回收残留后重试`)
    recoverOrphanPostgres()
    await new Promise((resolve) => setTimeout(resolve, 800))
    try {
      pg = await startPg()
    } catch (secondError) {
      throw new Error(`内嵌 PostgreSQL 启动失败：${lastPgLog || describeError(secondError)}`)
    }
  }

  const apiBundle = path.join(import.meta.dirname, 'api.mjs')
  const webDist = isPackaged
    ? path.join(process.resourcesPath, 'web')
    : path.join(import.meta.dirname, '..', '..', 'web', 'dist')
  const migrationsDir = isPackaged
    ? path.join(process.resourcesPath, 'api-migrations')
    : path.join(import.meta.dirname, '..', '..', 'api', 'drizzle')

  log(`启动 api 子进程：127.0.0.1:${apiPort}`)
  const proxyUrl = await resolveSystemProxy()
  if (proxyUrl) log(`系统代理 ${proxyUrl}（AI 上游走代理，本地回环直连）`)
  else log('未检测到系统代理，AI 上游直连')
  apiChild = spawn(process.execPath, [apiBundle], {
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
      RESUME_STRATEGY_ENABLED: 'true',
      SCORING_ENABLED: 'true',
      // 本地回环绝不走代理（api→collector 同机调用）
      NO_PROXY: '127.0.0.1,localhost', no_proxy: '127.0.0.1,localhost',
      ...(proxyUrl ? { HTTPS_PROXY: proxyUrl, HTTP_PROXY: proxyUrl } : {}),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  })
  apiChild.stdout?.on('data', (chunk) => log(`api: ${String(chunk).trim()}`))
  apiChild.stderr?.on('data', (chunk) => log(`api stderr: ${String(chunk).trim()}`))
  apiChild.on('exit', (code) => {
    if (!shuttingDown) log(`api 进程意外退出（code=${code}）`)
  })

  apiOrigin = `http://127.0.0.1:${apiPort}`
  installAppProtocol(webDist)

  startCollector(apiPort, collectorPort, proxyUrl)

  const url = `http://127.0.0.1:${apiPort}`
  await waitForHttp(`${url}/api/health`, 60_000)
  log('api 就绪')
  return url
}

// ---------------------------------------------------------------------------
// 内置浏览器：投递链接等外链在带地址栏的窗口里打开（默认行为是裸窗口，看不到链接）
// ---------------------------------------------------------------------------
function openInAppBrowser(target: string) {
  if (!/^https?:\/\//i.test(target)) return
  const win = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 900,
    minHeight: 600,
    title: 'Strata 内置浏览器',
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      webviewTag: true,
    },
  })
  win.once('ready-to-show', () => win.show())
  // 工具栏页的「在系统浏览器中打开」用 window.open 触发：交给系统浏览器
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (event) => event.preventDefault())
  win.loadURL(`${APP_ORIGIN}${BROWSER_ROUTE}?url=${encodeURIComponent(target)}`)
}

// <webview> 里的 target=_blank / window.open：就地跳转，不弹新窗口
app.on('web-contents-created', (_event, contents) => {
  if (contents.getType() !== 'webview') return
  contents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void contents.loadURL(url)
    return { action: 'deny' }
  })
  contents.on('will-navigate', (event, url) => {
    if (!/^(https?|mailto):/i.test(url)) event.preventDefault()
  })
})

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
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  })
  mainWindow.once('ready-to-show', () => mainWindow?.show())
  mainWindow.loadURL(url)
  // 外链（投递链接等）在应用内浏览器打开，而不是默认的空白弹窗
  mainWindow.webContents.setWindowOpenHandler(({ url: target }) => {
    if (/^https?:\/\//i.test(target)) openInAppBrowser(target)
    return { action: 'deny' }
  })
  mainWindow.webContents.on('will-navigate', (event, target) => {
    if (target.startsWith(APP_ORIGIN)) return
    if (/^https?:\/\//i.test(target)) {
      event.preventDefault()
      openInAppBrowser(target)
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
  if (shuttingDown) return
  shuttingDown = true
  try {
    apiChild?.kill()
  } catch {
    // 已退出
  }
  apiChild = null
  try {
    collectorChild?.kill()
  } catch {
    // 已退出
  }
  collectorChild = null
  if (backendStartup) {
    // pg.stop() 在 start() 未完成时是空操作：必须先等启动 Promise 落定，
    // 否则关闭窗口落在启动中途就会孤儿化 postmaster。
    try {
      await withTimeout(backendStartup, 15_000, '等待后端启动完成')
    } catch (error) {
      log(`等待后端启动中断：${String(error)}`)
    }
  }
  try {
    if (pg) await withTimeout(pg.stop(), 10_000, '等待 pg 停止')
  } catch (error) {
    log(`pg 正常停止失败（${String(error)}），回退强制回收`)
    recoverOrphanPostgres()
  }
  pg = null
}

app.whenReady().then(async () => {
  try {
    backendStartup = startBackend()
    await backendStartup
    createWindow(`${APP_ORIGIN}/`)
  } catch (error) {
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
  if (!pg && !apiChild) return
  event.preventDefault()
  void teardown().then(() => app.exit(0))
})
