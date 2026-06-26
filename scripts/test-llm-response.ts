// 回归测试：parseLlmResponse 多格式解析
// node --experimental-strip-types scripts/test-llm-response.ts

// 复制 index.ts 里的解析函数到本地（避免依赖 Electron runtime）
// 复制 index.ts 里的解析函数到本地（避免依赖 Electron runtime）
type GenItem = { title: string; content: string; tags: string[] }

function stripMarkdownFence(text: string): string {
  return text
    .replace(/^\s*```(?:json|JSON)?\s*\n?/, '')
    .replace(/\n?\s*```\s*$/, '')
    .trim()
}

function stripThinkingBlocks(text: string): string {
  return text
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/<thinking>[\s\S]*?<\/thinking>/gi, '')
    .replace(/\[思考\][\s\S]*?\[\/思考\]/g, '')
    .replace(/【思考】[\s\S]*?【\/思考】/g, '')
    .trim()
}

function salvageMarkdownPosts(text: string): GenItem[] {
  const out: GenItem[] = []
  const blocks = text.split(/(?:\*\*Post\s*\d+[：:]\*\*|\*\*标题[：:]\*\*|标题\s*[：:])/i)
  for (const blk of blocks) {
    const titleM = blk.match(/(?:标题|title)\s*[：:]\s*([^\n]+)/i)
    const contentM = blk.match(/(?:内容|正文|content)\s*[：:]\s*([\s\S]+?)(?=\n\s*(?:标签|tags|标题|title|内容|正文|Post\s*\d+|$))/i)
    const tagsM = blk.match(/(?:标签|tags)\s*[：:]\s*([^\n]+)/i)
    if (!titleM && !contentM) continue
    const title = (titleM?.[1] ?? '').trim().replace(/[*#`]+/g, '')
    const content = (contentM?.[1] ?? '').trim().replace(/[*#`]+/g, '')
    const tagsRaw = tagsM?.[1] ?? ''
    const tags = tagsRaw
      .split(/[、，,\s]+/)
      .map((t) => t.replace(/[#*`]+/g, '').trim())
      .filter(Boolean)
    if (!title && !content) continue
    out.push({ title, content, tags })
  }
  return out
}

function extractFirstBalancedJson(text: string): string | null {
  let start = -1
  const stack: ('{' | '[')[] = []
  let inString = false
  let escape = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (escape) {
      escape = false
      continue
    }
    if (inString) {
      if (ch === '\\') escape = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') {
      inString = true
      continue
    }
    if (ch === '{' || ch === '[') {
      if (stack.length === 0) start = i
      stack.push(ch)
    } else if (ch === '}' || ch === ']') {
      const top = stack[stack.length - 1]
      if (!top) return null
      if ((top === '{' && ch !== '}') || (top === '[' && ch !== ']')) return null
      stack.pop()
      if (stack.length === 0) return text.slice(start, i + 1)
    }
  }
  return null
}

function normalizeParsed(v: unknown, expected: number): GenItem[] {
  const arr: unknown[] = Array.isArray(v)
    ? v
    : Array.isArray((v as { items?: unknown[] })?.items)
      ? ((v as { items: unknown[] }).items)
      : []
  return arr
    .map((it): GenItem | null => {
      if (!it || typeof it !== 'object') return null
      const o = it as Record<string, unknown>
      const title = String(o['title'] ?? '').trim()
      const content = String(o['content'] ?? '').trim()
      const tagsRaw = o['tags']
      const tags = Array.isArray(tagsRaw)
        ? tagsRaw.map((t) => String(t).trim()).filter(Boolean)
        : []
      if (!title && !content) return null
      return { title, content, tags }
    })
    .filter((x): x is GenItem => x !== null)
    .slice(0, expected)
}

function parseLlmResponse(raw: string, expected: number): GenItem[] {
  const text = raw.trim()
  if (!text) throw new Error('LLM 响应为空')
  const tryParse = (s: string): GenItem[] | null => {
    try {
      const v = JSON.parse(s)
      return normalizeParsed(v, expected)
    } catch {
      return null
    }
  }
  const strippedThinking = stripThinkingBlocks(text)
  const direct = tryParse(strippedThinking)
  if (direct) return direct
  const stripped = stripMarkdownFence(strippedThinking)
  if (stripped !== strippedThinking) {
    const fromStripped = tryParse(stripped)
    if (fromStripped) return fromStripped
    const balancedInStripped = extractFirstBalancedJson(stripped)
    if (balancedInStripped) {
      const r = tryParse(balancedInStripped)
      if (r) return r
    }
  }
  const balanced = extractFirstBalancedJson(strippedThinking)
  if (balanced) {
    const r = tryParse(balanced)
    if (r) return r
  }
  const firstBrace = strippedThinking.indexOf('{')
  const lastBrace = strippedThinking.lastIndexOf('}')
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    const slice = strippedThinking.slice(firstBrace, lastBrace + 1)
    const r = tryParse(slice)
    if (r) return r
  }
  const salvaged = salvageMarkdownPosts(strippedThinking)
  if (salvaged.length > 0) return salvaged.slice(0, expected)
  throw new Error('LLM 响应未找到合法 JSON')
}

const cases: { name: string; input: string; expectCount: number; expectThrow?: boolean }[] = [
  {
    name: '纯对象 {"items":[...]}',
    input: JSON.stringify({
      items: [
        { title: 't1', content: 'c1', tags: ['a'] },
        { title: 't2', content: 'c2', tags: ['b'] }
      ]
    }),
    expectCount: 2
  },
  {
    name: '纯数组 [...]',
    input: JSON.stringify([
      { title: 't1', content: 'c1', tags: ['a'] },
      { title: 't2', content: 'c2', tags: ['b'] }
    ]),
    expectCount: 2
  },
  {
    name: '```json 包裹',
    input:
      '```json\n' +
      JSON.stringify({ items: [{ title: 't1', content: 'c1', tags: ['a'] }] }) +
      '\n```',
    expectCount: 1
  },
  {
    name: '``` 无语言标记',
    input:
      '```\n' +
      JSON.stringify([{ title: 't1', content: 'c1', tags: ['a'] }]) +
      '\n```',
    expectCount: 1
  },
  {
    name: '前有 prose + JSON',
    input:
      '好的，这是结果：\n' +
      JSON.stringify({ items: [{ title: 't1', content: 'c1', tags: ['a'] }] }) +
      '\n希望对你有帮助',
    expectCount: 1
  },
  {
    name: '后有 prose + JSON',
    input:
      'Here is:\n' +
      JSON.stringify([{ title: 't1', content: 'c1', tags: ['a'] }]),
    expectCount: 1
  },
  {
    name: '嵌套对象 + 字符串内含花括号',
    input: JSON.stringify({
      items: [
        {
          title: '爆款标题',
          content: '正文里有 {花括号} 和 [方括号] 不应被切断',
          tags: ['a', 'b"with quote"']
        }
      ]
    }),
    expectCount: 1
  },
  {
    name: '截断 JSON（应抛错）',
    input:
      '{"items":[{"title":"t1","content":"c1","tags":["a"]},{"title":"t2","con',
    expectCount: 0,
    expectThrow: true
  },
  {
    name: '纯文本（应抛错）',
    input: '我无法生成内容',
    expectCount: 0,
    expectThrow: true
  },
  {
    name: '空字符串（应抛错）',
    input: '',
    expectCount: 0,
    expectThrow: true
  },
  {
    name: '顶层多个 JSON 对象，只取第一个',
    input:
      JSON.stringify({ items: [{ title: 'first', content: 'c1', tags: [] }] }) +
      '\n' +
      JSON.stringify({ items: [{ title: 'second', content: 'c2', tags: [] }] }),
    expectCount: 1
  },
  {
    name: 'JSON 后再带 ``` 但没有起始 fence',
    input:
      JSON.stringify([{ title: 't1', content: 'c1', tags: [] }]) +
      '\n```',
    expectCount: 1
  },
  {
    name: '<think> 包裹 + 内含 JSON',
    input:
      '<think>\nLet me think...\nNeed to generate 6 posts.\n</think>\n' +
      JSON.stringify({ items: [{ title: 't1', content: 'c1', tags: ['a'] }] }),
    expectCount: 1
  },
  {
    name: '<think> 包整段 prose（无 JSON）',
    input:
      '<think>\nPlan: write 6 posts about job.\n</think>\n\n**Post 1:**\n内容:\n很多姐妹问义齿行业怎么样\n其实挺好\n评论区告诉我\n标签: 求职 招聘',
    expectCount: 1
  },
  {
    name: 'thinking 全程包裹 + 末尾带 JSON',
    input:
      '<think>\nDeep thinking here...\nMultiple lines...\n</think>\n```json\n{"items":[{"title":"inside","content":"c","tags":["x"]}]}\n```',
    expectCount: 1
  },
  {
    name: '纯 markdown prose 救回（实测 M3 输出风格）',
    input:
      '**Post 1:**\n内容:\n姐妹们看到这个岗位就冲\n月薪8000-10000\n评论区扣 1\n标签: 求职 招聘\n\n**Post 2:**\n内容:\n医疗器械体系工程师值不值得入\n这家公司给到 8k-1w\n评论区告诉我\n标签: 医疗器械 求职',
    expectCount: 2
  },
  {
    name: '嵌套 thinking + 混 markdown（不抛错，能救多少救多少）',
    input:
      '<think>\nouter\n<thinking>\ninner\n</thinking>\nstill thinking\n</think>\n**Post 1:**\n内容:\n一段内容\n标签: tag1 tag2',
    expectCount: 1
  }
]

let pass = 0, fail = 0
for (const c of cases) {
  try {
    const out = parseLlmResponse(c.input, 6)
    if (c.expectThrow) {
      console.log(`❌ [${c.name}] 期望抛错但成功解析到 ${out.length} 条`)
      fail++
      continue
    }
    if (out.length !== c.expectCount) {
      console.log(`❌ [${c.name}] 期望 ${c.expectCount} 条，实际 ${out.length} 条`)
      console.log('   ', JSON.stringify(out))
      fail++
      continue
    }
    console.log(`✅ [${c.name}] 解析到 ${out.length} 条`)
    pass++
  } catch (e) {
    if (c.expectThrow) {
      console.log(`✅ [${c.name}] 正确抛错：${(e as Error).message}`)
      pass++
    } else {
      console.log(`❌ [${c.name}] 不应抛错：${(e as Error).message}`)
      fail++
    }
  }
}
console.log(`\n${pass} pass / ${fail} fail`)
process.exit(fail ? 1 : 0)