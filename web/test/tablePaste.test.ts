import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseDelimitedTable, parseMarkdownTable, tableFromClipboard } from '../src/lib/tablePaste'

test('Markdown 管道表格保留表头、对齐和基础行内格式', () => {
  const html = parseMarkdownTable('| 方案 | 指标 |\n|:---|---:|\n| **模板** | 耗时 |')
  assert.ok(html)
  assert.match(html, /<th style="text-align:left">方案<\/th>/)
  assert.match(html, /<th style="text-align:right">指标<\/th>/)
  assert.match(html, /<strong>模板<\/strong>/)
})

test('Markdown 转义竖线和制表符文本均可转换', () => {
  const markdown = parseMarkdownTable('| A\\|B | C |\n|---|---|\n| 1 | 2 |')
  assert.match(markdown!, /A\|B/)
  const delimited = parseDelimitedTable('方案\t指标\n模板\t耗时')
  assert.match(delimited!, /<th>方案<\/th>/)
  assert.match(delimited!, /<td>模板<\/td>/)
})

test('普通段落不会被误判为表格', () => {
  assert.equal(tableFromClipboard('', '普通文本'), null)
  assert.equal(parseMarkdownTable('| only | one |'), null)
  assert.equal(parseDelimitedTable('一行两列\t但没有第二行'), null)
})
