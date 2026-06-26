import { getDb } from '../db'
import type { Post } from './types'

// 热点数据仓库：对 hot_collect_run / hot_post 的读写集中在此（单一职责，供 IPC 与下游改写复用）。

export interface RunRow {
  id: number
  collected_date: string
  started_at: string
  finished_at: string | null
  trigger_type: string
  status: string
  stats_json: string | null
}

export interface PostRow {
  id: number
  run_id: number
  collected_date: string
  platform: string
  account: string
  title: string
  content: string
  published_at: string | null
  url: string
  tags_json: string
  rank: number | null
  content_status: string
  source: string
  liked_count: number | null
  comment_count: number | null
  collected_count: number | null
  created_at: string
}

// 素材排序维度：default=原行为（采集日+rank）；其余按互动数降序（仅小红书有数据）
export type PostSortBy = 'default' | 'liked' | 'comment' | 'collect'

export interface PostFilter {
  collected_date?: string
  platform?: string
  content_status?: string
  keyword?: string
  sortBy?: PostSortBy
  limit?: number
  offset?: number
}

// 本地日期 'YYYY-MM-DD'（东八区运营机器，用本地日期即可）
export function todayStr(): string {
  const d = new Date()
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

// 创建采集批次，返回 run_id
export function createRun(triggerType: 'auto' | 'manual'): number {
  const now = new Date().toISOString()
  const info = getDb()
    .prepare(
      `INSERT INTO hot_collect_run (collected_date, started_at, trigger_type, status)
       VALUES (?, ?, ?, 'running')`
    )
    .run(todayStr(), now, triggerType)
  return Number(info.lastInsertRowid)
}

// 收尾批次：写入最终状态与各平台统计
export function finishRun(
  runId: number,
  status: 'success' | 'partial' | 'failed',
  stats: unknown
): void {
  getDb()
    .prepare(`UPDATE hot_collect_run SET finished_at = ?, status = ?, stats_json = ? WHERE id = ?`)
    .run(new Date().toISOString(), status, JSON.stringify(stats), runId)
}

// 批量入库（按天去重）：UNIQUE(platform,url,collected_date) + INSERT OR IGNORE，
// 同一天同平台同链接只留一条，重复采集自动跳过并计数（§5.2 / §5.3）。
export function upsertPosts(
  runId: number,
  posts: Post[]
): { inserted: number; skipped: number } {
  const db = getDb()
  const date = todayStr()
  const now = new Date().toISOString()
  const insert = db.prepare(`
    INSERT OR IGNORE INTO hot_post
      (run_id, collected_date, platform, account, title, content, published_at, url,
       tags_json, rank, content_status, source, liked_count, comment_count, collected_count, created_at)
    VALUES
      (@run_id, @collected_date, @platform, @account, @title, @content, @published_at, @url,
       @tags_json, @rank, @content_status, @source, @liked_count, @comment_count, @collected_count, @created_at)
  `)
  let inserted = 0
  let skipped = 0
  const tx = db.transaction((rows: Post[]) => {
    for (const p of rows) {
      const info = insert.run({
        run_id: runId,
        collected_date: date,
        platform: p.platform,
        account: p.account,
        title: p.title,
        content: p.content,
        published_at: p.published_at,
        url: p.url,
        tags_json: JSON.stringify(p.tags ?? []),
        rank: p.rank,
        content_status: p.content_status,
        source: p.source,
        liked_count: p.liked_count ?? null,
        comment_count: p.comment_count ?? null,
        collected_count: p.collected_count ?? null,
        created_at: now
      })
      if (Number(info.changes) > 0) inserted++
      else skipped++
    }
  })
  tx(posts)
  return { inserted, skipped }
}

// 今日是否已采过该链接（platform+url+当天）。用于「调详情接口之前」先去重，避免为已采条目重复付费。
export function postExists(platform: string, url: string, date?: string): boolean {
  if (!url) return false
  const d = date ?? todayStr()
  const row = getDb()
    .prepare('SELECT 1 FROM hot_post WHERE platform = ? AND url = ? AND collected_date = ? LIMIT 1')
    .get(platform, url, d)
  return !!row
}

export function listPosts(f: PostFilter = {}): PostRow[] {
  const db = getDb()
  const where: string[] = []
  const params: Record<string, string | number> = {}
  if (f.collected_date) {
    where.push('collected_date = @collected_date')
    params.collected_date = f.collected_date
  }
  if (f.platform) {
    where.push('platform = @platform')
    params.platform = f.platform
  }
  if (f.content_status) {
    where.push('content_status = @content_status')
    params.content_status = f.content_status
  }
  if (f.keyword) {
    where.push('(title LIKE @kw OR content LIKE @kw)')
    params.kw = `%${f.keyword}%`
  }
  const limit = f.limit ?? 50
  const offset = f.offset ?? 0
  params.limit = limit
  params.offset = offset
  // 排序：互动数维度按对应列降序（NULL 垫底），其余沿用「采集日 + rank」。
  const METRIC_COL: Record<string, string> = {
    liked: 'liked_count',
    comment: 'comment_count',
    collect: 'collected_count'
  }
  const col = METRIC_COL[f.sortBy ?? 'default']
  const orderBy = col
    ? `${col} IS NULL, ${col} DESC, collected_date DESC, id DESC`
    : `collected_date DESC, rank IS NULL, rank ASC, id DESC`
  const sql = `SELECT * FROM hot_post ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY ${orderBy}
    LIMIT @limit OFFSET @offset`
  return db.prepare(sql).all(params) as PostRow[]
}

// 按 id 批量取素材（AI 改写「勾选指定素材生成」用）。
// - SQLite IN(?) 占位防注入；缺失 id 自动跳过
// - 结果按传入 ids 顺序返回（DB 的 IN 不保证顺序，而下游关心第一条作落库归属）
export function listPostsByIds(ids: number[]): PostRow[] {
  if (ids.length === 0) return []
  const db = getDb()
  const placeholders = ids.map(() => '?').join(',')
  const rows = db
    .prepare(`SELECT * FROM hot_post WHERE id IN (${placeholders})`)
    .all(...ids) as PostRow[]
  const byId = new Map(rows.map((r) => [r.id, r]))
  return ids.map((id) => byId.get(id)).filter((r): r is PostRow => r != null)
}

// 按 id 批量删除素材（素材库「删除选中」用）。返回实际删除行数。
// ai_rewrite.source_post_id 外键引用 hot_post(id)：先把引用置空（保留已生成文案，
// 文案自带 source_url/source_title 快照），再删素材，避免 FOREIGN KEY 约束失败。
export function deletePostsByIds(ids: number[]): number {
  const valid = ids.filter((n) => Number.isInteger(n) && n > 0)
  if (valid.length === 0) return 0
  const db = getDb()
  const placeholders = valid.map(() => '?').join(',')
  const tx = db.transaction((arr: number[]): number => {
    db.prepare(
      `UPDATE ai_rewrite SET source_post_id = NULL WHERE source_post_id IN (${placeholders})`
    ).run(...arr)
    const info = db.prepare(`DELETE FROM hot_post WHERE id IN (${placeholders})`).run(...arr)
    return Number(info.changes)
  })
  return tx(valid) as number
}

export function countPosts(f: PostFilter = {}): number {
  const db = getDb()
  const where: string[] = []
  const params: Record<string, string> = {}
  if (f.collected_date) {
    where.push('collected_date = @collected_date')
    params.collected_date = f.collected_date
  }
  if (f.platform) {
    where.push('platform = @platform')
    params.platform = f.platform
  }
  if (f.content_status) {
    where.push('content_status = @content_status')
    params.content_status = f.content_status
  }
  if (f.keyword) {
    where.push('(title LIKE @kw OR content LIKE @kw)')
    params.kw = `%${f.keyword}%`
  }
  const sql = `SELECT COUNT(*) AS n FROM hot_post ${where.length ? 'WHERE ' + where.join(' AND ') : ''}`
  return (db.prepare(sql).get(params) as { n: number }).n
}

export function getRun(runId: number): RunRow | undefined {
  return getDb().prepare('SELECT * FROM hot_collect_run WHERE id = ?').get(runId) as
    | RunRow
    | undefined
}

export function listRuns(limit = 30): RunRow[] {
  return getDb()
    .prepare('SELECT * FROM hot_collect_run ORDER BY id DESC LIMIT ?')
    .all(limit) as RunRow[]
}
