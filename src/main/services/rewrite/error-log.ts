import { getDb } from '../db'

// AI 改写模块的错误日志查询：复用现有的 error_logs 表，
// 按 module LIKE 'rewrite:%' 过滤（generate 写入时 module 统一用 'rewrite:xxx' 前缀）。
// 落库统一在 rewrite/index.ts 里的 logError()，这里只读 + 清。

export interface RewriteErrorRow {
  id: number
  module: string
  level: string
  message: string
  stack: string
  context: string // JSON 字符串
  app_version: string
  device_id: string
  created_at: string
}

export function listRewriteErrors(limit = 100): RewriteErrorRow[] {
  return getDb()
    .prepare(
      `SELECT * FROM error_logs
       WHERE module LIKE 'rewrite:%'
       ORDER BY id DESC
       LIMIT ?`
    )
    .all(limit) as RewriteErrorRow[]
}

export function clearRewriteErrors(): number {
  const info = getDb()
    .prepare(`DELETE FROM error_logs WHERE module LIKE 'rewrite:%'`)
    .run()
  return Number(info.changes)
}

// 把错误行格式化成便于人读的多行文本（用于「复制日志」「导出文件」）
export function formatErrorForCopy(rows: RewriteErrorRow[]): string {
  return rows
    .map((r, i) => {
      const ctx = (() => {
        try {
          return r.context ? JSON.stringify(JSON.parse(r.context), null, 2) : ''
        } catch {
          return r.context
        }
      })()
      return [
        `── 错误 #${i + 1} ──`,
        `时间：${r.created_at}`,
        `模块：${r.module}`,
        `级别：${r.level}`,
        `信息：${r.message}`,
        ctx ? `上下文：\n${ctx}` : '',
        r.stack ? `堆栈：\n${r.stack}` : ''
      ]
        .filter(Boolean)
        .join('\n')
    })
    .join('\n\n')
}