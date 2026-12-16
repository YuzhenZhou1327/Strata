import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'

/** 附件磁盘存取：路径按 materialId 分目录（§4 storage.ts） */
function uploadDir(): string {
  const dir = process.env.UPLOAD_DIR
  if (!dir) throw new Error('UPLOAD_DIR is not set')
  return dir
}

export async function putAttachment(materialId: string, name: string, data: Buffer) {
  const dir = path.join(uploadDir(), materialId)
  await mkdir(dir, { recursive: true })
  await writeFile(path.join(dir, path.basename(name)), data)
}

export async function getAttachment(materialId: string, name: string): Promise<Buffer | null> {
  try {
    return await readFile(path.join(uploadDir(), materialId, path.basename(name)))
  } catch {
    return null
  }
}

export async function putInspirationAsset(inspirationId: string, originalName: string, data: Buffer) {
  const extension = path.extname(path.basename(originalName)).toLowerCase()
  const name = `${randomUUID()}${extension}`
  const dir = path.join(uploadDir(), 'inspirations', inspirationId)
  await mkdir(dir, { recursive: true })
  await writeFile(path.join(dir, name), data)
  return name
}

export async function getInspirationAsset(inspirationId: string, name: string): Promise<Buffer | null> {
  try {
    return await readFile(path.join(uploadDir(), 'inspirations', inspirationId, path.basename(name)))
  } catch {
    return null
  }
}

export async function deleteInspirationAssets(inspirationId: string) {
  await rm(path.join(uploadDir(), 'inspirations', inspirationId), { recursive: true, force: true })
}
