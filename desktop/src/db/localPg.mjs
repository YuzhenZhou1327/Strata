// 内嵌 PostgreSQL 生命周期：桌面 Electron 主进程与开发脚本（scripts/dev-db.mjs）共用。
// 数据目录由调用方决定：桌面在系统 userData，开发在仓库 .dev-data。
// 数据库只监听 127.0.0.1，凭据由调用方生成（桌面为随机密码）。
import { existsSync } from 'node:fs'
import path from 'node:path'
import EmbeddedPostgres from 'embedded-postgres'

export const DEFAULT_USER = 'nextcareer'

export function createLocalPg({ dataDir, port, user = DEFAULT_USER, password, onLog, onError }) {
  if (!password) throw new Error('localPg: password is required')
  if (!existsSync(dataDir)) throw new Error(`localPg: dataDir does not exist: ${dataDir}`)
  return new EmbeddedPostgres({
    databaseDir: dataDir,
    user,
    password,
    port,
    persistent: true,
    authMethod: 'scram-sha-256',
    initdbFlags: ['--encoding=UTF8', '--locale=C'],
    postgresFlags: ['-h', '127.0.0.1'],
    autoRehydrateSymlinks: true,
    onLog,
    onError,
  })
}

export function isInitialized(dataDir) {
  return existsSync(path.join(dataDir, 'PG_VERSION'))
}

/** 创建数据库；已存在（42P04 duplicate_database）时静默跳过。 */
export async function ensureDatabase(pg, name) {
  try {
    await pg.createDatabase(name)
  } catch (error) {
    const code = error?.cause?.code ?? error?.code
    if (code !== '42P04') throw error
  }
}

/**
 * 启动一个本地 PG 实例。
 * @param {{ dataDir: string, port: number, user?: string, password: string, databases?: string[], onLog?: Function, onError?: Function }} options
 * @returns {Promise<EmbeddedPostgres>} 已启动、目标库已就绪的实例（调用方负责 stop()）
 */
export async function startLocalPg(options) {
  const { databases = [], ...rest } = options
  const pg = createLocalPg(rest)
  if (!isInitialized(rest.dataDir)) await pg.initialise()
  await pg.start()
  for (const name of databases) await ensureDatabase(pg, name)
  return pg
}
