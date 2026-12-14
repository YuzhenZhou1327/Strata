// 将 api 打成单文件 ESM 包（无外部 npm 依赖，随桌面应用分发）。
// 运行时目录类参数全部走 env：DATABASE_URL / UPLOAD_DIR / PORT / WEB_DIST_DIR / MIGRATIONS_DIR。
import { build } from 'esbuild'
import path from 'node:path'

await build({
  entryPoints: ['../api/src/index.ts'],
  outfile: 'build/api.mjs',
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  // db/（workspace 外的共享 schema）引用 api 的依赖，显式补一条解析路径。
  nodePaths: [path.resolve('../api/node_modules')],
  // 打包全部依赖（hono / drizzle-orm / postgres / zod 均 CJS-ESM 双轨可编）。
  external: [],
  // .mjs 输出下 node 自动启用 ESM；postgres 等包偶用 __dirname，esbuild 会注入 require 垫片。
  banner: {
    js: [
      "import { createRequire as __createRequire } from 'node:module'",
      'const require = __createRequire(import.meta.url)',
    ].join('\n'),
  },
  minify: false,
  sourcemap: false,
  logLevel: 'info',
})
