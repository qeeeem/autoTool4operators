import type { HotItem, Post, PlatformAdapter } from '../types'
import { TikHubClient } from './client'

// 微博 TikHub 适配器（技术方案 §4：热搜 + 博文详情直出正文）。
// 端点（docs.tikhub.io OpenAPI 已核对）：
//   热搜榜 GET /api/v1/weibo/web_v2/fetch_hot_search_summary （无参，返回 ~50 热搜词）
//   搜索   GET /api/v1/weibo/web/fetch_search                （keyword 必填, page, search_type）
//   详情   GET /api/v1/weibo/web/fetch_post_detail           （post_id 必填）
//
// 链路（补正文关键）：热搜只给「词」无正文 → 按词「实时」搜博文(自带正文 + post_id) →
// 长文(isLongText, search 的 text 被截断)再取详情拿全文；短文直接用搜索结果。
// search_type=61「实时」按时间倒序，避免综合(1)捞历史旧博文（再叠编排层新鲜度过滤）。
//
// map* 为字段映射隔离层，已按真实样例校准（cards[].mblog / detail data.data）。

const HOT_SEARCH_PATH = '/api/v1/weibo/web_v2/fetch_hot_search_summary'
const SEARCH_PATH = '/api/v1/weibo/web/fetch_search'
const POST_DETAIL_PATH = '/api/v1/weibo/web/fetch_post_detail'
const SEARCH_TYPE_REALTIME = '61'
const DETAIL_URL_PREFIX = 'https://m.weibo.cn/detail/'

export interface WeiboAdapterOptions {
  postsPerKeyword?: number // 每个热搜词取几条博文，默认 1（控制计费与多样性）
}

export class WeiboTikHubAdapter implements PlatformAdapter {
  platform = 'weibo'
  source = 'tikhub' as const

  // client 由编排层在 key 缺失时拦截；此处必须非空。
  constructor(
    private readonly client: TikHubClient,
    private readonly opts: WeiboAdapterOptions = {}
  ) {}

  // 热搜词逐个「实时搜索」博文，按 post_id 去重，累计到 topN。
  async fetchHotlist(topN: number): Promise<HotItem[]> {
    const words = mapHotSearch(await this.client.get(HOT_SEARCH_PATH))
    const per = Math.max(1, this.opts.postsPerKeyword ?? 1)
    const seen = new Set<string>()
    const merged: HotItem[] = []
    for (const w of words) {
      if (merged.length >= topN) break
      let data: unknown
      try {
        data = await this.client.get(SEARCH_PATH, {
          keyword: w.title,
          page: 1,
          search_type: SEARCH_TYPE_REALTIME
        })
      } catch {
        continue // 单个词搜索失败不中断整体
      }
      let taken = 0
      for (const hi of mapSearchPosts(data, w.title)) {
        if (taken >= per || merged.length >= topN) break
        const key = hi.statusId || hi.url
        if (seen.has(key)) continue
        seen.add(key)
        merged.push(hi)
        taken++
      }
    }
    return merged.slice(0, topN)
  }

  async fetchContent(item: HotItem): Promise<Post> {
    const pf = item.prefetched
    // 搜索结果已是完整短博文 → 直接用，省一次详情调用。
    if (pf && pf.content_status === 'full' && pf.content) return pf
    // 长文（search 的 text 被截断，标 partial）→ 取详情补全全文。
    if (item.statusId) {
      try {
        const data = await this.client.get(POST_DETAIL_PATH, { post_id: item.statusId })
        const post = mapPostDetail(item, data)
        if (post.content) return post
      } catch {
        // 落入下方兜底
      }
    }
    return pf ?? partialFrom(item)
  }
}

// ====================== 字段映射隔离层（已按真实样例校准） ======================

/* eslint-disable @typescript-eslint/no-explicit-any */

// 解析热搜榜（已校准）。响应：{ total, data: [ {rank,is_top,keyword,keyword_url,tag,heat} ] }。
// 仅取「热搜词」作为后续实时搜索的 keyword；正文不在这一层。
const WEIBO_HOST = 'https://s.weibo.com'
const SEARCH_URL_PREFIX = 'https://s.weibo.com/weibo?q='
export function mapHotSearch(data: any): HotItem[] {
  const arr: any[] = data?.data ?? data?.items ?? data?.list ?? (Array.isArray(data) ? data : [])
  if (!Array.isArray(arr)) return []
  return arr
    .map((it, idx) => {
      const word = str(it?.keyword ?? it?.word ?? it?.title ?? it?.note)
      const rawUrl = str(it?.keyword_url ?? it?.url ?? it?.scheme)
      const url = rawUrl
        ? rawUrl.startsWith('http')
          ? rawUrl
          : WEIBO_HOST + rawUrl
        : word
          ? SEARCH_URL_PREFIX + encodeURIComponent(word)
          : ''
      const rank = num(it?.rank) ?? idx + 1
      const tag = str(it?.tag ?? it?.label) || undefined
      return { title: word, url, rank, topic: tag || word } as HotItem
    })
    .filter((h) => h.title && h.url)
}

// 解析实时搜索结果（已校准）。响应信封：data.cards[]（部分在 card_group[]），博文主体在 card.mblog。
// 每条 mblog 自带正文 text（含 HTML，交 normalize 清洗）；长文 isLongText=true 时 text 被截断，
// 标 content_status='partial' 提示 fetchContent 再取详情补全。
export function mapSearchPosts(data: any, keyword: string): HotItem[] {
  return extractMblogs(data)
    .map((m, idx) => {
      // 微博 mid 为字符串（无大整数精度问题），优先取 mid/idstr。
      const statusId = str(m?.mid ?? m?.idstr ?? m?.id)
      if (!statusId) return null
      const text = str(m?.text)
      const plain = stripHtml(text)
      const isLong = !!m?.isLongText
      const post: Post = {
        platform: 'weibo',
        account: str(m?.user?.screen_name ?? m?.user?.name),
        title: firstLine(plain) || keyword,
        content: text,
        published_at: toIso8601(m?.created_at),
        url: DETAIL_URL_PREFIX + statusId,
        tags: keyword ? [keyword] : [],
        rank: idx + 1,
        // 长文 text 被截断 → partial（待详情补全）；短文完整 → full。
        content_status: isLong ? 'partial' : plain ? 'full' : 'partial',
        source: 'tikhub'
      }
      return {
        title: post.title,
        url: post.url,
        rank: idx + 1,
        topic: keyword,
        statusId,
        prefetched: post
      } as HotItem
    })
    .filter((h): h is HotItem => h !== null)
}

// 从搜索响应抽出 mblog 列表（cards 流，部分嵌在 card_group）。
function extractMblogs(data: any): any[] {
  const cards = data?.data?.cards ?? data?.cards ?? (Array.isArray(data) ? data : [])
  const out: any[] = []
  if (Array.isArray(cards)) {
    for (const c of cards) {
      if (c?.mblog) out.push(c.mblog)
      if (Array.isArray(c?.card_group)) for (const g of c.card_group) if (g?.mblog) out.push(g.mblog)
    }
  }
  return out
}

// 解析博文详情，取全文（已校准）。响应：client.get 返回 {ok, data: mblog}；长文全文在 text 或 longText.content。
export function mapPostDetail(item: HotItem, data: any): Post {
  const m = data?.data ?? data ?? {}
  const text = str(m?.longText?.content || m?.text)
  return {
    platform: 'weibo',
    account: str(m?.user?.screen_name ?? m?.user?.name) || item.prefetched?.account || '',
    title: item.title || firstLine(stripHtml(text)),
    content: text,
    published_at: toIso8601(m?.created_at) ?? item.prefetched?.published_at ?? null,
    url: item.url,
    tags: item.topic ? [item.topic] : [],
    rank: item.rank,
    content_status: text ? 'full' : 'partial', // 最终长度判定在 normalize
    source: 'tikhub'
  }
}

function str(v: unknown): string {
  return v == null ? '' : String(v).trim()
}

function num(v: unknown): number | null {
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

function stripHtml(s: string): string {
  return s.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim()
}

function firstLine(s: string): string {
  const line = s.split('\n')[0].trim()
  return line.length > 30 ? line.slice(0, 30) : line
}

// 把秒/毫秒时间戳或日期串（含微博 "Tue Jun 23 11:27:46 +0800 2026" 格式）统一成 ISO8601；无法解析 null。
function toIso8601(v: unknown): string | null {
  if (v == null || v === '') return null
  let ms: number | null = null
  if (typeof v === 'number') ms = v < 1e12 ? v * 1000 : v
  else {
    const n = Number(v)
    if (Number.isFinite(n)) ms = n < 1e12 ? n * 1000 : n
    else {
      const t = Date.parse(String(v))
      ms = Number.isFinite(t) ? t : null
    }
  }
  if (ms == null) return null
  return new Date(ms).toISOString()
}

// 仅有热搜词、取不到正文时的兜底（保留标题+链接，标 partial）。
function partialFrom(item: HotItem): Post {
  return {
    platform: 'weibo',
    account: '',
    title: item.title,
    content: '',
    published_at: null,
    url: item.url,
    tags: item.topic ? [item.topic] : [],
    rank: item.rank,
    content_status: 'partial',
    source: 'tikhub'
  }
}
