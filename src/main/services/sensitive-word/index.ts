// 敏感词检测（句无忧 check51.com）— 在 LLM 生成文案后做替换，避免平台审核失败。
//
// 流程：
// 1) LLM 生成 → 解析 → 通过本服务逐条 title+content 调 check51
// 2) check51 返回 riskList，每条带多种替换候选（userWord / teamWord / tongYin / english 等）
// 3) 按运营在配置里指定的「替换策略优先级」挑第一个非空的，replaceAll 替换
// 4) 把替换过的 title / content 写回；tags 不动；warnings 里写一条「N 处敏感词已替换」
//
// 不需要再调 LLM 改写 — 一次 API 调用同时拿到「命中位置」和「替换词」。

import { getConfig, setConfig } from '../config'

// ─────────────────────── 配置 ───────────────────────

export type ReplacementStrategy =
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

export interface SensitiveConfig {
  /** 是否启用（默认 false；用户填了 appid+secretKey 后手动开） */
  enabled: boolean
  /** 句无忧 appid（明文存本地） */
  appid: string
  /** 句无忧 secretKey（明文存本地） */
  secretKey: string
  /** 替换策略优先级顺序；依次尝试第一个非空候选 */
  replacementStrategy: ReplacementStrategy[]
  /** 是否走严格模式（detectMode=0）；false 走宽松（detectMode=1） */
  strictMode: boolean
  /** 请求超时（ms） */
  timeoutMs: number
}

const KEY = 'sensitive-word'

export const DEFAULT_SENSITIVE_CONFIG: SensitiveConfig = {
  enabled: false,
  appid: '',
  secretKey: '',
  // 优先级：个人词库 > 团队词库 > 同音字 > 英文 > 拼音 > ... > 打码
  replacementStrategy: [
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
  ],
  strictMode: true,
  timeoutMs: 30_000
}

export function getSensitiveConfig(): SensitiveConfig {
  const saved = getConfig<Partial<SensitiveConfig>>(KEY, {})
  // 数组要单独兜底（旧配置可能没这字段）
  const strategy = saved.replacementStrategy?.length
    ? saved.replacementStrategy
    : DEFAULT_SENSITIVE_CONFIG.replacementStrategy
  return {
    ...DEFAULT_SENSITIVE_CONFIG,
    ...saved,
    replacementStrategy: strategy
  }
}

export function setSensitiveConfig(patch: Partial<SensitiveConfig>): SensitiveConfig {
  const next = { ...getSensitiveConfig(), ...patch }
  setConfig(KEY, next)
  return next
}

// ─────────────────────── API 客户端 ───────────────────────

export interface RiskItem {
  title: string
  type: '禁用词' | '敏感词' | string
  reason?: string
  // 替换候选（按 strategy 顺序尝试）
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

export interface DetectResult {
  ok: boolean
  status: 1 | 2 | null // 1=pass, 2=fail（命中）
  topRiskStr: string
  lowRiskStr: string
  riskList: RiskItem[]
  contentLength: number
  /** 调用耗时（ms），用于 logging */
  elapsedMs: number
  /** 错误信息（ok=false 时） */
  error?: string
}

const DETECT_URL = 'https://api.check51.cn/api/word/detect-text'

/** 检测一段文本，返回命中列表；空配置或网络错都返回 ok=false */
export async function detectSensitive(text: string): Promise<DetectResult> {
  const cfg = getSensitiveConfig()
  const start = Date.now()
  if (!cfg.enabled) return blankResult(start, '未启用敏感词检测')
  if (!cfg.appid.trim() || !cfg.secretKey.trim()) {
    return blankResult(start, '未配置 appid / secretKey')
  }
  if (!text.trim()) return blankResult(start, '空文本')

  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), cfg.timeoutMs)
  try {
    const body = new URLSearchParams({
      appid: cfg.appid,
      secretKey: cfg.secretKey,
      // check51 要求 content 字段做「字面 Unicode 转义」（\\uXXXX），不是 URL 百分号编码。
      // URLSearchParams 默认 percent-encode 中文 → 服务端返 -1012。
      content: unicodeEscape(text),
      isCommonWord: 'true',
      detectMode: cfg.strictMode ? '0' : '1'
      // industryId / platformId / isDefined / isDefinedTeam 暂不传，使用默认
    })
    const res = await fetch(DETECT_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
      signal: ctrl.signal
    })
    const raw = await res.text()
    let json: {
      code?: string
      msg?: string
      data?: {
        status?: number
        topRiskStr?: string
        lowRiskStr?: string
        riskList?: RiskItem[]
        contentLength?: number
      }
    } | null = null
    try {
      json = raw ? JSON.parse(raw) : null
    } catch {
      return blankResult(start, `响应非 JSON：${raw.slice(0, 200)}`)
    }
    if (!json || json.code !== '0000') {
      return blankResult(start, `check51 返回错误：${json?.code} ${json?.msg ?? ''}`)
    }
    const d = json.data ?? {}
    return {
      ok: true,
      status: (d.status === 1 || d.status === 2 ? d.status : null),
      topRiskStr: d.topRiskStr ?? '',
      lowRiskStr: d.lowRiskStr ?? '',
      riskList: Array.isArray(d.riskList) ? d.riskList : [],
      contentLength: d.contentLength ?? text.length,
      elapsedMs: Date.now() - start
    }
  } catch (e) {
    const err = e as Error
    return blankResult(start, err.name === 'AbortError' ? '请求超时' : (err.message || '网络异常'))
  } finally {
    clearTimeout(timer)
  }
}

function blankResult(start: number, error: string): DetectResult {
  return {
    ok: false,
    status: null,
    topRiskStr: '',
    lowRiskStr: '',
    riskList: [],
    contentLength: 0,
    elapsedMs: Date.now() - start,
    error
  }
}

// ─────────────────────── 替换逻辑 ───────────────────────

export interface ReplaceResult {
  /** 替换后的新文本 */
  text: string
  /** 实际命中并完成替换的次数 */
  replacedCount: number
  /** 没替换的命中（所有候选都为空）— 仅日志用 */
  skippedHits: RiskItem[]
}

/**
 * 根据 riskList 把 text 里的每个敏感词替换成「第一个非空的候选」。
 * 注意：按 riskList 倒序替换（避免「堡扎」→「爆扎」后又被「爆扎」命中）。
 */
export function applyReplacements(
  text: string,
  riskList: RiskItem[],
  strategy: ReplacementStrategy[]
): ReplaceResult {
  let out = text
  let replaced = 0
  const skipped: RiskItem[] = []
  // 倒序避免连锁替换
  const sorted = [...riskList].sort((a, b) => b.title.length - a.title.length)
  for (const hit of sorted) {
    const replaceWith = pickReplacement(hit, strategy)
    if (!replaceWith) {
      skipped.push(hit)
      continue
    }
    if (out.includes(hit.title)) {
      // replaceAll（文本里可能多次出现同一敏感词）
      out = out.split(hit.title).join(replaceWith)
      replaced++
    }
  }
  return { text: out, replacedCount: replaced, skippedHits: skipped }
}

/** 按策略优先级挑第一个非空字符串 */
function pickReplacement(hit: RiskItem, strategy: ReplacementStrategy[]): string {
  for (const key of strategy) {
    const v = hit[key]
    if (typeof v === 'string' && v.trim()) return v.trim()
  }
  return ''
}

/**
 * 把字符串里所有非 ASCII 字符转成 \\uXXXX 字面转义。
 * check51 API 要求 content 字段做这种「字面 Unicode 转义」传输（不能是 URL 百分号编码），
 * 否则返 -1012「文字检测内容没有进行 unicode 编码」。
 *
 * BMP 字符 → \\uXXXX；BMP 外（如 emoji）→ surrogate pair \\uXXXX\\uXXXX；
 * 控制字符（\\n \\t \\r）、引号、反斜杠也跟着转义成 \\n \\t \\r \" \\\\。
 *
 * 例：
 *   unicodeEscape("你好")         → "\\u4f60\\u597d"
 *   unicodeEscape("hi")           → "hi"
 *   unicodeEscape("🎉")           → "\\ud83c\\udf89"  （surrogate pair）
 *   unicodeEscape("a\nb")         → "a\\nb"
 *
 * 注意：这是「字面」转义，最终 body 里看到的真的是 `\` + `u` + `XXXX`，
 * 不是已经被解析好的中文字符。
 */
export function unicodeEscape(s: string): string {
  let out = ''
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]
    const code = s.charCodeAt(i)
    // 控制字符：直接走 JSON 风格转义
    if (code === 0x08) { out += '\\b'; continue }
    if (code === 0x09) { out += '\\t'; continue }
    if (code === 0x0a) { out += '\\n'; continue }
    if (code === 0x0c) { out += '\\f'; continue }
    if (code === 0x0d) { out += '\\r'; continue }
    if (ch === '"') { out += '\\"'; continue }
    if (ch === '\\') { out += '\\\\'; continue }
    // low surrogate：跳过，由 high surrogate 整体处理
    if (code >= 0xdc00 && code <= 0xdfff) continue
    // BMP 外字符：整体转成一个 surrogate pair（high + low）
    if (code >= 0xd800 && code <= 0xdbff) {
      const cp = s.codePointAt(i)
      if (cp !== undefined && cp > 0xffff) {
        const hi = 0xd800 + ((cp - 0x10000) >> 10)
        const lo = 0xdc00 + ((cp - 0x10000) & 0x3ff)
        out += '\\u' + hi.toString(16).padStart(4, '0')
        out += '\\u' + lo.toString(16).padStart(4, '0')
        i++ // 跳过 low surrogate
        continue
      }
    }
    if (code <= 0x7f) {
      // ASCII 可打印字符不转义
      out += ch
    } else {
      // BMP 内的非 ASCII
      out += '\\u' + code.toString(16).padStart(4, '0')
    }
  }
  return out
}

// ─────────────────────── 一站式：检测 + 替换 ───────────────────────

export interface CheckAndReplaceResult {
  replaced: { title: string; content: string }
  detect: DetectResult
  replace: ReplaceResult
}

/** 一站式：对一条 GeneratedItem 做敏感词检测 + 替换，返回新对象 */
export async function checkAndReplace(
  title: string,
  content: string
): Promise<CheckAndReplaceResult> {
  const cfg = getSensitiveConfig()
  // 拼接做一次检测（运营更在意命中位置，标题+正文都打码就行）
  const combined = `${title}\n${content}`
  const detect = await detectSensitive(combined)
  if (!detect.ok || detect.riskList.length === 0) {
    return {
      replaced: { title, content },
      detect,
      replace: { text: combined, replacedCount: 0, skippedHits: [] }
    }
  }
  // 对 combined 做替换，然后按换行切开回 title / content（标题行一般在第一行）
  const rep = applyReplacements(combined, detect.riskList, cfg.replacementStrategy)
  const idx = rep.text.indexOf('\n')
  const newTitle = idx === -1 ? title : rep.text.slice(0, idx)
  const newContent = idx === -1 ? content : rep.text.slice(idx + 1)
  return {
    replaced: { title: newTitle, content: newContent },
    detect,
    replace: rep
  }
}