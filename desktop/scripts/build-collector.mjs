// PyInstaller 把采集器冻结为 onedir sidecar（输出 build/collector-dist/strata-collector/）。
// 入口 service_main.py 以包成员方式导入 src.service，相对导入得以保留。
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'

const collectorRoot = path.resolve('../collector')
const entry = path.join(collectorRoot, 'service_main.py')
if (!existsSync(entry)) {
  console.error(`collector entry missing: ${entry}`)
  process.exit(1)
}

// Windows 上 uv 是 .cmd shim，必须走 shell
const result = spawnSync('uv', [
  'run',
  '--quiet',
  '--with-requirements', path.join(collectorRoot, 'requirements.txt'),
  '--with', 'pyinstaller',
  'pyinstaller',
  '--noconfirm',
  '--clean',
  '--name', 'strata-collector',
  '--onedir',
  '--distpath', path.resolve('build/collector-dist'),
  '--workpath', path.resolve('build/pycollector-work'),
  '--specpath', path.resolve('build/pycollector-work'),
  entry,
], { stdio: 'inherit', shell: process.platform === 'win32' })

if (result.status !== 0) {
  console.error(`pyinstaller failed with exit ${result.status}`)
  process.exit(result.status ?? 1)
}
const binaryName = process.platform === 'win32' ? 'strata-collector.exe' : 'strata-collector'
console.log(`collector sidecar ready: build/collector-dist/strata-collector/${binaryName}`)
