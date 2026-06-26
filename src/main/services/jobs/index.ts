import { readFileSync } from 'fs'
import type { BridgeHandlers } from '../bridge'
import { logEvent } from '../errlog'
import { normalizePayload } from './normalize'
import { upsertJobs, mergeContacts, getPendingTodo, type ContactResult } from './repository'

// 模块① 岗位服务：本地桥 handlers（脚本回传走这里）。

export function createBridgeHandlers(): BridgeHandlers {
  return {
    async onJobs(payload) {
      const jobs = normalizePayload(payload)
      if (jobs.length === 0) return { ok: false, message: '未解析到岗位（格式不符？）' }
      const { inserted, skipped } = upsertJobs(jobs)
      logEvent('jobs:import', { inserted, skipped, source: 'bridge' })
      return { ok: true, message: `入库 ${inserted} 条，去重跳过 ${skipped} 条` }
    },
    async getContactsTodo() {
      return getPendingTodo()
    },
    async onContactsResult(payload) {
      const contacts = extractContacts(payload)
      if (contacts.length === 0) return { ok: false, message: '未解析到联系方式结果' }
      const { matched, unmatched } = mergeContacts(contacts)
      logEvent('contacts:merge', { matched, unmatched, source: 'bridge' })
      return { ok: true, message: `合并命中 ${matched}，未匹配 ${unmatched}` }
    }
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function extractContacts(payload: any): ContactResult[] {
  return Array.isArray(payload?.contacts) ? payload.contacts : []
}

// 供 IPC 复用：从文件手动导入（兜底通道）
export function importJobsFromFile(filePath: string): { inserted: number; skipped: number } {
  const payload = JSON.parse(readFileSync(filePath, 'utf-8'))
  return upsertJobs(normalizePayload(payload))
}

export function importContactsFromFile(filePath: string): { matched: number; unmatched: number } {
  const payload = JSON.parse(readFileSync(filePath, 'utf-8'))
  return mergeContacts(extractContacts(payload))
}
