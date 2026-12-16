/**
 * 逐条产出 SSE 事件负载（不含 `data:` 前缀）；跨网络分包安全。
 * 支持 LF / CRLF / CR 行结束、同一事件多行 data（以换行拼接）、注释/其他字段忽略；
 * 流结束时 flush 尚未以空行结尾的尾事件（部分代理不会补最后的空行）。
 */
export async function* sseDataChunks(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let dataLines: string[] = []
  try {
    while (true) {
      const { done, value } = await reader.read()
      buffer += decoder.decode(value, { stream: !done })
      const lines: string[] = []
      let start = 0
      let i = 0
      while (i < buffer.length) {
        const ch = buffer[i]
        if (ch === '\n') {
          lines.push(buffer.slice(start, i))
          i += 1
          start = i
          continue
        }
        if (ch === '\r') {
          // 块尾的 CR 可能是被拆开的 CRLF：等下一块再判断，避免把 \r\n 误当成两个行结束。
          if (i === buffer.length - 1 && !done) break
          lines.push(buffer.slice(start, i))
          i += buffer[i + 1] === '\n' ? 2 : 1
          start = i
          continue
        }
        i += 1
      }
      buffer = buffer.slice(start)
      if (done && buffer.length) {
        lines.push(buffer)
        buffer = ''
      }
      for (const line of lines) {
        if (line === '') {
          if (!dataLines.length) continue
          const raw = dataLines.join('\n').trim()
          dataLines = []
          if (raw) yield raw
          continue
        }
        if (line.startsWith(':')) continue
        const colon = line.indexOf(':')
        const field = colon < 0 ? line : line.slice(0, colon)
        if (field !== 'data') continue
        let payload = colon < 0 ? '' : line.slice(colon + 1)
        if (payload.startsWith(' ')) payload = payload.slice(1)
        dataLines.push(payload)
      }
      if (done) {
        if (dataLines.length) {
          const raw = dataLines.join('\n').trim()
          dataLines = []
          if (raw) yield raw
        }
        break
      }
    }
  } finally {
    reader.releaseLock()
  }
}
