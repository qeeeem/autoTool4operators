// LLM HTTP 客户端：OpenAI 兼容 chat/completions 协议。
// 之所以走通用 OpenAI 协议：MiniMax / DeepSeek / 智谱 / 自部署网关等多家
// 厂商都按同一协议暴露，运营侧换供应商时只改 base_url + model，不动业务代码。
// （MiniMax 公开文档明确支持 OpenAI 兼容入口。）

export type LlmErrorKind = 'TIMEOUT' | 'NETWORK' | 'AUTH' | 'RATE_LIMIT' | 'BAD_REQUEST' | 'SERVER' | 'BAD_RESPONSE' | 'CONFIG'

export class LlmError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    readonly code?: string,
    readonly kind: LlmErrorKind = 'NETWORK'
  ) {
    super(message)
    this.name = 'LlmError'
  }
  /** 是否可重试：超时 / 网络抖动 / 5xx；4xx (除 429) 视为永久错误不重试 */
  get retryable(): boolean {
    if (this.kind === 'TIMEOUT' || this.kind === 'NETWORK' || this.kind === 'SERVER') return true
    if (this.kind === 'RATE_LIMIT') return true
    return false
  }
}

export interface LlmMessage {
  role: 'system' | 'user' | 'assistant'
  content: string
}

export interface LlmRequest {
  baseUrl: string
  apiKey: string
  model: string
  messages: LlmMessage[]
  temperature?: number
  maxTokens?: number
  timeoutMs?: number
  // MiniMax 推理模型思考模式：'disabled' / 'adaptive'；其它供应商忽略
  thinking?: { type: 'disabled' | 'adaptive' }
  // MiniMax 把思考内容单独输出到 reasoning_content 字段；其它供应商忽略
  reasoningSplit?: boolean
}

export interface LlmResponse {
  content: string
  raw: unknown
  usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number }
}

export async function callLlm(req: LlmRequest): Promise<LlmResponse> {
  if (!req.apiKey?.trim()) throw new LlmError('未配置 API Key', undefined, undefined, 'CONFIG')
  if (!req.baseUrl?.trim()) throw new LlmError('未配置 Base URL', undefined, undefined, 'CONFIG')

  const url = `${req.baseUrl.replace(/\/+$/, '')}/chat/completions`
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), req.timeoutMs ?? 60_000)
  let res: Response
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Authorization: `Bearer ${req.apiKey}`
      },
      body: JSON.stringify({
        model: req.model,
        messages: req.messages,
        temperature: req.temperature ?? 0.8,
        max_tokens: req.maxTokens ?? 2048,
        stream: false,
        // MiniMax 推理模型专用字段；非 MiniMax 商会忽略
        ...(req.thinking ? { thinking: req.thinking } : {}),
        ...(req.reasoningSplit ? { reasoning_split: true } : {})
      }),
      signal: ctrl.signal
    })
  } catch (e) {
    const err = e as Error
    if (err.name === 'AbortError') {
      throw new LlmError(
        `LLM 请求失败：请求超时（>${req.timeoutMs ?? 60_000}ms）`,
        undefined,
        'TIMEOUT',
        'TIMEOUT'
      )
    }
    throw new LlmError(`LLM 请求失败：${err.message || '网络异常'}`, undefined, err.name, 'NETWORK')
  } finally {
    clearTimeout(timer)
  }

  // 即使非 2xx 也尝试读 body 内的具体原因
  const rawText = await res.text()
  let body: unknown = null
  try {
    body = rawText ? JSON.parse(rawText) : null
  } catch {
    body = null
  }

  if (!res.ok) {
    const b = body as { error?: { message?: string; code?: string }; message?: string } | null
    const msg = b?.error?.message || b?.message || rawText.slice(0, 200) || `${res.status} ${res.statusText}`
    const kind: LlmErrorKind =
      res.status === 401 || res.status === 403
        ? 'AUTH'
        : res.status === 429
          ? 'RATE_LIMIT'
          : res.status >= 500
            ? 'SERVER'
            : res.status >= 400
              ? 'BAD_REQUEST'
              : 'NETWORK'
    throw new LlmError(`LLM ${res.status}：${msg}`, res.status, b?.error?.code, kind)
  }

  // OpenAI 兼容：choices[0].message.content
  const b = body as {
    choices?: { message?: { content?: string } }[]
    usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number }
  } | null
  const content = b?.choices?.[0]?.message?.content
  if (typeof content !== 'string') {
    throw new LlmError('LLM 响应格式异常：未找到 choices[0].message.content', res.status, 'BAD_RESPONSE', 'BAD_RESPONSE')
  }
  return { content, raw: body, usage: b?.usage }
}
