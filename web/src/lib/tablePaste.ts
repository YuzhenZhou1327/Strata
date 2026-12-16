function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

function inlineMarkdown(value: string): string {
  return escapeHtml(value)
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/__([^_]+)__/g, '<strong>$1</strong>')
    .replace(/\*([^*]+)\*/g, '<em>$1</em>')
    .replace(/_([^_]+)_/g, '<em>$1</em>')
    .replace(/`([^`]+)`/g, '<code>$1</code>')
}

function splitMarkdownRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '')
  return trimmed.split(/(?<!\\)\|/).map((cell) => cell.trim().replace(/\\\|/g, '|'))
}

function isSeparator(cells: string[]): boolean {
  return cells.length > 0 && cells.every((cell) => /^:?-{3,}:?$/.test(cell.replace(/\s/g, '')))
}

export function parseMarkdownTable(text: string): string | null {
  const lines = text.trim().split(/\r?\n/).filter((line) => line.trim())
  if (lines.length < 2) return null
  const header = splitMarkdownRow(lines[0])
  const separator = splitMarkdownRow(lines[1])
  if (!header.length || header.length !== separator.length || !isSeparator(separator)) return null
  const rows = lines.slice(2).map(splitMarkdownRow)
  if (rows.some((row) => row.length !== header.length)) return null
  const align = separator.map((cell) => cell.startsWith(':') && cell.endsWith(':') ? 'center' : cell.endsWith(':') ? 'right' : 'left')
  return `<table><thead><tr>${header.map((cell, index) => `<th style="text-align:${align[index]}">${inlineMarkdown(cell)}</th>`).join('')}</tr></thead><tbody>${rows.map((row) => `<tr>${row.map((cell, index) => `<td style="text-align:${align[index]}">${inlineMarkdown(cell)}</td>`).join('')}</tr>`).join('')}</tbody></table>`
}

export function parseDelimitedTable(text: string): string | null {
  const rows = text.trim().split(/\r?\n/).filter((line) => line.includes('\t'))
  if (rows.length < 2 || rows.some((row) => !row.trim()) ) return null
  const width = Math.max(...rows.map((row) => row.split('\t').length))
  if (width < 2) return null
  const body = rows.map((row, index) => {
    const cells = [...row.split('\t'), ...Array(width).fill('')].slice(0, width)
    const tag = index === 0 ? 'th' : 'td'
    return `<tr>${cells.map((cell) => `<${tag}>${escapeHtml(cell.trim())}</${tag}>`).join('')}</tr>`
  }).join('')
  return `<table><tbody>${body}</tbody></table>`
}

export function sanitizeWordHtml(html: string): string | null {
  const document = new DOMParser().parseFromString(html, 'text/html')
  const tables = [...document.querySelectorAll('table')]
  if (!tables.length) return null
  for (const table of tables) {
    for (const element of [table, ...table.querySelectorAll<HTMLElement>('*')]) {
      for (const attribute of [...element.attributes]) {
        const name = attribute.name.toLowerCase()
        if (name === 'colspan' || name === 'rowspan') continue
        if (name === 'style') {
          const align = attribute.value.match(/text-align\s*:\s*(left|center|right)/i)?.[1]
          if (align) {
            element.setAttribute('style', `text-align:${align.toLowerCase()}`)
            continue
          }
        }
        element.removeAttribute(attribute.name)
      }
    }
  }
  return tables.map((table) => table.outerHTML).join('')
}

export function tableFromClipboard(html: string, text: string): string | null {
  const markdown = parseMarkdownTable(text)
  if (markdown) return markdown
  if (html) {
    const sanitized = sanitizeWordHtml(html)
    if (sanitized) return sanitized
  }
  return parseDelimitedTable(text)
}
