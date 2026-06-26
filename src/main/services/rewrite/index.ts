import { randomUUID } from 'crypto'
import { logError, logEvent } from '../errlog'
import { listPostsByIds, type PostRow } from '../collect/repository'
import { getRewriteConfig } from './config'
import { callLlm, LlmError } from './llm-client'
import {
  getPrompt,
  parseJobText,
  PLATFORM_LABEL,
  type JobSnippet,
  type HotSnippet,
  type JdMode,
  type RewriteMode
} from './prompts'
import { insertRewrites, listRewrites, countRewritesByFilter, deleteRewritesByFilter, type AiRewriteRow, type AiRewriteInsert, type RewriteClearFilter } from './repository'
import { checkAndReplace, getSensitiveConfig } from '../sensitive-word'

// 改写编排：
// 1) 解析运营手动输入的 jobText → JobSnippet[]
// 2) 拉取选中平台的最新 hot_post 作素材（max_source_posts 条）
// 3) 对每个素材调一次 LLM（按平台 prompt 模板，传入 jobs + hot）
// 4) 解析 JSON → 落库
// 5) 敏感词检测 + 替换（句无忧 check51 API；启用后走，没配 Key 就跳过）
//
// 未配置 API Key 时：直接用 mock 生成器出占位数据，方便前端先跑通整条链路。
// 必填项：jobText 必须非空（前端按钮在 jobText 为空时禁用，后端兜底再校验一次）。

export interface GeneratedItem {
  title: string
  content: string
  tags: string[]
}

// 品牌 tag：每条生成结果都强制带上（去重 + 放末尾）；想换品牌只需改这里
export const BRAND_TAG = '秒聘'

/** 给一条 GeneratedItem 注入品牌 tag（去重，固定放在末尾） */
export function withBrandTag(item: GeneratedItem): GeneratedItem {
  if (item.tags.includes(BRAND_TAG)) return item
  return { ...item, tags: [...item.tags, BRAND_TAG] }
}

export interface GenerateOptions {
  // 改写模式（缺省 job）：
  // - job     : 岗位模式，jobText 必填，岗位打底且不掺热点素材
  // - keyword : 关键词模式，keywords 必填，围绕关键词写；勾选了素材则结合素材，否则纯主题创作
  mode?: RewriteMode
  jobText?: string // 运营手动输入的岗位文本（前端 textarea）
  keywords?: string // 关键词模式下运营手动输入的关键词（与采集关键词无关）
  // 运营在前端勾选的指定素材 id（仅关键词模式生效）；岗位模式忽略
  sourcePostIds?: number[]
  // JD 融入模式（前端可选；缺省 mix = 部分带部分不带）；仅岗位模式生效
  jdMode?: JdMode
  /** 每条文案目标字数下限（字）；缺省取 config.word_min */
  wordMin?: number
  /** 每条文案目标字数上限（字）；缺省取 config.word_max */
  wordMax?: number
}

export interface GenerateResult {
  ok: boolean
  batchId: string
  platform: string
  items: GeneratedItem[]
  insertedIds: number[]
  sourcePostIds: number[]
  warnings: string[]
  model: string
  mock: boolean
}

export async function generateRewrites(
  platform: string,
  opts: GenerateOptions = {}
): Promise<GenerateResult> {
  const cfg = getRewriteConfig()
  const prompt = getPrompt(platform)
  if (!prompt) throw new Error(`平台 ${platform} 暂未配置 prompt`)

  const mode: RewriteMode = opts.mode ?? 'job'
  const jobs: JobSnippet[] = parseJobText(opts.jobText ?? '')
  const keywords = (opts.keywords ?? '').trim()

  // 按模式做必填校验（前端按钮禁用只是 UX 兜底，主进程再次校验）
  const reject = (msg: string): GenerateResult => ({
    ok: false,
    batchId: '',
    platform,
    items: [],
    insertedIds: [],
    sourcePostIds: [],
    warnings: [msg],
    model: cfg.model,
    mock: true
  })
  if (mode === 'job' && jobs.length === 0) {
    return reject('岗位模式：请先在「今日岗位」填写岗位信息（必填，至少一条）')
  }
  if (mode === 'keyword' && !keywords) {
    return reject('关键词模式：请先填写关键词')
  }

  // 素材来源：
  // - 岗位模式：不掺热点素材（按需求），sources 置空。
  // - 关键词模式：仅用运营勾选的指定素材（按 id 取，过滤掉非本平台的防串台）；未勾选则无素材。
  const picked = (opts.sourcePostIds ?? []).filter((n) => Number.isInteger(n) && n > 0)
  const sources =
    mode === 'keyword' && picked.length > 0
      ? listPostsByIds(picked).filter((s) => s.platform === platform)
      : []
  const hotSnippets: HotSnippet[] = sources.map((s) => ({
    title: s.title,
    content: s.content,
    tags: safeParseArray(s.tags_json)
  }))

  const batchId = randomUUID()
  const inserted: AiRewriteInsert[] = []
  const items: GeneratedItem[] = []
  const warnings: string[] = []
  const useMock = !cfg.api_key.trim()
  // 用户在设置页选的「每条素材生成几条」；clamp 到 1-20
  const count = Math.max(1, Math.min(20, cfg.count_per_post || 6))
  // JD 融入模式：缺省 mix（部分带部分不带）
  const jdMode: JdMode = opts.jdMode ?? 'mix'
  // 字数范围：缺省从 config 读取；当次传参优先
  const wordMin = opts.wordMin ?? cfg.word_min ?? 100
  const wordMax = opts.wordMax ?? cfg.word_max ?? 500
  // maxTokens 按字数上限 × 条数估算（×2.2 是中文字符→token 的宽松系数），加 512 buffer，clamp 到合理区间
  const estimatedMaxTokens = Math.min(16384, Math.max(512, Math.ceil(wordMax * count * 2.2) + 512))

  if (useMock) {
    for (const it of mockItems(mode, jobs, hotSnippets, keywords, count, platform, jdMode)) {
      await finalizeItem(withBrandTag(it), sources[0] ?? null, items, inserted, warnings, batchId, platform, cfg.model, mode)
    }
  } else {
    // 即使 hot 为空也照样生成（按 prompt 规则由 LLM 用岗位 + 行业洞察兜底）
    const callSource: PostRow | null = sources[0] ?? null
    // LLM 调用 + 指数退避重试：仅对 TIMEOUT / NETWORK / 5xx / 429 重试，4xx (鉴权/参数) 不重试
    const maxAttempts = Math.max(1, (cfg.max_retries ?? 0) + 1)
    let lastErr: LlmError | null = null
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const userContent = prompt.userTemplate({ mode, jobs, hot: hotSnippets, keywords, count, jdMode, wordMin, wordMax })
        const res = await callLlm({
          baseUrl: cfg.base_url,
          apiKey: cfg.api_key,
          model: cfg.model,
          messages: [
            { role: 'system', content: prompt.system },
            { role: 'user', content: userContent }
          ],
          temperature: cfg.temperature,
          maxTokens: estimatedMaxTokens,
          timeoutMs: cfg.timeout_ms,
          // MiniMax 推理模型：thinking 模式 + reasoning_split 兜底
          thinking: { type: cfg.thinking_mode },
          reasoningSplit: cfg.reasoning_split
        })
        let parsed: GeneratedItem[] = []
        try {
          parsed = parseLlmResponse(res.content, count)
        } catch (parseErr) {
          // 解析失败单独记录：把 LLM 原始响应写进 logError context，便于排查 prompt 引导问题
          const e = parseErr as Error
          const stripped = stripMarkdownFence(res.content)
          const hasFence = stripped !== res.content.trim()
          const afterThinkStrip = stripThinkingBlocks(res.content)
          const hasThinking = afterThinkStrip !== res.content.trim()
          logError('rewrite:parse', e.message, {
            stack: e.stack,
            context: {
              platform,
              jobsCount: jobs.length,
              rawResponseLength: res.content.length,
              rawResponseHead: res.content.slice(0, 500),
              rawResponseTail: res.content.slice(-300),
              hasMarkdownFence: hasFence,
              hasThinkingBlock: hasThinking,
              lengthAfterStrip: afterThinkStrip.length,
              usage: res.usage,
              attempt
            }
          })
          warnings.push(
            `LLM 响应无法解析：${e.message}（原始响应已写入错误日志，hasMarkdownFence=${hasFence}, hasThinkingBlock=${hasThinking}）`
          )
        }
        if (parsed.length === 0 && !warnings.length) {
          warnings.push('LLM 响应未解析出有效条目（原始响应已写入错误日志）')
          logError('rewrite:parse', 'LLM 返回了合法 JSON 但 items 为空', {
            context: {
              platform,
              jobsCount: jobs.length,
              rawResponseHead: res.content.slice(0, 800),
              usage: res.usage,
              attempt
            }
          })
        }
        for (const it of parsed) {
          await finalizeItem(withBrandTag(it), callSource, items, inserted, warnings, batchId, platform, cfg.model, mode)
        }
        lastErr = null
        break
      } catch (e) {
        const err = e as Error
        const isLlm = e instanceof LlmError
        const msg = isLlm ? e.message : (err.message || String(e))
        const kind = isLlm ? e.kind : 'UNKNOWN'
        const retryable = isLlm && e.retryable
        if (retryable && attempt < maxAttempts) {
          // 指数退避：2s, 4s, 8s…
          const delay = 1000 * Math.pow(2, attempt - 1)
          warnings.push(
            `第 ${attempt} 次调用失败（${kind}：${msg}），${delay / 1000}s 后重试`
          )
          await sleep(delay)
          continue
        }
        // 不可重试 或 已用完全部次数
        warnings.push(`生成失败：${msg}`)
        logError('rewrite:generate', msg, {
          stack: err.stack,
          context: {
            platform,
            model: cfg.model,
            baseUrl: cfg.base_url,
            jobsCount: jobs.length,
            hotCount: hotSnippets.length,
            timeoutMs: cfg.timeout_ms,
            maxRetries: cfg.max_retries,
            attempt,
            kind: kind as string,
            // 截短 jobText 避免日志过大
            jobTextHead: (opts.jobText ?? '').slice(0, 200),
            jobTextLen: (opts.jobText ?? '').length
          }
        })
        lastErr = isLlm ? e : null
        break
      }
    }
    void lastErr
  }

  const insertedIds = insertRewrites(inserted)
  logEvent('rewrite:generate', {
    platform,
    mode,
    batchId,
    jobsCount: jobs.length,
    keywordsLen: keywords.length,
    hotCount: hotSnippets.length,
    sourceMode: mode === 'keyword' && picked.length > 0 ? 'picked' : 'none',
    pickedCount: picked.length,
    count: insertedIds.length,
    mock: useMock,
    warnings: warnings.length
  })

  return {
    ok: items.length > 0,
    batchId,
    platform,
    items,
    insertedIds,
    sourcePostIds: sources.map((s) => s.id),
    warnings,
    model: cfg.model,
    mock: useMock
  }
}

function buildInsert(
  it: GeneratedItem,
  src: PostRow | null,
  batchId: string,
  model: string,
  platform: string,
  mode: RewriteMode
): AiRewriteInsert {
  return {
    source_post_id: src?.id ?? null,
    platform,
    title: it.title,
    content: it.content,
    tags_json: JSON.stringify(it.tags),
    source_url: src?.url ?? '',
    source_title: src?.title ?? '',
    model,
    batch_id: batchId,
    mode
  }
}

/**
 * 单条生成结果的「终态化」流水线：
 * 1) 敏感词检测 + 替换（check51 API；未启用则跳过）
 * 2) push 进 items / inserted
 * 3) 把替换摘要写进 warnings
 */
async function finalizeItem(
  it: GeneratedItem,
  source: PostRow | null,
  items: GeneratedItem[],
  inserted: AiRewriteInsert[],
  warnings: string[],
  batchId: string,
  platform: string,
  model: string,
  mode: RewriteMode
): Promise<void> {
  const senCfg = getSensitiveConfig()
  let final = it
  if (senCfg.enabled && senCfg.appid.trim() && senCfg.secretKey.trim()) {
    try {
      const r = await checkAndReplace(it.title, it.content)
      if (r.detect.ok) {
        if (r.replace.replacedCount > 0) {
          final = { ...it, title: r.replaced.title, content: r.replaced.content }
          const skipped = r.replace.skippedHits.length
          warnings.push(
            `敏感词已替换 ${r.replace.replacedCount} 处` +
              (skipped > 0 ? `；${skipped} 处命中但无可用替换词` : '') +
              `（${r.detect.topRiskStr || r.detect.lowRiskStr || '见错误日志'}）`
          )
        }
      } else {
        // API 自身失败：把整条作为 warning，不阻塞主流程
        warnings.push(`敏感词检测失败：${r.detect.error ?? '未知'}（已跳过该项检测）`)
      }
    } catch (e) {
      warnings.push(`敏感词检测异常：${(e as Error).message}（已跳过该项检测）`)
    }
  }
  items.push(final)
  inserted.push(buildInsert(final, source, batchId, model, platform, mode))
}

function parseLlmResponse(raw: string, expected: number): GeneratedItem[] {
  const text = raw.trim()
  if (!text) throw new Error('LLM 响应为空')

  const tryParse = (s: string): GeneratedItem[] | null => {
    try {
      const v = JSON.parse(s)
      return normalizeParsed(v, expected)
    } catch {
      return null
    }
  }

  // 预处理：去掉 <think> / <thinking> / [思考] / 【思考】 等推理/思考块
  // 推理模型（如 MiniMax-M3、DeepSeek R1、QwQ）会把 chain-of-thought 包在这里面
  // 必须在 JSON 提取之前剥掉，否则可能整段内容都在 <think> 内
  const strippedThinking = stripThinkingBlocks(text)

  // 策略 1：直接整段 parse（最常见；strip 后可能就合法了）
  const direct = tryParse(strippedThinking)
  if (direct) return direct

  // 策略 2：去掉 markdown ```json / ``` 包裹（部分模型即便 prompt 禁了也仍会包）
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

  // 策略 3：在原文里找「第一个平衡的 JSON 块」（兼容 prose + JSON / 数组 / 嵌套对象）
  const balanced = extractFirstBalancedJson(strippedThinking)
  if (balanced) {
    const r = tryParse(balanced)
    if (r) return r
  }

  // 策略 4：兜底找一对花括号（按最外层第一个 { 到最后一个 }）— 应对截断/不平衡的情况
  const firstBrace = strippedThinking.indexOf('{')
  const lastBrace = strippedThinking.lastIndexOf('}')
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    const slice = strippedThinking.slice(firstBrace, lastBrace + 1)
    const r = tryParse(slice)
    if (r) return r
  }

  // 策略 5（最终兜底）：如果 LLM 真把内容写成了 markdown prose 而不是 JSON，
  // 按 `**Post N:**` / `标题:` / `内容:` / `tags:` 这种模式试着救回一部分。
  const salvaged = salvageMarkdownPosts(strippedThinking)
  if (salvaged.length > 0) return salvaged.slice(0, expected)

  throw new Error('LLM 响应未找到合法 JSON')
}

// 去掉 <think>...</think> / <thinking>...</thinking> / [思考]...[/思考] / 【思考】...【/思考】
// 这些是推理模型的 chain-of-thought 标签，prompt 禁了也可能仍出现
function stripThinkingBlocks(text: string): string {
  return text
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/<thinking>[\s\S]*?<\/thinking>/gi, '')
    .replace(/\[思考\][\s\S]*?\[\/思考\]/g, '')
    .replace(/【思考】[\s\S]*?【\/思考】/g, '')
    .trim()
}

// 兜底救回 markdown prose 格式的输出（M3 实测会输出 `**Post 3:**\n内容:\n...正文...\n标签: ...`）
function salvageMarkdownPosts(text: string): GeneratedItem[] {
  const out: GeneratedItem[] = []
  // 匹配 "Post N:" / "标题:" / "Title:" 这类边界，split 后逐块解析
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

// 去掉 markdown 代码围栏：```json / ``` / ```JSON 等
function stripMarkdownFence(text: string): string {
  return text
    .replace(/^\s*```(?:json|JSON)?\s*\n?/, '')
    .replace(/\n?\s*```\s*$/, '')
    .trim()
}

// 状态机：找第一个「平衡的」顶层 JSON 对象或数组。处理：
// - 字符串内的 { } [ ] 不计入栈
// - 转义字符 \\" 不翻转 inString
// - 只在第一个 { 或 [ 开始时记录 start，直到对应 } 或 ] 闭合后返回切片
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
      if (!top) return null // 提前闭合，无匹配起点
      if ((top === '{' && ch !== '}') || (top === '[' && ch !== ']')) return null // 错配
      stack.pop()
      if (stack.length === 0) return text.slice(start, i + 1)
    }
  }
  return null
}

function normalizeParsed(v: unknown, expected: number): GeneratedItem[] {
  const arr: unknown[] = Array.isArray(v)
    ? v
    : Array.isArray((v as { items?: unknown[] })?.items)
      ? ((v as { items: unknown[] }).items)
      : []
  return arr
    .map((it): GeneratedItem | null => {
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
    .filter((x): x is GeneratedItem => x !== null)
    .slice(0, expected)
}

// Mock 生成器：未配置 API Key 时使用，让前端可以先看到卡片 + 复制行为。
// 文案基于「真实岗位 + 热点」做最小改写，确保"点击复制"是有效内容。
function mockItems(
  mode: RewriteMode,
  jobs: JobSnippet[],
  hot: HotSnippet[],
  keywords: string,
  count: number,
  platform: string,
  jdMode: JdMode
): GeneratedItem[] {
  const label = PLATFORM_LABEL[platform] ?? platform
  const tagPool = ['求职', '招聘', '副业', '兼职', '找工作', '职场', '面试', '岗位推荐']
  // 关键词模式：jobs 可能为空，单独走关键词主题占位生成，避免 jobs[i % 0] 崩溃。
  if (mode === 'keyword') {
    return mockKeywordItems(keywords, hot, count, label, tagPool)
  }
  const items: GeneratedItem[] = []
  const variants = [
    (j: JobSnippet) => ({
      title: `🔥${j.city ?? '本地'}急招 ${j.job_name}！${j.salary ?? '薪资面议'}`,
      lead: '最近整理了一批岗位，这个最值得说：'
    }),
    (j: JobSnippet) => ({
      title: `💼${j.city ?? '本地'}${j.job_name}｜${j.salary ?? '面议'}`,
      lead: '从招聘运营的角度说点实在的：'
    }),
    (j: JobSnippet) => ({
      title: `📢${label}招聘运营解读：${j.job_name}`,
      lead: '把岗位拆开看，里面其实有这些机会：'
    }),
    (j: JobSnippet) => ({
      title: `✅求职/副业方向：${j.job_name}`,
      lead: '顺手整理几个要点：'
    }),
    (j: JobSnippet) => ({
      title: `🤔${j.job_name}：求职者最关心这几件事`,
      lead: '求职者最关心这几件事：'
    }),
    (j: JobSnippet) => ({
      title: `🚀${j.city ?? '本地'}招 ${j.job_name}：机会藏在这些细节里`,
      lead: '如果你正在看这类岗位，欢迎往下看：'
    })
  ]
  const hotCtx = hot[0]?.title ? `\n\n（借势热点：${hot[0].title}）` : ''
  for (let i = 0; i < count; i++) {
    const job = jobs[i % jobs.length]
    const v = variants[i % variants.length](job)
    const city = job.city || '本地'
    const welfare = pickWelfare(job)
    const coreLine = [
      job.salary ? `💰${job.salary}` : null,
      job.work_place ? `📍${job.work_place}` : null,
      job.headcount ? `👥招 ${job.headcount}` : null,
      job.experience ? `📌经验:${job.experience}` : null,
      job.education ? `🎓${job.education}` : null
    ]
      .filter(Boolean)
      .join(' | ')

    // JD 融入：with=每条都带；without=都不带；mix=偶数条带（约一半）
    const includeJd = jdMode === 'with' || (jdMode === 'mix' && i % 2 === 0)
    const jdLine = includeJd ? pickJd(job) : ''

    const body =
      `${v.lead}\n\n` +
      (job.company ? `🏢${job.company}\n` : '') +
      (coreLine ? `${coreLine}\n` : '') +
      (jdLine ? `\n📋主要工作：${jdLine}\n` : '') +
      (welfare ? `\n🎁福利亮点：${welfare}\n` : '') +
      hotCtx +
      `\n评论区扣【${city}+${job.job_name.slice(0, 2)}】，我整理好完整岗位清单发你。看到都会回，主页有群号，感兴趣来。`
    items.push({
      title: v.title,
      content: body,
      tags: pickTags(tagPool, 4)
    })
  }
  return items
}

// 关键词模式占位生成：
// - 关键词 = 行业 / 岗位领域，勾选素材 = 内容主题，二者相乘（「<领域> 的 <素材主题>」）。
// - 无素材时退化为纯关键词主题创作。
function mockKeywordItems(
  keywords: string,
  hot: HotSnippet[],
  count: number,
  label: string,
  tagPool: string[]
): GeneratedItem[] {
  const kws = keywords
    .split(/[,，、\s]+/)
    .map((s) => s.trim())
    .filter(Boolean)
  const main = kws[0] || keywords.trim() || '职场'
  const items: GeneratedItem[] = []

  // 有素材：每条结合一个素材主题，落到关键词领域
  if (hot.length > 0) {
    for (let i = 0; i < count; i++) {
      const topic = (hot[i % hot.length]?.title || '干货分享').trim()
      const body =
        `想做「${main}」的，关于「${topic}」这块，结合${label}调性整理了几点：\n\n` +
        `💡 把「${topic}」放到「${main}」这个方向上，最该注意的就这几条。\n` +
        `（追的是「${main}」的热点 / 干货，不是招岗位）\n` +
        `\n评论区扣【${main}】，我把「${main}的${topic}」完整版发你。看到都会回，主页有群号。`
      items.push({
        title: `🔥${main}的${topic}，看这篇就够`,
        content: body,
        tags: pickTags([...new Set([main, ...tagPool])], 4)
      })
    }
    return items
  }

  // 无素材：纯关键词主题创作
  const leads = [
    `最近很多人问「${main}」，整理一篇说清楚：`,
    `关于「${main}」，从行业角度聊聊：`,
    `${main}怎么入门 / 怎么避坑？这篇讲透：`,
    `想做「${main}」相关方向的，先看这几点：`,
    `${main}里藏着不少门道，挑重点说：`,
    `刷到很多「${main}」内容，帮你避坑：`
  ]
  for (let i = 0; i < count; i++) {
    const lead = leads[i % leads.length]
    const body =
      `${lead}\n\n` +
      `${kws.length ? `🔑关键词：${kws.join(' / ')}\n` : ''}` +
      `💡围绕「${main}」展开，结合${label}调性写成爆款。\n` +
      `\n评论区扣【${main}】，我整理好资料发你。看到都会回，主页有群号。`
    items.push({
      title: `🔥${main}：你想知道的都在这了`,
      content: body,
      tags: pickTags([...new Set([main, ...tagPool])], 4)
    })
  }
  return items
}

// 从岗位描述和备注里挖福利亮点（前 2-3 条短句）
function pickWelfare(job: JobSnippet): string {
  const text = [job.remark, job.description].filter(Boolean).join('\n')
  if (!text) return ''
  const keywords = [
    '包吃', '包住', '包吃包住', '五险一金', '六险一金', '双休', '单休', '上五休二', '大小周',
    '带薪年假', '年终奖', '提成', '高提成', '绩效', '分红', '股权',
    '包教包会', '学技术', '培训', '师徒', '带教', '晋升', '晋升空间',
    '当天入职', '急招', '直招', '不收中介费', '不收押金',
    '免费喝', '免费学', '包餐', '班车', '房补', '餐补', '话补', '交通补'
  ]
  const found: string[] = []
  for (const k of keywords) {
    if (text.includes(k) && !found.includes(k)) found.push(k)
    if (found.length >= 3) break
  }
  return found.join(' · ')
}

// 从岗位描述里挑 1-2 句作 JD 摘要（mock 用；按行/句切分取前两条短句）
function pickJd(job: JobSnippet): string {
  const text = job.description?.trim()
  if (!text) return ''
  const lines = text
    .split(/\r?\n|[；;。]/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 4)
  return lines.slice(0, 2).join('；')
}

function pickTags(pool: string[], n: number): string[] {
  const arr = [...pool]
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[arr[i], arr[j]] = [arr[j], arr[i]]
  }
  return arr.slice(0, n)
}

function safeParseArray(s: string): string[] {
  try {
    const v = JSON.parse(s)
    return Array.isArray(v) ? v.map((x) => String(x)) : []
  } catch {
    return []
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export { listRewrites }
export type { AiRewriteRow }

// ─────────────────────── 批量清除 ───────────────────────
// 按筛选条件计数；用于「删除前预览 N 条」。纯读。
export function countRewrites(opts: RewriteClearFilter): number {
  return countRewritesByFilter(opts)
}

// 按筛选条件批量删除；返回实际删除行数。
// 重要：opts.all=true 时清空全表（双保险），其他参数会被忽略。
export function clearRewrites(opts: RewriteClearFilter): number {
  // 删除前先 count 一次，写进日志方便审计
  const matched = countRewritesByFilter(opts)
  if (matched === 0) return 0
  const deleted = deleteRewritesByFilter(opts)
  logEvent('rewrite:clear', {
    all: opts.all === true,
    platform: opts.platform ?? null,
    batchId: opts.batchId ?? null,
    beforeIso: opts.beforeIso ?? null,
    matched,
    deleted
  })
  return deleted
}