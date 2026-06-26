// TikHub HTTP 客户端（纯 Node，Electron 主进程内置 fetch，无需 sidecar）。
// 鉴权：Authorization: Bearer {token}；统一响应包 { code, message, message_zh, data, ... }。
// 文档：https://docs.tikhub.io ；境外用 api.tikhub.io，国内可改 api.tikhub.dev。

const BASE_URL = 'https://api.tikhub.io'
const TIMEOUT_MS = 20000

export class TikHubError extends Error {
  constructor(
    message: string,
    readonly code?: number,
    // 402 / 余额不足：UI 需据此弹「去充值」提示，而非让用户对着 0 结果发懵
    readonly insufficientBalance = false
  ) {
    super(message)
    this.name = 'TikHubError'
  }
}

// TikHub 部分接口 data 直接是对象，部分返回 JSON 字符串；统一解析为对象。
function parseData(data: unknown): unknown {
  if (typeof data !== 'string') return data
  const s = data.trim()
  if (!s) return null
  try {
    return JSON.parse(s)
  } catch {
    return data // 非 JSON 字符串（如纯文本正文）原样返回
  }
}

export class TikHubClient {
  constructor(private readonly apiKey: string) {}

  // 发起 GET，返回已解包的 data 部分。失败抛 TikHubError。
  async get(path: string, query: Record<string, string | number | undefined> = {}): Promise<unknown> {
    const url = new URL(path, BASE_URL)
    for (const [k, v] of Object.entries(query)) {
      if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v))
    }

    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS)
    let res: Response
    try {
      res = await fetch(url.toString(), {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          Accept: 'application/json'
        },
        signal: ctrl.signal
      })
    } catch (e) {
      throw new TikHubError(`请求失败：${(e as Error).message}`)
    } finally {
      clearTimeout(timer)
    }

    // 即使非 2xx 也读取响应体：TikHub 会在 body 里给出具体原因（如 402 是否接受免费额度）。
    // 错误体有两种形态：① 正常包 { code, message_zh, ... }；② FastAPI 校验/计费错误包 { detail: { code, message_zh, ... } }。
    const raw = await res.text()
    type Envelope = { code?: number; message?: string; message_zh?: string; data?: unknown }
    let body: (Envelope & { detail?: Envelope }) | null = null
    try {
      body = raw ? JSON.parse(raw) : null
    } catch {
      body = null // 非 JSON 响应
    }

    // 错误信息可能在顶层，也可能嵌在 detail 里（402 余额不足 / 422 参数校验都走 detail）。
    const err = body?.detail ?? body
    const bizCode = err?.code
    const failed = !res.ok || (typeof bizCode === 'number' && bizCode !== 200)
    if (failed) {
      const reason =
        err?.message_zh || err?.message || raw.slice(0, 200) || `${res.status} ${res.statusText}`
      // 402 或文案命中「余额不足 / insufficient balance」→ 标记为额度问题，供上层弹充值提示
      const code = bizCode ?? res.status
      const insufficient =
        code === 402 || /insufficient balance|余额不足|额度.*不足/i.test(reason)
      throw new TikHubError(`HTTP ${res.status}：${reason}`, code, insufficient)
    }
    return parseData(body?.data)
  }
}
