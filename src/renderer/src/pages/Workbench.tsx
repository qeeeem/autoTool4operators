import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  App,
  Alert,
  Button,
  Checkbox,
  DatePicker,
  Drawer,
  Input,
  Modal,
  Popconfirm,
  Segmented,
  Select,
  Tag,
  Typography,
  message as antdMessage
} from 'antd'
import type {
  AiRewriteRow,
  CollectConfig,
  GeneratedItem,
  PostRow,
  PostSortBy,
  RewriteErrorRow
} from '../../../preload/index.d'
import { copyText, formatBatchForCopy, formatForCopy } from '../utils/copyFormat'
import { useCollectLog, ensureProgressSubscribed } from '../stores/collectLog'

// ────────────────────────────────────────────────────────────────────────────
// 内容工作台（设计稿「界面优化方案」）：把「热点素材库」+「AI 改写」合并为双栏。
// - 平台 tab 全局联动左右两栏
// - 左栏「素材」：筛选 + 列表（勾选/阅读），勾选项即作为 AI 生成的 sourcePostIds
// - 右栏「AI 改写」：今日岗位（必填）+ 卡片网格（点击复制）
// - 顶部「采集设置 / 立即采集」→ 采集抽屉（复用原热点采集逻辑）
// - 「阅读」抽屉：看完整正文 + 选用此素材
// 全部 IPC 沿用原 collect / rewrite / sensitive 通道，不改后端。
// ────────────────────────────────────────────────────────────────────────────

const JOB_TEXT_KEY = 'ai_rewrite:jobText'
const KEYWORDS_KEY = 'ai_rewrite:keywords' // 关键词模式输入（与采集关键词无关）
const MAX_TAGS_VISIBLE = 6
const MAT_LIMIT = 100

type RewriteMode = 'job' | 'keyword'

// 工作台平台 tab（与改写支持的平台一致）
const PLATFORMS: { key: string; label: string }[] = [
  { key: 'xiaohongshu', label: '小红书' },
  { key: 'zhihu', label: '知乎' },
  { key: 'weibo', label: '微博' },
  { key: 'cnblogs', label: '博客园' },
  { key: 'sohu', label: '搜狐' }
]
const PLATFORM_LABEL: Record<string, string> = {
  xiaohongshu: '小红书',
  zhihu: '知乎',
  weibo: '微博',
  toutiao: '头条',
  cnblogs: '博客园',
  sohu: '搜狐'
}
const STATUS_OPTS = [
  { value: 'full', label: '完整正文' },
  { value: 'partial', label: '仅标题/部分' }
]

const TEAL = '#00bebd'
const TEAL_DK = '#00a3a2'

interface ViewCard {
  key: string
  source: 'memory' | 'db'
  rowId: number | null
  item: GeneratedItem
  mock?: boolean
}
interface ErrorInfo {
  title: string
  message: string
  stack?: string
  context?: Record<string, unknown>
}

function safeParseArray(s: string): string[] {
  try {
    const v = JSON.parse(s)
    return Array.isArray(v) ? v.map((x: unknown) => String(x)) : []
  } catch {
    return []
  }
}

// 互动数显示：>=1万 缩写成「x.x万」，否则原样。null 显示 0。
function formatCount(n: number | null): string {
  if (n == null) return '0'
  if (n >= 10000) return (n / 10000).toFixed(n % 10000 === 0 ? 0 : 1) + '万'
  return String(n)
}

// 小红书素材排序选项（互动数；其它平台无此数据，不展示该控件）
const XHS_SORT_OPTS = [
  { value: 'default', label: '默认排序' },
  { value: 'liked', label: '最多点赞' },
  { value: 'comment', label: '最多评论' },
  { value: 'collect', label: '最多收藏' }
]

export default function Workbench(): JSX.Element {
  const { message } = App.useApp()
  const [platform, setPlatform] = useState<string>('xiaohongshu')
  const platLabel = PLATFORM_LABEL[platform] ?? platform

  // ── 左栏：素材 ──
  const [mats, setMats] = useState<PostRow[]>([])
  const [matLoading, setMatLoading] = useState(false)
  const [fDate, setFDate] = useState<string | undefined>()
  const [fStatus, setFStatus] = useState<string | undefined>()
  const [fKeyword, setFKeyword] = useState<string | undefined>()
  const [fSort, setFSort] = useState<PostSortBy>('default') // 小红书素材按互动数排序
  const [selectedIds, setSelectedIds] = useState<number[]>([])
  const [readingId, setReadingId] = useState<number | null>(null)

  // ── 右栏：AI 改写 ──
  const [generating, setGenerating] = useState(false)
  // 改写模式：岗位信息 / 关键词（所有平台通用，tab 切换）
  const [mode, setMode] = useState<RewriteMode>('job')
  const [jdMode, setJdMode] = useState<'mix' | 'with' | 'without'>('mix')
  const [wordMin, setWordMin] = useState(100)
  const [wordMax, setWordMax] = useState(500)
  // 关键词模式输入（与采集关键词无关），localStorage 持久化
  const [keywords, setKeywords] = useState<string>(() => {
    try {
      return localStorage.getItem(KEYWORDS_KEY) ?? ''
    } catch {
      return ''
    }
  })
  // AI 改写卡片勾选：批量复制只复制勾选项（按卡片 key）
  const [selectedCardKeys, setSelectedCardKeys] = useState<string[]>([])
  // 本次生成的临时卡片（带 DB id，便于和素材一致地「删除选中」）；记 mode 用于按模式分栏
  const [memCards, setMemCards] = useState<
    { item: GeneratedItem; id: number; mock: boolean; mode: RewriteMode }[]
  >([])
  const [dbRows, setDbRows] = useState<AiRewriteRow[]>([])
  const [keyMissing, setKeyMissing] = useState(false)
  const [jobText, setJobText] = useState<string>(() => {
    try {
      return localStorage.getItem(JOB_TEXT_KEY) ?? ''
    } catch {
      return ''
    }
  })

  // ── 错误 / 日志 ──
  const [errModal, setErrModal] = useState<ErrorInfo | null>(null)
  const [logOpen, setLogOpen] = useState(false)
  const [logRows, setLogRows] = useState<RewriteErrorRow[]>([])
  const [logLoading, setLogLoading] = useState(false)

  // ── 立即采集 + 采集关键词（录入入口在工作台；平台开关 / topN / 搜索筛选仍在设置页） ──
  const [running, setRunning] = useState(false)
  const [collectCfg, setCollectCfg] = useState<CollectConfig | null>(null)
  const [collectKw, setCollectKw] = useState('') // 采集关键词，逗号分隔；落盘到 config

  // 持久化今日岗位
  useEffect(() => {
    try {
      if (jobText) localStorage.setItem(JOB_TEXT_KEY, jobText)
      else localStorage.removeItem(JOB_TEXT_KEY)
    } catch {
      /* 隐私模式等：仅内存态 */
    }
  }, [jobText])

  // 持久化关键词模式输入
  useEffect(() => {
    try {
      if (keywords) localStorage.setItem(KEYWORDS_KEY, keywords)
      else localStorage.removeItem(KEYWORDS_KEY)
    } catch {
      /* 仅内存态 */
    }
  }, [keywords])

  // 载入采集配置 + 回填采集关键词（小红书）
  useEffect(() => {
    void window.api.collect.getConfig().then((c) => {
      setCollectCfg(c)
      const kw = c.platforms?.xiaohongshu?.keywords ?? []
      if (kw.length) setCollectKw(kw.join('，'))
    })
  }, [])

  // 载入 AI 改写配置并回填字数范围（实现"记住上次"）
  useEffect(() => {
    void window.api.rewrite.getConfig().then((cfg) => {
      if (cfg.word_min) setWordMin(cfg.word_min)
      if (cfg.word_max) setWordMax(cfg.word_max)
    })
  }, [])

  // 把采集关键词并入小红书配置并落盘（采集前 / 输入失焦时调用）
  const persistCollectKw = useCallback(async (): Promise<CollectConfig | null> => {
    if (!collectCfg) return null
    const kw = collectKw
      .split(/[,，]/)
      .map((s) => s.trim())
      .filter(Boolean)
    const next: CollectConfig = {
      ...collectCfg,
      platforms: {
        ...collectCfg.platforms,
        xiaohongshu: { ...collectCfg.platforms.xiaohongshu, keywords: kw }
      }
    }
    await window.api.collect.setConfig(next)
    setCollectCfg(next)
    return next
  }, [collectCfg, collectKw])

  // ── 加载：素材 / 改写结果 / Key 状态 ──
  const loadMats = useCallback(async (): Promise<void> => {
    setMatLoading(true)
    try {
      const r = await window.api.collect.listPosts({
        platform,
        collected_date: fDate,
        content_status: fStatus,
        keyword: fKeyword,
        sortBy: fSort,
        limit: MAT_LIMIT,
        offset: 0
      })
      setMats(r.rows)
    } finally {
      setMatLoading(false)
    }
  }, [platform, fDate, fStatus, fKeyword, fSort])

  // 按平台 + 模式拉历史卡片（关键词/岗位各自分栏）
  const loadDb = useCallback(async (p: string, m: RewriteMode): Promise<void> => {
    const r = await window.api.rewrite.list({ platform: p, mode: m, limit: 50, offset: 0 })
    setDbRows(r.rows)
  }, [])

  const loadKeyMissing = useCallback(async (): Promise<void> => {
    const c = await window.api.rewrite.getConfig()
    setKeyMissing(!c.api_key.trim())
  }, [])

  useEffect(() => {
    void loadMats()
  }, [loadMats])

  // 切平台：清空本次临时结果与勾选（平台隔离）；互动数排序仅小红书有，切走时复位
  useEffect(() => {
    setMemCards([])
    setSelectedIds([])
    setSelectedCardKeys([])
    if (platform !== 'xiaohongshu') setFSort('default')
  }, [platform])

  // 切平台 / 切模式：拉对应平台 + 模式的历史卡片（临时卡片不清，靠 mode 过滤显示）
  useEffect(() => {
    void loadDb(platform, mode)
  }, [platform, mode, loadDb])

  useEffect(() => {
    void loadKeyMissing()
    ensureProgressSubscribed()
  }, [loadKeyMissing])

  // ── 素材交互 ──
  const toggleSel = (id: number): void =>
    setSelectedIds((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]))

  const reading = useMemo(
    () => mats.find((m) => m.id === readingId) ?? null,
    [mats, readingId]
  )

  const exportMats = async (): Promise<void> => {
    const r = await window.api.collect.exportPosts({
      platform,
      collected_date: fDate,
      content_status: fStatus,
      keyword: fKeyword
    })
    if (!r.canceled && r.ok) message.success(`已导出 ${r.count} 条素材（Excel）`)
  }

  // 全选/反选当前列表（仅作用于当前筛选下加载出来的素材）
  const allSelected = mats.length > 0 && mats.every((m) => selectedIds.includes(m.id))
  const toggleSelectAll = (): void => {
    if (allSelected) setSelectedIds([])
    else setSelectedIds(mats.map((m) => m.id))
  }

  // 删除选中素材：DB 物理删除（不可恢复，二次确认在按钮上）
  const deleteSelected = async (): Promise<void> => {
    if (selectedIds.length === 0) return
    const r = await window.api.collect.deletePosts(selectedIds)
    if (r.ok) {
      message.success(`已删除 ${r.deleted} 条素材`)
      if (readingId !== null && selectedIds.includes(readingId)) setReadingId(null)
      setSelectedIds([])
      await loadMats()
    }
  }

  // ── AI 改写：生成 ──
  const cards: ViewCard[] = useMemo(() => {
    // 临时卡片按当前模式过滤：关键词生成的只在关键词 tab、岗位生成的只在岗位 tab
    const memOfMode = memCards.filter((m) => m.mode === mode)
    const mem: ViewCard[] = memOfMode.map((m) => ({
      key: `mem_${m.id}`,
      source: 'memory',
      rowId: m.id,
      item: m.item,
      mock: m.mock
    }))
    // 本次生成的卡片已带 DB id，DB 列表（已按 mode 查）按 id 去重，避免重复展示
    const memIds = new Set(memOfMode.map((m) => m.id))
    const db: ViewCard[] = dbRows
      .filter((r) => r.title && !memIds.has(r.id))
      .map((r) => ({
        key: `db_${r.id}`,
        source: 'db',
        rowId: r.id,
        item: { title: r.title, content: r.content, tags: safeParseArray(r.tags_json) }
      }))
    return [...mem, ...db]
  }, [memCards, dbRows, mode])

  const onGenerate = async (): Promise<void> => {
    if (mode === 'job' && !jobText.trim()) {
      message.warning('请先在「今日岗位」填写岗位信息')
      return
    }
    if (mode === 'keyword' && !keywords.trim()) {
      message.warning('请先填写关键词')
      return
    }
    setGenerating(true)
    try {
      const r = await window.api.rewrite.generate(platform, {
        mode,
        // 岗位模式传 jobText、不掺素材；关键词模式传 keywords + 勾选的素材
        jobText: mode === 'job' ? jobText : undefined,
        keywords: mode === 'keyword' ? keywords : undefined,
        sourcePostIds: mode === 'keyword' && selectedIds.length > 0 ? selectedIds : undefined,
        jdMode,
        wordMin,
        wordMax
      })
      if (!r.ok) {
        const jobBlocks = jobText
          .split(/\n\s*-{2,}\s*\n|\n{2,}/)
          .map((s) => s.trim())
          .filter(Boolean).length
        setErrModal({
          title: '文案生成失败',
          message:
            r.error ?? (r.warnings.length > 0 ? r.warnings.join('\n') : '未知错误（请打开错误日志）'),
          context: {
            platform,
            mock: r.mock,
            batchId: r.batchId || '（无）',
            jobBlocks,
            itemsCount: r.items.length,
            model: r.model,
            warnings: r.warnings
          }
        })
        return
      }
      if (r.warnings.length > 0) antdMessage.warning(r.warnings.join('\n'))
      // 用 insertedIds 给每条临时卡片带上 DB id（与 items 同序），删除时即可走 rewrite.remove
      // 记下生成时的 mode，保证它只在对应 tab 显示
      setMemCards(
        r.items.map((it, i) => ({ item: it, id: r.insertedIds[i] ?? -1, mock: r.mock, mode }))
      )
      await loadDb(platform, mode)
      if (r.items.length > 0) {
        message.success(
          r.mock
            ? `已生成 ${r.items.length} 条（未配置 API Key，当前为占位数据）`
            : `已生成 ${r.items.length} 条`
        )
      }
    } catch (e) {
      const err = e as Error
      setErrModal({
        title: '文案生成异常',
        message: err.message,
        stack: err.stack,
        context: { platform, jobTextLen: jobText.length }
      })
    } finally {
      setGenerating(false)
    }
  }

  const onCopyCard = async (c: ViewCard): Promise<void> => {
    const ok = await copyText(formatForCopy(c.item))
    if (ok) message.success('已复制该文案')
    else message.error('复制失败，请手动选取')
  }
  const toggleCard = (key: string): void =>
    setSelectedCardKeys((s) => (s.includes(key) ? s.filter((k) => k !== key) : [...s, key]))

  // 全选/反选当前所有文案卡片
  const allCardsSelected = cards.length > 0 && cards.every((c) => selectedCardKeys.includes(c.key))
  const toggleSelectAllCards = (): void => {
    if (allCardsSelected) setSelectedCardKeys([])
    else setSelectedCardKeys(cards.map((c) => c.key))
  }

  const onBatchCopy = async (): Promise<void> => {
    if (cards.length === 0) {
      message.info('当前无可复制的文案')
      return
    }
    // 有勾选则只复制勾选项；未勾选则回退复制全部（并在提示里说明）
    const picked = cards.filter((c) => selectedCardKeys.includes(c.key))
    const target = picked.length > 0 ? picked : cards
    const ok = await copyText(formatBatchForCopy(target.map((c) => c.item)))
    if (ok) {
      message.success(
        picked.length > 0
          ? `已复制勾选的 ${picked.length} 条`
          : `未勾选，已复制全部 ${cards.length} 条`
      )
    } else {
      message.error('复制失败，请手动选取')
    }
  }

  // ── 错误日志 ──
  const loadLog = useCallback(async (): Promise<void> => {
    setLogLoading(true)
    try {
      setLogRows(await window.api.rewrite.listErrors(100))
    } finally {
      setLogLoading(false)
    }
  }, [])
  useEffect(() => {
    if (logOpen) void loadLog()
  }, [logOpen, loadLog])

  // ── 删除选中文案（与素材删除一致：勾选 → 删除）──
  const deleteSelectedCards = async (): Promise<void> => {
    const ids = cards
      .filter((c) => selectedCardKeys.includes(c.key) && c.rowId != null)
      .map((c) => c.rowId as number)
    if (ids.length === 0) return
    const r = await window.api.rewrite.remove(ids)
    if (r.ok) {
      message.success(`已删除 ${r.deleted} 条文案`)
      setMemCards((prev) => prev.filter((m) => !ids.includes(m.id)))
      setSelectedCardKeys([])
      await loadDb(platform, mode)
    }
  }

  // ── 立即采集：先落盘采集关键词，再用「设置 → 采集」里的平台开关 / 筛选配置跑 ──
  const runCollect = async (): Promise<void> => {
    setRunning(true)
    try {
      await persistCollectKw() // 采集前落盘最新关键词
    } catch (e) {
      message.error('保存采集关键词失败：' + (e as Error).message)
      setRunning(false)
      return
    }
    useCollectLog.getState().append(`──── ${new Date().toLocaleTimeString()} 开始 ────`)
    try {
      const r = await window.api.collect.runNow()
      // 余额/额度不足：弹明确提示 + 充值链接，避免用户对着 0 结果发懵
      if (r.quotaError) {
        useCollectLog.getState().append('⚠ ' + r.quotaError)
        Modal.error({
          title: 'TikHub 余额不足',
          content: (
            <div>
              <div style={{ marginBottom: 8 }}>{r.quotaError}</div>
              <a href="https://user.tikhub.io/users/add_credit" target="_blank" rel="noreferrer">
                前往 TikHub 充值 ↗
              </a>
            </div>
          )
        })
      }
      const t = r.stats.reduce(
        (s, x) => ({ ins: s.ins + x.inserted, skip: s.skip + x.skipped, fail: s.fail + x.failed }),
        { ins: 0, skip: 0, fail: 0 }
      )
      if (!r.quotaError) {
        message.success(`采集完成：新增 ${t.ins}，跳过 ${t.skip}，失败 ${t.fail}`)
      }
      await loadMats()
    } catch (e) {
      message.error('采集失败：' + (e as Error).message)
    } finally {
      setRunning(false)
    }
  }

  return (
    <>
      {/* ===== header ===== */}
      <header
        style={{
          height: 60,
          flexShrink: 0,
          background: '#fff',
          borderBottom: '1px solid #eef1f3',
          display: 'flex',
          alignItems: 'center',
          padding: '0 22px',
          gap: 14
        }}
      >
        <span style={{ fontSize: 16, fontWeight: 600 }}>内容工作台</span>
        {/* <span style={{ marginLeft: 10, fontSize: 12, color: '#a4adb6' }}>
          采集关键词与「立即采集」在左侧素材区
        </span> */}
      </header>

      {/* ===== platform global tabs ===== */}
      <div
        style={{
          height: 50,
          flexShrink: 0,
          background: '#fff',
          borderBottom: '1px solid #eef1f3',
          display: 'flex',
          alignItems: 'center',
          padding: '0 22px',
          gap: 6
        }}
      >
        <span style={{ fontSize: 12, color: '#a4adb6', marginRight: 6 }}>平台</span>
        {PLATFORMS.map((p) => {
          const active = p.key === platform
          return (
            <div
              key={p.key}
              onClick={() => setPlatform(p.key)}
              style={{
                height: 32,
                padding: '0 15px',
                borderRadius: 8,
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                background: active ? TEAL : '#f2f5f6',
                color: active ? '#fff' : '#1f2733'
              }}
            >
              <span style={{ fontSize: 13, fontWeight: 500 }}>{p.label}</span>
            </div>
          )
        })}
      </div>

      {/* ===== 未配置 LLM Key 提示 ===== */}
      {keyMissing && (
        <Alert
          type="warning"
          showIcon
          banner
          message="未配置 LLM API Key：「文案生成」输出占位数据。请到「设置 → AI 改写」填写 MiniMax Key。"
          style={{ flexShrink: 0 }}
        />
      )}

      {/* ===== 双栏 ===== */}
      <div
        style={{
          flex: 1,
          display: 'flex',
          gap: 16,
          padding: '16px 20px',
          overflow: 'hidden',
          minHeight: 0
        }}
      >
        {/* ---- LEFT: 素材 ---- */}
        <section
          style={{
            flex: 0.92,
            display: 'flex',
            flexDirection: 'column',
            minWidth: 0,
            background: '#fff',
            border: '1px solid #eef1f3',
            borderRadius: 12,
            overflow: 'hidden'
          }}
        >
          <div
            style={{
              padding: '13px 16px',
              borderBottom: '1px solid #f3f5f6',
              display: 'flex',
              alignItems: 'center',
              gap: 8
            }}
          >
            <span style={{ fontWeight: 600 }}>素材</span>
            <span style={{ fontSize: 12, color: '#8a949e' }}>
              · {platLabel} · {mats.length} 条
            </span>
            <div style={{ marginLeft: 'auto', display: 'flex', gap: 8 }}>
              <Button size="small" onClick={() => void loadMats()} loading={matLoading}>
                刷新
              </Button>
              <Button
                size="small"
                disabled={mats.length === 0}
                style={mats.length === 0 ? undefined : { color: '#16a34a', borderColor: '#bfe6cd' }}
                onClick={() => void exportMats()}
              >
                ⤓ 导出 Excel
              </Button>
            </div>
          </div>

          {/* 采集关键词 + 立即采集（小红书搜索入口用关键词；其它平台抓榜忽略关键词） */}
          <div
            style={{
              padding: '10px 16px',
              borderBottom: '1px solid #f3f5f6',
              display: 'flex',
              gap: 8,
              alignItems: 'center'
            }}
          >
            <Input
              size="small"
              placeholder="采集关键词（逗号分隔，小红书搜索用；留空抓热榜）"
              value={collectKw}
              onChange={(e) => setCollectKw(e.target.value)}
              onBlur={() => void persistCollectKw()}
              style={{ flex: 1 }}
            />
            <Button
              size="small"
              type="primary"
              loading={running}
              onClick={() => void runCollect()}
            >
              立即采集
            </Button>
          </div>

          {/* 筛选 */}
          <div
            style={{
              padding: '10px 16px',
              borderBottom: '1px solid #f3f5f6',
              display: 'flex',
              gap: 8,
              alignItems: 'center'
            }}
          >
            <DatePicker
              size="small"
              placeholder="日期"
              style={{ width: 120 }}
              onChange={(_, ds) => setFDate((ds as string) || undefined)}
            />
            <Select
              size="small"
              allowClear
              placeholder="状态"
              style={{ width: 120 }}
              options={STATUS_OPTS}
              value={fStatus}
              onChange={(v) => setFStatus(v)}
            />
            {platform === 'xiaohongshu' && (
              <Select
                size="small"
                style={{ width: 120 }}
                options={XHS_SORT_OPTS}
                value={fSort}
                onChange={(v) => setFSort(v as PostSortBy)}
                title="按互动数排序（仅小红书）"
              />
            )}
            <Input.Search
              size="small"
              allowClear
              placeholder="标题 / 正文关键词"
              style={{ flex: 1 }}
              onSearch={(v) => setFKeyword(v || undefined)}
            />
          </div>

          {/* 列表 */}
          <div style={{ flex: 1, overflow: 'auto', minHeight: 0 }}>
            {mats.length === 0 ? (
              <div
                style={{
                  height: '100%',
                  minHeight: 280,
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 8,
                  color: '#b7bec5'
                }}
              >
                <div style={{ fontSize: 30 }}>🗂</div>
                <div style={{ fontSize: 13 }}>{platLabel} 暂无素材</div>
                <div style={{ fontSize: 12, color: '#cdd3d8' }}>
                  点击右上角「立即采集」重新获取
                </div>
              </div>
            ) : (
              mats.map((m) => {
                const checked = selectedIds.includes(m.id)
                const full = m.content_status === 'full'
                return (
                  <div
                    key={m.id}
                    onClick={() => setReadingId(m.id)}
                    style={{
                      display: 'flex',
                      gap: 11,
                      padding: '12px 16px',
                      borderBottom: '1px solid #f7f9fa',
                      cursor: 'pointer'
                    }}
                  >
                    <div
                      onClick={(e) => {
                        e.stopPropagation()
                        toggleSel(m.id)
                      }}
                      style={{ flexShrink: 0, marginTop: 2 }}
                    >
                      {checked ? (
                        <div
                          style={{
                            width: 18,
                            height: 18,
                            borderRadius: 5,
                            background: TEAL,
                            color: '#fff',
                            fontSize: 12,
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center'
                          }}
                        >
                          ✓
                        </div>
                      ) : (
                        <div
                          style={{
                            width: 18,
                            height: 18,
                            borderRadius: 5,
                            border: '1.5px solid #cfd6db'
                          }}
                        />
                      )}
                    </div>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div
                        style={{
                          fontSize: 13.5,
                          fontWeight: 500,
                          lineHeight: 1.45,
                          marginBottom: 5,
                          display: '-webkit-box',
                          WebkitLineClamp: 2,
                          WebkitBoxOrient: 'vertical',
                          overflow: 'hidden'
                        }}
                      >
                        {m.title || '（无标题）'}
                      </div>
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 8,
                          fontSize: 12,
                          color: '#a4adb6'
                        }}
                      >
                        <span>{m.collected_date}</span>
                        <span>·</span>
                        <span
                          style={{
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                            maxWidth: 90
                          }}
                        >
                          {m.account || '—'}
                        </span>
                        {full ? (
                          <span
                            style={{
                              fontSize: 11,
                              color: '#16a34a',
                              background: 'rgba(22,163,74,0.10)',
                              padding: '1px 7px',
                              borderRadius: 5
                            }}
                          >
                            完整正文
                          </span>
                        ) : (
                          <span
                            style={{
                              fontSize: 11,
                              color: '#d97706',
                              background: 'rgba(217,119,6,0.10)',
                              padding: '1px 7px',
                              borderRadius: 5
                            }}
                          >
                            仅标题
                          </span>
                        )}
                        {m.platform === 'xiaohongshu' && m.liked_count != null && (
                          <span style={{ display: 'flex', gap: 7, color: '#8a949e', fontSize: 11 }}>
                            <span title="点赞">❤ {formatCount(m.liked_count)}</span>
                            <span title="评论">💬 {formatCount(m.comment_count)}</span>
                            <span title="收藏">⭐ {formatCount(m.collected_count)}</span>
                          </span>
                        )}
                        <span style={{ marginLeft: 'auto', color: TEAL_DK, fontSize: 12 }}>
                          阅读 ›
                        </span>
                      </div>
                    </div>
                  </div>
                )
              })
            )}
          </div>

          <div
            style={{
              padding: '8px 16px',
              borderTop: '1px solid #f3f5f6',
              fontSize: 12,
              color: '#5b6573',
              background: '#fbfcfc',
              display: 'flex',
              alignItems: 'center',
              gap: 12
            }}
          >
            <Checkbox
              checked={allSelected}
              indeterminate={selectedIds.length > 0 && !allSelected}
              disabled={mats.length === 0}
              onChange={toggleSelectAll}
            >
              <span style={{ fontSize: 12 }}>全选</span>
            </Checkbox>
            <span>
              已选 <b style={{ color: TEAL_DK }}>{selectedIds.length}</b> 条
            </span>
            <div style={{ marginLeft: 'auto', display: 'flex', gap: 8 }}>
              <Popconfirm
                title={`删除选中的 ${selectedIds.length} 条素材？`}
                description="删除后无法恢复！（不影响已生成的 AI 文案）"
                okText="删除"
                okButtonProps={{ danger: true }}
                cancelText="取消"
                disabled={selectedIds.length === 0}
                onConfirm={() => void deleteSelected()}
              >
                <Button size="small" danger disabled={selectedIds.length === 0}>
                  删除选中
                </Button>
              </Popconfirm>
              {selectedIds.length > 0 && (
                <Button size="small" type="link" style={{ padding: 0 }} onClick={() => setSelectedIds([])}>
                  清空已选
                </Button>
              )}
            </div>
          </div>
        </section>

        {/* ---- RIGHT: AI 改写 ---- */}
        <section
          style={{
            flex: 1.08,
            display: 'flex',
            flexDirection: 'column',
            minWidth: 0,
            background: '#fff',
            border: '1px solid #eef1f3',
            borderRadius: 12,
            overflow: 'hidden'
          }}
        >
          <div
            style={{
              padding: '13px 16px',
              borderBottom: '1px solid #f3f5f6',
              display: 'flex',
              alignItems: 'center',
              gap: 8
            }}
          >
            <span style={{ fontWeight: 600 }}>AI 改写</span>
            <span style={{ fontSize: 12, color: '#8a949e' }}>· {platLabel}</span>
            <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 8 }}>
              {cards.length > 0 && (
                <Checkbox
                  checked={allCardsSelected}
                  indeterminate={selectedCardKeys.length > 0 && !allCardsSelected}
                  onChange={toggleSelectAllCards}
                >
                  <span style={{ fontSize: 12 }}>全选</span>
                </Checkbox>
              )}
              <Popconfirm
                title={`删除选中的 ${selectedCardKeys.length} 条文案？`}
                description="删除后无法恢复！"
                okText="删除"
                okButtonProps={{ danger: true }}
                cancelText="取消"
                disabled={selectedCardKeys.length === 0}
                onConfirm={() => void deleteSelectedCards()}
              >
                <Button size="small" danger disabled={selectedCardKeys.length === 0}>
                  删除选中
                </Button>
              </Popconfirm>
              {selectedCardKeys.length > 0 && (
                <Button size="small" type="link" style={{ padding: 0 }} onClick={() => setSelectedCardKeys([])}>
                  清空勾选
                </Button>
              )}
              <Button size="small" onClick={() => void onBatchCopy()} disabled={cards.length === 0}>
                {selectedCardKeys.length > 0 ? `批量复制 (${selectedCardKeys.length})` : '批量复制'}
              </Button>
              <Button
                size="small"
                type="primary"
                loading={generating}
                onClick={() => void onGenerate()}
                disabled={mode === 'job' ? !jobText.trim() : !keywords.trim()}
              >
                文案生成
              </Button>
            </div>
          </div>

          <div style={{ flex: 1, overflow: 'auto', minHeight: 0, padding: 16 }}>
            {/* 模式切换：岗位信息 / 关键词（所有平台通用） */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 10 }}>
              <Segmented
                value={mode}
                onChange={(v) => setMode(v as RewriteMode)}
                options={[
                  { label: '岗位信息', value: 'job' },
                  { label: '关键词', value: 'keyword' }
                ]}
              />
              <span style={{ fontSize: 11, color: '#a4adb6' }}>
                {mode === 'job'
                  ? '基于今日岗位生成（不掺热点素材）'
                  : '围绕关键词生成；可勾选左侧素材结合，不勾选则纯主题创作'}
              </span>
            </div>

            {mode === 'job' ? (
              <>
                {/* 今日岗位 */}
                <div style={{ marginBottom: 8, display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span style={{ fontSize: 13, fontWeight: 600 }}>今日岗位</span>
                  <span style={{ fontSize: 11, color: '#dc2626' }}>*必填</span>
                  {jobText && (
                    <Button
                      size="small"
                      type="link"
                      style={{ padding: 0, marginLeft: 'auto' }}
                      onClick={() => setJobText('')}
                    >
                      清空
                    </Button>
                  )}
                </div>
                {/* JD（岗位描述）融入模式：混合=部分带部分不带，方便挑选 */}
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 8 }}>
                  <span style={{ fontSize: 12, color: '#5b6573' }}>JD 描述</span>
                  <Segmented
                    size="small"
                    value={jdMode}
                    onChange={(v) => setJdMode(v as 'mix' | 'with' | 'without')}
                    options={[
                      { label: '混合', value: 'mix' },
                      { label: '带 JD', value: 'with' },
                      { label: '不带', value: 'without' }
                    ]}
                  />
                  <span style={{ fontSize: 11, color: '#a4adb6' }}>
                    混合 = 部分文案带岗位职责、部分不带，便于挑选
                  </span>
                </div>
                {/* 字数范围：目标每条文案字数 */}
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
                  <span style={{ fontSize: 12, color: '#5b6573' }}>字数/条</span>
                  <InputNumber
                    size="small"
                    min={50}
                    max={2000}
                    value={wordMin}
                    onChange={(v) => setWordMin(v ?? 100)}
                    style={{ width: 80 }}
                    addonAfter="字"
                  />
                  <span style={{ color: '#a4adb6', fontSize: 11 }}>至</span>
                  <InputNumber
                    size="small"
                    min={50}
                    max={2000}
                    value={wordMax}
                    onChange={(v) => setWordMax(v ?? 500)}
                    style={{ width: 80 }}
                    addonAfter="字"
                  />
                  <span style={{ fontSize: 11, color: '#a4adb6' }}>
                    范围 50-2000 字，控制单条文案长度
                  </span>
                </div>
                <Input.TextArea
                  value={jobText}
                  onChange={(e) => setJobText(e.target.value)}
                  autoSize={{ minRows: 6, maxRows: 12 }}
                  style={{ marginBottom: 18, background: '#fbfcfc' }}
                  placeholder={`支持三种格式（多个岗位用 --- 或空行分隔）：
【详细版】岗位名称：外贸业务员　公司：深圳市班那马科技　薪资：6000-12000 元/月　地点：深圳市龙岗区
【无标签】运营从 BOSS/智联直接整段复制即可
【单行】岗位名：烘焙学徒 | 薪资：4000-6000 | 城市：广州 | 备注：包吃住`}
                />
              </>
            ) : (
              <>
                {/* 关键词主题 */}
                <div style={{ marginBottom: 8, display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span style={{ fontSize: 13, fontWeight: 600 }}>关键词</span>
                  <span style={{ fontSize: 11, color: '#dc2626' }}>*必填</span>
                  <span style={{ fontSize: 11, color: '#a4adb6', marginLeft: 'auto' }}>
                    {selectedIds.length > 0
                      ? `已选 ${selectedIds.length} 条素材，将与关键词结合`
                      : '未选素材，围绕关键词主题创作'}
                  </span>
                  {keywords && (
                    <Button size="small" type="link" style={{ padding: 0 }} onClick={() => setKeywords('')}>
                      清空
                    </Button>
                  )}
                </div>
                <Input.TextArea
                  value={keywords}
                  onChange={(e) => setKeywords(e.target.value)}
                  autoSize={{ minRows: 4, maxRows: 10 }}
                  style={{ marginBottom: 18, background: '#fbfcfc' }}
                  placeholder={`输入想写的主题关键词（逗号 / 空格分隔），例：
私域引流，副业避坑，应届生求职
围绕这些关键词生成爆款；勾选左侧素材可借势包装。`}
                />
              </>
            )}

            {/* 卡片 */}
            {cards.length === 0 ? (
              <div
                style={{
                  minHeight: 220,
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 8,
                  color: '#b7bec5',
                  border: '1px dashed #e3e8eb',
                  borderRadius: 11,
                  padding: 30
                }}
              >
                <div style={{ fontSize: 30 }}>✦</div>
                <div style={{ fontSize: 13 }}>暂无生成内容</div>
                <div style={{ fontSize: 12, color: '#cdd3d8' }}>
                  {mode === 'job'
                    ? '填好今日岗位后点「文案生成」'
                    : '填好关键词、（可选）勾选左侧素材后点「文案生成」'}
                </div>
              </div>
            ) : (
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fill, minmax(230px, 1fr))',
                  gap: 12
                }}
              >
                {cards.map((c) => {
                  const picked = selectedCardKeys.includes(c.key)
                  return (
                  <div
                    key={c.key}
                    style={{
                      background: '#fff',
                      border: picked ? `1px solid ${TEAL}` : '1px solid #eef1f3',
                      boxShadow: picked ? '0 0 0 2px rgba(0,190,189,0.15)' : 'none',
                      borderRadius: 11,
                      padding: 13,
                      display: 'flex',
                      flexDirection: 'column'
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8, marginBottom: 7 }}>
                      <span style={{ fontWeight: 600, fontSize: 13.5, flex: 1, lineHeight: 1.4 }}>
                        {c.item.title || '（无标题）'}
                      </span>
                      {c.source === 'memory' && (
                        <span
                          style={{
                            fontSize: 11,
                            color: c.mock ? '#d97706' : '#16a34a',
                            background: c.mock ? 'rgba(217,119,6,0.10)' : 'rgba(22,163,74,0.10)',
                            padding: '1px 8px',
                            borderRadius: 10,
                            whiteSpace: 'nowrap'
                          }}
                        >
                          {c.mock ? '占位' : '新生成'}
                        </span>
                      )}
                      {/* 右上角勾选区：点击即选中/取消该卡片（批量复制只复制勾选项） */}
                      <div
                        onClick={() => toggleCard(c.key)}
                        title={picked ? '取消勾选' : '勾选此条'}
                        style={{
                          flexShrink: 0,
                          width: 20,
                          height: 20,
                          marginTop: -2,
                          marginRight: -2,
                          borderRadius: 6,
                          cursor: 'pointer',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          background: picked ? TEAL : '#fff',
                          color: '#fff',
                          fontSize: 13,
                          border: picked ? `1px solid ${TEAL}` : '1.5px solid #cfd6db'
                        }}
                      >
                        {picked ? '✓' : ''}
                      </div>
                    </div>
                    <div
                      title={c.item.content}
                      style={{
                        fontSize: 12.5,
                        color: '#6b7682',
                        lineHeight: 1.6,
                        marginBottom: 10,
                        display: '-webkit-box',
                        WebkitLineClamp: 5,
                        WebkitBoxOrient: 'vertical',
                        overflow: 'hidden'
                      }}
                    >
                      {c.item.content || '（无正文）'}
                    </div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginBottom: 11 }}>
                      {c.item.tags.slice(0, MAX_TAGS_VISIBLE).map((t, i) => (
                        <span
                          key={`${c.key}_t_${i}`}
                          style={{
                            fontSize: 11,
                            color: '#6b7682',
                            background: '#f2f5f6',
                            padding: '1px 8px',
                            borderRadius: 5
                          }}
                        >
                          #{t}
                        </span>
                      ))}
                      {c.item.tags.length > MAX_TAGS_VISIBLE && (
                        <span style={{ fontSize: 11, color: '#a4adb6' }}>
                          +{c.item.tags.length - MAX_TAGS_VISIBLE}
                        </span>
                      )}
                    </div>
                    <button
                      onClick={() => void onCopyCard(c)}
                      style={{
                        marginTop: 'auto',
                        height: 32,
                        background: 'rgba(0,190,189,0.10)',
                        color: TEAL_DK,
                        border: '1px solid rgba(0,190,189,0.3)',
                        borderRadius: 8,
                        fontSize: 12.5,
                        fontWeight: 600,
                        cursor: 'pointer'
                      }}
                    >
                      点击复制
                    </button>
                  </div>
                  )
                })}
              </div>
            )}
          </div>
        </section>
      </div>

      {/* ===== 阅读抽屉 ===== */}
      <Drawer
        title={
          reading ? (
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <span
                style={{
                  fontSize: 12,
                  color: '#5b6573',
                  background: '#f2f5f6',
                  padding: '2px 9px',
                  borderRadius: 6
                }}
              >
                {PLATFORM_LABEL[reading.platform] ?? reading.platform}
              </span>
              <span style={{ fontSize: 12, color: '#a4adb6' }}>
                {reading.collected_date} · {reading.account || '—'}
              </span>
            </div>
          ) : (
            '阅读'
          )
        }
        open={!!reading}
        onClose={() => setReadingId(null)}
        width={480}
        footer={
          reading && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <a href={reading.url} target="_blank" rel="noreferrer" style={{ color: TEAL_DK }}>
                查看原文 ↗
              </a>
              <Button
                type="primary"
                style={{ marginLeft: 'auto' }}
                onClick={() => {
                  setSelectedIds((s) => (s.includes(reading.id) ? s : [...s, reading.id]))
                  setReadingId(null)
                  message.success('已选用此素材')
                }}
              >
                ✓ 选用此素材
              </Button>
            </div>
          )
        }
      >
        {reading && (
          <>
            <div style={{ fontSize: 18, fontWeight: 600, lineHeight: 1.4, marginBottom: 14 }}>
              {reading.title}
            </div>
            <div style={{ fontSize: 14, color: '#3d4651', lineHeight: 1.85, whiteSpace: 'pre-wrap' }}>
              {reading.content || '（无正文，仅标题 + 链接。可点「查看原文」查看完整内容）'}
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 18 }}>
              {safeParseArray(reading.tags_json).map((t, i) => (
                <span
                  key={i}
                  style={{
                    fontSize: 12,
                    color: '#6b7682',
                    background: '#f2f5f6',
                    padding: '2px 9px',
                    borderRadius: 6
                  }}
                >
                  #{t}
                </span>
              ))}
            </div>
          </>
        )}
      </Drawer>

      {/* ===== 错误详情 Modal ===== */}
      <Modal
        title={errModal?.title ?? '错误'}
        open={!!errModal}
        onCancel={() => setErrModal(null)}
        width={640}
        footer={[
          <Button
            key="openLog"
            onClick={() => {
              setErrModal(null)
              setLogOpen(true)
            }}
          >
            查看错误日志
          </Button>,
          <Button
            key="copy"
            type="primary"
            onClick={async () => {
              if (!errModal) return
              const ok = await copyText(JSON.stringify(errModal, null, 2))
              if (ok) message.success('已复制错误信息')
            }}
          >
            复制错误信息
          </Button>,
          <Button key="close" onClick={() => setErrModal(null)}>
            关闭
          </Button>
        ]}
      >
        {errModal && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <Alert type="error" showIcon message={errModal.message} />
            {errModal.context && (
              <pre
                style={{
                  background: '#fafafa',
                  border: '1px solid #f0f0f0',
                  borderRadius: 4,
                  padding: 8,
                  whiteSpace: 'pre-wrap',
                  color: '#444',
                  fontSize: 12,
                  maxHeight: 240,
                  overflow: 'auto'
                }}
              >
                {JSON.stringify(errModal.context, null, 2)}
              </pre>
            )}
            {errModal.stack && (
              <pre
                style={{
                  background: '#fafafa',
                  border: '1px solid #f0f0f0',
                  borderRadius: 4,
                  padding: 8,
                  whiteSpace: 'pre-wrap',
                  color: '#666',
                  fontSize: 11,
                  maxHeight: 200,
                  overflow: 'auto'
                }}
              >
                {errModal.stack}
              </pre>
            )}
          </div>
        )}
      </Modal>

      {/* ===== 错误日志 Drawer ===== */}
      <Drawer
        title="错误日志（AI 改写）"
        open={logOpen}
        onClose={() => setLogOpen(false)}
        width={720}
        extra={
          <Button size="small" onClick={() => void loadLog()} loading={logLoading}>
            刷新
          </Button>
        }
      >
        {logRows.length === 0 ? (
          <Typography.Text type="secondary">暂无错误日志。生成失败时会自动落库。</Typography.Text>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            {logRows.map((r) => (
              <div
                key={r.id}
                style={{ border: '1px solid #eef1f3', borderRadius: 8, padding: 12 }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
                  <Tag color={r.level === 'error' ? 'red' : 'orange'}>{r.level}</Tag>
                  <b>{r.module}</b>
                  <span style={{ fontSize: 12, color: '#a4adb6' }}>{r.created_at}</span>
                </div>
                <div style={{ marginBottom: 6 }}>{r.message}</div>
                {r.stack && (
                  <details>
                    <summary style={{ cursor: 'pointer', color: '#888', fontSize: 12 }}>堆栈</summary>
                    <pre
                      style={{
                        background: '#fafafa',
                        border: '1px solid #f0f0f0',
                        borderRadius: 4,
                        padding: 8,
                        marginTop: 4,
                        whiteSpace: 'pre-wrap',
                        color: '#666',
                        fontSize: 11,
                        maxHeight: 200,
                        overflow: 'auto'
                      }}
                    >
                      {r.stack}
                    </pre>
                  </details>
                )}
              </div>
            ))}
          </div>
        )}
      </Drawer>
    </>
  )
}
