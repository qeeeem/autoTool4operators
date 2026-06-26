import { JSDOM } from 'jsdom'
import { Readability } from '@mozilla/readability'
import { extractFromEmbeddedJson } from './embedded'

// 通用网页正文提取（技术方案 §6：头条/知乎兜底、其他无 RSS 平台的兜底）。
// Mozilla Readability + jsdom：开源、维护活跃、对中文站鲁棒性尚可（亦可接 Cheerio 等价方案）。
// 失败/正文过短 → 返回 null，调用方标 partial（§6）。
//
// ⚠ jsdom 必须锁在 ~22.x：v23+ 引入 ESM-only 的 html-encoding-sniffer@6 / encoding-lite，
// Electron 主进程是 CJS，require() 会 ERR_REQUIRE_ESM 崩溃（npm run dev 起不来）。
// 上游解决前不要升。

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36'

export interface ExtractedPage {
  title: string
  content: string // 纯文本（已清空白，段落保留 \n）
  canonicalUrl: string // 优先取 <link rel=canonical>，否则回退原 url
  publishedAt: string | null // ISO8601，缺失 null
  account: string // 作者名（meta byline / author / article:author），无则空
}

const TIMEOUT_MS = 15000
// Readability 正文（去空白）短于此字数 → 尝试内嵌 JSON 兜底（头条等强 JS 站 SSR 仅给空壳）。
const EMBED_FALLBACK_MIN = 200

// 用 AbortController 控制 fetch + jsdom 解析总耗时，避免被慢站拖死整个采集。
async function fetchHtml(url: string, timeoutMs = TIMEOUT_MS): Promise<string | null> {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeoutMs)
  try {
    const res = await fetch(url, {
      headers: {
        'User-Agent': UA,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8'
      },
      redirect: 'follow',
      signal: ctrl.signal
    })
    if (!res.ok) return null
    const ct = res.headers.get('content-type') ?? ''
    if (ct && !/text\/html|application\/xhtml/.test(ct)) return null
    return await res.text()
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

function pickMeta(doc: Document, names: string[]): string {
  for (const n of names) {
    const el = doc.querySelector(`meta[property="${n}"], meta[name="${n}"]`)
    const v = el?.getAttribute('content')?.trim()
    if (v) return v
  }
  return ''
}

function extractCanonicalUrl(doc: Document, fallback: string): string {
  return (
    doc.querySelector('link[rel="canonical"]')?.getAttribute('href')?.trim() ||
    doc.querySelector('link[rel="alternate"][type="text/html"]')?.getAttribute('href')?.trim() ||
    fallback
  )
}

function extractPublishedAt(doc: Document): string | null {
  const raw =
    pickMeta(doc, [
      'article:published_time',
      'og:article:published_time',
      'og:published_time',
      'pubdate',
      'publishdate',
      'article:published',
      'date'
    ]) ||
    doc.querySelector('time[datetime]')?.getAttribute('datetime')?.trim() ||
    ''
  if (!raw) return null
  const t = Date.parse(raw)
  return Number.isFinite(t) ? new Date(t).toISOString() : null
}

function extractAccount(doc: Document): string {
  return (
    pickMeta(doc, ['author', 'article:author', 'og:article:author', 'byline']) ||
    doc.querySelector('a[rel="author"]')?.textContent?.trim() ||
    doc.querySelector('[class*="author" i] [class*="name" i]')?.textContent?.trim() ||
    ''
  )
}

// Readability 返回的 textContent 是纯文本；按段落分隔符（\n\n）拆开后再 trim，
// 避免出现连续空行或单段被压扁。Readability 已做基本清洗，这里只做尾部修整。
function normalizeText(s: string): string {
  return s
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

export async function extractArticle(url: string): Promise<ExtractedPage | null> {
  const html = await fetchHtml(url)
  if (!html) return null

  let doc: Document
  try {
    // 不加载远程资源（图片/iframe/脚本），仅做解析与抽取，省时也避免被反爬追踪。
    doc = new JSDOM(html, { url, resources: 'usable' }).window.document
  } catch {
    return null
  }

  let parsed: { title: string; textContent: string } | null = null
  try {
    const r = new Readability(doc).parse()
    if (r?.title && r.textContent) parsed = { title: r.title, textContent: r.textContent }
  } catch {
    parsed = null // 不直接放弃：下面还有内嵌 JSON 兜底（头条等强 JS 站）
  }

  let title = (parsed?.title ?? '').trim()
  let content = parsed ? normalizeText(parsed.textContent) : ''
  let publishedAt = extractPublishedAt(doc)
  let account = extractAccount(doc)

  // SSR 弱 / 正文过短（头条等）→ 内嵌 JSON 兜底（§6）。仅当能取到更长正文时才采用。
  if (content.replace(/\s/g, '').length < EMBED_FALLBACK_MIN) {
    const emb = extractFromEmbeddedJson(html)
    if (emb) {
      const embContent = normalizeText(cleanInlineHtml(emb.content))
      if (embContent.replace(/\s/g, '').length > content.replace(/\s/g, '').length) {
        content = embContent
        title = title || (emb.title || '').trim()
        publishedAt = publishedAt ?? emb.publishedAt
        account = account || emb.account
      }
    }
  }

  if (!content) return null

  return {
    title,
    content,
    canonicalUrl: extractCanonicalUrl(doc, url),
    publishedAt,
    account
  }
}

// 内嵌 JSON 的正文常是 HTML 片段：把块级标签转换行、去其余标签，保留段落。
function cleanInlineHtml(s: string): string {
  return s
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
}