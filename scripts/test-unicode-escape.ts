// 单元测试：unicodeEscape — check51 content 字段要求的字面 \\uXXXX 转义
// node --experimental-strip-types scripts/test-unicode-escape.ts

function unicodeEscape(s: string): string {
  let out = ''
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]
    const code = s.charCodeAt(i)
    if (code === 0x08) { out += '\\b'; continue }
    if (code === 0x09) { out += '\\t'; continue }
    if (code === 0x0a) { out += '\\n'; continue }
    if (code === 0x0c) { out += '\\f'; continue }
    if (code === 0x0d) { out += '\\r'; continue }
    if (ch === '"') { out += '\\"'; continue }
    if (ch === '\\') { out += '\\\\'; continue }
    if (code >= 0xdc00 && code <= 0xdfff) continue
    if (code >= 0xd800 && code <= 0xdbff) {
      const cp = s.codePointAt(i)
      if (cp !== undefined && cp > 0xffff) {
        const hi = 0xd800 + ((cp - 0x10000) >> 10)
        const lo = 0xdc00 + ((cp - 0x10000) & 0x3ff)
        out += '\\u' + hi.toString(16).padStart(4, '0')
        out += '\\u' + lo.toString(16).padStart(4, '0')
        i++
        continue
      }
    }
    if (code <= 0x7f) {
      out += ch
    } else {
      out += '\\u' + code.toString(16).padStart(4, '0')
    }
  }
  return out
}

const cases: { name: string; input: string; expect: string }[] = [
  {
    name: '纯中文',
    input: '你好',
    expect: '\\u4f60\\u597d'
  },
  {
    name: '中英混合',
    input: 'hi 你好 world',
    expect: 'hi \\u4f60\\u597d world'
  },
  {
    name: '纯 ASCII',
    input: 'hello world 123',
    expect: 'hello world 123'
  },
  {
    name: '空字符串',
    input: '',
    expect: ''
  },
  {
    name: 'emoji（surrogate pair）',
    input: '🎉',
    expect: '\\ud83c\\udf89'
  },
  {
    name: '中英标点混合',
    input: '「你好」hello',
    expect: '\\u300c\\u4f60\\u597d\\u300dhello'
  },
  {
    name: '换行 + 特殊符号',
    input: '限时秒杀\n🔥特价',
    expect: '\\u9650\\u65f6\\u79d2\\u6740\\n\\ud83d\\udd25\\u7279\\u4ef7'
  },
  {
    name: '岗位文案实战',
    input: '医疗器械体系工程师，8000-10000元/月',
    expect:
      '\\u533b\\u7597\\u5668\\u68b0\\u4f53\\u7cfb\\u5de5\\u7a0b\\u5e08\\uff0c8000-10000\\u5143/\\u6708'
  }
]

let pass = 0, fail = 0
for (const c of cases) {
  const got = unicodeEscape(c.input)
  if (got !== c.expect) {
    console.log(`❌ [${c.name}]`)
    console.log(`   期望: ${c.expect}`)
    console.log(`   实际: ${got}`)
    fail++
    continue
  }
  console.log(`✅ [${c.name}]`)
  console.log(`   ${got}`)
  pass++
}
console.log(`\n${pass} pass / ${fail} fail`)
process.exit(fail ? 1 : 0)