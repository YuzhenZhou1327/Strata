// 打包 Electron 主进程为 build/main.cjs。
// electron 与 embedded-postgres 保持 external（二进制/平台包由 electron-builder 分发）。
import { build } from 'esbuild'

await build({
  entryPoints: ['src/main/index.ts'],
  outfile: 'build/main.cjs',
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  external: ['electron', 'embedded-postgres', '@embedded-postgres/windows-x64', '@embedded-postgres/darwin-x64', '@embedded-postgres/darwin-arm64', '@embedded-postgres/linux-x64', '@embedded-postgres/linux-arm64'],
  minify: false,
  sourcemap: false,
  logLevel: 'info',
})
