// RSS/Atom 解析器验证脚本：贴近博客园真实 Atom 结构，跑 parseFeed 看字段是否抽全。
// 用 tsx 直跑：npx tsx scripts/test-rss-parse.ts

import { parseFeed } from '../src/main/services/collect/rss/parse'

// 取自博客园官方 feed（feed.cnblogs.com/blog/sitehome/rss）的真实 Atom 结构。
const SAMPLE = `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>博客园 - 全部博文</title>
  <link rel="alternate" href="https://www.cnblogs.com/"/>
  <link rel="self" href="https://feed.cnblogs.com/blog/sitehome/rss"/>
  <updated>2026-06-22T08:00:00+08:00</updated>

  <entry>
    <id>https://www.cnblogs.com/cate-blog/p/1234567.html</id>
    <title type="text">深入理解 TypeScript 泛型：从原理到实践</title>
    <link rel="alternate" href="https://www.cnblogs.com/cate-blog/p/1234567.html"/>
    <published>2026-06-22T07:30:00+08:00</published>
    <updated>2026-06-22T07:30:00+08:00</updated>
    <author><name>前端小牛</name></author>
    <category term="TypeScript"/>
    <category term="泛型"/>
    <content type="html"><![CDATA[<p>泛型是 TypeScript 中非常重要的特性...</p><p>本文从编译原理讲起。</p>]]></content>
  </entry>

  <entry>
    <id>https://www.cnblogs.com/devcat/p/7654321.html</id>
    <title type="text">使用 Electron 构建跨平台桌面应用：踩坑实录</title>
    <link rel="alternate" href="https://www.cnblogs.com/devcat/p/7654321.html"/>
    <published>2026-06-22T06:50:00+08:00</published>
    <updated>2026-06-22T06:50:00+08:00</updated>
    <author><name>架构师之路</name></author>
    <category term="Electron"/>
    <content type="html">&lt;p&gt;Electron 主进程与渲染进程通信要点...&lt;/p&gt;&lt;p&gt;常见坑：&lt;/p&gt;</content>
  </entry>

  <entry>
    <id>https://www.cnblogs.com/abc/p/1111111.html</id>
    <title type="text">RSS 2.0 兼容测试：description 字段</title>
    <link>https://www.cnblogs.com/abc/p/1111111.html</link>
    <pubDate>Sun, 22 Jun 2026 05:00:00 +0800</pubDate>
    <dc:creator xmlns:dc="http://purl.org/dc/elements/1.1/">老王</dc:creator>
    <category term="RSS"/>
    <description><![CDATA[<p>这是 RSS 2.0 格式的 description 字段正文</p>]]></description>
  </entry>
</feed>`

const items = parseFeed(SAMPLE)
console.log(`解析到 ${items.length} 条\n`)
let ok = true
items.forEach((it, i) => {
  const tag = (n: string) => (it as Record<string, unknown>)[n] ? '✓' : '✗'
  console.log(`#${i + 1}`)
  console.log(`  title     ${tag('title')} ${it.title}`)
  console.log(`  link      ${tag('link')} ${it.link}`)
  console.log(`  content   ${tag('content')} (${it.content.length} chars) ${it.content.slice(0, 60)}...`)
  console.log(`  published ${tag('published')} ${it.published}`)
  console.log(`  author    ${tag('author')} ${it.author}`)
  console.log(`  tags      ${it.categories.length ? '✓' : '✗'} [${it.categories.join(', ')}]`)
  console.log()
  if (!it.title || !it.link || !it.content || !it.published || !it.author || !it.categories.length) {
    ok = false
  }
})

console.log(ok ? '✓ 全部字段抽取正确' : '✗ 有字段缺失')
process.exit(ok ? 0 : 1)