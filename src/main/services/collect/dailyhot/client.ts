// 热榜 HTTP 客户端（技术方案 §4：头条等取榜）。开源免费、无需 key、纯 HTTP。
// 数据源：60s API（https://60s.viki.moe/v2/{platform}），部署在 Cloudflare Workers，全球可达。
// 原 api-hot.imsyy.top 已不可达，故换源。两者信封都是 { code, message/msg, data }。
// 统一响应：{ code, message, data: [...] }，data 各项见各平台适配器的字段映射注释。

const BASE_URL = 'https://60s.viki.moe/v2'
const TIMEOUT_MS = 15000

export class DailyHotError extends Error {
  constructor(message: string, readonly code?: number) {
    super(message)
    this.name = 'DailyHotError'
  }
}

export class DailyHotClient {
  constructor(private readonly baseUrl: string = BASE_URL) {}

  // 发起 GET，返回已解包的 data 数组。失败抛 DailyHotError。
  async getList(platform: string): Promise<unknown[]> {
    const url = `${this.baseUrl}/${platform}`
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS)
    let res: Response
    try {
      res = await fetch(url, {
        headers: { Accept: 'application/json' },
        signal: ctrl.signal
      })
    } catch (e) {
      throw new DailyHotError(`请求失败：${(e as Error).message}`)
    } finally {
      clearTimeout(timer)
    }

    const raw = await res.text()
    let body: { code?: number; msg?: string; message?: string; data?: unknown } | null = null
    try {
      body = raw ? JSON.parse(raw) : null
    } catch {
      body = null
    }

    if (!res.ok) {
      throw new DailyHotError(`HTTP ${res.status}：${raw.slice(0, 200)}`, res.status)
    }
    const bizCode = body?.code
    if (typeof bizCode === 'number' && bizCode !== 200) {
      throw new DailyHotError(`业务错误 ${bizCode}：${body?.message ?? body?.msg ?? ''}`, bizCode)
    }
    return Array.isArray(body?.data) ? (body.data as unknown[]) : []
  }
}