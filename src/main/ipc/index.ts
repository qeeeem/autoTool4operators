import { ipcMain, app, dialog } from 'electron'
import { writeFileSync } from 'fs'
import * as XLSX from 'xlsx'
import { getDb } from '../services/db'
import { BRIDGE_PORT } from '../services/bridge'
import { logEvent } from '../services/errlog'
import type { AppPaths } from '../services/paths'
import {
  listJobs,
  updateJob,
  deleteJob,
  getPendingTodo,
  abandonPending,
  exportClassified,
  type JobFilter
} from '../services/jobs/repository'
import { importJobsFromFile, importContactsFromFile } from '../services/jobs'
import { getCollectConfig, setCollectConfig, type CollectConfig } from '../services/config'
import { runCollect, type ProgressEvent } from '../services/collect'
import { probeRaw } from '../services/collect/debug'
import {
  listPosts,
  countPosts,
  deletePostsByIds,
  listRuns,
  getRun,
  type PostFilter
} from '../services/collect/repository'
import {
  getRewriteConfig,
  setRewriteConfig,
  type RewriteConfig
} from '../services/rewrite/config'
import { generateRewrites, countRewrites, clearRewrites } from '../services/rewrite'
import {
  listRewrites,
  deleteRewrite,
  deleteRewritesByIds,
  type RewriteFilter,
  type RewriteClearFilter
} from '../services/rewrite/repository'
import {
  listRewriteErrors,
  clearRewriteErrors,
  formatErrorForCopy
} from '../services/rewrite/error-log'
import {
  getSensitiveConfig,
  setSensitiveConfig,
  detectSensitive,
  type SensitiveConfig
} from '../services/sensitive-word'

// 渲染层 ↔ 主进程的 IPC 接口。各模块在自己的里程碑里追加 handler。
export function registerIpc(paths: AppPaths): void {
  // ---------- 基础 ----------
  ipcMain.handle('app:info', () => ({
    version: app.getVersion(),
    bridgePort: BRIDGE_PORT,
    paths
  }))

  ipcMain.handle('db:stats', () => {
    const d = getDb()
    const count = (t: string): number =>
      (d.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n
    return {
      jobs: count('jobs'),
      groups: count('wecom_groups'),
      sendLogs: count('send_logs'),
      errors: count('error_logs')
    }
  })

  ipcMain.handle('usage:track', (_e, type: string, payload?: unknown) => {
    logEvent(type, payload)
    return { ok: true }
  })

  // ---------- 模块① 岗位 ----------
  ipcMain.handle('jobs:list', (_e, filter: JobFilter = {}) => listJobs(filter))

  ipcMain.handle('jobs:update', (_e, id: number, patch: Record<string, string>) => {
    updateJob(id, patch)
    return { ok: true }
  })

  ipcMain.handle('jobs:delete', (_e, id: number) => {
    deleteJob(id)
    return { ok: true }
  })

  ipcMain.handle('jobs:abandonPending', () => {
    const n = abandonPending()
    return { ok: true, count: n }
  })

  // 手动导入岗位文件（兜底，可多选）
  ipcMain.handle('jobs:importFile', async () => {
    const r = await dialog.showOpenDialog({
      title: '选择岗位 JSON（油猴脚本导出的文件）',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'JSON', extensions: ['json'] }]
    })
    if (r.canceled) return { ok: false, canceled: true }
    let inserted = 0
    let skipped = 0
    for (const fp of r.filePaths) {
      const x = importJobsFromFile(fp)
      inserted += x.inserted
      skipped += x.skipped
    }
    logEvent('jobs:importFile', { files: r.filePaths.length, inserted, skipped })
    return { ok: true, inserted, skipped, files: r.filePaths.length }
  })

  // 导出分类 JSON（仅可发布岗位）
  ipcMain.handle('jobs:exportClassified', async () => {
    const data = exportClassified()
    const r = await dialog.showSaveDialog({
      title: '导出分类岗位 JSON',
      defaultPath: 'classified.json',
      filters: [{ name: 'JSON', extensions: ['json'] }]
    })
    if (r.canceled || !r.filePath) return { ok: false, canceled: true }
    writeFileSync(r.filePath, JSON.stringify(data, null, 2), 'utf-8')
    return { ok: true, path: r.filePath }
  })

  // ---------- 联系方式 ----------
  ipcMain.handle('contacts:todo', () => getPendingTodo())

  // 导出待补清单（喂给采集脚本）
  ipcMain.handle('contacts:todoExport', async () => {
    const todo = getPendingTodo()
    const r = await dialog.showSaveDialog({
      title: '导出待补联系方式清单',
      defaultPath: 'contacts-todo.json',
      filters: [{ name: 'JSON', extensions: ['json'] }]
    })
    if (r.canceled || !r.filePath) return { ok: false, canceled: true }
    writeFileSync(
      r.filePath,
      JSON.stringify({ generated_at: new Date().toISOString(), todo }, null, 2),
      'utf-8'
    )
    return { ok: true, count: todo.length, path: r.filePath }
  })

  // 手动导入联系方式结果文件
  ipcMain.handle('contacts:importResult', async () => {
    const r = await dialog.showOpenDialog({
      title: '选择联系方式结果 JSON（采集脚本导出）',
      properties: ['openFile'],
      filters: [{ name: 'JSON', extensions: ['json'] }]
    })
    if (r.canceled || r.filePaths.length === 0) return { ok: false, canceled: true }
    const x = importContactsFromFile(r.filePaths[0])
    logEvent('contacts:importFile', x)
    return { ok: true, ...x }
  })

  // ---------- 模块 热点采集 ----------
  ipcMain.handle('collect:get-config', () => getCollectConfig())

  ipcMain.handle('collect:set-config', (_e, patch: Partial<CollectConfig>) => {
    const next = setCollectConfig(patch)
    return { ok: true, config: next }
  })

  // 手动触发一次采集；进度经发起方 webContents 推回 collect:on-progress。
  ipcMain.handle('collect:run-now', async (e, platforms?: string[]) => {
    const onProgress = (ev: ProgressEvent): void => {
      if (!e.sender.isDestroyed()) e.sender.send('collect:on-progress', ev)
    }
    const r = await runCollect({ triggerType: 'manual', platforms, onProgress })
    return { ok: true, ...r }
  })

  ipcMain.handle('collect:list-posts', (_e, filter: PostFilter = {}) => ({
    rows: listPosts(filter),
    total: countPosts(filter)
  }))

  ipcMain.handle('collect:get-run-stats', (_e, runId?: number) =>
    runId ? getRun(runId) : listRuns()
  )

  // 删除选中素材（素材库「删除选中」）
  ipcMain.handle('collect:delete-posts', (_e, ids: number[]) => {
    const deleted = deletePostsByIds(Array.isArray(ids) ? ids : [ids as unknown as number])
    return { ok: true, deleted }
  })

  // 导出素材 Excel（.xlsx）：表头中文化，运营可直接打开核对/二次加工
  ipcMain.handle('collect:export-posts', async (_e, filter: PostFilter = {}) => {
    const rows = listPosts({ ...filter, limit: 100000, offset: 0 })
    const data = rows.map((r) => ({
      平台: POST_PLATFORM_LABEL[r.platform] ?? r.platform,
      采集日期: r.collected_date,
      账号: r.account,
      标题: r.title,
      正文: r.content,
      标签: safeParseArray(r.tags_json).join(' '),
      发布时间: r.published_at ?? '',
      正文状态: r.content_status === 'full' ? '完整正文' : '仅标题',
      排名: r.rank ?? '',
      点赞: r.liked_count ?? '',
      评论: r.comment_count ?? '',
      收藏: r.collected_count ?? '',
      链接: r.url
    }))
    const r = await dialog.showSaveDialog({
      title: '导出热点素材 Excel',
      defaultPath: `hot-posts-${new Date().toISOString().slice(0, 10)}.xlsx`,
      filters: [{ name: 'Excel', extensions: ['xlsx'] }]
    })
    if (r.canceled || !r.filePath) return { ok: false, canceled: true }
    const ws = XLSX.utils.json_to_sheet(data)
    // 列宽（按表头顺序）：标题/正文/链接给宽一点，阅读更友好
    ws['!cols'] = [
      { wch: 8 }, // 平台
      { wch: 12 }, // 采集日期
      { wch: 14 }, // 账号
      { wch: 40 }, // 标题
      { wch: 60 }, // 正文
      { wch: 24 }, // 标签
      { wch: 18 }, // 发布时间
      { wch: 10 }, // 正文状态
      { wch: 6 }, // 排名
      { wch: 8 }, // 点赞
      { wch: 8 }, // 评论
      { wch: 8 }, // 收藏
      { wch: 40 } // 链接
    ]
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, ws, '热点素材')
    XLSX.writeFile(wb, r.filePath)
    return { ok: true, count: data.length, path: r.filePath }
  })

  // 调试：导出某端点原始响应，用于校准字段映射 / 排查参数
  ipcMain.handle('collect:probe-raw', async (_e, target: string, keyword?: string) => {
    try {
      const data = await probeRaw(target, keyword)
      const r = await dialog.showSaveDialog({
        title: '导出原始响应（调试）',
        defaultPath: `raw-${target}.json`,
        filters: [{ name: 'JSON', extensions: ['json'] }]
      })
      if (r.canceled || !r.filePath) return { ok: false, canceled: true }
      writeFileSync(r.filePath, JSON.stringify(data, null, 2), 'utf-8')
      return { ok: true, path: r.filePath }
    } catch (e) {
      return { ok: false, error: (e as Error).message }
    }
  })

  // ---------- 模块 AI 改写 ----------
  ipcMain.handle('rewrite:get-config', () => getRewriteConfig())
  ipcMain.handle('rewrite:set-config', (_e, patch: Partial<RewriteConfig>) => ({
    ok: true,
    config: setRewriteConfig(patch)
  }))

  // 给前端看的「该平台当前可用素材数」+ 最近 N 条标题（便于按钮侧展示）
  ipcMain.handle('rewrite:list-source-posts', (_e, platform: string, limit = 5) => {
    const rows = listPosts({ platform, limit, offset: 0 })
    return {
      total: countPosts({ platform }),
      rows: rows.map((r) => ({
        id: r.id,
        title: r.title,
        url: r.url,
        collected_date: r.collected_date,
        content_status: r.content_status
      }))
    }
  })

  ipcMain.handle(
    'rewrite:generate',
    async (
      _e,
      platform: string,
      opts?: {
        mode?: 'job' | 'keyword'
        jobText?: string
        keywords?: string
        sourcePostIds?: number[]
        jdMode?: 'mix' | 'with' | 'without'
        wordMin?: number
        wordMax?: number
      }
    ) => {
    try {
      const r = await generateRewrites(platform, {
        mode: opts?.mode,
        jobText: opts?.jobText,
        keywords: opts?.keywords,
        sourcePostIds: opts?.sourcePostIds,
        jdMode: opts?.jdMode,
        wordMin: opts?.wordMin,
        wordMax: opts?.wordMax
      })
      // ok 只看是否生成了至少一条 item；warnings 是信息提示（敏感词替换 / 重试日志）
      // ，不算失败
      return { ...r, ok: r.ok && r.items.length > 0 }
    } catch (e) {
      return { ok: false, error: (e as Error).message }
    }
    }
  )

  ipcMain.handle('rewrite:list', (_e, filter: RewriteFilter = {}) => {
    const r = listRewrites(filter)
    return { rows: r.rows, total: r.total }
  })

  ipcMain.handle('rewrite:delete', (_e, ids: number[]) => {
    const n = deleteRewritesByIds(Array.isArray(ids) ? ids : [ids as unknown as number])
    return { ok: true, deleted: n }
  })

  // 批量清除：先 count 预览，再按条件删；opts.all=true 时清空全表（顶层 UI 二次确认）
  ipcMain.handle('rewrite:count', (_e, opts: RewriteClearFilter = {}) => ({
    ok: true,
    count: countRewrites(opts)
  }))
  ipcMain.handle('rewrite:clear', (_e, opts: RewriteClearFilter = {}) => {
    const deleted = clearRewrites(opts)
    return { ok: true, deleted }
  })

  // 错误日志（AI 改写模块）：查询 / 清空 / 导出文本
  ipcMain.handle('rewrite:list-errors', (_e, limit?: number) => listRewriteErrors(limit))
  ipcMain.handle('rewrite:clear-errors', () => ({
    ok: true,
    deleted: clearRewriteErrors()
  }))
  ipcMain.handle('rewrite:export-errors', async (_e, limit?: number) => {
    const rows = listRewriteErrors(limit)
    const text = formatErrorForCopy(rows)
    const r = await dialog.showSaveDialog({
      title: '导出错误日志',
      defaultPath: `ai-rewrite-errors-${new Date().toISOString().slice(0, 10)}.log`,
      filters: [{ name: '日志文件', extensions: ['log', 'txt'] }]
    })
    if (r.canceled || !r.filePath) return { ok: false, canceled: true }
    writeFileSync(r.filePath, text, 'utf-8')
    return { ok: true, count: rows.length, path: r.filePath }
  })

  // ---------- 模块 敏感词检测（句无忧 check51） ----------
  ipcMain.handle('sensitive:get-config', () => getSensitiveConfig())
  ipcMain.handle('sensitive:set-config', (_e, patch: Partial<SensitiveConfig>) => ({
    ok: true,
    config: setSensitiveConfig(patch)
  }))
  ipcMain.handle('sensitive:probe', async (_e, text: string) => {
    const r = await detectSensitive(text)
    return r
  })
}

// 素材导出表头用的平台中文名（与采集页一致）
const POST_PLATFORM_LABEL: Record<string, string> = {
  xiaohongshu: '小红书',
  zhihu: '知乎',
  weibo: '微博',
  toutiao: '头条',
  cnblogs: '博客园',
  sohu: '搜狐'
}

function safeParseArray(s: string): string[] {
  try {
    const v = JSON.parse(s)
    return Array.isArray(v) ? v : []
  } catch {
    return []
  }
}
