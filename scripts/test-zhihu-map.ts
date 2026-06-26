// 知乎 TikHub 适配器 map* 验证：mapHotList 用「基于真实结构的合成」（重点测大整数精度），
// mapAnswerDetail 优先用 probe-out 真实样本。用 tsx 直跑：npx tsx scripts/test-zhihu-map.ts

import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { mapHotList, mapAnswerDetail } from '../src/main/services/collect/tikhub/zhihu'
import type { HotItem } from '../src/main/services/collect/types'

let pass = 0
let fail = 0
function check(name: string, ok: boolean, detail?: string): void {
  console.log(`[${ok ? '✓' : '✗'}] ${name}${detail ? `  ${detail}` : ''}`)
  if (ok) pass++
  else fail++
}

// ---------- mapHotList：核心测大整数 question_id 精度 ----------
// 真实热榜条目结构：card_id 是完整字符串 id，target.id 是 JSON.parse 丢精度的 number。
const hotReal = {
  data: [
    {
      type: 'hot_list_feed',
      card_id: 'Q_2052352706862388110', // 完整 id（字符串）
      target: {
        id: 2052352706862388200, // ⚠ 丢精度的 number（…388110→…388200），绝不能用
        title: '如何看待懂车帝直播测试小米 SU7 和尚界 Z7 续航？',
        url: 'https://api.zhihu.com/questions/2052352706862388110',
        type: 'question'
      }
    }
  ]
}
const h = mapHotList(hotReal)
check('热榜解析出 1 条', h.length === 1)
check(
  'questionId 用 card_id 完整 id（非丢精度 target.id）',
  h[0]?.questionId === '2052352706862388110',
  `got ${h[0]?.questionId}`
)
check(
  'url 构造为规范 web 问题页',
  h[0]?.url === 'https://www.zhihu.com/question/2052352706862388110',
  `got ${h[0]?.url}`
)

// 回退：无 card_id 时从 url（api 域名 /questions/ 复数）提取
const hotNoCard = { data: [{ target: { title: 'T', url: 'https://api.zhihu.com/questions/123456' } }] }
check('无 card_id 时从 url 提取 id', mapHotList(hotNoCard)[0]?.questionId === '123456')

// 脏数据过滤
check('脏数据过滤为空', mapHotList({ data: [{ foo: 1 }] }).length === 0)

// ---------- mapAnswerDetail：真实样本优先 ----------
const item: HotItem = {
  title: '如何看待懂车帝直播测试小米 SU7 和尚界 Z7 续航？',
  url: 'https://www.zhihu.com/question/2052352706862388110',
  rank: 1,
  topic: '续航测试',
  questionId: '2052352706862388110'
}
const OUT = join(__dirname, 'probe-out')
const ansFile = join(OUT, 'zhihu-question_answers.json')
if (existsSync(ansFile)) {
  const raw = JSON.parse(readFileSync(ansFile, 'utf8'))
  const post = mapAnswerDetail(item, raw.data) // client.get 返回 body.data
  check('真实问答取到正文(>200字)', post.content.length > 200, `${post.content.length}字`)
  check('账号取自 target.author.name', !!post.account, `account="${post.account}"`)
  check('发布时间解析为 ISO', !!post.published_at, post.published_at ?? '')
  check('content_status=full', post.content_status === 'full')
} else {
  console.log('(跳过真实问答样本：probe-out/zhihu-question_answers.json 不存在)')
}

// ---------- mapAnswerDetail：合成兜底（target 包装 + Top3 截断）----------
const synth = {
  data: [
    { target: { content: '回答一正文。', author: { name: '答主甲' }, created_time: 1782113679, question: { title: '问题X' } } },
    { target: { content: '回答二正文。', author: { name: '答主乙' } } },
    { target: { content: '回答三正文。', author: { name: '答主丙' } } },
    { target: { content: '回答四不应进正文。', author: { name: '答主丁' } } }
  ]
}
const p = mapAnswerDetail({ ...item, title: '' }, synth)
check('合成：拼 Top3 回答', p.content.includes('回答一') && p.content.includes('回答三'))
check('合成：第4条被截断', !p.content.includes('回答四'))
check('合成：account=首条作者', p.account === '答主甲')
check('合成：title 回退 target.question.title', p.title === '问题X', `got "${p.title}"`)

console.log(`\n${pass} 通过 / ${fail} 失败`)
process.exit(fail === 0 ? 0 : 1)
