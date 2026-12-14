// 主流 AI 服务商预设：选预设 → 只填密钥 → 拉取模型列表。
// baseUrl 约定与 api 适配层一致：openai-completions 拼 `${baseUrl}/chat/completions`、
// anthropic-messages 自动补 /v1 后拼 `/messages`；两者均从 `${baseUrl}/models` 拉列表。
import type { ProviderProtocol } from '@/types'

export interface ProviderPreset {
  /** 预设 id（非服务商 id，添加时可再改） */
  id: string
  label: string
  protocol: ProviderProtocol
  baseUrl: string
  /** 密钥获取入口（设置栏展示） */
  keyUrl?: string
  keyHint?: string
  /** 随请求发送的固定头；{{conversation}} 占位符由 api 按会话展开 */
  defaultHeaders?: Record<string, string>
  /** 从该预设拉取模型时的默认最大输出 token */
  suggestedMaxCompletionTokens: number
  note?: string
}

export const CUSTOM_PRESET_ID = 'custom'

export const PROVIDER_PRESETS: ProviderPreset[] = [
  {
    id: 'deepseek',
    label: 'DeepSeek',
    protocol: 'openai-completions',
    baseUrl: 'https://api.deepseek.com',
    keyUrl: 'https://platform.deepseek.com/api_keys',
    suggestedMaxCompletionTokens: 8192,
  },
  {
    id: 'openai',
    label: 'OpenAI',
    protocol: 'openai-completions',
    baseUrl: 'https://api.openai.com/v1',
    keyUrl: 'https://platform.openai.com/api-keys',
    suggestedMaxCompletionTokens: 16384,
  },
  {
    id: 'anthropic',
    label: 'Anthropic（Claude）',
    protocol: 'anthropic-messages',
    baseUrl: 'https://api.anthropic.com',
    keyUrl: 'https://console.anthropic.com/settings/keys',
    suggestedMaxCompletionTokens: 8192,
  },
  {
    id: 'moonshot',
    label: '月之暗面 Kimi',
    protocol: 'openai-completions',
    baseUrl: 'https://api.moonshot.cn/v1',
    keyUrl: 'https://platform.moonshot.cn/console/api-keys',
    suggestedMaxCompletionTokens: 8192,
  },
  {
    id: 'zhipu',
    label: '智谱 GLM',
    protocol: 'openai-completions',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    keyUrl: 'https://open.bigmodel.cn/usercenter/apikeys',
    suggestedMaxCompletionTokens: 8192,
  },
  {
    id: 'dashscope',
    label: '通义千问（DashScope 兼容模式）',
    protocol: 'openai-completions',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    keyUrl: 'https://bailian.console.aliyun.com/',
    keyHint: '在百炼控制台开通模型服务后创建 API-KEY',
    suggestedMaxCompletionTokens: 8192,
  },
  {
    id: 'minimax',
    label: 'MiniMax',
    protocol: 'openai-completions',
    baseUrl: 'https://api.minimax.chat/v1',
    keyUrl: 'https://platform.minimaxi.com/',
    suggestedMaxCompletionTokens: 8192,
  },
  {
    id: 'siliconflow',
    label: '硅基流动',
    protocol: 'openai-completions',
    baseUrl: 'https://api.siliconflow.cn/v1',
    keyUrl: 'https://cloud.siliconflow.cn/account/ak',
    suggestedMaxCompletionTokens: 8192,
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    protocol: 'openai-completions',
    baseUrl: 'https://openrouter.ai/api/v1',
    keyUrl: 'https://openrouter.ai/settings/keys',
    suggestedMaxCompletionTokens: 8192,
  },
  {
    id: 'opencode-go-anthropic',
    label: 'OpenCode Go（Anthropic 兼容）',
    protocol: 'anthropic-messages',
    baseUrl: 'https://opencode.ai/inference/go/v1',
    keyUrl: 'https://opencode.ai/docs/console/go/',
    keyHint: 'OpenCode Go 订阅密钥',
    defaultHeaders: {
      'x-opencode-session': '{{conversation}}',
      'x-opencode-client': 'Strata',
    },
    suggestedMaxCompletionTokens: 32768,
    note: '聚合网关：Claude / Qwen / MiniMax 等多模型单密钥；同一会话自动用同一 x-opencode-session 路由。',
  },
  {
    id: 'opencode-go-openai',
    label: 'OpenCode Go（OpenAI 兼容）',
    protocol: 'openai-completions',
    baseUrl: 'https://opencode.ai/inference/go/v1',
    keyUrl: 'https://opencode.ai/docs/console/go/',
    keyHint: 'OpenCode Go 订阅密钥',
    defaultHeaders: {
      'x-opencode-session': '{{conversation}}',
      'x-opencode-client': 'Strata',
    },
    suggestedMaxCompletionTokens: 32768,
    note: '同上密钥；个别模型只在此协议可用，拉不到目标模型时换另一个 OpenCode Go 预设。',
  },
]

export function findPreset(id: string): ProviderPreset | null {
  return PROVIDER_PRESETS.find((preset) => preset.id === id) ?? null
}
