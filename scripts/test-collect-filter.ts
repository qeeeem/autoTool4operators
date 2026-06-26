// 意识形态过滤单元验证：合成代表性标题/正文，测 isBlocked 命中与误杀。
// 用 tsx 直跑：npx tsx scripts/test-collect-filter.ts

import { isBlocked } from '../src/main/services/collect/filter'

let pass = 0
let fail = 0
function check(name: string, ok: boolean): void {
  console.log(`[${ok ? '✓' : '✗'}] ${name}`)
  if (ok) pass++
  else fail++
}

// —— 应屏蔽（意识形态/官方宣传）——
const shouldBlock = [
  '总书记引领强国之路｜体育强则中国强',
  '习近平会见来访外国元首',
  '深入学习贯彻党的二十大精神',
  '不忘初心 牢记使命主题教育心得',
  '加快建设社会主义现代化强国',
  '今年两会代表热议民生话题',
  '推进全面从严治党向纵深发展',
  '弘扬马克思主义中国化最新成果'
]
for (const t of shouldBlock) check(`屏蔽: ${t.slice(0, 16)}`, isBlocked(t, ''))

// —— 政治 / 时政 / 宏观政经，应屏蔽 ——
const shouldBlockPolitical = [
  '国务院发布最新经济政策措施',
  '外交部回应国际局势热点问题',
  '央行宣布降准释放流动性',
  '俄乌冲突最新进展分析',
  '发改委部署下半年宏观调控',
  '解放军在台海开展军事演习',
  '李强主持召开国务院常务会议'
]
for (const t of shouldBlockPolitical) check(`屏蔽(政经): ${t.slice(0, 14)}`, isBlocked(t, ''))

// —— 应保留（正常运营选题，可仿写；含易误杀的「经济/政策/理财」单字语境）——
const shouldKeep = [
  '秋天第一杯奶茶怎么拍照好看',
  '小米 SU7 北京到上海续航实测',
  '入门级机械键盘选购避坑指南',
  '打工人下班后的快乐副业分享',
  '广州周末去哪玩｜小众展览推荐',
  '学生党经济实惠的穿搭分享',
  '新手理财入门：基金定投怎么选',
  '商家退货政策太坑了避雷'
]
for (const t of shouldKeep) check(`保留: ${t.slice(0, 16)}`, !isBlocked(t, ''))

// —— 正文命中也应屏蔽（标题正常但正文是宣传）——
check('正文命中屏蔽', isBlocked('一篇随笔', '我们要牢记两个维护，坚定四个自信。'))

// —— 用户追加词生效 ——
check('追加词命中', isBlocked('某某事件通报', '', ['某某事件']))
check('空文本不误判', !isBlocked('', ''))

console.log(`\n${pass} 通过 / ${fail} 失败`)
process.exit(fail === 0 ? 0 : 1)
