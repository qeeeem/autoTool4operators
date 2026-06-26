// 敏感词替换逻辑回归测试（applyReplacements / pickReplacement）
// 不调用 check51 API；纯本地逻辑验证
// node --experimental-strip-types scripts/test-sensitive-word.ts

type ReplacementStrategy =
  | 'userWord'
  | 'teamWord'
  | 'tongYin'
  | 'english'
  | 'partPinYin'
  | 'shortPinYin'
  | 'emoji'
  | 'symbolSegmentation'
  | 'huoXingWen'
  | 'firstStar'
  | 'allStar'

interface RiskItem {
  title: string
  type: string
  reason?: string
  userWord?: string
  teamWord?: string
  tongYin?: string
  english?: string
  partPinYin?: string
  shortPinYin?: string
  symbolSegmentation?: string
  huoXingWen?: string
  emoji?: string
  firstStar?: string
  allStar?: string
}

function pickReplacement(hit: RiskItem, strategy: ReplacementStrategy[]): string {
  for (const key of strategy) {
    const v = hit[key]
    if (typeof v === 'string' && v.trim()) return v.trim()
  }
  return ''
}

function applyReplacements(
  text: string,
  riskList: RiskItem[],
  strategy: ReplacementStrategy[]
): { text: string; replacedCount: number; skippedHits: RiskItem[] } {
  let out = text
  let replaced = 0
  const skipped: RiskItem[] = []
  const sorted = [...riskList].sort((a, b) => b.title.length - a.title.length)
  for (const hit of sorted) {
    const replaceWith = pickReplacement(hit, strategy)
    if (!replaceWith) {
      skipped.push(hit)
      continue
    }
    if (out.includes(hit.title)) {
      out = out.split(hit.title).join(replaceWith)
      replaced++
    }
  }
  return { text: out, replacedCount: replaced, skippedHits: skipped }
}

const STRATEGY: ReplacementStrategy[] = [
  'userWord',
  'teamWord',
  'tongYin',
  'english',
  'partPinYin',
  'shortPinYin',
  'symbolSegmentation',
  'huoXingWen',
  'emoji',
  'firstStar',
  'allStar'
]

const cases: { name: string; input: string; risks: RiskItem[]; expectText: string; expectReplaced: number; expectSkipped?: number }[] = [
  {
    name: 'userWord 命中 → 用 userWord',
    input: '本店绝对最优惠，赶紧来',
    risks: [
      { title: '最', type: '禁用词', userWord: '非常', teamWord: '', tongYin: '醉', english: 'most' }
    ],
    expectText: '本店绝对非常优惠，赶紧来',
    expectReplaced: 1
  },
  {
    name: 'userWord 空 → fallback tongYin',
    input: '信息爆炸时代',
    risks: [
      { title: '爆炸', type: '禁用词', userWord: '', teamWord: '', tongYin: '堡扎' }
    ],
    expectText: '信息堡扎时代',
    expectReplaced: 1
  },
  {
    name: 'userWord/tongYin 都空 → fallback firstStar',
    input: '爆炸新闻',
    risks: [
      { title: '爆炸', type: '禁用词', userWord: '', teamWord: '', tongYin: '', firstStar: '*炸' }
    ],
    expectText: '*炸新闻',
    expectReplaced: 1
  },
  {
    name: '所有候选空 → 跳过 + 计入 skipped',
    input: '爆炸新闻',
    risks: [{ title: '爆炸', type: '禁用词' }],
    expectText: '爆炸新闻',
    expectReplaced: 0,
    expectSkipped: 1
  },
  {
    name: '同一词出现多次，全部替换',
    input: '爆炸！爆炸！爆炸！',
    risks: [{ title: '爆炸', type: '禁用词', tongYin: '堡扎' }],
    expectText: '堡扎！堡扎！堡扎！',
    expectReplaced: 1
  },
  {
    name: '多词命中不同替换',
    input: '最优惠+百分百上岸',
    risks: [
      { title: '最', type: '敏感词', tongYin: '醉' },
      { title: '百分百', type: '禁用词', tongYin: '百粉百' }
    ],
    expectText: '醉优惠+百粉百上岸',
    expectReplaced: 2
  },
  {
    name: '长词优先替换（避免连锁）',
    input: '爆炸新闻很多',
    risks: [
      { title: '爆', type: '禁用词', tongYin: '抱' },
      { title: '爆炸', type: '禁用词', tongYin: '堡扎' }
    ],
    expectText: '堡扎新闻很多',
    expectReplaced: 1
  },
  {
    name: '命中词不在文本里 → 不替换但不算 skipped',
    input: '今天天气好',
    risks: [{ title: '爆炸', type: '禁用词', tongYin: '堡扎' }],
    expectText: '今天天气好',
    expectReplaced: 0
  },
  {
    name: '空 riskList',
    input: '随便什么',
    risks: [],
    expectText: '随便什么',
    expectReplaced: 0
  },
  {
    name: 'emoji 兜底',
    input: '限时秒杀',
    risks: [
      { title: '秒杀', type: '禁用词', userWord: '', teamWord: '', tongYin: '', emoji: '⚡' }
    ],
    expectText: '限时⚡',
    expectReplaced: 1
  }
]

let pass = 0, fail = 0
for (const c of cases) {
  const r = applyReplacements(c.input, c.risks, STRATEGY)
  if (r.text !== c.expectText) {
    console.log(`❌ [${c.name}] 文本不符`)
    console.log(`   期望: ${c.expectText}`)
    console.log(`   实际: ${r.text}`)
    fail++
    continue
  }
  if (r.replacedCount !== c.expectReplaced) {
    console.log(`❌ [${c.name}] 替换次数不符：期望 ${c.expectReplaced}，实际 ${r.replacedCount}`)
    fail++
    continue
  }
  if (c.expectSkipped !== undefined && r.skippedHits.length !== c.expectSkipped) {
    console.log(`❌ [${c.name}] skipped 数不符：期望 ${c.expectSkipped}，实际 ${r.skippedHits.length}`)
    fail++
    continue
  }
  console.log(`✅ [${c.name}] replaced=${r.replacedCount} skipped=${r.skippedHits.length}`)
  pass++
}
console.log(`\n${pass} pass / ${fail} fail`)
process.exit(fail ? 1 : 0)