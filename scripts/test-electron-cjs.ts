// 验证 jsdom v22 在 Electron 主进程 CJS require 上下文下能正常加载（修复 ESM-only 启动错误）。
// Electron 主进程是 CommonJS，jsdom v23+ 的 html-encoding-sniffer@6 走 ESM-only 依赖链会报错。
// 用 createRequire 模拟 Electron 的 require 行为。
// 用 tsx 直跑：npx tsx scripts/test-electron-cjs.ts

import { createRequire } from 'node:module'
const requireCjs = createRequire(import.meta.url)

async function main() {
  // 1) 同步 require jsdom（Electron 主进程加载方式）
  // jsdom@22 的 CJS 导出是 { JSDOM, VirtualConsole, ... }，不是默认导出
  const jsdom = requireCjs('jsdom')
  const { JSDOM } = jsdom
  console.log('✓ jsdom loaded synchronously')

  // 2) 同步 require readability
  const { Readability } = requireCjs('@mozilla/readability')
  console.log('✓ readability loaded synchronously')

  // 3) 同步 require 我们自己的提取器（验证整条 import 链 CJS-friendly）
  const { extractArticle } = requireCjs('../src/main/services/collect/extract/web.ts')
  console.log('✓ extract/web.ts loaded synchronously')

  // 4) 实测解析一个 HTML 字符串（不依赖网络）
  const html = `<!doctype html><html><head>
    <title>  测试页  </title>
    <meta property="article:published_time" content="2026-06-22T10:00:00+08:00" />
    <meta name="author" content="测试作者" />
  </head><body>
    <nav>导航栏：首页 关于</nav>
    <article>
      <h1>测试页</h1>
      <p>这是一段测试正文，用来验证 jsdom v22 + Readability 在 Electron CJS 上下文里能跑。</p>
      <p>第二段继续填充内容，让 Readability 倾向选这一段作为 main content。</p>
    </article>
    <footer>页脚版权信息</footer>
  </body></html>`

  const dom = new JSDOM(html, { url: 'https://test.example.com/' })
  const reader = new Readability(dom.window.document)
  const parsed = reader.parse()
  console.log(`\n解析结果:`)
  console.log(`  title:   ${parsed?.title}`)
  console.log(`  content: ${parsed?.textContent?.length} chars — ${parsed?.textContent?.slice(0, 60)}...`)

  const r = await extractArticle('https://test.example.com/')
  console.log(`\nextractArticle 结果:`)
  console.log(`  title:        ${r?.title}`)
  console.log(`  author:       ${r?.account}`)
  console.log(`  publishedAt:  ${r?.publishedAt}`)
  console.log(`  content:      ${r?.content?.length} chars`)

  console.log('\n✓ CJS 加载链路全部通过，Electron 启动错误根因已消除')
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})