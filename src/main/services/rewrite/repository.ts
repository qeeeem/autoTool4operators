import { getDb } from '../db'

// AI 改写结果仓库：每条改写一行，存标题/正文/标签/来源 post/批次号/模型。
// batch_id 用于把"一次文案生成"的多条改写打组（未来可整批重生成 / 删除）。

export interface AiRewriteRow {
  id: number
  source_post_id: number | null
  platform: string
  title: string
  content: string
  tags_json: string
  source_url: string
  source_title: string
  model: string
  batch_id: string
  mode: string // job | keyword
  created_at: string
}

export type AiRewriteInsert = Omit<AiRewriteRow, 'id' | 'created_at'>

export interface RewriteFilter {
  platform?: string
  mode?: string // job | keyword；按模式分栏展示
  limit?: number
  offset?: number
}

/**
 * 清除用的扩展筛选条件：
 * - platform: 平台（如 'xiaohongshu'）；空字符串=全部
 * - batchId:  按批次清；用于「重生成这次生成的所有条目」
 * - beforeIso: 删除 created_at < beforeIso 的；用于按时间批量清
 *              支持 'YYYY-MM-DD' 或完整 ISO datetime
 * - all:       true 时忽略其他条件、清空全表（双保险：仅在显式 opts.all=true 时生效）
 */
export interface RewriteClearFilter extends RewriteFilter {
  batchId?: string
  /** ISO 字符串（YYYY-MM-DD 或完整）；只删 created_at < 此时间的 */
  beforeIso?: string
  all?: boolean
}

export function insertRewrites(rows: AiRewriteInsert[]): number[] {
  if (rows.length === 0) return []
  const db = getDb()
  const now = new Date().toISOString()
  const ids: number[] = []
  const insert = db.prepare(`
    INSERT INTO ai_rewrite
      (source_post_id, platform, title, content, tags_json, source_url, source_title, model, batch_id, mode, created_at)
    VALUES
      (@source_post_id, @platform, @title, @content, @tags_json, @source_url, @source_title, @model, @batch_id, @mode, @created_at)
  `)
  const tx = db.transaction((rs: AiRewriteInsert[]) => {
    for (const r of rs) {
      const info = insert.run({ ...r, created_at: now })
      ids.push(Number(info.lastInsertRowid))
    }
  })
  tx(rows)
  return ids
}

export function listRewrites(f: RewriteFilter = {}): { rows: AiRewriteRow[]; total: number } {
  const db = getDb()
  const where: string[] = []
  const params: Record<string, string | number> = {}
  if (f.platform) {
    where.push('platform = @platform')
    params.platform = f.platform
  }
  if (f.mode) {
    where.push('mode = @mode')
    params.mode = f.mode
  }
  const limit = f.limit ?? 50
  const offset = f.offset ?? 0
  params.limit = limit
  params.offset = offset
  const whereSql = where.length ? 'WHERE ' + where.join(' AND ') : ''
  const rows = db
    .prepare(`SELECT * FROM ai_rewrite ${whereSql} ORDER BY id DESC LIMIT @limit OFFSET @offset`)
    .all(params) as AiRewriteRow[]
  const total = (db
    .prepare(`SELECT COUNT(*) AS n FROM ai_rewrite ${whereSql}`)
    .get(params) as { n: number }).n
  return { rows, total }
}

export function deleteRewrite(id: number): void {
  getDb().prepare('DELETE FROM ai_rewrite WHERE id = ?').run(id)
}

export function deleteRewritesByIds(ids: number[]): number {
  if (ids.length === 0) return 0
  const placeholders = ids.map(() => '?').join(',')
  const info = getDb().prepare(`DELETE FROM ai_rewrite WHERE id IN (${placeholders})`).run(...ids)
  return Number(info.changes)
}

/**
 * 按筛选条件构造 WHERE；纯函数，方便 count / delete 共用
 * 关键规则：opts.all=true 时强制忽略其他条件、清空全表（顶层 UI 也确认过）
 */
function buildClearWhere(opts: RewriteClearFilter): {
  whereSql: string
  params: Record<string, string | number>
} {
  const params: Record<string, string | number> = {}
  if (opts.all === true) return { whereSql: '', params }
  const where: string[] = []
  if (opts.platform && opts.platform.trim()) {
    where.push('platform = @platform')
    params.platform = opts.platform
  }
  if (opts.batchId && opts.batchId.trim()) {
    where.push('batch_id = @batch_id')
    params.batch_id = opts.batchId
  }
  if (opts.beforeIso && opts.beforeIso.trim()) {
    where.push('created_at < @beforeIso')
    params.beforeIso = opts.beforeIso
  }
  const whereSql = where.length ? 'WHERE ' + where.join(' AND ') : ''
  return { whereSql, params }
}

/** 按筛选条件计数（用于「删除前预览 X 条」） */
export function countRewritesByFilter(opts: RewriteClearFilter): number {
  const { whereSql, params } = buildClearWhere(opts)
  const row = getDb()
    .prepare(`SELECT COUNT(*) AS n FROM ai_rewrite ${whereSql}`)
    .get(params) as { n: number }
  return row.n
}

/** 按筛选条件批量删除；返回实际删除行数 */
export function deleteRewritesByFilter(opts: RewriteClearFilter): number {
  const { whereSql, params } = buildClearWhere(opts)
  const info = getDb().prepare(`DELETE FROM ai_rewrite ${whereSql}`).run(params)
  return Number(info.changes)
}
