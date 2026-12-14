import { fileURLToPath } from 'node:url'

/**
 * drizzle 迁移目录（api/drizzle）。
 * 服务端与测试共用，避免任何硬编码的部署路径。
 */
export const migrationsFolder = fileURLToPath(new URL('../drizzle', import.meta.url))
