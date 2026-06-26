import type { HotItem, Post, PlatformAdapter } from '../types'
import { DailyHotClient } from './client'
import { extractArticle } from '../extract/web'

// 头条适配器（技术方案 §4/§5：取榜走 DailyHotApi，正文走通用网页提取 §6）。
// 端点：GET https://api-hot.imsyy.top/toutiao
// 响应：{ code, msg, data: [{ title, url, mobileUrl, hot, desc, timestamp, ... }] }
// 注意：头条 trending 页多为强 JS 渲染（SSR 仅给空壳），Readability 常抓不到正文；
// extractArticle 已带「内嵌 JSON 兜底」(extract/embedded.ts)，会扫页面内嵌状态 JSON
// (_ROUTER_DATA / RENDER_DATA / __NEXT_DATA__ 等) 递归取正文 → 提升 full 率；仍取不到则
// content 为空标 partial，保留选题（§6/§8）。内嵌结构因站而异，待真实头条样本最终校准。

export class ToutiaoDailyHotAdapter implements PlatformAdapter {
  platform = 'toutiao'
  source = 'dailyhot' as const

  // DailyHotApi 无需 key，client 永远非空。
  constructor(private readonly client: DailyHotClient) {}

  async fetchHotlist(topN: number): Promise<HotItem[]> {
    const data = await this.client.getList('toutiao')
    return mapHotlist(data).slice(0, topN)
  }

  async fetchContent(item: HotItem): Promise<Post> {
    try {
      const ex = await extractArticle(item.url)
      if (!ex) return partialFrom(item)
      return {
        platform: 'toutiao',
        account: ex.account,
        title: ex.title || item.title,
        content: ex.content,
        published_at: ex.publishedAt,
        url: ex.canonicalUrl || item.url,
        tags: [],
        rank: item.rank,
        content_status: ex.content ? 'full' : 'partial',
        source: 'dailyhot'
      }
    } catch {
      return partialFrom(item)
    }
  }
}

/* eslint-disable @typescript-eslint/no-explicit-any */
// 字段映射隔离层（拿到真实样本后校准这些函数即可，链路不动）。
export function mapHotlist(data: any[]): HotItem[] {
  if (!Array.isArray(data)) return []
  return data
    .map((it, idx) => {
      const title = str(it?.title ?? it?.word ?? it?.name)
      // 60s 源用 link；兼容旧 url/mobileUrl 字段。
      const url = str(it?.link ?? it?.url ?? it?.mobileUrl)
      return {
        title,
        url,
        rank: idx + 1,
        topic: title
      } as HotItem
    })
    .filter((h) => h.title && h.url)
}

function partialFrom(item: HotItem): Post {
  return {
    platform: 'toutiao',
    account: '',
    title: item.title,
    content: '',
    published_at: null,
    url: item.url,
    tags: [],
    rank: item.rank,
    content_status: 'partial',
    source: 'dailyhot'
  }
}

function str(v: unknown): string {
  return v == null ? '' : String(v).trim()
}