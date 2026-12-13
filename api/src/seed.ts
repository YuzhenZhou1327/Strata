import { readFile } from 'node:fs/promises'
import postgres from 'postgres'

if (process.env.NEXTCAREER_DEMO_SEED !== '1') {
  throw new Error('Demo seed 是显式本地演示操作，必须设置 NEXTCAREER_DEMO_SEED=1')
}

const databaseUrl = process.env.DATABASE_URL
if (!databaseUrl) throw new Error('DATABASE_URL is not set')
if (new URL(databaseUrl).pathname !== '/nextcareer_demo') {
  throw new Error('Demo seed 只允许写入 nextcareer_demo 数据库，拒绝其他数据库')
}

const sql = postgres(databaseUrl)
const seed = await readFile(new URL('../../db/seed.sql', import.meta.url), 'utf-8')
await sql.unsafe(seed)
await sql.end()
console.log('fictional demo seed applied to nextcareer_demo')
