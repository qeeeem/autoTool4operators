import { getDb } from '../db'
import type { NormalizedJob } from './normalize'

// 岗位数据仓库：所有对 jobs 表的读写集中在此（单一职责，便于 M2/M4 复用）。

export interface JobRow extends NormalizedJob {
  id: number
  created_at: string
  updated_at: string
}

export interface JobFilter {
  category?: string
  region_key?: string
  status?: string
  keyword?: string
}

export interface ContactResult {
  job_id?: number
  company?: string
  job_name?: string
  phone?: string
  wechat?: string
}

export interface TodoItem {
  job_id: number
  company: string
  job_name: string
  city: string
}

function contactStateOf(phone: string, wechat: string): string {
  if (phone && wechat) return 'both'
  if (phone) return 'phone'
  if (wechat) return 'wechat'
  return 'none'
}

// 去重入库（dedup_hash UNIQUE + INSERT OR IGNORE，重复自动跳过）
export function upsertJobs(jobs: NormalizedJob[]): { inserted: number; skipped: number } {
  const db = getDb()
  const now = new Date().toISOString()
  const insert = db.prepare(`
    INSERT OR IGNORE INTO jobs
      (company, job_name, salary, city, district, experience, education, jd, category, region_key,
       phone, wechat, contact_state, status, source_account, extra, dedup_hash, created_at, updated_at)
    VALUES
      (@company,@job_name,@salary,@city,@district,@experience,@education,@jd,@category,@region_key,
       @phone,@wechat,@contact_state,@status,@source_account,@extra,@dedup_hash,@created_at,@updated_at)
  `)
  let inserted = 0
  let skipped = 0
  const tx = db.transaction((rows: NormalizedJob[]) => {
    for (const r of rows) {
      const info = insert.run({ ...r, created_at: now, updated_at: now })
      if (Number(info.changes) > 0) inserted++
      else skipped++
    }
  })
  tx(jobs)
  return { inserted, skipped }
}

export function listJobs(f: JobFilter = {}): JobRow[] {
  const db = getDb()
  const where: string[] = []
  const params: Record<string, string> = {}
  if (f.category) {
    where.push('category = @category')
    params.category = f.category
  }
  if (f.region_key) {
    where.push('region_key = @region_key')
    params.region_key = f.region_key
  }
  if (f.status) {
    where.push('status = @status')
    params.status = f.status
  }
  if (f.keyword) {
    where.push('(company LIKE @kw OR job_name LIKE @kw)')
    params.kw = `%${f.keyword}%`
  }
  const sql = `SELECT * FROM jobs ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY id DESC`
  return db.prepare(sql).all(params) as JobRow[]
}

const EDITABLE = [
  'company',
  'job_name',
  'salary',
  'city',
  'district',
  'category',
  'region_key',
  'phone',
  'wechat',
  'status'
] as const

// 编辑单条岗位；若改动 phone/wechat 则自动重算 contact_state；status 未显式给定时按联系方式回推
export function updateJob(id: number, patch: Record<string, string>): void {
  const db = getDb()
  const row = db.prepare('SELECT * FROM jobs WHERE id = ?').get(id) as JobRow | undefined
  if (!row) return

  const fields: string[] = []
  const params: Record<string, string | number> = { id }
  for (const k of EDITABLE) {
    if (k in patch) {
      fields.push(`${k} = @${k}`)
      params[k] = patch[k]
    }
  }

  const newPhone = 'phone' in patch ? patch.phone : row.phone
  const newWechat = 'wechat' in patch ? patch.wechat : row.wechat
  if ('phone' in patch || 'wechat' in patch) {
    const cs = contactStateOf(newPhone, newWechat)
    fields.push('contact_state = @contact_state')
    params.contact_state = cs
    if (!('status' in patch) && row.status !== 'abandoned') {
      fields.push('status = @status')
      params.status = cs === 'none' ? 'pending_contact' : 'publishable'
    }
  }

  if (fields.length === 0) return
  fields.push('updated_at = @updated_at')
  params.updated_at = new Date().toISOString()
  db.prepare(`UPDATE jobs SET ${fields.join(', ')} WHERE id = @id`).run(params)
}

export function deleteJob(id: number): void {
  getDb().prepare('DELETE FROM jobs WHERE id = ?').run(id)
}

// 合并联系方式：按 job_id 优先，回退 company+job_name。拿到则置 publishable，仍无保持 pending。
export function mergeContacts(contacts: ContactResult[]): { matched: number; unmatched: number } {
  const db = getDb()
  const now = new Date().toISOString()
  let matched = 0
  let unmatched = 0

  const tx = db.transaction((list: ContactResult[]) => {
    for (const c of list) {
      let rows: JobRow[] = []
      if (c.job_id) {
        const r = db.prepare('SELECT * FROM jobs WHERE id = ?').get(c.job_id) as JobRow | undefined
        if (r) rows = [r]
      } else if (c.company && c.job_name) {
        rows = db
          .prepare('SELECT * FROM jobs WHERE company = ? AND job_name = ?')
          .all(c.company, c.job_name) as JobRow[]
      }

      if (rows.length === 0) {
        unmatched++
        continue
      }

      for (const row of rows) {
        const phone = (c.phone ?? '').trim() || row.phone
        const wechat = (c.wechat ?? '').trim() || row.wechat
        const cs = contactStateOf(phone, wechat)
        const status =
          row.status === 'abandoned'
            ? 'abandoned'
            : cs === 'none'
              ? 'pending_contact'
              : 'publishable'
        db.prepare(
          `UPDATE jobs SET phone=?, wechat=?, contact_state=?, status=?, updated_at=? WHERE id=?`
        ).run(phone, wechat, cs, status, now, row.id)
      }
      matched++
    }
  })
  tx(contacts)
  return { matched, unmatched }
}

// 待补联系方式清单（喂给采集脚本）
export function getPendingTodo(): TodoItem[] {
  return getDb()
    .prepare(
      `SELECT id AS job_id, company, job_name, city FROM jobs WHERE status = 'pending_contact' ORDER BY id`
    )
    .all() as TodoItem[]
}

// 把仍未拿到联系方式的岗位标记为已放弃（运营收尾时调用）
export function abandonPending(): number {
  const info = getDb()
    .prepare(`UPDATE jobs SET status='abandoned', updated_at=? WHERE status='pending_contact'`)
    .run(new Date().toISOString())
  return Number(info.changes)
}

// 导出分类 JSON（§3.4 格式），仅取可发布岗位
const CATEGORY_KEYS = ['full-time', 'part-time', 'newmedia', 'remotework'] as const

function formatJobText(r: JobRow): string {
  const lines = [r.job_name, r.salary, r.company]
  if (r.education) lines.push(`学历要求:${r.education}`)
  if (r.experience) lines.push(`工作经验:${r.experience}`)
  const region = [r.city, r.district].filter(Boolean).join('')
  if (region) lines.push(`工作地区:${region}`)
  if (r.jd) lines.push(`岗位描述\n${r.jd}`)
  const contact: string[] = []
  if (r.phone) contact.push(`电话 ${r.phone}`)
  if (r.wechat) contact.push(`微信 ${r.wechat}`)
  if (contact.length) lines.push(`联系方式 ${contact.join(' / ')}`)
  return lines.join('\n')
}

export function exportClassified(): Record<string, Record<string, string[]>> {
  const rows = listJobs({ status: 'publishable' })
  const out: Record<string, Record<string, string[]>> = {}
  for (const k of CATEGORY_KEYS) out[k] = {}
  for (const r of rows) {
    const cat = CATEGORY_KEYS.includes(r.category as (typeof CATEGORY_KEYS)[number])
      ? r.category
      : 'full-time'
    const region = r.region_key || 'other'
    if (!out[cat][region]) out[cat][region] = []
    out[cat][region].push(formatJobText(r))
  }
  return out
}
