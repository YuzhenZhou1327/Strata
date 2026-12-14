// Strata 桌面端 Electron 主进程。
// 职责：内嵌 PG 生命周期、api 子进程、单源加载渲染页面、优雅退出。
// 打包后数据全部落在系统 userData（win %APPDATA%/Strata，mac ~/Library/Application Support/Strata），
// 安装目录零写入。
import { app, BrowserWindow, Menu, dialog } from 'electron'
import { spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { appendFileSync, mkdirSync } from 'node:fs'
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

function log(message: string) {
  const line = `[${new Date().toISOString()}] ${message.replace(/\s+$/, '')}`
  console.log(line)
  try {
    appendFileSync(logFile, `${line}\n`)
  } catch {
    // 日志失败不阻断主流程
  }
}

// ---------------------------------------------------------------------------
// 全局句柄
// ---------------------------------------------------------------------------
interface LocalPgInstance {
  stop(): Promise<void>
}

let pg: LocalPgInstance | null = null
let apiChild: ChildProcess | null = null
let mainWindow: BrowserWindow | null = null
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

// ---------------------------------------------------------------------------
// 后端栈：内嵌 PG + api 子进程
// ---------------------------------------------------------------------------
async function startBackend(): Promise<string> {
  const { startLocalPg, DEFAULT_USER } = await import('../db/localPg.mjs')
  const pgPort = await freePort()
  const apiPort = await freePort()
  const dbPassword = randomUUID().replace(/-/g, '')

  log(`启动内嵌 PostgreSQL：127.0.0.1:${pgPort}（数据目录 ${dbDir}）`)
  pg = await startLocalPg({
    dataDir: dbDir,
    port: pgPort,
    user: DEFAULT_USER,
    password: dbPassword,
    databases: ['nextcareer'],
    onLog: (message: unknown) => log(`pg: ${String(message)}`),
    onError: (message: unknown) => log(`pg 错误: ${String(message)}`),
  })

  const apiBundle = path.join(__dirname, 'api.mjs')
  const webDist = isPackaged
    ? path.join(process.resourcesPath, 'web')
    : path.join(__dirname, '..', '..', 'web', 'dist')
  const migrationsDir = isPackaged
    ? path.join(process.resourcesPath, 'api-migrations')
    : path.join(__dirname, '..', '..', 'api', 'drizzle')

  log(`启动 api 子进程：127.0.0.1:${apiPort}`)
  apiChild = spawn(process.execPath, [apiBundle], {
    cwd: path.dirname(apiBundle),
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      NODE_ENV: 'production',
      DATABASE_URL: `postgres://${DEFAULT_USER}:${dbPassword}@127.0.0.1:${pgPort}/nextcareer`,
      UPLOAD_DIR: uploadsDir,
      PORT: String(apiPort),
      WEB_DIST_DIR: webDist,
      MIGRATIONS_DIR: migrationsDir,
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
    await pg?.stop()
  } catch (error) {
    log(`pg 停止失败：${String(error)}`)
  }
  pg = null
}

app.whenReady().then(async () => {
  try {
    const url = await startBackend()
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
