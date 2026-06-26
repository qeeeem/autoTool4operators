// 内嵌 JSON 提取器验证：合成头条等强 JS 站的几种内嵌结构，测 extractFromEmbeddedJson +
// extractArticle 的内嵌兜底。用 tsx 直跑：npx tsx scripts/test-embedded.ts

import { extractFromEmbeddedJson } from '../src/main/services/collect/extract/embedded'

let pass = 0
let fail = 0
function check(name: string, ok: boolean, detail?: string): void {
  console.log(`[${ok ? '✓' : '✗'}] ${name}${detail ? `  ${detail}` : ''}`)
  if (ok) pass++
  else fail++
}

const longBody = '这是一篇头条文章的正文内容。'.repeat(20) // ~260 字

// ① 头条 PC 文章页常见：window._ROUTER_DATA，正文嵌在 …articleInfo.content（HTML）
const routerData = `
<!DOCTYPE html><html><head><title>壳</title></head><body>
<div id="root"></div>
<script>window._ROUTER_DATA = ${JSON.stringify({
  loaderData: {
    article: {
      articleInfo: {
        title: '小米 SU7 续航实测全记录',
        content: `<p>${longBody}</p><p>第二段补充说明。</p>`,
        create_time: 1782099016,
        media_name: '某科技媒体'
      }
    }
  }
})};</script>
</body></html>`
const a = extractFromEmbeddedJson(routerData)
check('_ROUTER_DATA 提取到正文', !!a && a.content.length > 200, a ? `${a.content.length}字` : 'null')
check('_ROUTER_DATA 标题', a?.title === '小米 SU7 续航实测全记录', a?.title)
check('_ROUTER_DATA 时间(秒→ISO)', a?.publishedAt === new Date(1782099016 * 1000).toISOString())
check('_ROUTER_DATA 作者', a?.account === '某科技媒体', a?.account)

// ② 字节系 H5：RENDER_DATA 是 URL-encoded JSON
const renderObj = { data: { detail: { title: 'H5 标题', contentText: longBody, publishTime: '2026-06-22T10:00:00+08:00' } } }
const renderData = `<html><body><script id="RENDER_DATA" type="application/json">${encodeURIComponent(
  JSON.stringify(renderObj)
)}</script></body></html>`
const b = extractFromEmbeddedJson(renderData)
check('RENDER_DATA(URL-encoded) 提取正文', !!b && b.content.length > 200, b ? `${b.content.length}字` : 'null')

// ③ __NEXT_DATA__ 通用 SSR 框架
const nextData = `<html><body><script id="__NEXT_DATA__" type="application/json">${JSON.stringify({
  props: { pageProps: { article: { headline: 'Next 文章', body: longBody } } }
})}</script></body></html>`
const c = extractFromEmbeddedJson(nextData)
check('__NEXT_DATA__ 提取正文', !!c && c.content.length > 200)

// ④ 取最长正文：多个候选里挑正文最长的
const multi = `<html><body>
<script id="__NEXT_DATA__">${JSON.stringify({ a: { text: '短摘要。' } })}</script>
<script>window._ROUTER_DATA = ${JSON.stringify({ x: { content: longBody } })};</script>
</body></html>`
const d = extractFromEmbeddedJson(multi)
check('多候选取最长正文', !!d && d.content.length > 200)

// ⑤ 无内嵌正文 / 正文过短 → null（不误报）
check('无内嵌返回 null', extractFromEmbeddedJson('<html><body><p>纯静态</p></body></html>') === null)
check('正文过短返回 null', extractFromEmbeddedJson(`<script>window._ROUTER_DATA={"a":{"content":"太短"}}</script>`) === null)

console.log(`\n${pass} 通过 / ${fail} 失败`)
process.exit(fail === 0 ? 0 : 1)
