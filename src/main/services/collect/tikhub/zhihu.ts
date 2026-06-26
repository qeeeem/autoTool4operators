import type { HotItem, Post, PlatformAdapter } from '../types'
import { TikHubClient } from './client'

// 知乎 TikHub 适配器（技术方案 §4：知乎默认 TikHub「热榜 + 问答详情」直出正文）。
//   取榜单： GET {HOTLIST_PATH}                （无参数；返回热榜「问题」列表）
//   取正文： GET {ANSWERS_PATH}?question_id=…  （问题描述 + Top 回答，拼成正文直出）
//
// 端点路径取自 docs.tikhub.io；文档 response 示例只展示统一信封 {code,message_zh,data,...}
// （与 TikHubClient 解包一致），data 为 null 占位，未展开内部结构。
// 故 data 字段结构与 ANSWERS_PATH 的请求参数名仍「待真实样本校准」：拿到一次带 data 的真实
// 计费响应后仅校准下方 map*（字段映射隔离层），其余链路（编排/规整/写库）不动（§3 开闭）。
//   - question_id 参数名：按 TikHub 知乎接口惯例占位，待真实请求回显（response.params）确认。
//
// 知乎热榜每条即一个「问题」，自带问题页 url，故无需「按词搜问题」中间层（区别于微博/小红书热搜）。
// 正文 = 问题描述 + 若干高赞回答拼接；取不到（详情失败/无回答）→ 留标题+链接标 partial，不丢选题。

const HOTLIST_PATH = '/api/v1/zhihu/web/fetch_hot_list'
const ANSWERS_PATH = '/api/v1/zhihu/web/fetch_question_answers'
const QUESTION_URL_PREFIX = 'https://www.zhihu.com/question/'

// 拼接进正文的高赞回答条数上限：直出正文供下游改写，过多反而稀释；取头部代表性回答即可（KISS）。
const MAX_ANSWERS = 3

export class ZhihuTikHubAdapter implements PlatformAdapter {
  platform = 'zhihu'
  source = 'tikhub' as const

  // client 由编排层在 key 缺失时拦截；此处 client 必须非空。
  constructor(private readonly client: TikHubClient) {}

  async fetchHotlist(topN: number): Promise<HotItem[]> {
    const data = await this.client.get(HOTLIST_PATH)
    return mapHotList(data).slice(0, topN)
  }

  async fetchContent(item: HotItem): Promise<Post> {
    // 无 questionId 无法定位问答详情 → 留标题+链接标 partial。
    if (!item.questionId) return partialFrom(item)
    try {
      const data = await this.client.get(ANSWERS_PATH, { question_id: item.questionId })
      const post = mapAnswerDetail(item, data)
      if (post.content) return post
    } catch {
      // 落入下方兜底
    }
    return partialFrom(item)
  }
}

// ====================== 字段映射隔离层（待真实样例校准） ======================

/* eslint-disable @typescript-eslint/no-explicit-any */

// 解析知乎热榜。响应结构未核对，宽容回退：信封可能是 { data: { items|list } } 或 { data: [...] }，
// 条目可能扁平 {title,url,...} 或知乎官方嵌套 { target: { title_area, link, ... } }。
export function mapHotList(data: any): HotItem[] {
  const arr: any[] = data?.data?.items ?? data?.data?.list ?? data?.items ?? (Array.isArray(data) ? data : data?.data) ?? []
  if (!Array.isArray(arr)) return []
  return arr
    .map((raw, idx) => {
      const it = raw?.target ?? raw // 知乎官方热榜把问题放在 target 下
      const title = str(
        it?.title ?? it?.title_area?.text ?? it?.question?.title ?? it?.name ?? it?.word
      )
      const apiUrl = str(it?.url ?? it?.link?.url ?? it?.mobileUrl ?? it?.question?.url)
      const questionId = extractQuestionId(raw, it, apiUrl)
      // 用 questionId 构造规范 web 问题页（apiUrl 是 api.zhihu.com 域名，非给人看的页面）。
      const url = questionId ? QUESTION_URL_PREFIX + questionId : apiUrl
      return {
        title,
        url,
        rank: idx + 1,
        topic: title,
        questionId: questionId || undefined
      } as HotItem
    })
    .filter((h) => h.title && h.url) // §8：title/url 必填
}

// 提取问题 id。⚠ 知乎 question_id 是 19 位大整数，超过 JS Number.MAX_SAFE_INTEGER(2^53≈16位)：
// JSON.parse 后 target.id 会丢精度（…388110 变 …388200）导致问答接口 400。必须从「字符串源」取：
// card_id（形如 "Q_2052…110"）或 url（…/questions/2052…110），绝不用 number 字段。
function extractQuestionId(raw: any, it: any, url: string): string {
  const cardId = str(raw?.card_id) // "Q_<完整数字id>"
  const fromCard = /(\d{8,})/.exec(cardId)
  if (fromCard) return fromCard[1]
  const m = /\/questions?\/(\d+)/.exec(url) // 兼容 /question/ 与 api 的 /questions/
  if (m) return m[1]
  // 仅当字段本身是字符串才信（数字字段有精度风险，宁可不取）。
  const q = raw?.question_id ?? it?.question_id ?? it?.questionId
  return typeof q === 'string' && /^\d+$/.test(q) ? q : ''
}

// 解析问答详情，拼出正文（已按真实样例校准）。响应：client.get 返回 { data: [ { target: {...} } ] }，
// 每条回答包一层 target，正文在 target.content（HTML 全文，交 normalize 清洗）。
// 正文 = Top MAX_ANSWERS 条高赞回答（接口默认按热度排序）正文拼接；账号/时间取首条回答。
export function mapAnswerDetail(item: HotItem, data: any): Post {
  const answers: any[] = pickAnswers(data)
    .map((a) => a?.target ?? a)
    .filter(Boolean)

  const blocks: string[] = []
  for (const t of answers.slice(0, MAX_ANSWERS)) {
    const body = str(t?.content ?? t?.excerpt ?? t?.text ?? t?.body)
    if (body) blocks.push(body)
  }
  const content = blocks.join('\n\n')

  const first = answers[0] ?? {}
  const account = str(first?.author?.name ?? first?.author?.nickname ?? first?.author?.fullname)
  const publishedAt = toIso8601(first?.created_time ?? first?.updated_time ?? first?.created)

  return {
    platform: 'zhihu',
    account,
    title: item.title || str(first?.question?.title),
    content,
    published_at: publishedAt,
    url: item.url,
    tags: item.topic ? [item.topic] : [],
    rank: item.rank,
    content_status: content ? 'full' : 'partial', // 最终长度判定在 normalize
    source: 'tikhub'
  }
}

function pickAnswers(data: any): any[] {
  const cand = data?.data ?? data?.answers ?? data?.items
  return Array.isArray(cand) ? cand : []
}

function str(v: unknown): string {
  return v == null ? '' : String(v).trim()
}

// 把秒/毫秒时间戳或日期串统一成 ISO8601；无法解析返回 null。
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

// 取不到正文时的兜底（保留标题+链接，标 partial）。
function partialFrom(item: HotItem): Post {
  return {
    platform: 'zhihu',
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
