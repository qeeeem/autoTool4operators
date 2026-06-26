import { getDb } from '../db'

// 通用 key-value 配置（落 app_config 表）。采集模块的 API Key、平台开关等统一从这里读写，
// 禁止硬编码（技术方案 §10.2）。值统一以 JSON 字符串存储，读出时反序列化。

export function getConfig<T>(key: string, fallback: T): T {
  const row = getDb().prepare('SELECT value FROM app_config WHERE key = ?').get(key) as
    | { value: string }
    | undefined
  if (!row || row.value == null) return fallback
  try {
    return JSON.parse(row.value) as T
  } catch {
    return fallback
  }
}

export function setConfig(key: string, value: unknown): void {
  getDb()
    .prepare(
      `INSERT INTO app_config (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
    )
    .run(key, JSON.stringify(value), new Date().toISOString())
}

// ---------- 采集模块强类型配置 ----------

export type CollectSource = 'tikhub' | 'mediacrawler' | 'rss' | 'dailyhot'

// 小红书搜索排序：对应 app_v2/search_notes 的 sort_type（已核对官方文档）。
// 端点另有 english_preferred（英文优先），与中文招聘场景无关，故未开放。
export type XhsSortType =
  | 'general'
  | 'time_descending'
  | 'popularity_descending'
  | 'comment_descending'
  | 'collect_descending'
// 小红书笔记类型筛选：all=不限 / image=图文 / video=视频。
export type XhsNoteType = 'all' | 'image' | 'video'
// 小红书发布时间筛选：all=不限 / day=一天内 / week=一周内 / halfyear=半年内。
export type XhsPublishTime = 'all' | 'day' | 'week' | 'halfyear'

export interface PlatformConfig {
  enabled: boolean
  source: CollectSource
  top_n: number
  // 小红书专用：填了关键词则用「搜索笔记」替代「热榜」入口（搜索/详情走 web_v3+app_v2，接受免费额度；
  // 热榜端点 web_v2 不接受免费额度且已弃用）。多个关键词逐个搜索后合并去重。
  keywords?: string[]
  // 小红书搜索筛选（仅搜索入口生效）：
  // - sort_type 走 app_v2 端点参数（已确认支持）。
  // - note_type / publish_time：端点支持未确认，采集层「best-effort 传参 + 本地兜底过滤」双保险。
  sort_type?: XhsSortType
  note_type?: XhsNoteType
  publish_time?: XhsPublishTime
}

export interface CollectConfig {
  tikhub_api_key: string
  schedule: string[] // ["08:00","20:00"]，第一批仅手动触发，预留字段
  content_min_length: number
  // 发布时间新鲜度（天）：published_at 早于 now-freshness_days 的条目视为过期、不入库（热点时效性）。
  // 0 或负数 = 不过滤；published_at 缺失的条目无法判定，一律保留。
  freshness_days: number
  // 意识形态/宣传内容过滤的「追加」关键词；与 filter.ts 内置黑名单合并，命中即屏蔽不入库。
  blocked_keywords: string[]
  platforms: Record<string, PlatformConfig>
}

const COLLECT_KEY = 'collect'

// 默认配置：对应技术方案 §10.2。第一批先打通小红书，其余平台占位（enabled 视需要）。
export const DEFAULT_COLLECT_CONFIG: CollectConfig = {
  tikhub_api_key: '',
  schedule: ['08:00', '20:00'],
  content_min_length: 200,
  freshness_days: 14, // 默认只留近 14 天热点；旧内容（如停更 RSS 的历史文）自动剔除
  blocked_keywords: [], // 内置黑名单见 filter.ts，此处仅放用户追加词
  platforms: {
    xiaohongshu: {
      enabled: true,
      source: 'tikhub',
      top_n: 30,
      keywords: [],
      sort_type: 'popularity_descending',
      note_type: 'image', // 仅图文：视频/直播笔记取不到全文，不采集
      publish_time: 'all'
    },
    zhihu: { enabled: true, source: 'tikhub', top_n: 30 },
    weibo: { enabled: true, source: 'tikhub', top_n: 30 },
    toutiao: { enabled: true, source: 'dailyhot', top_n: 20 },
    cnblogs: { enabled: true, source: 'rss', top_n: 20 },
    sohu: { enabled: true, source: 'rss', top_n: 20 }
  }
}

export function getCollectConfig(): CollectConfig {
  const saved = getConfig<Partial<CollectConfig>>(COLLECT_KEY, {})
  // 浅合并默认值，保证新增平台/字段时老配置不缺键
  return {
    ...DEFAULT_COLLECT_CONFIG,
    ...saved,
    platforms: { ...DEFAULT_COLLECT_CONFIG.platforms, ...(saved.platforms ?? {}) }
  }
}

export function setCollectConfig(patch: Partial<CollectConfig>): CollectConfig {
  const next = { ...getCollectConfig(), ...patch }
  if (patch.platforms) {
    next.platforms = { ...getCollectConfig().platforms, ...patch.platforms }
  }
  setConfig(COLLECT_KEY, next)
  return next
}
