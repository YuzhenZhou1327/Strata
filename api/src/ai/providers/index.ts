import type { Protocol, ProviderAdapter } from './types'
import { openaiAdapter } from './openai'
import { anthropicAdapter } from './anthropic'

const ADAPTERS: Record<Protocol, ProviderAdapter> = {
  'openai-completions': openaiAdapter,
  'anthropic-messages': anthropicAdapter,
}

export function providerAdapter(protocol: Protocol): ProviderAdapter {
  return ADAPTERS[protocol] ?? openaiAdapter
}

export * from './types'

/**
 * 从模型回复文本中提取第一个平衡的 JSON 对象（容忍 ```json 围栏、前后说明文字）。
 * 用于未声明 jsonSchema 能力的 provider：提示词要求返回 JSON，这里做稳健兜底。
 */
export function extractJson(text: string): string | null {
  const start = text.indexOf('{')
  if (start < 0) return null
  let depth = 0
  let inString = false
  let escaped = false
  for (let i = start; i < text.length; i++) {
    const char = text[i]
    if (inString) {
      if (escaped) escaped = false
      else if (char === '\\') escaped = true
      else if (char === '"') inString = false
      continue
    }
    if (char === '"') inString = true
    else if (char === '{') depth += 1
    else if (char === '}') {
      depth -= 1
      if (depth === 0) return text.slice(start, i + 1)
    }
  }
  return null
}
