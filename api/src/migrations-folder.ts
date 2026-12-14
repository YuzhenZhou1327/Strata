import path from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * drizzle 迁移目录（api/drizzle）。
 * 打包进桌面应用时通过 MIGRATIONS_DIR 指向安装包内的副本；
 * 服务端与测试共用源码布局，避免任何硬编码的部署路径。
 */
export const migrationsFolder = process.env.MIGRATIONS_DIR
  ? path.resolve(process.env.MIGRATIONS_DIR)
  : fileURLToPath(new URL('../drizzle', import.meta.url))
