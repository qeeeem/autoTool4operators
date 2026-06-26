import type { CollectSource } from '../config'

// 采集模块统一类型（技术方案 §5.1 / §8）。
// 榜单层(HotItem)与正文层(Post)解耦：fetchHotlist 产出候选，fetchContent 补全正文。

// 榜单条目：取榜单(list)阶段产出，仅含定位正文所需的最小信息。
export interface HotItem {
  title: string
  url: string
  rank: number | null
  topic?: string // 话题/关键词，部分平台热榜只给关键词
  // 小红书定位正文所需（不同详情接口取其一）：
  noteId?: string
  xsecToken?: string
  // 微博定位博文所需：
  statusId?: string
  // 知乎定位问答详情所需（热榜条目即问题，用 questionId 调详情取问题描述 + Top 回答）：
  questionId?: string
  // 列表阶段已拿到完整正文时直接挂在这里，fetchContent 命中则跳过详情调用（如小红书搜索已含 desc）。
  prefetched?: Post
}

// 入库素材：取正文(content)阶段补全，结构与 hot_post 表 / §8 数据契约一一对应。
export interface Post {
  platform: string // xiaohongshu|zhihu|weibo|toutiao|cnblogs|sohu
  account: string // 无则空字符串
  title: string
  content: string // 正文全文（已清洗）
  published_at: string | null // ISO8601 +08:00；缺失 null
  url: string // 原文链接 / 去重主键
  tags: string[] // 无则空数组
  rank: number | null // 热榜排名；无则 null
  content_status: 'full' | 'partial' // content 为空/过短时 partial，仍保留供选题
  source: CollectSource // tikhub | mediacrawler | rss
  // 互动数（目前仅小红书采集填充，其余平台 null）：供素材区按热度排序
  liked_count?: number | null
  comment_count?: number | null
  collected_count?: number | null
}

// 平台适配器抽象：每平台一个 adapter，取榜/取正文可独立调用、独立重试（§3 开闭/单一职责）。
export interface PlatformAdapter {
  platform: string
  source: CollectSource
  fetchHotlist(topN: number): Promise<HotItem[]>
  fetchContent(item: HotItem): Promise<Post>
}
