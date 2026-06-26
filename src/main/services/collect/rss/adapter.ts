import type { HotItem, Post, PlatformAdapter } from '../types'
import { cleanContent } from '../normalize'
import { parseFeed } from './parse'

// 通用 RSS/Atom 采集适配器（技术方案 §4：博客园/搜狐用官方 RSS）。
// RSS 直接含正文，故列表阶段就构造完整 Post 挂 prefetched，fetchContent 直接返回。

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36'

// 各平台官方 feed 地址（可多个，按序合并到 topN）。新增 RSS 平台只在此登记。
// 搜狐 RSS 自 2017 年后停更，但接口仍可用、字段齐全；多频道合并以补足单频道稀疏。
export const RSS_FEEDS: Record<string, string[]> = {
  cnblogs: ['https://feed.cnblogs.com/blog/sitehome/rss'],
  sohu: [
    'https://rss.news.sohu.com/rss/focus.xml',
    'https://rss.news.sohu.com/rss/guonei.xml',
    'https://rss.news.sohu.com/rss/it.xml',
    'https://rss.news.sohu.com/rss/yule.xml'
  ]
}

function toIso8601(s: string): string | null {
  if (!s) return null
  const t = Date.parse(s) // 兼容 ISO8601(Atom) 与 RFC822(RSS pubDate)
  return Number.isFinite(t) ? new Date(t).toISOString() : null
}

export class RssAdapter implements PlatformAdapter {
  source = 'rss' as const

  constructor(
    readonly platform: string,
    private readonly feedUrls: string[]
  ) {}

  async fetchHotlist(topN: number): Promise<HotItem[]> {
    const out: HotItem[] = []
    let rank = 1
    for (const url of this.feedUrls) {
      if (out.length >= topN) break
      let xml = ''
      try {
        const res = await fetch(url, {
          headers: {
            'User-Agent': UA,
            Accept: 'application/atom+xml,application/rss+xml,application/xml,text/xml,*/*'
          }
        })
        if (!res.ok) continue
        xml = await res.text()
      } catch {
        continue // 单个 feed 失败不影响其余
      }
      for (const it of parseFeed(xml)) {
        if (out.length >= topN) break
        if (!it.title || !it.link) continue
        const content = cleanContent(it.content)
        const post: Post = {
          platform: this.platform,
          account: it.author,
          title: it.title,
          content,
          published_at: toIso8601(it.published),
          url: it.link,
          tags: it.categories,
          rank,
          content_status: content ? 'full' : 'partial',
          source: 'rss'
        }
        out.push({ title: it.title, url: it.link, rank, prefetched: post })
        rank++
      }
    }
    return out.slice(0, topN)
  }

  async fetchContent(item: HotItem): Promise<Post> {
    if (item.prefetched) return item.prefetched
    return {
      platform: this.platform,
      account: '',
      title: item.title,
      content: '',
      published_at: null,
      url: item.url,
      tags: [],
      rank: item.rank,
      content_status: 'partial',
      source: 'rss'
    }
  }
}
