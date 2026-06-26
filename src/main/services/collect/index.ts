import { logError, logEvent } from '../errlog'
import { getCollectConfig, type CollectConfig, type PlatformConfig } from '../config'
import { TikHubClient, TikHubError } from './tikhub/client'
import { XiaohongshuTikHubAdapter } from './tikhub/xiaohongshu'
import { WeiboTikHubAdapter } from './tikhub/weibo'
import { ZhihuTikHubAdapter } from './tikhub/zhihu'
import { RssAdapter, RSS_FEEDS } from './rss/adapter'
import { DailyHotClient } from './dailyhot/client'
import { ToutiaoDailyHotAdapter } from './dailyhot/toutiao'
import { ZhihuDailyHotAdapter } from './dailyhot/zhihu'
import { normalizePost } from './normalize'
import { isBlocked } from './filter'
import { createRun, finishRun, upsertPosts, postExists } from './repository'
import type { PlatformAdapter, Post } from './types'

// 采集编排（技术方案 §5.2）：读配置 → 实例化适配器 → 取榜 → 逐条取正文（失败 partial 不中断）
// → 规整 → 写库（按天去重） → 汇总统计 → 进度回调。第一批仅小红书 TikHub，其余平台后续横向复制。

export interface PlatformStat {
  platform: string
  inserted: number
  skipped: number // 今日已采集
  stale: number // 发布时间超出 freshness_days，过期剔除
  blocked: number // 命中意识形态/宣传关键词，屏蔽剔除
  failed: number
}

// 新鲜度判定：published_at 存在且早于 now-days 则过期。days<=0 或时间缺失/不可解析 → 不剔除（保留）。
function isStale(publishedAt: string | null, days: number): boolean {
  if (days <= 0 || !publishedAt) return false
  const t = Date.parse(publishedAt)
  if (!Number.isFinite(t)) return false
  return t < Date.now() - days * 86400_000
}

export interface ProgressEvent {
  phase: 'start' | 'platform' | 'done' | 'error'
  platform?: string
  message: string
  stats?: PlatformStat[]
}

export type ProgressFn = (e: ProgressEvent) => void

// 适配器工厂：按平台 + source 实例化。新增平台/采集源只在此登记（开闭）。
// 客户端依赖缺失（如 TikHub 未配 key）→ 返回 null，编排层给精确提示并跳过，不走 mock。
function buildAdapter(platform: string, cfg: PlatformConfig, all: CollectConfig): PlatformAdapter | null {
  // 头条只有 DailyHotApi 取榜链路（无 TikHub），无视 source 配置，避免旧配置 source=tikhub 时被跳过。
  if (platform === 'toutiao') return new ToutiaoDailyHotAdapter(new DailyHotClient())
  if (cfg.source === 'tikhub') {
    const key = all.tikhub_api_key.trim()
    if (!key) return null // 编排层负责提示「未配置 TikHub API Key」
    const client = new TikHubClient(key)
    if (platform === 'xiaohongshu') {
      // 配置了 keywords 则走搜索入口（可用免费额度），否则回退热榜。
      // 搜索筛选（sort_type 走端点、note_type/publish_time 本地兜底）从平台配置带入。
      return new XiaohongshuTikHubAdapter(client, {
        keywords: cfg.keywords,
        sortType: cfg.sort_type,
        noteType: cfg.note_type,
        publishTime: cfg.publish_time
      })
    }
    if (platform === 'weibo') return new WeiboTikHubAdapter(client)
    // 知乎默认 TikHub：热榜 + 问答详情直出正文（§4）；dailyhot 为降级路线，见下方分支。
    if (platform === 'zhihu') return new ZhihuTikHubAdapter(client)
    return null
  }
  // RSS 源（博客园/搜狐）：纯 HTTP、含正文、无需 key。
  if (cfg.source === 'rss') {
    const feeds = RSS_FEEDS[platform]
    if (feeds?.length) return new RssAdapter(platform, feeds)
    return null
  }
  // DailyHotApi 源（头条/知乎）：免费、无 key。
  if (cfg.source === 'dailyhot') {
    const client = new DailyHotClient()
    if (platform === 'toutiao') return new ToutiaoDailyHotAdapter(client)
    if (platform === 'zhihu') return new ZhihuDailyHotAdapter(client)
    return null
  }
  // 其余平台/源待后续实现。
  return null
}

interface RunOptions {
  triggerType?: 'auto' | 'manual'
  platforms?: string[] // 指定平台，缺省取配置中所有 enabled
  onProgress?: ProgressFn
}

export async function runCollect(opts: RunOptions = {}): Promise<{
  runId: number
  status: 'success' | 'partial' | 'failed'
  stats: PlatformStat[]
  quotaError: string | null // TikHub 余额/额度不足时的提示文案；正常为 null
}> {
  const cfg = getCollectConfig()
  const onProgress = opts.onProgress ?? ((): void => {})
  const triggerType = opts.triggerType ?? 'manual'

  const targets = (opts.platforms ?? Object.keys(cfg.platforms)).filter(
    (p) => cfg.platforms[p]?.enabled
  )

  const runId = createRun(triggerType)
  onProgress({ phase: 'start', message: `开始采集：${targets.join('、') || '（无启用平台）'}` })

  const stats: PlatformStat[] = []
  let anyFailed = false
  // 任一请求命中「余额/额度不足」就记下，最终回传给 UI 弹充值提示（避免用户对着 0 结果发懵）
  let quotaError: string | null = null
  const noteQuota = (e: unknown): void => {
    if (e instanceof TikHubError && e.insufficientBalance && !quotaError) {
      quotaError = 'TikHub 余额 / 免费额度不足，采集已中止。请前往 https://user.tikhub.io/users/add_credit 充值后重试。'
    }
  }

  for (const platform of targets) {
    const pcfg = cfg.platforms[platform]
    const stat: PlatformStat = { platform, inserted: 0, skipped: 0, stale: 0, blocked: 0, failed: 0 }
    try {
      const adapter = buildAdapter(platform, pcfg, cfg)
      if (!adapter) {
        // 区分原因，给运营更精确的提示
        const reason =
          pcfg.source === 'tikhub' && !cfg.tikhub_api_key.trim()
            ? '未配置 TikHub API Key'
            : '暂未实现该采集源'
        onProgress({ phase: 'platform', platform, message: `${platform}：${reason}，跳过` })
        stats.push(stat)
        continue
      }

      const hotlist = await adapter.fetchHotlist(pcfg.top_n)
      const posts: Post[] = []
      let preSkipped = 0 // 今日已采过、在「调详情接口」前就跳过的条数（省钱：详情接口按次计费）
      for (const item of hotlist) {
        try {
          // 关键省钱点：详情接口（get_image_note_detail 等）按次计费，必须在调用「之前」去重。
          // 今日已采过同链接则直接跳过，不再为重复条目付费（原去重在 upsert 阶段，已太晚）。
          if (postExists(platform, item.url)) {
            preSkipped++
            continue
          }
          const raw = await adapter.fetchContent(item)
          const norm = normalizePost(raw, cfg.content_min_length)
          if (!norm) {
            stat.failed++ // 契约校验不通过（缺 title/url 等）
          } else if (isStale(norm.published_at, cfg.freshness_days)) {
            stat.stale++ // 过期热点，剔除不入库（§13 时效性）
          } else if (isBlocked(norm.title, norm.content, cfg.blocked_keywords)) {
            stat.blocked++ // 意识形态/宣传内容，AI 仿写无用，屏蔽剔除
          } else {
            posts.push(norm)
          }
        } catch (e) {
          stat.failed++
          noteQuota(e)
          logError('collect:fetchContent', (e as Error).message, {
            context: { platform, url: item.url }
          })
        }
      }

      const { inserted, skipped } = upsertPosts(runId, posts)
      stat.inserted = inserted
      // 跳过 = 入库阶段去重 + 详情前预去重（两者都属「今日已采集」）
      stat.skipped = skipped + preSkipped
      onProgress({
        phase: 'platform',
        platform,
        message: `${platform} 新增 ${inserted}，跳过 ${skipped}（今日已采集）${
          stat.stale ? `，过期 ${stat.stale}` : ''
        }${stat.blocked ? `，屏蔽 ${stat.blocked}` : ''}${stat.failed ? `，失败 ${stat.failed}` : ''}`
      })
    } catch (e) {
      anyFailed = true
      stat.failed++
      noteQuota(e)
      logError('collect:platform', (e as Error).message, { context: { platform } })
      onProgress({ phase: 'error', platform, message: `${platform} 采集失败：${(e as Error).message}` })
    }
    stats.push(stat)
  }

  const totalInserted = stats.reduce((s, x) => s + x.inserted, 0)
  const status: 'success' | 'partial' | 'failed' =
    targets.length === 0 || (anyFailed && totalInserted === 0)
      ? 'failed'
      : anyFailed || stats.some((s) => s.failed > 0)
        ? 'partial'
        : 'success'

  finishRun(runId, status, stats)
  logEvent('collect:run', { runId, status, stats, quotaError: quotaError ?? undefined })
  if (quotaError) onProgress({ phase: 'error', message: quotaError })
  onProgress({ phase: 'done', message: '采集完成', stats })

  return { runId, status, stats, quotaError }
}
