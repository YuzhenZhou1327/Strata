import assert from 'node:assert/strict'
import { after, before, beforeEach, test } from 'node:test'
import { Hono } from 'hono'
import { migrate } from 'drizzle-orm/postgres-js/migrator'
import { migrationsFolder } from '../migrations-folder'

process.env.UPLOAD_DIR = `/tmp/strata-inspiration-assets-${process.pid}`

const testUrl = new URL(process.env.DATABASE_URL!)
testUrl.pathname = '/strata_m5_test'
process.env.DATABASE_URL = testUrl.toString()

const { db, client } = await import('../db')
const schema = await import('../../../db/schema')
const { inspirationsRoute } = await import('./inspirations')

const ID_A = '00000000-0000-4000-8000-00000000a601'
const ID_B = '00000000-0000-4000-8000-00000000a602'

before(async () => {
  await migrate(db, { migrationsFolder: migrationsFolder })
})
beforeEach(async () => {
  await db.delete(schema.inspirations)
})
after(async () => {
  await db.delete(schema.inspirations)
  const { rm } = await import('node:fs/promises')
  await rm(process.env.UPLOAD_DIR!, { recursive: true, force: true })
  await client.end()
})

function doc(text: string, fontSize?: string) {
  return {
    type: 'doc',
    content: [{
      type: 'paragraph',
      content: [{ type: 'text', text, ...(fontSize ? { marks: [{ type: 'textStyle', attrs: { fontSize, color: '#2563eb' } }] } : {}) }],
    }],
  }
}

function app() {
  return new Hono().route('/api/inspirations', inspirationsRoute)
}

async function save(id: string, title: string, text: string, expectedVersion?: number, fontSize?: string) {
  return app().request('/api/inspirations', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id, title, content: doc(text, fontSize), ...(expectedVersion ? { expectedVersion } : {}) }),
  })
}

test('新建、版本递增、列表摘要数据与稳定排序', async () => {
  const created = await save(ID_A, '虚构灵感', 'A 版本')
  assert.equal(created.status, 201)
  assert.equal((await created.json()).version, 1)
  const updated = await save(ID_A, '虚构灵感', 'B 版本', 1, '18px')
  assert.equal(updated.status, 200)
  const updatedBody = await updated.json()
  assert.equal(updatedBody.version, 2)
  assert.deepEqual(updatedBody.content.content[0].content[0].marks[0].attrs, { fontSize: '18px', color: '#2563eb' })
  await save(ID_B, '另一条', 'B 内容')
  const updatedAgain = await save(ID_A, '虚构灵感', 'C 版本', 2)
  assert.equal(updatedAgain.status, 200)
  const list = await app().request('/api/inspirations')
  const rows = await list.json()
  assert.equal(rows[0].id, ID_A)
  assert.equal(rows[0].content.content[0].content[0].text, 'C 版本')
})

test('过期版本不能覆盖新内容，返回当前记录', async () => {
  await save(ID_A, '虚构灵感', '最新版本')
  await save(ID_A, '虚构灵感', '更新版本', 1)
  const conflict = await save(ID_A, '虚构灵感', '过期覆盖', 1)
  assert.equal(conflict.status, 409)
  const body = await conflict.json()
  assert.equal(body.error, 'VERSION_CONFLICT')
  assert.equal(body.current.content.content[0].content[0].text, '更新版本')
  const [stored] = await db.select().from(schema.inspirations)
  assert.equal((stored.content as ReturnType<typeof doc>).content[0].content[0].text, '更新版本')
})

test('浏览器粘贴的 RGB 颜色会规范化后保存', async () => {
  const pasted = doc('正文', '16px')
  const styledText = pasted.content[0]?.content?.[0]
  assert.ok(styledText?.marks?.[0]?.attrs)
  styledText.marks[0].attrs.color = 'rgb(37, 99, 235)'
  const response = await app().request('/api/inspirations', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: ID_A, title: '虚构灵感', content: pasted }),
  })
  assert.equal(response.status, 201)
  const body = await response.json()
  assert.equal(body.content.content[0].content[0].marks[0].attrs.color, '#2563eb')
})

test('同 ID 并发首次创建只保留一条记录且返回可理解响应', async () => {
  const [first, second] = await Promise.all([
    save(ID_A, '虚构灵感', '正文'),
    save(ID_A, '虚构灵感', '正文'),
  ])
  assert.equal(first.status, 201)
  assert.ok([200, 409].includes(second.status), `second status=${second.status}`)
  const rows = await db.select().from(schema.inspirations)
  assert.equal(rows.length, 1)
  assert.equal(rows[0].version, 1)
})

test('危险样式和超长标题被拒绝', async () => {
  const invalid = await save(ID_A, '虚构灵感', '正文', undefined, 'position: fixed')
  assert.equal(invalid.status, 400)
  const invalidColor = doc('正文', '16px')
  const styledText = invalidColor.content[0]?.content?.[0]
  assert.ok(styledText?.marks?.[0]?.attrs)
  styledText.marks[0].attrs.color = 'url(javascript:alert(1))'
  const unsafe = await app().request('/api/inspirations', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: ID_A, title: '虚构灵感', content: invalidColor }),
  })
  assert.equal(unsafe.status, 400)
  const longTitle = await save(ID_A, '题'.repeat(201), '正文')
  assert.equal(longTitle.status, 400)
  assert.equal((await db.select().from(schema.inspirations)).length, 0)
})

test('删除后迟到更新不会复活记录', async () => {
  await save(ID_A, '虚构灵感', '内容')
  const deleted = await app().request(`/api/inspirations/${ID_A}`, { method: 'DELETE' })
  assert.equal(deleted.status, 200)
  const stale = await save(ID_A, '虚构灵感', '迟到保存', 1)
  assert.equal(stale.status, 409)
  assert.equal((await db.select().from(schema.inspirations)).length, 0)
})

test('列表、表格和本地图片引用可以保存，非法图片地址被拒绝', async () => {
  const content = {
    type: 'doc',
    content: [
      {
        type: 'bulletList',
        content: [{
          type: 'listItem',
          content: [{ type: 'paragraph', content: [{ type: 'text', text: '第一项' }] }],
        }],
      },
      {
        type: 'table',
        content: [{
          type: 'tableRow',
          content: [{
            type: 'tableHeader',
            attrs: { align: 'center', colspan: 2 },
            content: [{ type: 'paragraph', content: [{ type: 'text', text: '表头' }] }],
          }],
        }],
      },
      { type: 'image', attrs: { src: `/api/inspirations/${ID_A}/assets/abc.png`, alt: '示例图', width: '75' } },
    ],
  }
  const response = await app().request('/api/inspirations', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: ID_A, title: '富文本', content }) })
  assert.equal(response.status, 201)
  assert.equal((await response.json()).content.content[2].attrs.width, '75')
  const invalid = await app().request('/api/inspirations', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: ID_B, title: '非法图片', content: { type: 'doc', content: [{ type: 'image', attrs: { src: 'https://example.com/tracker.png' } }] } }) })
  assert.equal(invalid.status, 400)
})

test('图片上传下载、类型校验与删除清理', async () => {
  const form = new FormData()
  form.append('file', new File([Buffer.from([0x89, 0x50, 0x4e, 0x47])], '示例.png', { type: 'image/png' }))
  const uploaded = await app().request(`/api/inspirations/${ID_A}/assets`, { method: 'POST', body: form })
  assert.equal(uploaded.status, 201)
  const { url } = await uploaded.json()
  const downloaded = await app().request(url)
  assert.equal(downloaded.status, 200)
  assert.equal(downloaded.headers.get('Content-Type'), 'image/png')
  assert.deepEqual([...new Uint8Array(await downloaded.arrayBuffer())], [0x89, 0x50, 0x4e, 0x47])

  const invalidForm = new FormData()
  invalidForm.append('file', new File(['not an image'], 'note.txt', { type: 'text/plain' }))
  const rejected = await app().request(`/api/inspirations/${ID_A}/assets`, { method: 'POST', body: invalidForm })
  assert.equal(rejected.status, 400)

  const deleted = await app().request(`/api/inspirations/${ID_A}`, { method: 'DELETE' })
  assert.equal(deleted.status, 200)
  const missing = await app().request(url)
  assert.equal(missing.status, 404)
})
