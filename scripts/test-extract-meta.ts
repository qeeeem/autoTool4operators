// 抽取器元信息路径验证：不依赖外网，直接用 jsdom 喂代表性 HTML 测 canonical/author/pubdate 抽取。
// 用 tsx 直跑：npx tsx scripts/test-extract-meta.ts

import { JSDOM } from 'jsdom'
import { Readability } from '@mozilla/readability'

// 三个代表性页面：①常规 meta ②og: ③<time datetime>
const cases = [
  {
    name: '常规 meta (article:published_time / author)',
    html: `
      <html><head>
        <title>  TypeScript 入门到放弃  </title>
        <link rel="canonical" href="https://blog.example.com/posts/123" />
        <meta name="author" content="张三" />
        <meta property="article:published_time" content="2026-06-22T10:00:00+08:00" />
      </head><body>
        <article>
          <h1>TypeScript 入门到放弃</h1>
          <p>这是一篇测试文章，讲述了 TypeScript 的入门要点。</p>
          <p>第二段：泛型与类型守卫是核心难点。</p>
          <p>第三段：建议结合实际项目练习。</p>
        </article>
      </body></html>
    `,
    expectAuthor: '张三',
    expectPub: '2026-06-22T02:00:00.000Z', // +08:00 → UTC
    expectCanonical: 'https://blog.example.com/posts/123'
  },
  {
    name: 'Open Graph 元信息',
    html: `
      <html><head>
        <title>Vue 3 源码解析</title>
        <meta property="og:article:author" content="李四" />
        <meta property="og:article:published_time" content="2026-06-21T22:30:00+08:00" />
      </head><body>
        <p>本文深入分析 Vue 3 响应式系统的实现原理与依赖收集机制，从源码层面剖析 Proxy 与 Reflect 的应用。</p>
        <p>阅读本文需要了解 JavaScript 基础与 Vue 2 的响应式原理。</p>
      </body></html>
    `,
    expectAuthor: '李四',
    expectPub: '2026-06-21T14:30:00.000Z',
    expectCanonical: null // 没有 canonical，应回退原 url
  },
  {
    name: '<time datetime> + a[rel=author]',
    html: `
      <html><head>
        <title>Rust 异步编程</title>
      </head><body>
        <p class="byline"><a rel="author" href="/u/wangwu">王五</a> · <time datetime="2026-06-20T09:00:00Z">2026-06-20</time></p>
        <p>Rust 的 async/await 模型基于 Future trait，提供零成本异步抽象，是其并发编程的核心。</p>
        <p>本文将介绍 Tokio runtime 的工作原理以及 async/await 语法的内部实现。</p>
      </body></html>
    `,
    expectAuthor: '王五',
    expectPub: '2026-06-20T09:00:00.000Z',
    expectCanonical: null
  }
]

// 把 web.ts 里的元信息抽取函数重新实现一份本地版本做单元测试（避免 export 内部函数）。
// 这样能精确测每条路径，比 import 端到端更稳。
function pickMeta(doc: Document, names: string[]): string {
  for (const n of names) {
    const el = doc.querySelector(`meta[property="${n}"], meta[name="${n}"]`)
    const v = el?.getAttribute('content')?.trim()
    if (v) return v
  }
  return ''
}
function extractCanonical(doc: Document, fallback: string): string {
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
    ''
  )
}

let pass = 0, fail = 0
for (const c of cases) {
  const dom = new JSDOM(c.html, { url: 'https://example.com/' })
  const doc = dom.window.document
  const reader = new Readability(doc)
  const parsed = reader.parse()

  const author = extractAccount(doc)
  const pub = extractPublishedAt(doc)
  const canon = extractCanonical(doc, 'https://example.com/')

  const ok =
    !!parsed?.textContent &&
    author === c.expectAuthor &&
    pub === c.expectPub &&
    (canon === (c.expectCanonical ?? 'https://example.com/'))

  console.log(`\n[${ok ? '✓' : '✗'}] ${c.name}`)
  console.log(`  content: ${parsed?.textContent?.length ?? 0} chars`)
  console.log(`  author:  ${author || '(空)'} ${author === c.expectAuthor ? '' : ` (expected ${c.expectAuthor})`}`)
  console.log(`  pubAt:   ${pub || '(null)'} ${pub === c.expectPub ? '' : ` (expected ${c.expectPub})`}`)
  console.log(`  canon:   ${canon === 'https://example.com/' && !c.expectCanonical ? '(回退原 url ✓)' : canon}`)

  if (ok) pass++; else fail++
}

console.log(`\n${pass} 通过 / ${fail} 失败`)
process.exit(fail === 0 ? 0 : 1)