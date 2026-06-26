// 微博 TikHub 适配器 map* 验证：优先用 probe-out 真实样本，缺失则回退合成数据。
// 用 tsx 直跑：npx tsx scripts/test-weibo-map.ts

import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { mapSearchPosts, mapPostDetail } from '../src/main/services/collect/tikhub/weibo'
import type { HotItem } from '../src/main/services/collect/types'

let pass = 0
let fail = 0
function check(name: string, ok: boolean, detail?: string): void {
  console.log(`[${ok ? '✓' : '✗'}] ${name}${detail ? `  ${detail}` : ''}`)
  if (ok) pass++
  else fail++
}

const OUT = join(__dirname, 'probe-out')
const load = (f: string): any => (existsSync(join(OUT, f)) ? JSON.parse(readFileSync(join(OUT, f), 'utf8')) : null)

// ---------- mapSearchPosts（真实样本优先）----------
const searchRaw = load('weibo-search_weibo.json')
if (searchRaw) {
  // client.get 返回 body.data；样本文件是完整响应，故取 .data 模拟。
  const items = mapSearchPosts(searchRaw.data, '总书记引领强国之路')
  check('真实搜索样本解析出博文', items.length > 0, `got ${items.length}`)
  const withId = items.every((i) => i.statusId && /^\d+$/.test(i.statusId))
  check('每条都有字符串 statusId', withId)
  const long = items.find((i) => i.prefetched?.content_status === 'partial')
  check('长文标 partial(待详情补全)', !!long, long ? `如 ${long.statusId}` : '无长文')
  const hasTime = items.every((i) => i.prefetched?.published_at)
  check('created_at 全部解析为 ISO 时间', hasTime, items[0]?.prefetched?.published_at ?? '')
  check('url 为 m.weibo.cn/detail/<mid>', items[0]?.url.startsWith('https://m.weibo.cn/detail/'))
} else {
  console.log('(跳过真实搜索样本：probe-out/weibo-search_weibo.json 不存在)')
}

// ---------- mapPostDetail（真实样本优先）----------
const detailRaw = load('weibo-post_detail.json')
if (detailRaw) {
  const item: HotItem = {
    title: '',
    url: 'https://m.weibo.cn/detail/5312932440442277',
    rank: 1,
    topic: '总书记引领强国之路',
    statusId: '5312932440442277'
  }
  const post = mapPostDetail(item, detailRaw.data) // 同上取 .data 模拟 client.get 返回
  check('详情取到全文(>200字)', post.content.length > 200, `${post.content.length}字`)
  check('详情有发布时间', !!post.published_at, post.published_at ?? '')
  check('详情 content_status=full', post.content_status === 'full')
} else {
  console.log('(跳过真实详情样本：probe-out/weibo-post_detail.json 不存在)')
}

// ---------- 合成兜底：短文不标 partial、无 mid 被过滤 ----------
const synthetic = {
  data: {
    cards: [
      { mblog: { mid: '111', text: '一条完整短博文内容。', isLongText: false, created_at: 'Tue Jun 23 11:00:00 +0800 2026', user: { screen_name: '甲' } } },
      { mblog: { text: '没有 mid 应被过滤', isLongText: false } },
      { card_group: [{ mblog: { mid: '222', text: '<a>嵌套在 card_group 的博文</a>', isLongText: false, user: { screen_name: '乙' } } }] }
    ]
  }
}
const syn = mapSearchPosts(synthetic.data, '测试')
check('合成：过滤无 mid，保留 2 条', syn.length === 2, `got ${syn.length}`)
check('合成：短文标 full', syn[0]?.prefetched?.content_status === 'full')
check('合成：card_group 内博文也提取', syn.some((i) => i.statusId === '222'))

console.log(`\n${pass} 通过 / ${fail} 失败`)
process.exit(fail === 0 ? 0 : 1)
