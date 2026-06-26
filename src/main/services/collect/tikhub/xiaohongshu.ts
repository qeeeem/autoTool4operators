import type { HotItem, Post, PlatformAdapter } from '../types'
import { TikHubClient } from './client'

// 小红书 TikHub 适配器（技术方案 §4/§5）。
// 端点（已核对 docs.tikhub.io）：
//   取榜单： GET /api/v1/xiaohongshu/web_v2/fetch_hot_list        （无参数；返回 20 个热词，非笔记）
//   搜索：   GET /api/v1/xiaohongshu/app_v2/search_notes          （keyword + sort_type；App V2 推荐系列）
//   取正文： GET /api/v1/xiaohongshu/app_v2/get_image_note_detail （note_id；本期图文，不做视频）
//
// 入口策略：配置了 keywords 则走「搜索」(可用免费额度)，否则回退「热榜」(付费、已弃用)。
// 注意：TikHub 文档未给出 data 的逐字段结构，下方 map* 为“字段映射隔离层”，
// 拿到真实样例后仅需校准这些函数，其余链路不动（§3 依赖抽象 / 开闭）。

const HOTLIST_PATH = '/api/v1/xiaohongshu/web_v2/fetch_hot_list'
const SEARCH_PATH = '/api/v1/xiaohongshu/app_v2/search_notes'
const NOTE_DETAIL_PATH = '/api/v1/xiaohongshu/app_v2/get_image_note_detail'
const NOTE_URL_PREFIX = 'https://www.xiaohongshu.com/explore/'
const SEARCH_URL_PREFIX = 'https://www.xiaohongshu.com/search_result?keyword='

// 以下三项均为 app_v2/search_notes 的原生查询参数（已核对官方 OpenAPI，端点原生支持筛选）。
type XhsSortType =
  | 'general'
  | 'time_descending'
  | 'popularity_descending'
  | 'comment_descending'
  | 'collect_descending'
type XhsNoteType = 'all' | 'image' | 'video'
type XhsPublishTime = 'all' | 'day' | 'week' | 'halfyear'

export interface XhsAdapterOptions {
  keywords?: string[] // 填了则用搜索入口替代热榜
  sortType?: XhsSortType // 默认 popularity_descending（最热）
  noteType?: XhsNoteType // 默认 all（不限）
  publishTime?: XhsPublishTime // 默认 all（不限）
}

// note_type → 端点 note_type 参数值（all=不限，发送 undefined → client 略过 → 端点取默认「不限」）。
const NOTE_TYPE_PARAM: Record<XhsNoteType, string | undefined> = {
  all: undefined,
  image: '普通笔记',
  video: '视频笔记'
}
// publish_time → 端点 time_filter 参数值。
const TIME_FILTER_PARAM: Record<XhsPublishTime, string | undefined> = {
  all: undefined,
  day: '一天内',
  week: '一周内',
  halfyear: '半年内'
}

export class XiaohongshuTikHubAdapter implements PlatformAdapter {
  platform = 'xiaohongshu'
  source = 'tikhub' as const

  // client 由编排层在 key 缺失时返回 null 之前拦截；此处 client 必须非空。
  constructor(
    private readonly client: TikHubClient,
    private readonly opts: XhsAdapterOptions = {}
  ) {}

  async fetchHotlist(topN: number): Promise<HotItem[]> {
    const keywords = (this.opts.keywords ?? []).map((k) => k.trim()).filter(Boolean)
    if (keywords.length > 0) return this.searchByKeywords(keywords, topN)
    // 无关键词 → 回退热榜（付费端点）
    const data = await this.client.get(HOTLIST_PATH)
    return mapHotlist(data).slice(0, topN)
  }

  // 多关键词逐个搜索，按 noteId 去重，累计到 topN（不再每词硬切，单关键词也能取满）。
  // sort_type / note_type / time_filter 均为 app_v2 端点原生参数，由端点完成筛选（client 仅发送非空值）。
  private async searchByKeywords(keywords: string[], topN: number): Promise<HotItem[]> {
    const sortType = this.opts.sortType ?? 'popularity_descending'
    const noteType = NOTE_TYPE_PARAM[this.opts.noteType ?? 'all']
    const timeFilter = TIME_FILTER_PARAM[this.opts.publishTime ?? 'all']

    const seen = new Set<string>()
    const merged: HotItem[] = []
    for (const kw of keywords) {
      if (merged.length >= topN) break
      const data = await this.client.get(SEARCH_PATH, {
        keyword: kw,
        sort_type: sortType,
        note_type: noteType,
        time_filter: timeFilter
      })
      for (const item of mapSearchNotes(data, kw)) {
        const dedupKey = item.noteId || item.url
        if (seen.has(dedupKey)) continue
        seen.add(dedupKey)
        merged.push(item)
        if (merged.length >= topN) break
      }
    }
    return merged.slice(0, topN)
  }

  async fetchContent(item: HotItem): Promise<Post> {
    // 搜索只给 ~60 字摘要，要全文需调详情接口；详情失败/空则回退搜索摘要（prefetched），不丢数据。
    if (item.noteId) {
      try {
        const data = await this.client.get(NOTE_DETAIL_PATH, { note_id: item.noteId })
        const post = mapNoteDetail(item, data)
        if (post.content) return post
      } catch {
        // 落入下方兜底
      }
    }
    if (item.prefetched) return item.prefetched
    return partialFrom(item)
  }
}

// ====================== 字段映射隔离层（待真实样例校准） ======================

/* eslint-disable @typescript-eslint/no-explicit-any */

// 解析热榜（已按真实样例校准）。响应为嵌套信封：{ code, data: { items: [...] }, ... }。
// 注意：热榜条目是「热词」(id 形如 dora_xxx，非笔记 id)，不含 note_id，故只产出选题词，
// url 指向该词的小红书搜索页；正文需后续「按词搜笔记」补全（本入口产出 partial）。
export function mapHotlist(data: any): HotItem[] {
  const arr: any[] = data?.data?.items ?? data?.items ?? (Array.isArray(data) ? data : [])
  if (!Array.isArray(arr)) return []
  return arr
    .map((it, idx) => {
      const title = str(it?.title ?? it?.word ?? it?.name ?? it?.keyword ?? it?.desc)
      return {
        title,
        url: title ? SEARCH_URL_PREFIX + encodeURIComponent(title) : '',
        rank: idx + 1,
        topic: title
      } as HotItem
    })
    .filter((h) => h.title && h.url) // §8：title/url 必填
}

// 解析搜索结果（已按真实样例校准）。响应嵌套信封：{ code, data: { items: [ { note: {...} } ] } }。
// 每个 note 已自带完整正文 desc，故直接构造完整 Post 挂到 prefetched，无需再调详情接口。
// 注：note_type / time_filter 筛选由端点原生完成（见 searchByKeywords），此处不再本地过滤。
export function mapSearchNotes(data: any, keyword: string): HotItem[] {
  const arr: any[] = data?.data?.items ?? data?.items ?? (Array.isArray(data) ? data : [])
  if (!Array.isArray(arr)) return []
  return arr
    .map((raw, idx) => {
      const note = raw?.note ?? raw?.note_card ?? raw
      const noteId = str(note?.id ?? note?.note_id ?? note?.noteId)
      if (!noteId) return null
      const xsecToken = str(note?.xsec_token ?? note?.xsecToken) || undefined
      // 正文里内嵌的 #xxx[话题]# 话题，提取成标签并从正文剥离。
      const { content: desc, tags: inlineTags } = splitInlineTags(
        str(note?.desc ?? note?.content ?? note?.text)
      )
      // 部分图文笔记 title 为空，回退用正文首句兜底。
      const title = str(note?.title) || firstLine(desc) || `${keyword} 相关笔记`
      // url 同时是「按天去重主键」（UNIQUE platform,url,collected_date）：必须规范化、不带 xsec_token。
      // xsec_token 每次搜索都变，若拼进 url，同一 note 跨次采集会被判为不同链接而重复入库。
      const url = noteId ? `${NOTE_URL_PREFIX}${noteId}` : ''
      const publishedAt = toIso8601(note?.timestamp ?? note?.time ?? note?.last_update_time)
      const post: Post = {
        platform: 'xiaohongshu',
        account: str(note?.user?.nickname ?? note?.user?.name),
        title,
        content: desc,
        published_at: publishedAt,
        url,
        // 搜索关键词 + 正文内嵌话题，去重合并
        tags: mergeTags(keyword ? [keyword] : [], inlineTags),
        rank: idx + 1,
        content_status: desc ? 'full' : 'partial',
        source: 'tikhub',
        ...extractCounts(note)
      }
      return {
        title,
        url,
        rank: idx + 1,
        topic: keyword,
        noteId,
        xsecToken,
        prefetched: post
      } as HotItem
    })
    .filter((h): h is HotItem => h !== null && !!h.title && !!h.url)
}

function firstLine(s: string): string {
  const line = s.split('\n')[0].trim()
  return line.length > 30 ? line.slice(0, 30) : line
}

// 从详情响应取 note 主体（已按真实样例校准）。结构：{ data: [ { note_list: [ note ] } ] }。
function extractDetailNote(data: any): any {
  const arr = data?.data
  if (Array.isArray(arr) && arr[0]?.note_list?.[0]) return arr[0].note_list[0]
  return data?.data?.note ?? data?.note ?? (Array.isArray(arr) ? arr[0] : data?.data) ?? data ?? {}
}

// 从笔记详情解析正文，补全 Post（详情 desc 为完整正文，区别于搜索的 ~60 字摘要）。
export function mapNoteDetail(item: HotItem, data: any): Post {
  const d = extractDetailNote(data)
  // 正文里内嵌的 #xxx[话题]# 话题，提取成标签并从正文剥离。
  const { content, tags: inlineTags } = splitInlineTags(
    str(d?.desc ?? d?.content ?? d?.text ?? d?.body ?? d?.note_text)
  )
  const account = str(d?.user?.nickname ?? d?.user?.name ?? d?.author?.name ?? d?.nickname)
  const publishedAt = toIso8601(
    d?.time ?? d?.timestamp ?? d?.last_update_time ?? d?.publish_time ?? d?.published_at ?? d?.create_time
  )
  // 结构化话题字段 + 正文内嵌话题 + 搜索阶段已挂的标签，去重合并
  const structTags = extractTags(d?.topics ?? d?.tag_list ?? d?.tags ?? d?.hash_tag)
  const tags = mergeTags(structTags, inlineTags, item.prefetched?.tags ?? [])
  // 互动数：优先用详情里的；详情没给则回退搜索阶段（prefetched）已拿到的值
  const c = extractCounts(d)
  const pf = item.prefetched
  return {
    platform: 'xiaohongshu',
    account: account || item.prefetched?.account || '',
    title: item.title || str(d?.title),
    content,
    published_at: publishedAt ?? item.prefetched?.published_at ?? null,
    url: item.url,
    tags,
    rank: item.rank,
    content_status: content ? 'full' : 'partial', // 最终长度判定在 normalize 里
    source: 'tikhub',
    liked_count: c.liked_count ?? pf?.liked_count ?? null,
    comment_count: c.comment_count ?? pf?.comment_count ?? null,
    collected_count: c.collected_count ?? pf?.collected_count ?? null
  }
}

function extractTags(raw: any): string[] {
  if (!Array.isArray(raw)) return []
  return raw.map((t) => str(typeof t === 'string' ? t : t?.name ?? t?.tag ?? t?.title)).filter(Boolean)
}

// 小红书正文内嵌话题标签的格式：#话题名[话题]#（话题名不含 # [ ]）。
// 从正文提取这些话题，返回去重后的标签名（不含 # 和 [话题]）。
const INLINE_TAG_RE = /#([^#[\]]+?)\[话题\]#/g
function extractInlineTags(text: string): string[] {
  if (!text) return []
  const out: string[] = []
  for (const m of text.matchAll(INLINE_TAG_RE)) {
    const t = m[1].trim()
    if (t && !out.includes(t)) out.push(t)
  }
  return out
}

// 从正文提取话题标签并把这些 #xxx[话题]# 片段从正文删除，返回「干净正文 + 标签」。
// 标签通常堆在正文末尾，移除后正文更干净，利于 LLM 仿写。
function splitInlineTags(text: string): { content: string; tags: string[] } {
  const tags = extractInlineTags(text)
  const content = text
    .replace(INLINE_TAG_RE, '')
    .replace(/[ \t]+\n/g, '\n') // 清掉行尾残留空格
    .replace(/\n{3,}/g, '\n\n') // 合并因删标签产生的多空行
    .trim()
  return { content, tags }
}

// 合并多组标签来源，去重、去空、保序。
function mergeTags(...groups: string[][]): string[] {
  const out: string[] = []
  for (const g of groups) {
    for (const t of g) {
      const s = str(t)
      if (s && !out.includes(s)) out.push(s)
    }
  }
  return out
}

function str(v: unknown): string {
  return v == null ? '' : String(v).trim()
}

// 解析互动数：兼容纯数字 / 数字串 / 带「万 w k」后缀（如 "1.2万"→12000）。无法解析返回 null。
// 小红书搜索响应实测为扁平纯数字（liked_count/comments_count/collected_count），详情接口可能带单位串。
function parseCount(v: unknown): number | null {
  if (v == null || v === '') return null
  if (typeof v === 'number') return Number.isFinite(v) ? Math.round(v) : null
  const s = String(v).trim().replace(/,/g, '')
  const m = s.match(/^([\d.]+)\s*([万wWkK]?)$/)
  if (!m) {
    const n = Number(s)
    return Number.isFinite(n) ? Math.round(n) : null
  }
  const base = parseFloat(m[1])
  if (!Number.isFinite(base)) return null
  const unit = m[2].toLowerCase()
  const mult = unit === '万' ? 10000 : unit === 'w' ? 10000 : unit === 'k' ? 1000 : 1
  return Math.round(base * mult)
}

// 从小红书 note / 详情对象提取互动数（字段名已按真实样本校准：扁平 liked_count 等）。
function extractCounts(o: any): {
  liked_count: number | null
  comment_count: number | null
  collected_count: number | null
} {
  const ia = o?.interact_info // 部分端点可能嵌套，兜底兼容
  return {
    liked_count: parseCount(o?.liked_count ?? ia?.liked_count ?? o?.like_count),
    comment_count: parseCount(o?.comments_count ?? o?.comment_count ?? ia?.comment_count),
    collected_count: parseCount(o?.collected_count ?? ia?.collected_count ?? o?.collect_count)
  }
}

function num(v: unknown): number | null {
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

// 把秒/毫秒时间戳或日期串统一成 ISO8601 +08:00；无法解析返回 null。
function toIso8601(v: unknown): string | null {
  if (v == null || v === '') return null
  let ms: number | null = null
  if (typeof v === 'number') ms = v < 1e12 ? v * 1000 : v // 10 位秒 → 毫秒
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

// 热榜有条目但取不到正文时的兜底（保留标题+链接，标 partial）。
function partialFrom(item: HotItem): Post {
  return {
    platform: 'xiaohongshu',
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
