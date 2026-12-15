// 发布工作流用：把 RELEASE_TAG（如 v0.5.0）同步到根目录与 desktop 的 package.json 版本，
// 这样安装包文件名（Strata-Setup-<version>.exe / Strata-<version>-<arch>.dmg）与 Release tag 一致。
// 只改版本号字段，不重新格式化其他无关字段。
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const tag = (process.env.RELEASE_TAG ?? '').trim()
const version = tag.replace(/^v/i, '')
if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(version)) {
  console.error(`无效的 RELEASE_TAG：${JSON.stringify(tag)}（需形如 v0.5.0 或 0.5.0）`)
  process.exit(1)
}

const repoRoot = fileURLToPath(new URL('../../', import.meta.url))
const files = ['package.json', 'desktop/package.json']
for (const file of files) {
  const fullPath = path.join(repoRoot, file)
  const parsed = JSON.parse(readFileSync(fullPath, 'utf8'))
  parsed.version = version
  writeFileSync(fullPath, JSON.stringify(parsed, null, 2) + '\n')
}
console.log(`version -> ${version}（${files.join(', ')}）`)
