/* eslint-disable @typescript-eslint/no-explicit-any */
// 内嵌 JSON 正文提取（技术方案 §6 兜底）：头条等强 JS 渲染站，SSR 只给空壳，Readability 抓不到正文，
// 但正文常以状态 JSON 内嵌在 <script> 里。本模块覆盖几种主流内嵌模式，解析后递归找最长正文。
//
// ⚠ 不赌单一站点结构：先按已知模式取出内嵌对象，再「递归找最长的疑似正文字段」+ 顺带捞标题/时间/作者。
// 头条 PC 文章页常用 window._ROUTER_DATA（正文在 …articleInfo.content）；字节系 H5 常用 RENDER_DATA
// （URL-encoded JSON）。真实站结构会变，故用启发式递归而非写死路径；拿到真实头条样本后可在此微调。

export interface EmbeddedContent {
  title: string
  content: string // 可能含 HTML（交调用方 / normalize 清洗）
  publishedAt: string | null
  account: string
}

// 正文字段名（值为较长字符串时视为正文候选）。
const CONTENT_KEY = /^(content|content_?text|article_?content|articlecontent|body|rich_?content|html_?content|maincontent|text)$/i
// 标题 / 时间 / 作者字段名。
const TITLE_KEY = /^(title|headline|article_?title)$/i
const TIME_KEY = /^(publish_?time|article_?create_?time|create_?time|createtime|publishtime|ctime|time|pub_?date)$/i
const AUTHOR_KEY = /^(media_?name|source|author_?name|author|user_?name|nickname|name)$/i

const MIN_CONTENT_PLAIN = 80 // 去标签后正文最小字数，低于此视为无效
const WALK_BUDGET = 200000 // 递归节点上限，防超大 JSON 卡死

function stripHtml(s: string): string {
  return s.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim()
}

function toIso8601(v: unknown): string | null {
  if (v == null || v === '') return null
  let ms: number | null = null
  if (typeof v === 'number') ms = v < 1e12 ? v * 1000 : v
  else {
    const n = Number(v)
    if (Number.isFinite(n) && String(v).trim() !== '') ms = n < 1e12 ? n * 1000 : n
    else {
      const t = Date.parse(String(v))
      ms = Number.isFinite(t) ? t : null
    }
  }
  if (ms == null) return null
  const d = new Date(ms)
  return Number.isFinite(d.getTime()) ? d.toISOString() : null
}

// 取 <script id="..."> 的文本内容。
function scriptById(html: string, id: string): string | null {
  const re = new RegExp(`<script[^>]*\\bid=["']${id}["'][^>]*>([\\s\\S]*?)</script>`, 'i')
  return re.exec(html)?.[1]?.trim() || null
}

// 取 `varName = {...}` 形式赋值的对象字面量（大括号配平，跳过字符串内的括号）。
function assignedObject(html: string, varName: string): string | null {
  const idx = html.indexOf(varName)
  if (idx < 0) return null
  const start = html.indexOf('{', idx)
  if (start < 0) return null
  let depth = 0
  let inStr: string | null = null
  for (let i = start; i < html.length; i++) {
    const c = html[i]
    if (inStr) {
      if (c === '\\') i++ // 跳过转义
      else if (c === inStr) inStr = null
      continue
    }
    if (c === '"' || c === "'") inStr = c
    else if (c === '{') depth++
    else if (c === '}') {
      depth--
      if (depth === 0) return html.slice(start, i + 1)
    }
  }
  return null
}

// 收集所有候选内嵌对象（尽量多取，逐个挖正文取最优）。
function candidateObjects(html: string): any[] {
  const out: any[] = []
  const tryParse = (s: string | null, decode = false): void => {
    if (!s) return
    try {
      out.push(JSON.parse(decode ? decodeURIComponent(s) : s))
    } catch {
      /* 忽略解析失败的候选 */
    }
  }
  tryParse(scriptById(html, '__NEXT_DATA__'))
  tryParse(scriptById(html, 'RENDER_DATA'), true) // 字节系：URL-encoded JSON
  tryParse(assignedObject(html, 'window._ROUTER_DATA'))
  tryParse(assignedObject(html, 'window.__INITIAL_STATE__'))
  tryParse(assignedObject(html, '__INITIAL_STATE__'))
  return out
}

// 递归遍历对象，找最长正文 + 顺带捞标题/时间/作者。
function dig(root: any): { content: string; title: string; time: string | null; account: string } {
  let bestContent = ''
  let bestLen = 0
  let title = ''
  let time: string | null = null
  let account = ''
  let budget = WALK_BUDGET

  const stack: any[] = [root]
  while (stack.length) {
    if (budget-- <= 0) break
    const node = stack.pop()
    if (!node || typeof node !== 'object') continue
    for (const key of Object.keys(node)) {
      const val = (node as any)[key]
      if (typeof val === 'string') {
        if (CONTENT_KEY.test(key)) {
          const plainLen = stripHtml(val).length
          if (plainLen > bestLen) {
            bestLen = plainLen
            bestContent = val
          }
        } else if (!title && TITLE_KEY.test(key) && val.trim()) {
          title = val.trim()
        } else if (!time && TIME_KEY.test(key)) {
          time = toIso8601(val)
        } else if (!account && AUTHOR_KEY.test(key) && val.trim() && val.length < 40) {
          account = val.trim()
        }
      } else if (typeof val === 'number' && !time && TIME_KEY.test(key)) {
        time = toIso8601(val)
      } else if (val && typeof val === 'object') {
        stack.push(val)
      }
    }
  }
  return { content: bestContent, title, time, account }
}

export function extractFromEmbeddedJson(html: string): EmbeddedContent | null {
  let best: EmbeddedContent | null = null
  let bestLen = 0
  for (const obj of candidateObjects(html)) {
    const { content, title, time, account } = dig(obj)
    const plainLen = stripHtml(content).length
    if (plainLen >= MIN_CONTENT_PLAIN && plainLen > bestLen) {
      bestLen = plainLen
      best = { title, content, publishedAt: time, account }
    }
  }
  return best
}
