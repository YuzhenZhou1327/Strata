// 打包 Electron 主进程为 build/main.mjs（ESM——embedded-postgres 为 ESM-only，
// CJS require 的 default 互操作不可靠）。electron 与内嵌 PG 平台包保持 external。
import { build } from 'esbuild'

await build({
  entryPoints: ['src/main/index.ts'],
  outfile: 'build/main.mjs',
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  external: ['electron', 'embedded-postgres', '@embedded-postgres/windows-x64', '@embedded-postgres/darwin-x64', '@embedded-postgres/darwin-arm64', '@embedded-postgres/linux-x64', '@embedded-postgres/linux-arm64'],
  minify: false,
  sourcemap: false,
  logLevel: 'info',
})
