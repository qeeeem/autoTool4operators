// 轻量 RSS 2.0 / Atom 解析（无依赖，纯 Node）。同时兼容 <item>(RSS) 与 <entry>(Atom)。
// 仅覆盖采集所需字段，不追求完整 XML 规范（KISS）。

export interface FeedItem {
  title: string
  link: string
  content: string
  published: string
  author: string
  categories: string[]
}

function decode(s: string): string {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
}

// 取 <name ...>inner</name>
function inner(block: string, name: string): string {
  const m = block.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i'))
  return m ? decode(m[1]).trim() : ''
}

// 链接：Atom 优先 rel="alternate" 的 href；否则任意 href；再否则 RSS 的 <link>text</link>
function extractLink(block: string): string {
  const linkTags = [...block.matchAll(/<link\b([^>]*?)\/?>/gi)].map((m) => m[1])
  let firstHref = ''
  for (const a of linkTags) {
    const href = a.match(/href="([^"]+)"/i)?.[1]
    if (!href) continue
    const rel = a.match(/rel="([^"]+)"/i)?.[1]
    if (!rel || rel === 'alternate') return decode(href)
    if (!firstHref) firstHref = decode(href)
  }
  return firstHref || inner(block, 'link')
}

function extractAuthor(block: string): string {
  const authorBlock = block.match(/<author\b[^>]*>([\s\S]*?)<\/author>/i)?.[1] ?? ''
  if (authorBlock) {
    const name = inner(authorBlock, 'name')
    if (name) return name
    if (!authorBlock.includes('<')) return decode(authorBlock).trim()
  }
  return inner(block, 'dc:creator')
}

function extractCategories(block: string): string[] {
  const fromTerm = [...block.matchAll(/<category\b[^>]*\bterm="([^"]+)"[^>]*>/gi)].map((m) =>
    decode(m[1]).trim()
  )
  const fromText = [...block.matchAll(/<category(?:\s[^>]*)?>([\s\S]*?)<\/category>/gi)].map((m) =>
    decode(m[1]).trim()
  )
  return [...new Set([...fromTerm, ...fromText].filter(Boolean))]
}

export function parseFeed(xml: string): FeedItem[] {
  if (!xml) return []
  // 同时匹配 RSS 的 <item> 与 Atom 的 <entry>
  const blocks = xml.match(/<(item|entry)\b[\s\S]*?<\/(item|entry)>/gi) ?? []
  const items: FeedItem[] = []
  for (const block of blocks) {
    const title = inner(block, 'title')
    const link = extractLink(block)
    // 正文优先级：content:encoded(全文) > content(Atom) > description(RSS) > summary(Atom)
    const content =
      inner(block, 'content:encoded') ||
      inner(block, 'content') ||
      inner(block, 'description') ||
      inner(block, 'summary')
    const published = inner(block, 'published') || inner(block, 'pubDate') || inner(block, 'updated')
    items.push({
      title,
      link,
      content,
      published,
      author: extractAuthor(block),
      categories: extractCategories(block)
    })
  }
  return items
}
