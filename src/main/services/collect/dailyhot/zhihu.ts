import type { HotItem, Post, PlatformAdapter } from '../types'
import { DailyHotClient } from './client'
import { extractArticle } from '../extract/web'

// 知乎适配器（技术方案 §4/§5：取榜走 DailyHotApi，正文走通用网页提取 §6）。
// 端点：GET https://api-hot.imsyy.top/zhihu
// 响应：{ code, data: [{ title, url, mobileUrl, hot, desc, ... }] }
// 注意：知乎问题页需 JS 渲染（SSR 仅给骨架），extractArticle 通常能拿到问题正文 +
// 前若干回答；不足 content_min_length 时标 partial（§6）。

export class ZhihuDailyHotAdapter implements PlatformAdapter {
  platform = 'zhihu'
  source = 'dailyhot' as const

  // DailyHotApi 无需 key，client 永远非空。
  constructor(private readonly client: DailyHotClient) {}

  async fetchHotlist(topN: number): Promise<HotItem[]> {
    const data = await this.client.getList('zhihu')
    return mapHotlist(data).slice(0, topN)
  }

  async fetchContent(item: HotItem): Promise<Post> {
    try {
      const ex = await extractArticle(item.url)
      if (!ex) return partialFrom(item)
      return {
        platform: 'zhihu',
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
      const title = str(it?.title ?? it?.name ?? it?.word)
      const url = str(it?.url ?? it?.mobileUrl)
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
    platform: 'zhihu',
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