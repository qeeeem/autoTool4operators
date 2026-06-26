import { getConfig, setConfig } from '../config'

// LLM 改写配置：API Key/Base URL/Model 等存到通用 app_config 表，key='rewrite'。
// Base URL 留可改：MiniMax（M2/M3 等）按 OpenAI 兼容 chat/completions 协议，
// 但运营侧可能换自部署网关 / 中转，按需调整即可。

export interface RewriteConfig {
  api_key: string
  base_url: string
  model: string
  // 每次「文案生成」拉多少条 hot_post 作素材
  max_source_posts: number
  // 每个素材生成几条改写
  count_per_post: number
  temperature: number
  max_tokens: number
  timeout_ms: number
  // 瞬时错误（超时 / 网络 / 5xx / 429）重试次数；不含 4xx 鉴权 / 参数错误
  max_retries: number
  // MiniMax-M3 等推理模型的思考模式；'disabled' 关掉 chain-of-thought，'adaptive' 保留
  // （非 MiniMax 提供商会忽略此字段，MiniMax M2.x 不能 disabled — 见官方 API doc）
  thinking_mode: 'disabled' | 'adaptive'
  // 把思考内容单独输出到 reasoning_content 字段，不污染 content；推荐开启作为兜底
  reasoning_split: boolean
  /** 每条文案目标字数下限（字），前端可配，缺省 100 */
  word_min: number
  /** 每条文案目标字数上限（字），前端可配，缺省 500 */
  word_max: number
}

const REWRITE_KEY = 'rewrite'

// 默认值：先按 MiniMax 公开常用 base_url 占位，待用户填 Key 时一并校准 model。
// api_key 留空 → 前端会得到「未配置」提示，并降级到 mock 生成。
// MiniMax-M3 首 token 延迟可达 30-60s，生成 6 条通常 90-150s；默认 timeout 提到 180s。
// 默认 thinking_mode='disabled' + reasoning_split=true：保证 M3 直接输出 JSON 不带 <think> 块。
export const DEFAULT_REWRITE_CONFIG: RewriteConfig = {
  api_key: '',
  base_url: 'https://api.minimaxi.com/v1',
  model: 'MiniMax-Text-01',
  max_source_posts: 1,
  count_per_post: 6,
  temperature: 0.8,
  max_tokens: 2048,
  timeout_ms: 180_000,
  max_retries: 2,
  thinking_mode: 'disabled',
  reasoning_split: true,
  word_min: 100,
  word_max: 500
}

export function getRewriteConfig(): RewriteConfig {
  const saved = getConfig<Partial<RewriteConfig>>(REWRITE_KEY, {})
  // base_url 末尾若带 / 去掉，避免后面拼接 /chat/completions 时出现 //
  const merged: RewriteConfig = { ...DEFAULT_REWRITE_CONFIG, ...saved }
  if (merged.base_url) merged.base_url = merged.base_url.replace(/\/+$/, '')
  return merged
}

export function setRewriteConfig(patch: Partial<RewriteConfig>): RewriteConfig {
  const next: RewriteConfig = { ...getRewriteConfig(), ...patch }
  if (patch.base_url) next.base_url = patch.base_url.replace(/\/+$/, '')
  setConfig(REWRITE_KEY, next)
  return next
}
