// Strata 桌面端 Electron 主进程。
// 职责：内嵌 PG 生命周期、api 子进程、单源加载渲染页面、优雅退出。
// 打包后数据全部落在系统 userData（win %APPDATA%/Strata，mac ~/Library/Application Support/Strata），
// 安装目录零写入。
import { app, BrowserWindow, Menu, dialog } from 'electron'
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import path from 'node:path'

const isPackaged = app.isPackaged

// ---------------------------------------------------------------------------
// 日志：userData/logs/desktop.log
// ---------------------------------------------------------------------------
const userData = app.getPath('userData')
const dbDir = path.join(userData, 'db')
const uploadsDir = path.join(userData, 'uploads')
const logsDir = path.join(userData, 'logs')
for (const dir of [dbDir, uploadsDir, logsDir]) mkdirSync(dir, { recursive: true })
const logFile = path.join(logsDir, 'desktop.log')

const debugToConsole = process.env.STRATA_DEBUG === '1'

function log(message: string) {
  const line = `[${new Date().toISOString()}] ${message.replace(/\s+$/, '')}`
  try {
    appendFileSync(logFile, `${line}\n`)
  } catch {
    // 日志失败不阻断主流程
  }
  // 桌面进程的 stdout 宿主不可靠：socket 写失败以异步 EPIPE 冒泡，同步
  // try/catch 拦不住，会与 uncaughtException 处理器互触发成死循环。默认
  // 只写文件；STRATA_DEBUG=1 时才回显控制台。
  if (debugToConsole) {
    try {
      console.log(line)
    } catch {
      // 忽略控制台故障
    }
  }
}

// 桌面进程没有可看的 stdout：任何未捕获异常先落日志，避免整窗闪退。
process.on('uncaughtException', (error) => {
  try {
    log(`未捕获异常：${error instanceof Error ? error.stack : String(error)}`)
  } catch {
    // 兜底自身不能再抛
  }
})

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

function killProcessTree(pid: number) {
  try {
    spawnSync('taskkill', ['/pid', String(pid), '/f', '/t'], { stdio: 'ignore' })
  } catch {
    // 尽力而为
  }
}

/**
 * 上一次异常退出可能留下孤儿 postmaster（占住数据目录锁，导致 pg_ctl start 挂起）。
 * postmaster.pid 记录了 pid：进程还活着就强制回收；已死则由 PG 自行清理陈旧锁。
 */
function recoverOrphanPostgres() {
  let pid = 0
  try {
    pid = Number(readFileSync(path.join(dbDir, 'postmaster.pid'), 'utf8').split(/\r?\n/, 1)[0])
  } catch {
    return
  }
  if (!Number.isInteger(pid) || pid <= 0) return
  try {
    process.kill(pid, 0)
  } catch {
    return // pid 已不存在
  }
  log(`发现残留 postmaster 进程 pid=${pid}，正在回收`)
  killProcessTree(pid)
  for (let i = 0; i < 25; i++) {
    try {
      process.kill(pid, 0)
    } catch {
      return
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200)
  }
  log(`残留 postmaster pid=${pid} 回收超时，继续启动流程`)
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
function startCollector(apiPort: number, collectorPort: number) {
  const baseEnv = {
    ...process.env,
    API_BASE: `http://127.0.0.1:${apiPort}`,
    COLLECTOR_HOST: '127.0.0.1',
    COLLECTOR_PORT: String(collectorPort),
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
  pg = await startLocalPg({
    dataDir: dbDir,
    port: pgPort,
    user: credentials.user,
    password: dbPassword,
    databases: ['strata'],
    onLog: (message: unknown) => log(`pg: ${String(message)}`),
    onError: (message: unknown) => log(`pg 错误: ${String(message)}`),
  })

  const apiBundle = path.join(import.meta.dirname, 'api.mjs')
  const webDist = isPackaged
    ? path.join(process.resourcesPath, 'web')
    : path.join(import.meta.dirname, '..', '..', 'web', 'dist')
  const migrationsDir = isPackaged
    ? path.join(process.resourcesPath, 'api-migrations')
    : path.join(import.meta.dirname, '..', '..', 'api', 'drizzle')

  log(`启动 api 子进程：127.0.0.1:${apiPort}`)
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
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  })
  apiChild.stdout?.on('data', (chunk) => log(`api: ${String(chunk).trim()}`))
  apiChild.stderr?.on('data', (chunk) => log(`api stderr: ${String(chunk).trim()}`))
  apiChild.on('exit', (code) => {
    if (!shuttingDown) log(`api 进程意外退出（code=${code}）`)
  })

  startCollector(apiPort, collectorPort)

  const url = `http://127.0.0.1:${apiPort}`
  await waitForHttp(`${url}/api/health`, 60_000)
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
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  })
  mainWindow.once('ready-to-show', () => mainWindow?.show())
  mainWindow.loadURL(url)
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
    try {
      const pid = Number(readFileSync(path.join(dbDir, 'postmaster.pid'), 'utf8').split(/\r?\n/, 1)[0])
      if (Number.isInteger(pid) && pid > 0) killProcessTree(pid)
    } catch {
      // 无 pid 文件则无残留
    }
  }
  pg = null
}

app.whenReady().then(async () => {
  try {
    backendStartup = startBackend()
    const url = await backendStartup
    createWindow(url)
  } catch (error) {
    log(`启动失败：${error instanceof Error ? error.stack : String(error)}`)
    dialog.showErrorBox(
      'Strata 启动失败',
      `本地服务启动失败，请重试或反馈日志：\n${logFile}\n\n${error instanceof Error ? error.message : String(error)}`,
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
