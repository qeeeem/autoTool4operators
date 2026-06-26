/* eslint-disable @typescript-eslint/no-explicit-any */
// TikHub 取正文链路探查脚本（独立工具，不进软件，验证哪些接口真能拿到「可仿写正文」）。
//
// 背景：导出的素材里微博/知乎大量条目只有标题+tag、正文空——因为热榜只给「词/问题」，
// 缺了中间的「按词搜内容 → 取详情」这一跳。本脚本一次性把各平台取正文链路实跑一遍，
// 看哪条链能产出 >content_min_length 的正文，再决定怎么补进软件 adapter。
//
// ⚠ 沙箱不联网，必须在你本机跑（有网 + TikHub key）。
//
// 两阶段（省计费）：
//   1) discover（默认，零计费）：抓各接口 doc 的 .md，解析真实 /api/v1 路径 + 存原文 → endpoints.json
//        npx tsx scripts/probe-tikhub.ts
//   2) probe（计费）：用解析到的路径按链路实跑，dump 原始响应 + 报告正文长度
//        npx tsx scripts/probe-tikhub.ts --probe --key=<TIKHUB_KEY>
//      key 也可用环境变量：TIKHUB_API_KEY=xxx npx tsx scripts/probe-tikhub.ts --probe
//      可选 --only=weibo,zhihu 只跑指定平台；--kw=关键词 覆盖搜索词。
//
// 产物全部落在 scripts/probe-out/：
//   endpoints.json         解析出的路径清单（阶段1）
//   docs/<docId>.md        doc 原文（核对路径/参数用）
//   <platform>-<step>.json 各步原始响应（阶段2）
//   report.json            汇总：每平台每步的正文长度/是否命中

import { writeFileSync, mkdirSync, existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const BASE_URL = 'https://api.tikhub.io'
const DOC_BASE = 'https://docs.tikhub.io'
const OUT_DIR = join(__dirname, 'probe-out')
const DOCS_DIR = join(OUT_DIR, 'docs')

// ---------- 探查计划：每个平台「取正文链路」，step 顺序即链路顺序 ----------
// docId 取自 docs.tikhub.io 的 llms.txt 索引；path 留空 → discover 阶段从 doc .md 解析填入。
// role：list=取榜/起点  search=按词搜内容  detail=取正文详情
// from：probe 阶段如何从「上一步结果」取本步入参（隔离层，拿到真实响应后在 pickParam 里校准）。
interface Step {
  name: string
  docId: string
  role: 'list' | 'search' | 'detail'
  // 入参取值：'keyword' 从 list 首条标题；'id' 从上一步首条 id 类字段
  from?: 'keyword' | 'id'
  // 真实参数名（取自 doc OpenAPI）：搜索词参数名 / id 类参数名 / 固定附加参数。
  kwParam?: string
  idParam?: string
  fixed?: Record<string, string>
  // 已知路径（现有 adapter 已核对的，直接填，discover 不覆盖）
  knownPath?: string
}
interface Plan {
  platform: string
  note: string
  steps: Step[]
}

const PLANS: Plan[] = [
  {
    platform: 'zhihu',
    note: '热榜(问题) → 问题回答列表(正文)；另探文章搜索V3作备选正文源',
    steps: [
      { name: 'hotlist', docId: '262614075e0', role: 'list', fixed: { limit: '20' } },
      { name: 'question_answers', docId: '350606794e0', role: 'detail', from: 'id', idParam: 'question_id', fixed: { limit: '5' } },
      { name: 'article_search_v3', docId: '262614077e0', role: 'search', from: 'keyword', kwParam: 'keyword', fixed: { limit: '5' } }
    ]
  },
  {
    platform: 'weibo',
    note: '热搜词 → 搜索微博 → 博文详情；这是补正文的关键缺口',
    steps: [
      { name: 'hot_search_50', docId: '381269421e0', role: 'list' },
      // search_type=61 实时（按时间倒序，最新优先）——综合(1)会捞历史热门，混入两个月前旧博文。
      { name: 'search_weibo', docId: '381269400e0', role: 'search', from: 'keyword', kwParam: 'keyword', fixed: { page: '1', search_type: '61' } },
      { name: 'post_detail', docId: '381269397e0', role: 'detail', from: 'id', idParam: 'post_id' }
    ]
  },
  {
    platform: 'toutiao',
    note: '头条无热榜接口（榜走 DailyHotApi）；get_article_info 需 aweme_id，DailyHotApi 只给 url，链路本就不通 → 维持通用提取',
    steps: [{ name: 'article_info', docId: '246997250e0', role: 'detail', from: 'id', idParam: 'aweme_id' }]
  },
  {
    platform: 'xiaohongshu',
    note: '回归：搜索笔记已验证能出正文(997字)，确认链路仍可用',
    steps: [
      {
        name: 'search_notes',
        docId: '',
        role: 'search',
        from: 'keyword',
        knownPath: '/api/v1/xiaohongshu/app_v2/search_notes'
      }
    ]
  }
]

// ---------- 通用 HTTP ----------
// 知乎等接口偶发慢/被限/上游抓取失败：超时 40s，且对网络异常 + 可重试坏状态码（400/408/429/432/5xx）
// 重试最多 retries 次、间隔递增。TikHub 的 400「请重试、未扣费」是上游抓取偶发失败，重试常能过。
const RETRIABLE = (s: number): boolean => s >= 500 || [400, 408, 429, 432].includes(s)
async function httpGet(
  url: string,
  headers: Record<string, string>,
  retries = 3
): Promise<{ status: number; text: string }> {
  for (let attempt = 0; ; attempt++) {
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), 40000)
    try {
      const res = await fetch(url, { headers, redirect: 'follow', signal: ctrl.signal })
      const text = await res.text()
      if (RETRIABLE(res.status) && attempt < retries) {
        await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)))
        continue
      }
      return { status: res.status, text }
    } catch (e) {
      if (attempt >= retries) throw e
      await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)))
    } finally {
      clearTimeout(timer)
    }
  }
}

// ---------- 阶段1：discover ----------
// 从 doc .md 里解析真实 API 路径：取所有 /api/v1/... 片段，按出现次数排序，最高频的即主路径。
function parsePaths(md: string): string[] {
  const re = /\/api\/v1\/[A-Za-z0-9_]+(?:\/[A-Za-z0-9_]+)+/g
  const count = new Map<string, number>()
  for (const m of md.matchAll(re)) count.set(m[0], (count.get(m[0]) ?? 0) + 1)
  return [...count.entries()].sort((a, b) => b[1] - a[1]).map(([p]) => p)
}

// 从 doc .md 里粗解析 query 参数名（markdown 表格首列 / `param` 反引号），供人工核对。
function parseParams(md: string): string[] {
  const set = new Set<string>()
  // 形如 | keyword | string | ... 的表格行
  for (const m of md.matchAll(/^\|\s*`?([a-z_][a-z0-9_]*)`?\s*\|/gim)) set.add(m[1])
  return [...set].filter((p) => !['name', 'type', 'description', 'required', 'in', 'default'].includes(p))
}

async function discover(): Promise<void> {
  mkdirSync(DOCS_DIR, { recursive: true })
  const result: any[] = []
  for (const plan of PLANS) {
    for (const step of plan.steps) {
      const entry: any = { platform: plan.platform, step: step.name, role: step.role, docId: step.docId }
      if (step.knownPath) {
        entry.path = step.knownPath
        entry.source = 'known(现有adapter已核对)'
        result.push(entry)
        console.log(`[已知] ${plan.platform}/${step.name} → ${step.knownPath}`)
        continue
      }
      const docUrl = `${DOC_BASE}/${step.docId}.md`
      try {
        const { status, text } = await httpGet(docUrl, { Accept: 'text/markdown,text/plain,*/*' })
        if (status !== 200) {
          entry.error = `doc HTTP ${status}`
          console.log(`[✗] ${plan.platform}/${step.name} doc ${status}`)
        } else {
          writeFileSync(join(DOCS_DIR, `${step.docId}.md`), text)
          const paths = parsePaths(text)
          entry.path = paths[0] ?? ''
          entry.pathCandidates = paths
          entry.params = parseParams(text)
          entry.source = 'parsed(待核对)'
          console.log(`[解析] ${plan.platform}/${step.name} → ${entry.path || '(未解析到路径!)'}  参数:${entry.params.join(',') || '?'}`)
        }
      } catch (e) {
        entry.error = (e as Error).message
        console.log(`[✗] ${plan.platform}/${step.name} ${entry.error}`)
      }
      result.push(entry)
    }
  }
  writeFileSync(join(OUT_DIR, 'endpoints.json'), JSON.stringify(result, null, 2))
  console.log(`\n✓ 路径清单写入 ${join(OUT_DIR, 'endpoints.json')}`)
  console.log('  doc 原文在 scripts/probe-out/docs/，请核对 path/params 后再加 --probe 实跑。')
}

// ---------- 阶段2：probe ----------
const str = (v: unknown): string => (v == null ? '' : String(v).trim())

// 宽容提取条目数组（隔离层）。已知真实结构特化在前，通用回退在后：
//   微博 web 搜索：data.data.cards[].mblog（card 流，部分在 card_group 内）
function pickArray(data: any): any[] {
  if (Array.isArray(data)) return data
  // 知乎文章搜索 V3：data.data[] 是卡片，文章在 object.content_items[].object，下钻摊平。
  const zArr = data?.data
  if (Array.isArray(zArr) && zArr.some((c: any) => c?.object?.content_items || c?.object?.type === 'article')) {
    const out: any[] = []
    for (const c of zArr) {
      const obj = c?.object
      if (Array.isArray(obj?.content_items)) for (const ci of obj.content_items) out.push(ci?.object ?? ci)
      else if (obj) out.push(obj)
    }
    if (out.length) return out
  }
  // 微博 cards 流 → 抽出 mblog 列表
  const cards = data?.data?.cards ?? data?.cards
  if (Array.isArray(cards)) {
    const out: any[] = []
    for (const c of cards) {
      if (c?.mblog) out.push(c.mblog)
      if (Array.isArray(c?.card_group)) for (const g of c.card_group) if (g?.mblog) out.push(g.mblog)
    }
    if (out.length) return out
  }
  for (const k of ['items', 'list', 'data', 'cards', 'answers', 'notes', 'statuses']) {
    const v = data?.[k]
    if (Array.isArray(v)) return v
    if (v && typeof v === 'object') {
      for (const kk of ['items', 'list', 'data', 'cards']) if (Array.isArray(v?.[kk])) return v[kk]
    }
  }
  return []
}

// 从一条记录提取发布时间（探查期报告新鲜度用）。微博 created_at 是 "Mon Jun 22 ... 2026" 格式。
function pickTime(it: any): string {
  const t = it?.target ?? it?.note ?? it?.mblog ?? it
  const raw = t?.created_at ?? t?.created ?? t?.created_time ?? t?.publish_time ?? t?.time
  if (raw == null || raw === '') return ''
  const ms = typeof raw === 'number' ? (raw < 1e12 ? raw * 1000 : raw) : Date.parse(String(raw))
  return Number.isFinite(ms) ? new Date(ms).toISOString() : `未解析:${raw}`
}

// 从一条记录里宽容提取「关键词/标题」或「id」，供下一步入参（隔离层，待真实响应校准）。
function pickKeyword(it: any): string {
  const t = it?.target ?? it?.note ?? it
  return str(t?.title ?? t?.title_area?.text ?? t?.word ?? t?.keyword ?? t?.name ?? t?.desc)
}
function pickId(it: any): string {
  // ⚠ 知乎 question_id 是 19 位大整数，JSON.parse 会丢精度 → 优先从字符串 card_id/url 提取。
  const cardId = str(it?.card_id)
  const fromCard = /(\d{8,})/.exec(cardId)
  if (fromCard) return fromCard[1]
  const t = it?.target ?? it?.note ?? it
  const url = str(t?.url ?? it?.url)
  const fromUrl = /\/(?:questions?|status|detail|article)\/(\d+)/.exec(url)
  if (fromUrl) return fromUrl[1]
  // 兜底：微博 mid(≈16位)在 safe range，可直接用数字字段。
  return str(t?.mid ?? t?.id ?? t?.note_id ?? t?.item_id ?? t?.qid)
}

// 从一条记录里宽容提取「正文」，用于报告链路是否真拿到可仿写内容。
function pickContent(it: any): string {
  const t = it?.note ?? it
  return str(t?.content ?? t?.text_raw ?? t?.text ?? t?.desc ?? t?.detail ?? t?.excerpt ?? t?.body)
}

async function probe(
  key: string,
  only: string[],
  kwOverride: string,
  qidOverride: string,
  stepsFilter: string[]
): Promise<void> {
  const endpointsPath = join(OUT_DIR, 'endpoints.json')
  if (!existsSync(endpointsPath)) {
    console.error('✗ 缺 endpoints.json，请先跑 discover（不加 --probe）。')
    process.exit(1)
  }
  const endpoints: any[] = JSON.parse(readFileSync(endpointsPath, 'utf8'))
  const pathOf = (platform: string, step: string): string =>
    endpoints.find((e) => e.platform === platform && e.step === step)?.path ?? ''
  const headers = { Authorization: `Bearer ${key}`, Accept: 'application/json' }
  const report: any[] = []

  for (const plan of PLANS) {
    if (only.length && !only.includes(plan.platform)) continue
    console.log(`\n===== ${plan.platform}：${plan.note} =====`)
    let carryKeyword = kwOverride
    // qid 直填：绕过不稳的热榜，直接用已知真实 question_id 测问答接口。
    let carryId = qidOverride || ''
    let lastArr: any[] = []

    const steps = stepsFilter.length ? plan.steps.filter((s) => stepsFilter.includes(s.name)) : plan.steps
    for (const step of steps) {
      const path = pathOf(plan.platform, step.name)
      if (!path) {
        console.log(`  [跳过] ${step.name}：endpoints.json 无 path（discover 未解析到，需手填）`)
        continue
      }
      // 组装入参（参数名取自 doc OpenAPI，精确传，不浪费计费）。
      const query: Record<string, string> = { ...(step.fixed ?? {}) }
      if (step.role === 'search') query[step.kwParam ?? 'keyword'] = carryKeyword || '热点'
      if (step.from === 'id') {
        if (!carryId) {
          console.log(`    [跳过] ${step.name}：上一步未拿到 id（${step.idParam}），无法取详情`)
          report.push({ platform: plan.platform, step: step.name, path, skipped: 'no-id' })
          continue
        }
        query[step.idParam ?? 'id'] = carryId
      }
      if (plan.platform === 'xiaohongshu' && step.role === 'search') query.sort_type = 'popularity_descending'

      const url = new URL(path, BASE_URL)
      for (const [k, v] of Object.entries(query)) if (v) url.searchParams.set(k, v)

      console.log(`  → ${step.name}  GET ${path}  ${JSON.stringify(query)}`)
      const stepReport: any = { platform: plan.platform, step: step.name, path, query }
      try {
        const { status, text } = await httpGet(url.toString(), headers)
        let body: any = null
        try {
          body = text ? JSON.parse(text) : null
        } catch {
          body = null
        }
        writeFileSync(join(OUT_DIR, `${plan.platform}-${step.name}.json`), text || '')
        stepReport.httpStatus = status
        stepReport.bizCode = body?.code
        stepReport.bizMsg = body?.message_zh ?? body?.message

        const data = body?.data ?? body
        const arr = pickArray(data)
        lastArr = arr.length ? arr : lastArr
        const first = arr[0]
        stepReport.arrayLen = arr.length
        stepReport.firstKeys = first ? Object.keys(first).slice(0, 20) : []
        const content = first ? pickContent(first) : pickContent(data)
        stepReport.contentLen = content.length
        stepReport.contentSample = content.slice(0, 100).replace(/\n/g, ' ')
        stepReport.firstTime = first ? pickTime(first) : ''
        // 全数组的发布时间分布，直观看新鲜度（你关心的「2023 旧内容」问题）。
        stepReport.timeSpread = arr.slice(0, 10).map(pickTime).filter(Boolean)

        // 传递给下一步
        if (first) {
          if (!carryKeyword || step.role === 'list') carryKeyword = pickKeyword(first) || carryKeyword
          carryId = pickId(first) || carryId
        }
        const flag = content.length >= 200 ? '✓正文' : content.length ? '△短' : '✗空'
        console.log(
          `    ${flag} httpcode=${status} biz=${body?.code} 数组=${arr.length} 正文=${content.length}字 发布=${stepReport.firstTime || '?'}  ${stepReport.contentSample}`
        )
      } catch (e) {
        stepReport.error = (e as Error).message
        console.log(`    [✗] ${stepReport.error}`)
      }
      report.push(stepReport)
    }
    void lastArr
  }

  writeFileSync(join(OUT_DIR, 'report.json'), JSON.stringify(report, null, 2))
  console.log(`\n✓ 探查汇总写入 ${join(OUT_DIR, 'report.json')}`)
  console.log('  原始响应在 scripts/probe-out/<platform>-<step>.json，把它们贴回来我据此校准 adapter。')
}

// ---------- main ----------
function arg(name: string): string | undefined {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`))
  return hit ? hit.split('=').slice(1).join('=') : undefined
}

async function main(): Promise<void> {
  mkdirSync(OUT_DIR, { recursive: true })
  const isProbe = process.argv.includes('--probe')
  if (!isProbe) {
    console.log('阶段1 discover（零计费，仅抓 doc 解析路径）…\n')
    await discover()
    return
  }
  const key = arg('key') || process.env.TIKHUB_API_KEY || ''
  if (!key) {
    console.error('✗ --probe 需要 key：--key=<TIKHUB_KEY> 或环境变量 TIKHUB_API_KEY')
    process.exit(1)
  }
  const only = (arg('only') || '').split(',').map((s) => s.trim()).filter(Boolean)
  const kw = arg('kw') || ''
  const qid = arg('qid') || '' // 直测知乎问答用的真实 question_id（字符串，避免热榜不稳）
  const steps = (arg('steps') || '').split(',').map((s) => s.trim()).filter(Boolean)
  console.log(
    `阶段2 probe（计费）only=${only.join(',') || '全部'} kw=${kw || '(用热榜首条)'}` +
      `${qid ? ` qid=${qid}` : ''}${steps.length ? ` steps=${steps.join(',')}` : ''}\n`
  )
  await probe(key, only, kw, qid, steps)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
