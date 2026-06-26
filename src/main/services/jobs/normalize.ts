import { createHash } from 'crypto'
import { parseAddress, cityToRegion, inferCategory } from './rules'

// 入库前的统一岗位记录（对应 jobs 表字段）
export interface NormalizedJob {
  company: string
  job_name: string
  salary: string
  city: string
  district: string
  experience: string
  education: string
  jd: string
  category: string
  region_key: string
  phone: string
  wechat: string
  contact_state: string // none/phone/wechat/both
  status: string // pending_contact/publishable/abandoned
  source_account: string
  dedup_hash: string
  extra: string // JSON：技能、商圈等附加信息
}

function contactStateOf(phone: string, wechat: string): string {
  if (phone && wechat) return 'both'
  if (phone) return 'phone'
  if (wechat) return 'wechat'
  return 'none'
}

function dedupHash(company: string, jobName: string, salary: string): string {
  return createHash('md5').update(`${company}|${jobName}|${salary}`).digest('hex')
}

interface BuildInput {
  company: string
  jobName: string
  salary: string
  experience: string
  education: string
  addr: string
  jd: string
  skills: string[]
  phone?: string
  wechat?: string
  sourceAccount: string
}

function buildJob(i: BuildInput): NormalizedJob {
  const { city, district } = parseAddress(i.addr)
  const phone = (i.phone ?? '').trim()
  const wechat = (i.wechat ?? '').trim()
  const contact_state = contactStateOf(phone, wechat)
  return {
    company: i.company,
    job_name: i.jobName,
    salary: i.salary,
    city,
    district,
    experience: i.experience,
    education: i.education,
    jd: i.jd,
    category: inferCategory(i.jobName),
    region_key: cityToRegion(city),
    phone,
    wechat,
    contact_state,
    status: contact_state === 'none' ? 'pending_contact' : 'publishable',
    source_account: i.sourceAccount,
    dedup_hash: dedupHash(i.company, i.jobName, i.salary),
    extra: JSON.stringify({ skills: i.skills ?? [] })
  }
}

// 兼容两种来源格式：
//   形态A（现有油猴脚本，中文单公司）：{ 公司名, 电话, 职位列表:[{岗位名,薪资,经验,学历,地址,技能,JD}] }
//   形态B（英文 jobs-export）：{ jobs:[{company, job_name, ...}], source_account }
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function normalizePayload(payload: any, sourceAccount = ''): NormalizedJob[] {
  if (!payload || typeof payload !== 'object') return []

  // 形态A
  if (Array.isArray(payload.职位列表)) {
    const company = String(payload.公司名 ?? '').trim()
    const companyPhone = String(payload.电话 ?? '').trim()
    return payload.职位列表
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .map((it: any) =>
        buildJob({
          company,
          jobName: String(it.岗位名 ?? '').trim(),
          salary: String(it.薪资 ?? '').trim(),
          experience: String(it.经验 ?? '').trim(),
          education: String(it.学历 ?? '').trim(),
          addr: String(it.地址 ?? '').trim(),
          jd: String(it.JD ?? '').trim(),
          skills: Array.isArray(it.技能) ? it.技能 : [],
          phone: companyPhone,
          sourceAccount
        })
      )
      .filter((j: NormalizedJob) => j.company && j.job_name)
  }

  // 形态B
  if (Array.isArray(payload.jobs)) {
    const acc = String(payload.source_account ?? sourceAccount)
    return payload.jobs
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .map((it: any) =>
        buildJob({
          company: String(it.company ?? '').trim(),
          jobName: String(it.job_name ?? '').trim(),
          salary: String(it.salary ?? '').trim(),
          experience: String(it.experience ?? '').trim(),
          education: String(it.education ?? '').trim(),
          addr: String(it.city ?? '') + (it.district ? '·' + it.district : ''),
          jd: String(it.jd ?? '').trim(),
          skills: [],
          phone: String(it.phone ?? '').trim(),
          wechat: String(it.wechat ?? '').trim(),
          sourceAccount: acc
        })
      )
      .filter((j: NormalizedJob) => j.company && j.job_name)
  }

  return []
}
