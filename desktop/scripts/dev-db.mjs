// 开发用内嵌 PostgreSQL：在仓库 .dev-data/pg 启动本地库（含测试库 nextcareer_m5_test）。
// 用法：node desktop/scripts/dev-db.mjs   （Ctrl+C 停止）
// 桌面应用不复用本脚本；Electron 主进程直接使用 ../src/db/localPg.mjs。
import path from 'node:path'
import { mkdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { startLocalPg } from '../src/db/localPg.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const dataDir = process.env.STRATA_DEV_DB_DIR ?? path.join(root, '.dev-data', 'pg')
const port = Number(process.env.STRATA_DEV_DB_PORT ?? 5433)
const password = process.env.STRATA_DEV_DB_PASSWORD ?? 'devpass'

mkdirSync(dataDir, { recursive: true })
console.log(`[dev-db] data dir: ${dataDir}`)
const pg = await startLocalPg({
  dataDir,
  port,
  password,
  databases: ['nextcareer', 'nextcareer_m5_test'],
  onLog: (m) => console.log(`[pg] ${m}`),
  onError: (m) => console.error(`[pg:err] ${m}`),
})
console.log(`[dev-db] ready -> postgres://nextcareer:${password}@127.0.0.1:${port}/nextcareer`)
console.log('[dev-db] api 测试使用 nextcareer_m5_test；Ctrl+C 停止')

let stopping = false
async function stop() {
  if (stopping) return
  stopping = true
  try {
    await pg.stop()
  } finally {
    process.exit(0)
  }
}
process.on('SIGINT', stop)
process.on('SIGTERM', stop)
process.on('exit', () => {
  if (!stopping) console.error('[dev-db] 异常退出；若残留 postgres 进程请手动结束')
})
setInterval(() => {}, 1 << 30)
