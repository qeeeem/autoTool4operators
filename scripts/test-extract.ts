// 通用网页正文提取验证：拉取一个真实网页，看 Readability 抽出的标题、正文、canonical、发布时间。
// 用 tsx 直跑：npx tsx scripts/test-extract.ts

import { extractArticle } from '../src/main/services/collect/extract/web'

const urls = [
  // 极简静态页，永远可用
  'https://example.com/',
  // 知乎某条问题（看是否能从 question 页抽出 body）
  'https://www.zhihu.com/question/19550224'
]

async function main() {
  for (const url of urls) {
    console.log(`\n=== ${url} ===`)
    try {
      const r = await extractArticle(url)
      if (!r) {
        console.log('✗ 抽取失败或正文为空')
        continue
      }
      console.log(`title:    ${r.title}`)
      console.log(`url:      ${r.canonicalUrl}`)
      console.log(`author:   ${r.account || '(无)'}`)
      console.log(`pubAt:    ${r.publishedAt || '(无)'}`)
      console.log(`content:  ${r.content.length} chars`)
      console.log(`preview:  ${r.content.slice(0, 120).replace(/\n/g, ' / ')}...`)
    } catch (e) {
      console.log('✗ 抛错：', (e as Error).message)
    }
  }
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})