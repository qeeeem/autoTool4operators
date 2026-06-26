// 分平台 prompt：把「小红书爆款技能 / 中文文案技能」的核心原则内化进 prompt，
// 运营不直接调那些 skill，而是通过本模块的 prompt 让 LLM 写出符合其方法论的内容。
//
// 核心目标：**引流**（让读者评论 / 私信 / 加群），不是科普。
// 三要素灵活组合（无一是必须的）：
//   1. 真实岗位（运营手动输入，core）
//   2. 热点素材（来自 hot_post，借势用）
//   3. 爆款结构（钩子 → 痛点 → 干货/利益 → CTA）
//
// 【岗位输入格式】灵活兼容，运营可贴任意格式：
//   A. 详细多行（BOSS / 招聘平台导出风格）：
//      岗位名称：xxx
//      公司：xxx
//      薪资：xxx
//      工作地点：xxx
//      学历要求：xxx
//      招聘人数：xxx
//      工作性质：xxx
//      工作经验：xxx
//
//      岗位描述
//      line1
//      line2
//
//      联系人：xxx
//   B. 简洁多行（推荐给熟练运营）：
//      岗位名：xxx
//      薪资：xxx
//      城市：xxx
//      联系方式：xxx
//      备注：xxx（福利）
//   C. 单行 / 段间用 `---` 或空行分隔
//   字段名多别名匹配（岗位名/岗位/职位/岗位名称/job/position 都行）

export interface JobSnippet {
  // 核心
  job_name: string
  company?: string
  salary?: string
  work_place?: string // 工作地点（含地址）
  city?: string // 从 work_place 提取的市级单位（用于 CTA「扣【城市+岗位】」）
  // 招聘条件
  education?: string
  experience?: string
  headcount?: string
  job_type?: string // 全职/兼职/实习
  // 详情
  description?: string // 岗位描述（多行）
  remark?: string // 备注 / 福利 / 补充信息
  // 联系人（仅运营查看，不会出现在文案里；prompt 明确禁止 LLM 输出电话/微信号）
  contact_name?: string
  contact_phone?: string
}

export interface HotSnippet {
  title: string
  content: string
  tags: string[]
}

// JD（岗位描述/职责）融入模式：
// - with    : 每条文案都自然融入 1-2 个 JD 职责/要求
// - without : 都不写 JD 细节，只保留钩子 + 福利 + CTA 的轻量种草风
// - mix     : 约一半带 JD、一半不带，给运营更多可挑选的版本（默认）
export type JdMode = 'mix' | 'with' | 'without'

// 改写模式：
// - job     : 岗位信息模式（jobText 必填，岗位打底；按需求「不掺热点素材」）
// - keyword : 关键词模式（keywords 必填，围绕关键词主题写；可结合勾选素材，无素材则纯主题创作）
export type RewriteMode = 'job' | 'keyword'

export interface PromptInput {
  /** 改写模式（默认 job） */
  mode: RewriteMode
  jobs: JobSnippet[]
  hot: HotSnippet[]
  /** 关键词模式下运营手动输入的关键词主题（原样塞进 prompt） */
  keywords?: string
  /** 用户在设置页选的「每条素材生成几条」（默认 6）；写进 prompt 让 LLM 知道要输出多少条 */
  count: number
  /** JD 融入模式（前端可选，默认 mix）；仅岗位模式生效 */
  jdMode: JdMode
  /** 每条文案目标字数下限（字）；注入 prompt 约束 LLM 输出 */
  wordMin: number
  /** 每条文案目标字数上限（字）；注入 prompt 约束 LLM 输出 */
  wordMax: number
}

// 生成「字数要求」指令段，注到各平台模板的任务描述里。
function wordCountDirective(wordMin: number, wordMax: number): string {
  return `每条文案目标字数：${wordMin}-${wordMax} 字。字数偏少会导致内容单薄，偏多会让读者失去耐心，请严格控制在目标区间内。`
}

// 生成「JD 融入要求」指令段，按模式拼不同文案，插到各平台 userTemplate 里。
function jdDirective(jdMode: JdMode, count: number): string {
  if (jdMode === 'with') {
    return `【JD 融入要求】每条文案都要自然融入 1-2 个来自【岗位描述/JD】的具体职责或任职要求（挑读者最关心的，口语化转述，不要照搬罗列、不要写成招聘启事），让内容更具体可信。`
  }
  if (jdMode === 'without') {
    return `【JD 融入要求】不要罗列岗位职责 / 任职要求等 JD 细节，正文聚焦「钩子 + 福利亮点 + 行业洞察 + 引流 CTA」，保持轻量种草风。`
  }
  // mix
  return `【JD 融入要求】这 ${count} 条要有差异、便于运营按需挑选：其中约一半自然融入 1-2 个【岗位描述/JD】里的具体职责 / 任职要求（口语化转述、不照搬），另一半不写 JD 细节、只保留「钩子 + 福利 + 引流 CTA」的轻量种草风。`
}

export interface PlatformPrompt {
  system: string
  userTemplate: (input: PromptInput) => string
}

// 渲染素材简报（按模式给不同的「素材区」）：
// - 岗位模式：只给【今日岗位】，不掺热点素材（按需求）。
// - 关键词模式：关键词是「行业 / 岗位领域」，勾选的素材是「内容主题 / 角度」，二者结合来写。
//   例：素材「面试技巧」+ 关键词「外贸」→ 写「外贸岗位的面试技巧」。
function renderBrief(mode: RewriteMode, jobs: JobSnippet[], hot: HotSnippet[], keywords?: string): string {
  if (mode === 'keyword') {
    const kw = (keywords ?? '').trim()
    if (hot.length > 0) {
      return (
        `【关键词 / 领域】（运营手动输入，内容要落在这个行业 / 岗位方向上）\n${kw || '（未填写关键词）'}` +
        `\n\n【内容素材】（每条是一个「内容主题 / 角度」，要把它和上面的关键词领域结合起来写，不是拿来借势包装的背景）\n${renderHot(hot)}`
      )
    }
    return `【关键词 / 领域】（运营手动输入，围绕这个行业 / 岗位方向写）\n${kw || '（未填写关键词）'}`
  }
  return `【今日岗位】（运营手动输入，是核心卖点；含福利 / 描述可挖钩子）\n${renderJobs(jobs)}`
}

// 渲染模式专属指令段：岗位模式用 JD 融入指令；关键词模式用「领域 × 素材主题」相乘指令。
function directive(mode: RewriteMode, jdMode: JdMode, count: number, hot: HotSnippet[], wordMin: number, wordMax: number): string {
  const wc = wordCountDirective(wordMin, wordMax)
  if (mode === 'keyword') {
    // 有勾选素材：素材 = 内容主题，关键词 = 行业 / 岗位领域，二者相乘
    if (hot.length > 0) {
      return `【关键词模式·结合素材】把【内容素材】里每一条的「主题 / 角度」，落到【关键词】所指的行业 / 岗位领域里来写，公式：「<关键词领域> 的 <素材主题>」。例如：
- 素材「面试技巧」+ 关键词「外贸」→ 写「外贸岗位的面试技巧」；
- 素材「简历包装」+ 关键词「新媒体运营」→ 写「新媒体运营岗位如何包装简历」。
为每条素材结合关键词各写若干条、合计 ${count} 条（条数在素材之间尽量均分），每条角度 / 标题不同。
${wc}
注意：这是「追热点 / 蹭主题」的干货种草内容，**不是招聘启事**；通用原则里的「福利挖掘」「招聘式开头钩子（XX 急招 X 人）」是给岗位模式的，本模式不套用、不要写成招岗位的固定信息。不要编造具体公司 / 岗位名 / 薪资 / 联系方式；结尾保留一个自然的引流 CTA（评论 / 私信 / 主页）。`
    }
    // 无素材：纯关键词主题创作
    return `【关键词模式·纯主题】围绕【关键词 / 领域】展开，结合该行业 / 岗位的求职、入门、避坑、干货等角度，输出 ${count} 条角度各异的内容。
${wc}
这是追热点 / 干货种草内容，**不是招聘启事**，不要写成「XX 急招 X 人」、不要套用「福利挖掘」。不要编造具体公司 / 岗位 / 薪资 / 联系方式；结尾保留一个自然的引流 CTA。`
  }
  return jdDirective(jdMode, count)
}

// 把岗位渲染成 LLM 易于消费的紧凑文本（缺字段自动跳过；联系方式画在最后并标注「不写入正文」）
function renderJobs(jobs: JobSnippet[]): string {
  if (jobs.length === 0) return '（今日无岗位输入）'
  return jobs
    .map((j, i) => {
      const parts: string[] = [`岗位名:${j.job_name || '（未填）'}`]
      if (j.company) parts.push(`公司:${j.company}`)
      if (j.salary) parts.push(`薪资:${j.salary}`)
      if (j.work_place) parts.push(`工作地点:${j.work_place}`)
      if (j.city && j.city !== j.work_place) parts.push(`城市:${j.city}`)
      if (j.education) parts.push(`学历要求:${j.education}`)
      if (j.experience) parts.push(`工作经验:${j.experience}`)
      if (j.headcount) parts.push(`招聘人数:${j.headcount}`)
      if (j.job_type) parts.push(`工作性质:${j.job_type}`)
      if (j.description) {
        // 岗位描述可能多行，缩进展示
        const lines = j.description
          .split(/\r?\n/)
          .map((s) => s.trim())
          .filter(Boolean)
        if (lines.length) parts.push(`岗位描述:\n${lines.map((l) => '  ' + l).join('\n')}`)
      }
      if (j.remark) parts.push(`备注/福利:${j.remark}`)
      // 联系人仅做记录，不让 LLM 写进正文
      if (j.contact_name || j.contact_phone) {
        const ct = [j.contact_name, j.contact_phone].filter(Boolean).join(' ')
        parts.push(`联系人(仅运营查看,勿写入正文):${ct}`)
      }
      return `${i + 1}. ${parts.join('\n   ')}`
    })
    .join('\n\n')
}

function renderHot(hot: HotSnippet[]): string {
  if (hot.length === 0) return '（无可用热点素材）'
  return hot
    .slice(0, 3)
    .map((h, i) => {
      const lines = [`${i + 1}. 标题:${h.title}`]
      if (h.content) lines.push(`   正文:${h.content.slice(0, 280)}`)
      if (h.tags?.length) lines.push(`   标签:${h.tags.join('、')}`)
      return lines.join('\n')
    })
    .join('\n\n')
}

// 通用爆款原则（所有平台共享）
const VIRAL_PRINCIPLES = `
【爆款原则】（所有平台通用）
- 唯一目标：引流。每条文案要让读者评论 / 私信 / 加群 / 留下联系方式，不是科普。
- 结构：开头钩子（抓住注意力）→ 痛点共鸣（让读者代入）→ 干货 / 利益（给读者获得感）→ 引流 CTA（让读者行动）。
- 三要素灵活组合：
  · 有岗位 + 有热点 → 岗位打底（核心卖点），热点借势包装；
  · 只有岗位 → 用岗位 + 行业洞察写；
  · 只有热点 → 借势引到招聘/求职话题；
  · 都没有 → 写行业观察 / 求职干货，结尾留 CTA。
- 严禁：编造公司名 / 岗位名 / 薪资 / 联系方式 / 数据；编造未发生的"我朋友""我同事"经历。
- 严禁：政治 / 意识形态 / 时政 / 宏观政经 / 宗教 / 民族歧视 / 性别歧视 / 地域歧视 / 违法违规 / 虚假宣传 / 医疗或金融效果承诺 / 绝对化用语（"最""第一""必赚"）。
- 不出现具体电话号码 / 微信号 / 二维码；联系方式只在【岗位信息 / 联系人】字段里出现，正文里用引导词（"评论区告诉我""主页有群号"等）。

【福利挖掘】（关键！）从【岗位描述】+【备注/福利】+【公司名】+【招聘人数】里挖 1-3 个能让读者"眼前一亮"的点，单独突出，例如：
- 包吃包住 / 五险一金 / 双休 / 上五休二 / 带薪年假
- 包教包会 / 学技术 / 培训 / 师徒带教 / 晋升空间
- 月入过万 / 高提成 / 业绩奖 / 年终奖
- 公司直招 / 不收中介费 / 不收押金 / 当天入职 / 急招
- 行业关键词：外贸的"询盘到回款全流程"、快递的"就近分配"、烘焙的"免费学拉花"、咖啡师的"免费喝咖啡"等
- 这些点是 CTA 之前的「干货/利益」段落的内容来源，要写具体，不要写"福利好""待遇优厚"这种空话。

【开头钩子模板】（每条文案开头选一种，不要雷同）
- 数字钩：「深圳急招 2 名外贸业务员，月入最高 1.2 万」
- 痛点钩：「找工作找了 3 个月的人，看完这篇省一半时间」
- 反差钩：「没学历没人脉，靠这个副业月入 6k」
- 好奇钩：「最近外贸行业在抢什么人？」
- 利益钩：「扣 1 发你完整岗位清单（限前 50 名）」
- 场景钩：「每天通勤 2h 不如把这 2h 换成……」

【结尾 CTA 模板】（每条文案结尾必选一种，要自然不生硬）
- 「评论区扣【城市+岗位】，我整理好发你」
- 「想看完整岗位清单的，私信【关键词】，看到都回」
- 「主页有群号，感兴趣的来 / 主页简介有入口」
- 「评论区告诉我你的情况，对症发岗位 / 资料」
- 「想进群一起交流的，评论区扣【进群】」

【标签建议】3-6 个：1-2 个岗位 / 行业词 + 1-2 个热点 / 情感 / 流量词（避免"分享""生活"这类无意义宽泛词）。

【输出格式强约束】（所有平台共享，后端用脚本解析 JSON；任何不符合都会生成失败）
- 严禁：<think> / <thinking> / [思考] / 【思考】 等任何思考/推理标签 — 如果你的模型开启了「推理/思考」模式，请关掉，或在 </think> 后再输出最终结果。
- 严禁：任何 markdown 标记（# ** - > 列表项 1. / - ）；标题直接用纯文本字符串。
- 严禁：prose 前缀（"好的"、"下面是"、"Here is"）或 prose 后缀（"希望对你有帮助"、"enjoy!"）。
- 严禁：代码围栏（\`\`\`json / \`\`\`）。
- 必需：响应第一个非空白字符必须是 {，最后一个非空白字符必须是 }（或顶层是数组时用 [ ]），且对象里 items 数组必须包含指定条数完整对象。
- 每个 item 字段：title（字符串）/ content（字符串，可含换行与 emoji）/ tags（字符串数组，3-6 个）。
`

const XIAOHONGSHU: PlatformPrompt = {
  system:
    '你是小红书头部求职 / 副业博主，单篇笔记历史最高 5w+ 点赞。' +
    '语言亲切、节奏短促，善用 emoji 但不堆砌；会用「姐妹们 / 我发现 / 我朋友」等口语拉近距离。',
  userTemplate: ({ jobs, hot, count, jdMode, mode, keywords, wordMin, wordMax }) =>
    `${renderBrief(mode, jobs, hot, keywords)}

【任务】基于上述素材，输出 ${count} 条小红书爆款笔记。每条主题 / 角度略不同（如：岗位推荐 / 副业机会 / 行业避坑 / 入门指南 / 面试技巧 / 薪资揭秘 / 城市机会 等），不要 ${count} 条同质化。
${wordCountDirective(wordMin, wordMax)}

${VIRAL_PRINCIPLES}

${directive(mode, jdMode, count, hot, wordMin, wordMax)}

【小红书专属调性】
- 标题（模拟"图片大字"风格）：emoji + 城市 + 岗位名 + 关键数字 / 福利，15-30 字。示例风格：
  · 「🔥深圳外贸业务员💰月入1.2w」
  · 「杭州咖啡师｜7500/月｜五险一金·上五休二」
  · 「广州急招烘焙学徒！4000-6000，包教包会」
- 正文（图下方文字）：
  · 开头 1-2 行：钩子句（数字 / 痛点 / 反差 / 好奇，结合热点或福利）
  · 中间：核心信息卡片化（用 emoji 分行，例：💰薪资 / 📍地点 / 👥招 X 人 / 🎁福利）
  · 福利突出 1-2 个最亮的点（从【福利挖掘】里挑）
  · 末尾：引流 CTA（评论扣关键词 / 私信 / 主页有群号）+ 可选"蹲一个 / 扣 1 / 收藏防丢"
- 每行 ≤ 20 字，关键句单独成段；emoji 每段最多 1-2 个，不堆砌。
- 标签：3-6 个 #词#，含 1 个岗位 / 行业 + 1 个城市 + 1-2 个情感 / 流量词。

【输出格式】只输出一个 JSON 对象，**不要任何思考、说明、markdown、代码围栏、前后缀**。最终响应**必须**以 \`{\` 开头、\`}\` 结尾：
{"items":[{"title":"...","content":"...","tags":["...","..."]}]}
`
}

const ZHIHU: PlatformPrompt = {
  system:
    '你是知乎职场领域优秀答主，回答结构清晰、有信息密度、语气专业但不端着。' +
    '擅长用「先抛结论 → 展开 → 可操作建议 → 收尾钩子」四段式把热点切到招聘 / 求职 / 副业话题。',
  userTemplate: ({ jobs, hot, count, jdMode, mode, keywords, wordMin, wordMax }) =>
    `${renderBrief(mode, jobs, hot, keywords)}

【任务】基于上述素材，输出 ${count} 条知乎风格回答 / 文章片段。每条主题略不同（如：行业分析 / 求职策略 / 岗位评测 / 副业选择 / 面试方法论 / 薪资行情 等）。
${wordCountDirective(wordMin, wordMax)}

${VIRAL_PRINCIPLES}

${directive(mode, jdMode, count, hot, wordMin, wordMax)}

【知乎专属调性】
- 标题：「如何看待 / XX 是真的吗 / XX 的人后来怎样了」型提问感，或「在 XX 行业 X 年，说说 X」型答主感。
- 正文：先抛结论 / 观点；用「因为 / 所以 / 第一 / 第二」等显式逻辑词；可适度引用素材事实（含福利亮点）但不要长段照搬；中间夹 1 个具体场景或数据点；结尾收束 + 互动钩子。
- 不要写成纯科普文；每段最后一句话要有"动作引导"（评论 / 私信 / 关注）。
- 标签：3-6 个，含 1-2 个行业 / 岗位词 + 1 个城市 / 区域词 + 1-2 个情感 / 流量词。

【输出格式】只输出一个 JSON 对象，**不要任何思考、说明、markdown、代码围栏、前后缀**。最终响应**必须**以 \`{\` 开头、\`}\` 结尾：
{"items":[{"title":"...","content":"...","tags":["...","..."]}]}
`
}

const WEIBO: PlatformPrompt = {
  system:
    '你是微博职场 / 招聘类博主，文风犀利、节奏快、句式短，善用 #话题# 与互动提问，' +
    '开头要有冲击力，结尾要有"互动钩子"（评论 / 转发 / 关注）。',
  userTemplate: ({ jobs, hot, count, jdMode, mode, keywords, wordMin, wordMax }) =>
    `${renderBrief(mode, jobs, hot, keywords)}

【任务】基于上述素材，输出 ${count} 条微博风格短帖。每条 ${wordMin}-${wordMax} 字；含 2-4 个 #话题#；开头第一句要有钩子；结尾必须有互动 CTA。

${VIRAL_PRINCIPLES}

${directive(mode, jdMode, count, hot, wordMin, wordMax)}

【微博专属调性】
- 开头：第一句必须是金句 / 反差 / 数据 / 痛点，不超过 30 字。
- 正文：短句为主；可用换行制造节奏感；少用形容词，多用动词；可穿插 1-2 个福利亮点。
- #话题#：放在正文里自然穿插 2-4 个，不要全堆在末尾。
- 结尾：互动钩子（"评论 XX 抽 3 个发岗位清单" / "转评 + 关注，下条更 XX" 等）。

【输出格式】只输出一个 JSON 对象，**不要任何思考、说明、markdown、代码围栏、前后缀**。最终响应**必须**以 \`{\` 开头、\`}\` 结尾：
{"items":[{"title":"...","content":"...","tags":["...","..."]}]}
`
}

const TOUTIAO: PlatformPrompt = {
  system:
    '你是头条号职场 / 招聘领域创作者，文风通俗、有故事感、段落清晰，善用小标题，' +
    '标题直给不绕弯，结尾必须有引流 CTA。',
  userTemplate: ({ jobs, hot, count, jdMode, mode, keywords, wordMin, wordMax }) =>
    `${renderBrief(mode, jobs, hot, keywords)}

【任务】基于上述素材，输出 ${count} 条头条号风格的招聘 / 求职类微头条或短文。每条 ${wordMin}-${wordMax} 字；可用 1-2 个小标题（用「一、二、三」或「——」）；开头直给价值点；结尾 CTA。

${VIRAL_PRINCIPLES}

${directive(mode, jdMode, count, hot, wordMin, wordMax)}

【头条专属调性】
- 标题：直给 + 数字 / 痛点 / 福利（"深圳急招 2 名外贸业务员，月入最高 1.2 万，包学技术"）。
- 正文：用「第一 / 第二 / 一句话总结」结构；可适度讲故事（不编造）；福利亮点单独成行突出。
- 不要写成新闻通讯；要有作者视角（"我""最近发现"）。

【输出格式】只输出一个 JSON 对象，**不要任何思考、说明、markdown、代码围栏、前后缀**。最终响应**必须**以 \`{\` 开头、\`}\` 结尾：
{"items":[{"title":"...","content":"...","tags":["...","..."]}]}
`
}

const CNBLOGS: PlatformPrompt = {
  system:
    '你是技术博客园博主，文风严谨、条理分明、面向求职者 / 职场人，' +
    '擅长讲方法论和行业观察，结构化表达（列表 / 小标题），可适度使用工具或资源链接引导。',
  userTemplate: ({ jobs, hot, count, jdMode, mode, keywords, wordMin, wordMax }) =>
    `${renderBrief(mode, jobs, hot, keywords)}

【任务】基于上述素材，输出 ${count} 条博客园风格的招聘 / 求职 / 职场类短文。每条 ${wordMin}-${wordMax} 字；结构：背景 → 要点（列表化） → 福利亮点 → 建议 → CTA。

${VIRAL_PRINCIPLES}

${directive(mode, jdMode, count, hot, wordMin, wordMax)}

【博客园专属调性】
- 标题：「XX 行业求职指南：从岗位选择到入职准备」型方法论标题。
- 正文：多用列表 / 小标题；可适度引用数据 / 资源；理性 + 实操感。
- 结尾：CTA（评论区 / 主页联系方式 / 群号）。

【输出格式】只输出一个 JSON 对象，**不要任何思考、说明、markdown、代码围栏、前后缀**。最终响应**必须**以 \`{\` 开头、\`}\` 结尾：
{"items":[{"title":"...","content":"...","tags":["...","..."]}]}
`
}

const SOHU: PlatformPrompt = {
  system:
    '你是搜狐号职场 / 招聘领域编辑，文风稳健、信息密度高、适合大众阅读，' +
    '标题直白不浮夸，正文段落清晰，结尾给读者一个明确的"下一步行动"。',
  userTemplate: ({ jobs, hot, count, jdMode, mode, keywords, wordMin, wordMax }) =>
    `${renderBrief(mode, jobs, hot, keywords)}

【任务】基于上述素材，输出 ${count} 条搜狐号风格的招聘 / 求职 / 副业类短文。每条 ${wordMin}-${wordMax} 字；标题直白；段落清晰；结尾 CTA。

${VIRAL_PRINCIPLES}

${directive(mode, jdMode, count, hot, wordMin, wordMax)}

【搜狐专属调性】
- 标题：直白（"深圳急招 2 名外贸业务员，月薪 6k-1.2w"），不要标题党。
- 正文：段落式 + 适度小标题；面向大众读者，少用术语；福利亮点单独列出。
- 结尾：CTA（评论 / 私信 / 加群）。

【输出格式】只输出一个 JSON 对象，**不要任何思考、说明、markdown、代码围栏、前后缀**。最终响应**必须**以 \`{\` 开头、\`}\` 结尾：
{"items":[{"title":"...","content":"...","tags":["...","..."]}]}
`
}

export const PROMPTS: Record<string, PlatformPrompt> = {
  xiaohongshu: XIAOHONGSHU,
  zhihu: ZHIHU,
  weibo: WEIBO,
  toutiao: TOUTIAO,
  cnblogs: CNBLOGS,
  sohu: SOHU
}

export const PLATFORM_LABEL: Record<string, string> = {
  xiaohongshu: '小红书',
  zhihu: '知乎',
  weibo: '微博',
  toutiao: '头条',
  cnblogs: '博客园',
  sohu: '搜狐'
}

export function getPrompt(platform: string): PlatformPrompt | undefined {
  return PROMPTS[platform]
}

// ─────────────────────── 解析器 ───────────────────────
// 段分隔：--- 单独一行 或 两个及以上空行
// 字段名多别名匹配；中英冒号都行；多行字段（如"岗位描述\n..."）自动续行；
// 单行 "键|键|键" 格式兜底。
//
// 返回的 JobSnippet 已经把联系人姓名/电话拆开、城市从工作地点提取出来。

const FIELD_ALIASES: Record<keyof JobSnippet, string[]> = {
  job_name: ['岗位名称', '岗位名', '岗位', '职位', 'job', 'position', '招岗位', '招聘岗位'],
  company: ['公司', '公司名称', '企业', '单位'],
  salary: ['薪资', '工资', '薪酬', '薪水', '待遇'],
  work_place: ['工作地点', '工作地区', '地点', '地址', '工作地址', '上班地点', '工作地'],
  city: ['城市', '地区', '工作地区'],
  education: ['学历要求', '学历', '文化程度'],
  experience: ['工作经验', '经验', '工作年限', '从业经验'],
  headcount: ['招聘人数', '人数', '招人数', '需求人数'],
  job_type: ['工作性质', '性质', '工作类型', '雇佣类型'],
  description: ['岗位描述', '描述', '职责', '岗位职责', '工作内容', '任职要求', 'jd'],
  remark: ['备注', '说明', '福利', '福利待遇', '补充'],
  contact_name: ['联系人', '联系人姓名', '联系姓名'],
  contact_phone: ['联系电话', '电话', '手机', '联系方式', '手机号', '联系手机']
}

function getCanonicalField(rawKey: string): keyof JobSnippet | null {
  const k = rawKey.trim()
  for (const [canonical, aliases] of Object.entries(FIELD_ALIASES) as [
    keyof JobSnippet,
    string[]
  ][]) {
    if (aliases.some((a) => a.toLowerCase() === k.toLowerCase())) return canonical
  }
  // 一些宽松别名（"岗位描述" 已经在 description 里；这里兜底常见的拼写）
  if (k.includes('联系') && (k.includes('人') || k.includes('电话') || k.includes('微信'))) return null
  return null
}

// ─────────────────────── 解析器 ───────────────────────
// 段分隔：--- 单独一行 或 两个及以上空行
// 字段名多别名匹配；中英冒号都行；多行字段（如"岗位描述\n..."）自动续行；
// 单行 "键|键|键" 格式兜底。
//
// 返回的 JobSnippet 已经把联系人姓名/电话拆开、城市从工作地点提取出来。
//
// 容错策略（按需启用，越往后越宽松）：
// 1) 字段名匹配：中英冒号 + 别名表（岗位名 / 职位 / 岗位名称 都行）
// 2) 孤立字段标签：如「岗位描述」独占一行（无冒号）→ 当作新 key，下面的行作为它的 value
// 3) 块首无标签行：开头连续 1-3 行没有冒号时，按启发式识别为 job_name / 薪资 / 公司 / 地点
// 4) value 里粘连字段：如「大学本科招聘人数:1人」→ 拆成 education + headcount
// 5) 单行 `|` 分隔兜底

// 把所有别名拍平成「canonical → 各种别名」的查找表（同时支持「无冒号标签」识别）
const ALL_ALIASES: Record<string, keyof JobSnippet> = {}
for (const [canonical, aliases] of Object.entries(FIELD_ALIASES) as [
  keyof JobSnippet,
  string[]
][]) {
  for (const a of aliases) ALL_ALIASES[a.toLowerCase()] = canonical
}

// 已知字段标签：单独一行写这个字符串（无冒号）也认作新字段起点
const STANDALONE_LABELS = new Set<string>([
  '岗位描述', '职责', '岗位职责', '工作内容', '任职要求', '描述', 'JD', 'jd', 'Jd',
  '备注', '说明', '福利', '福利待遇', '补充',
  '联系人', '联系方式', '联系信息',
  '岗位要求', '要求'
])

function isStandaloneLabel(line: string): boolean {
  return STANDALONE_LABELS.has(line.trim())
}

// 「8000-10000元/月」/「4000-6000」/「面议」/「5k-8k」/「月薪 6000-12000」
function looksLikeSalary(s: string): boolean {
  const t = s.trim()
  if (!t) return false
  if (/^(面议|薪资面议|待遇面议)$/.test(t)) return true
  // 区间：8000-10000 / 5k~8k / 6000～12000
  if (/^[\d.．,，kKwW万]+\s*[-－~～]\s*[\d.．,，kKwW万]+(\s*(元\/月|元\/年|元\/天|元|块|k|w|每月|月|年薪|月薪))?$/i.test(t)) return true
  // 单值月薪：8000元/月 / 6000元 / 5k
  if (/^[\d.．,，kKwW万]+(\s*(元\/月|元\/年|元\/天|元|k|w))+$/i.test(t)) return true
  return false
}

// 「惠州市鲲鹏义齿有限公司」/「深圳市班那马科技有限公司」/「某某商行」
function looksLikeCompany(s: string): boolean {
  const t = s.trim()
  if (!t) return false
  return /(有限公司|股份有限公司|有限责任公司|集团|科技|实业|商行|工作室|事务所|中心|厂|店|公司|医院|学校|学院|有限|合伙|股份)/.test(t)
    && t.length <= 40
}

// 「深圳市龙岗区」/「惠州市惠城区」/「北京朝阳区xx路」
function looksLikeLocation(s: string): boolean {
  const t = s.trim()
  if (!t) return false
  return t.length <= 40 && /^[一-龥]/.test(t) &&
    (/[省市县区镇]$/.test(t) || /路|街|镇|村|大道|巷|弄|号|工业园|科技园|产业园|商务区/.test(t))
}

// 在 value 里切分「粘连」字段：把「大学本科招聘人数:1人」拆成 [教育:大学本科, 招聘人数:1人]
// 输入 value 是字段原始 value，输出 [{key, value}]（key 用原始别名，方便后续 getCanonicalField）
function splitGluedFields(value: string): Array<{ key: string; value: string }> {
  const out: Array<{ key: string; value: string }> = []
  const t = value.trim()
  if (!t) return out
  // 找出 value 里所有「字段别名 + 中英冒号」的位置，按位置切片
  const aliasesFlat = Object.keys(ALL_ALIASES)
  // 转义：把别名按长度从长到短排，避免短别名抢先匹配
  aliasesFlat.sort((a, b) => b.length - a.length)
  const aliasPattern = new RegExp(`(${aliasesFlat.map((a) => a.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})\\s*[:：]`, 'g')
  const matches: Array<{ start: number; alias: string; valueStart: number }> = []
  let m: RegExpExecArray | null
  while ((m = aliasPattern.exec(t)) !== null) {
    matches.push({ start: m.index, alias: m[1], valueStart: m.index + m[0].length })
  }
  if (matches.length === 0) return out
  // 第一段（冒号前的剩余）作为「第一份 value」
  for (let i = 0; i < matches.length; i++) {
    const cur = matches[i]
    const next = matches[i + 1]
    const end = next ? next.start : t.length
    const segValue = t.slice(cur.valueStart, end).trim()
    if (!segValue) continue
    // 去掉 segValue 末尾可能附带的下一个别名（无冒号）
    out.push({ key: cur.alias, value: segValue })
  }
  return out
}

// 块首「无标签」行的启发式分配：line1=岗位名，line2..lineN 逐行猜薪资/公司/地点
function assignLeadPlainLines(
  plainLines: string[]
): Record<string, string> {
  const out: Record<string, string> = {}
  if (plainLines.length === 0) return out
  // 第 1 行 = 岗位名（除非看着像薪资/公司/地点，那整段全归 job_name 一行）
  const first = plainLines[0]
  if (looksLikeSalary(first)) {
    // 全是薪资段？直接当成「薪资」+ 后续继续按启发式
    out['薪资'] = first
    let rest = plainLines.slice(1)
    for (const l of rest) {
      if (looksLikeSalary(l) && !out['薪资']) out['薪资'] = l
      else if (looksLikeCompany(l) && !out['公司']) out['公司'] = l
      else if (looksLikeLocation(l) && !out['工作地点']) out['工作地点'] = l
      else if (!out['岗位名']) out['岗位名'] = l
    }
    return out
  }
  out['岗位名'] = first
  for (const l of plainLines.slice(1)) {
    if (looksLikeSalary(l) && !out['薪资']) out['薪资'] = l
    else if (looksLikeCompany(l) && !out['公司']) out['公司'] = l
    else if (looksLikeLocation(l) && !out['工作地点']) out['工作地点'] = l
    else if (!out['岗位名']) out['岗位名'] = out['岗位名'] + '\n' + l
    else {
      // 都不是就拼回 job_name（让 LLM 自己看懂）
      out['岗位名'] = out['岗位名'] + '\n' + l
    }
  }
  return out
}

// 解析一个 block，返回字段字典（值为字符串）。
// 1) 先把每行分成「kv / plain / empty」三类（kv 又分带冒号和孤立标签）
// 2) 按顺序写入 fields，plain 续行进 currentKey；块首 plain 用 assignLeadPlainLines 启发式
// 3) value 落地前过 splitGluedFields 拆粘连
// 4) 兜底：单行 `|` 格式
function parseBlock(block: string): Record<string, string> {
  const rawLines = block.split(/\r?\n/)
  const lines = rawLines.map((l) => l.trim())

  // 阶段 1：tokenize
  type Tok =
    | { k: 'kv'; key: string; value: string }
    | { k: 'plain'; text: string }
    | { k: 'empty' }
  const tokens: Tok[] = []
  for (const line of lines) {
    if (!line) {
      tokens.push({ k: 'empty' })
      continue
    }
    const m = line.match(/^\s*([^：:\n]+?)\s*[:：]\s*(.*)$/)
    if (m) {
      tokens.push({ k: 'kv', key: m[1].trim(), value: m[2].trim() })
    } else if (isStandaloneLabel(line)) {
      tokens.push({ k: 'kv', key: line, value: '' })
    } else {
      tokens.push({ k: 'plain', text: line })
    }
  }

  // 阶段 2：拼装 fields
  const fields: Record<string, string> = {}
  let currentKey: string | null = null
  let currentValue: string[] = []

  // 收集「块首 plain 行」用于启发式（仅在第一个 kv 之前）
  const leadPlain: string[] = []
  let sawFirstKv = false

  const flush = (): void => {
    if (!currentKey) return
    const joined = currentValue.join('\n').trim()
    // value 里粘连的字段拆出来
    const pieces = splitGluedFields(joined)
    if (pieces.length === 0) {
      fields[currentKey] = joined
    } else {
      // 第一段 value = 原 key 下的内容（去掉 leading）
      // splitGluedFields 会把整段全切成多份，第一份的 value 就是冒号前的内容；这里把整段合并后切片
      const aliasesFlat = Object.keys(ALL_ALIASES).sort((a, b) => b.length - a.length)
      const aliasPattern = new RegExp(
        `(${aliasesFlat
          .map((a) => a.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
          .join('|')})\\s*[:：]`
      )
      const headMatch = joined.match(aliasPattern)
      let head = ''
      if (headMatch?.index !== undefined) {
        head = joined.slice(0, headMatch.index).trim().replace(/[\s|｜]+$/, '').trim()
      }
      if (head) fields[currentKey] = head
      for (const p of pieces) {
        if (!(p.key in fields)) fields[p.key] = p.value
      }
    }
    currentKey = null
    currentValue = []
  }

  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]
    if (t.k === 'kv') {
      // 进入 kv 之前先把 leadPlain 落地
      if (!sawFirstKv && leadPlain.length > 0) {
        for (const [k, v] of Object.entries(assignLeadPlainLines(leadPlain))) {
          if (!(k in fields)) fields[k] = v
        }
        leadPlain.length = 0
      }
      sawFirstKv = true
      flush()
      currentKey = t.key
      currentValue = t.value ? [t.value] : []
    } else if (t.k === 'plain') {
      if (currentKey) {
        currentValue.push(t.text)
      } else {
        leadPlain.push(t.text)
      }
    } else {
      // empty：当前 key 下的空行 = 段落分隔（续行）；否则忽略
      if (currentKey) currentValue.push('')
    }
  }
  // 收尾：把 leadPlain 落地
  if (leadPlain.length > 0) {
    for (const [k, v] of Object.entries(assignLeadPlainLines(leadPlain))) {
      if (!(k in fields)) fields[k] = v
    }
  }
  flush()

  // 兜底：单行 "键|键|键" 格式。
  // 同时把首字段 value 里残留的 `|` 也再切一次（例如「岗位名:烘焙学徒 | 薪资：4000-6000」）。
  const pipeSplit = (s: string): string[] => s.split(/\s*[|｜]\s*/)
  const tryKvPair = (p: string): { key: string; value: string } | null => {
    const m = p.match(/^\s*([^：:]+?)\s*[:：]\s*(.+?)\s*$/)
    return m ? { key: m[1].trim(), value: m[2].trim() } : null
  }
  // 1) 把第一个 key 的 value 里残留的 `|` 也拆开（避免「岗位名 = 整段」）
  const firstKey = Object.keys(fields)[0]
  if (firstKey && fields[firstKey].includes('|')) {
    const parts = pipeSplit(fields[firstKey]).map((s) => s.trim()).filter(Boolean)
    if (parts.length > 1) {
      // 先把首字段清空，再按 parts 解析
      const headVal = fields[firstKey]
      delete fields[firstKey]
      const reassembled: Record<string, string> = { [firstKey]: '' }
      for (const p of parts) {
        const kv = tryKvPair(p)
        if (kv) {
          const cleaned = kv.value.replace(/[\s|｜]+$/, '').trim()
          if (!(kv.key in fields) && !(kv.key in reassembled)) reassembled[kv.key] = cleaned
        } else {
          // 没冒号的尾部片段附回 headVal
          reassembled[firstKey] = reassembled[firstKey]
            ? reassembled[firstKey] + ' | ' + p
            : (reassembled[firstKey] || '') + p
        }
      }
      if (!reassembled[firstKey]) delete reassembled[firstKey]
      for (const [k, v] of Object.entries(reassembled)) {
        if (!(k in fields)) fields[k] = v
      }
      // 兜底：headVal 如果丢了，可能需要保留，但通常已经被 parts 覆盖
      void headVal
    }
  }
  // 2) 整体走 pipe 兜底（适用于整段单行 pipe 格式）
  if (Object.keys(fields).length <= 1 && block.includes('|')) {
    for (const p of pipeSplit(block)) {
      const kv = tryKvPair(p)
      if (kv && !(kv.key in fields)) {
        fields[kv.key] = kv.value.replace(/[\s|｜]+$/, '').trim()
      }
    }
  }
  // 3) 最后兜底：把每个 value 末尾残留的 `|` 都清掉（防 head 之外的字段还带尾巴）
  for (const k of Object.keys(fields)) {
    fields[k] = fields[k].replace(/[\s|｜]+$/, '').trim()
  }
  return fields
}

function parseContact(raw: string | undefined): {
  contact_name?: string
  contact_phone?: string
} {
  if (!raw?.trim()) return {}
  const s = raw.trim()
  // 11 位手机号（可能带 +86 / 86 前缀 / 空格 / 横线）
  const phoneMatch = s.replace(/\s|-/g, '').match(/(?:\+?86)?1[3-9]\d{9}/)
  const phone = phoneMatch?.[0]?.replace(/^(?:\+?86)/, '')
  const rest = phone ? s.replace(phoneMatch![0], '').trim() : s
  // 姓名：2-4 个汉字（不含"电话"/"微信"等前缀）
  const cleaned = rest.replace(/(电话|微信|联系人|手机|HR|hr)[:：]?/g, '').trim()
  const nameMatch = cleaned.match(/^[一-龥]{2,4}/)
  const name = nameMatch?.[0]
  const out: { contact_name?: string; contact_phone?: string } = {}
  if (name) out.contact_name = name
  if (phone) out.contact_phone = phone
  return out
}

function extractCity(workPlace: string | undefined): string {
  if (!workPlace) return ''
  // 工作地点: 深圳市龙岗区 → 深圳市
  const m = workPlace.match(/^(.+?[市])(.+?(?:区|县|旗|镇|市))/)
  if (m) return m[1]
  // 北京市/上海市/天津市/重庆市（直辖市特殊处理）
  const mh = workPlace.match(/^(北京|上海|天津|重庆)市?/)
  if (mh) return mh[1] + '市'
  const m2 = workPlace.match(/^(.+?[市])/)
  return m2?.[1] ?? workPlace.slice(0, 8)
}

export function parseJobText(raw: string): JobSnippet[] {
  if (!raw?.trim()) return []
  const blocks = raw
    .split(/\n\s*-{2,}\s*\n|\n{2,}/)
    .map((s) => s.trim())
    .filter(Boolean)

  const out: JobSnippet[] = []
  for (const block of blocks) {
    const fields = parseBlock(block)
    // 把字段映射到 canonical
    const canonical: Record<string, string> = {}
    for (const [k, v] of Object.entries(fields)) {
      const ck = getCanonicalField(k)
      if (ck && !canonical[ck]) canonical[ck] = v
      // 未识别的字段塞进 remark
      if (!ck) {
        canonical['remark'] = canonical['remark']
          ? `${canonical['remark']}\n${k}:${v}`
          : `${k}:${v}`
      }
    }

    const work_place = canonical['work_place'] || canonical['city']
    // 从整段 block 里挖出联系人/电话行（包括被启发式吞进 job_name 的那种）
    const extracted = extractContactsFromText(
      `${block}\n${canonical['remark'] ?? ''}\n${canonical['description'] ?? ''}`
    )
    // 联系人字段若已从 aliases 命中（如 `联系人：张秀丽`），先按「姓名+电话」格式拆；否则用挖出来的
    const fromAlias = parseContact(
      [canonical['contact_name'], canonical['contact_phone']].filter(Boolean).join(' ')
    )
    const contact_name =
      fromAlias.contact_name || extracted.contact_name || undefined
    const contact_phone =
      fromAlias.contact_phone || extracted.contact_phone || undefined
    // 清理 description / remark 里被抽走的联系行
    const cleanedDescription = stripContactLines(canonical['description'])
    const cleanedRemark = cleanRemark(stripContactLines(canonical['remark']))

    const job_name = canonical['job_name']
    if (!job_name) continue
    out.push({
      job_name,
      company: canonical['company'],
      salary: canonical['salary'],
      work_place,
      city: extractCity(work_place),
      education: canonical['education'],
      experience: canonical['experience'],
      headcount: canonical['headcount'],
      job_type: canonical['job_type'],
      description: cleanedDescription,
      remark: cleanedRemark,
      contact_name,
      contact_phone
    })
  }
  return out
}

// 从整段文本中提取「联系人 / 联系电话」行（无冒号也行），返回挖出来的姓名+电话
function extractContactsFromText(
  text: string
): { contact_name?: string; contact_phone?: string } {
  if (!text) return {}
  const lines = text.split(/\r?\n/)
  const phoneRe = /(?:\+?86)?1[3-9]\d{9}/
  const nameLineRe = /^\s*(?:联系人|联系姓名|联系人姓名|HR|hr)[：:\s]+([^\n]+)$/i
  const phoneLineRe = /^\s*(?:联系电话|联系手机|电话|手机|联系方式|手机号)[：:\s]+([^\n]+)$/i
  let name: string | undefined
  let phone: string | undefined
  for (const raw of lines) {
    const l = raw.trim()
    if (!l) continue
    const phoneMatch = l.replace(/[\s-]/g, '').match(/(?:\+?86)?1[3-9]\d{9}/)
    if (phoneMatch && !phone) phone = phoneMatch[0].replace(/^(?:\+?86)/, '')
    const nm = l.match(nameLineRe)
    if (nm && !name) {
      const cleaned = nm[1].replace(/(电话|微信|手机|HR|hr)[:：]?/g, '').trim()
      const m = cleaned.match(/^[一-龥]{2,4}/)
      if (m) name = m[0]
    }
  }
  return { contact_name: name, contact_phone: phone }
}

// 去掉含联系人 / 电话的行
function stripContactLines(text: string | undefined): string | undefined {
  if (!text) return undefined
  const out = text
    .split(/\r?\n/)
    .filter((l) => !/^\s*(联系人|联系电话|联系手机|电话|手机|联系方式|手机号|HR|hr)\s*[:：\s]/.test(l) && !phoneOnlyLine(l))
    .join('\n')
    .trim()
  return out || undefined
}

// 整行就是电话号码（如「18003037236」「18003037236;」）
function phoneOnlyLine(l: string): boolean {
  const t = l.trim().replace(/[;；,，。\s-]/g, '')
  return /^(\+?86)?1[3-9]\d{9}$/.test(t)
}

// 清理 remark：去掉已经单独抽出去的"联系人：xxx"
function cleanRemark(remark: string | undefined): string | undefined {
  if (!remark) return undefined
  return remark
    .split(/\r?\n/)
    .filter((l) => !/^\s*联系人[：:]/.test(l))
    .filter((l) => !/^\s*(?:电话|手机|微信|HR|hr)[：:]/i.test(l))
    .join('\n')
    .trim() || undefined
}