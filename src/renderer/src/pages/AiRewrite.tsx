import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  App,
  Button,
  Card,
  Checkbox,
  Space,
  Tag,
  Typography,
  Alert,
  Popconfirm,
  Radio,
  Tooltip,
  Input,
  Drawer,
  Modal,
  message as antdMessage
} from 'antd'
import type {
  AiRewriteRow,
  GeneratedItem,
  RewriteErrorRow,
  RewriteSourcePost
} from '../../../preload/index.d'
import { copyText, formatBatchForCopy, formatForCopy } from '../utils/copyFormat'

// AI 改写页：
// - 顶部「今日岗位」必填输入区（手动粘贴岗位，持久化到 localStorage）
// - 平台 tab + 「文案生成 / 批量复制」
// - 卡片网格：点击 = 复制单条（标题/正文/tag 纯文本格式）
//
// 数据流：
// 今日岗位（必填） + 热点素材（来自 hot_post，可选） → LLM → ai_rewrite 落库 → 卡片渲染
// 未配置 API Key 时走 mock（也是基于真实岗位生成），方便先体验 UI/复制行为。

const JOB_TEXT_KEY = 'ai_rewrite:jobText'

const PLATFORMS: { key: string; label: string }[] = [
  { key: 'xiaohongshu', label: '小红书' },
  { key: 'zhihu', label: '知乎' },
  { key: 'weibo', label: '微博' },
  // { key: 'toutiao', label: '头条' },
  { key: 'cnblogs', label: '博客园' },
  { key: 'sohu', label: '搜狐' }
]

const MAX_TAGS_VISIBLE = 6

interface ViewCard {
  key: string // 稳定 key：new_<index> 或 row.id
  source: 'memory' | 'db'
  rowId: number | null
  item: GeneratedItem
  createdAt?: string
  batchId?: string
  model?: string
  mock?: boolean
}

interface ErrorInfo {
  title: string
  message: string
  stack?: string
  context?: Record<string, unknown>
}

export default function AiRewrite(): JSX.Element {
  const { message } = App.useApp()
  const [platform, setPlatform] = useState<string>('xiaohongshu')
  const [generating, setGenerating] = useState(false)
  // 本次「文案生成」临时卡片：生成完后立即可见；用户离开平台再回来时从 DB 拉。
  const [memItems, setMemItems] = useState<GeneratedItem[]>([])
  const [memMock, setMemMock] = useState<boolean>(false)
  const [dbRows, setDbRows] = useState<AiRewriteRow[]>([])
  const [sourceCount, setSourceCount] = useState<number>(0)
  // 该平台可选素材列表 + 运营勾选的素材 id（勾选则只用选中的素材生成，不勾选则后端自动取最新）
  const [sourceRows, setSourceRows] = useState<RewriteSourcePost[]>([])
  const [selectedSourceIds, setSelectedSourceIds] = useState<number[]>([])
  const [keyMissing, setKeyMissing] = useState<boolean>(false)
  // 今日岗位（必填）。localStorage 持久化，跨页面 / 重启不丢；点「清空」可手动重置。
  const [jobText, setJobText] = useState<string>(() => {
    try {
      return localStorage.getItem(JOB_TEXT_KEY) ?? ''
    } catch {
      return ''
    }
  })
  useEffect(() => {
    try {
      if (jobText) localStorage.setItem(JOB_TEXT_KEY, jobText)
      else localStorage.removeItem(JOB_TEXT_KEY)
    } catch {
      // localStorage 不可用（隐私模式等）就只在内存态存
    }
  }, [jobText])
  // 错误详情 Modal + 错误日志 Drawer
  const [errModal, setErrModal] = useState<ErrorInfo | null>(null)
  const [logOpen, setLogOpen] = useState(false)
  const [logRows, setLogRows] = useState<RewriteErrorRow[]>([])
  const [logLoading, setLogLoading] = useState(false)
  // 批量清除 Modal
  const [clearOpen, setClearOpen] = useState(false)
  // 清除筛选：'all' / 'platform' / 'days7' / 'days30'
  const [clearScope, setClearScope] = useState<'all' | 'platform' | 'days7' | 'days30'>('all')
  const [clearCount, setClearCount] = useState<number | null>(null)
  const [clearCounting, setClearCounting] = useState(false)
  const [clearRunning, setClearRunning] = useState(false)

  // 平台切换：拉该平台的改写结果（最近 50 条）
  const loadDb = useCallback(async (p: string): Promise<void> => {
    const r = await window.api.rewrite.list({ platform: p, limit: 50, offset: 0 })
    setDbRows(r.rows)
  }, [])

  // 拉该平台可选素材（多取一些供勾选），同时更新总数
  const loadSource = useCallback(async (p: string): Promise<void> => {
    const r = await window.api.rewrite.listSourcePosts(p, 30)
    setSourceCount(r.total)
    setSourceRows(r.rows)
  }, [])

  const loadKeyMissing = useCallback(async (): Promise<void> => {
    const c = await window.api.rewrite.getConfig()
    setKeyMissing(!c.api_key.trim())
  }, [])

  useEffect(() => {
    loadDb(platform)
    loadSource(platform)
    setMemItems([]) // 切平台清空当前临时生成的结果（避免跨平台混）
    setSelectedSourceIds([]) // 切平台清空素材勾选（素材是按平台隔离的）
  }, [platform, loadDb, loadSource])

  useEffect(() => {
    loadKeyMissing()
  }, [loadKeyMissing])

  const onGenerate = async (): Promise<void> => {
    if (!jobText.trim()) {
      message.warning('请先在「今日岗位」输入框填写岗位信息')
      return
    }
    setGenerating(true)
    try {
      const r = await window.api.rewrite.generate(platform, {
        jobText,
        // 勾选了素材就只用选中的；未勾选传 undefined → 后端回退取最新素材
        sourcePostIds: selectedSourceIds.length > 0 ? selectedSourceIds : undefined
      })
      if (!r.ok) {
        // 弹 Modal，把警告/上下文/原因都摆出来；后续用户点「查看日志」能直接定位
        // jobsCount 用 jobText 里的段数（--- 或空行分隔）做粗略估计，避免误导
        const jobBlocks = jobText
          .split(/\n\s*-{2,}\s*\n|\n{2,}/)
          .map((s) => s.trim())
          .filter(Boolean).length
        setErrModal({
          title: '文案生成失败',
          message:
            r.error ??
            (r.warnings.length > 0 ? r.warnings.join('\n') : '未知错误（请打开错误日志）'),
          context: {
            platform,
            mock: r.mock,
            batchId: r.batchId || '（无）',
            jobBlocks,
            itemsCount: r.items.length,
            model: r.model,
            jobTextLen: jobText.length,
            warnings: r.warnings
          }
        })
        return
      }
      if (r.warnings.length > 0) {
        antdMessage.warning(r.warnings.join('\n'))
      }
      setMemItems(r.items)
      setMemMock(r.mock)
      // 重新拉 DB（含本次刚插入的）
      await loadDb(platform)
      if (r.items.length > 0) {
        message.success(
          r.mock
            ? `已生成 ${r.items.length} 条（未配置 API Key，当前为占位数据；请到设置页填 MiniMax Key）`
            : `已生成 ${r.items.length} 条`
        )
      }
    } catch (e) {
      const err = e as Error
      setErrModal({
        title: '文案生成异常',
        message: err.message,
        stack: err.stack,
        context: { platform, jobTextLen: jobText.length, jobTextHead: jobText.slice(0, 200) }
      })
    } finally {
      setGenerating(false)
    }
  }

  const loadLog = useCallback(async (): Promise<void> => {
    setLogLoading(true)
    try {
      const rows = await window.api.rewrite.listErrors(100)
      setLogRows(rows)
    } finally {
      setLogLoading(false)
    }
  }, [])

  useEffect(() => {
    if (logOpen) void loadLog()
  }, [logOpen, loadLog])

  const onExportLog = async (): Promise<void> => {
    const r = await window.api.rewrite.exportErrors(100)
    if (r.canceled) return
    if (r.ok) message.success(`已导出 ${r.count} 条错误日志：${r.path}`)
    else message.error('导出失败')
  }

  const onClearLog = async (): Promise<void> => {
    const r = await window.api.rewrite.clearErrors()
    if (r.ok) {
      message.success(`已清空 ${r.deleted} 条错误日志`)
      void loadLog()
    }
  }

  // ── 批量清除 ──
  // 把前端选择的 scope 转成后端 RewriteClearFilter
  const buildClearOpts = (): {
    all?: boolean
    platform?: string
    beforeIso?: string
    desc: string
  } => {
    if (clearScope === 'all') return { all: true, desc: '全部已生成内容' }
    if (clearScope === 'platform') {
      const label = PLATFORMS.find((p) => p.key === platform)?.label ?? platform
      return { platform, desc: `当前平台（${label}）全部内容` }
    }
    if (clearScope === 'days7' || clearScope === 'days30') {
      const days = clearScope === 'days7' ? 7 : 30
      const d = new Date()
      d.setDate(d.getDate() - days)
      return { beforeIso: d.toISOString(), desc: `${days} 天前的内容` }
    }
    return { all: true, desc: '全部已生成内容' }
  }

  // 打开 Modal 时拉一次 count
  useEffect(() => {
    if (!clearOpen) {
      setClearCount(null)
      return
    }
    void refreshClearCount()
  }, [clearOpen, clearScope])

  const refreshClearCount = async (): Promise<void> => {
    setClearCounting(true)
    try {
      const opts = buildClearOpts()
      const r = await window.api.rewrite.count(opts)
      setClearCount(r.count)
    } catch (e) {
      message.error('查询失败：' + (e as Error).message)
      setClearCount(null)
    } finally {
      setClearCounting(false)
    }
  }

  const onConfirmClear = async (): Promise<void> => {
    if (clearCount === null) return
    if (clearCount === 0) {
      message.info('没有可清除的内容')
      setClearOpen(false)
      return
    }
    setClearRunning(true)
    try {
      const opts = buildClearOpts()
      const r = await window.api.rewrite.clear(opts)
      if (r.ok) {
        message.success(`已清除 ${r.deleted} 条`)
        setClearOpen(false)
        // 刷新当前平台列表 + 重新拉素材计数
        await loadDb(platform)
        await loadSource(platform)
      }
    } catch (e) {
      message.error('清除失败：' + (e as Error).message)
    } finally {
      setClearRunning(false)
    }
  }

  const formatRowForDisplay = (r: RewriteErrorRow): string => {
    const ctx = (() => {
      try {
        return r.context ? JSON.stringify(JSON.parse(r.context), null, 2) : ''
      } catch {
        return r.context
      }
    })()
    return [
      `时间：${r.created_at}`,
      `模块：${r.module}  级别：${r.level}`,
      `信息：${r.message}`,
      ctx ? `上下文：\n${ctx}` : '',
      r.stack ? `堆栈：\n${r.stack}` : ''
    ]
      .filter(Boolean)
      .join('\n')
  }

  // 合并：本次生成的优先（在最前），再追加 DB 中尚未展示的旧条目
  const cards: ViewCard[] = useMemo(() => {
    const mem: ViewCard[] = memItems.map((it, i) => ({
      key: `new_${i}_${it.title.length}`,
      source: 'memory',
      rowId: null,
      item: it,
      mock: memMock
    }))
    // DB 行：去重 — 如果某条 title 已经在 mem 里出现就跳过
    const memTitles = new Set(memItems.map((x) => x.title))
    const dbCards: ViewCard[] = dbRows
      .filter((r) => r.title && !memTitles.has(r.title))
      .map((r) => ({
        key: `db_${r.id}`,
        source: 'db',
        rowId: r.id,
        item: {
          title: r.title,
          content: r.content,
          tags: safeParseArray(r.tags_json)
        },
        createdAt: r.created_at,
        batchId: r.batch_id,
        model: r.model
      }))
    return [...mem, ...dbCards]
  }, [memItems, memMock, dbRows])

  const onCopyCard = async (c: ViewCard): Promise<void> => {
    const ok = await copyText(formatForCopy(c.item))
    if (ok) message.success('已复制该文案到剪贴板')
    else message.error('复制失败，请手动选取')
  }

  const onBatchCopy = async (): Promise<void> => {
    if (cards.length === 0) {
      message.info('当前无可复制的文案')
      return
    }
    const text = formatBatchForCopy(cards.map((c) => c.item))
    const ok = await copyText(text)
    if (ok) message.success(`已批量复制 ${cards.length} 条文案`)
    else message.error('复制失败，请手动选取')
  }

  const onDeleteCard = async (c: ViewCard): Promise<void> => {
    if (c.rowId == null) {
      // 内存中的本次生成卡片：直接从前端列表移除
      setMemItems((arr) => arr.filter((it, i) => `new_${i}_${it.title.length}` !== c.key))
      return
    }
    await window.api.rewrite.remove([c.rowId])
    await loadDb(platform)
    message.success('已删除')
  }

  return (
    <Space direction="vertical" size="middle" style={{ width: '100%' }}>
      {keyMissing && (
        <Alert
          type="warning"
          showIcon
          message="未配置 API Key"
          description={
            <span>
              当前「文案生成」会输出占位数据（基于岗位 + 热点做最小改写），不会调用真实 LLM。
              请到 <Typography.Text strong>设置</Typography.Text> 页填写 MiniMax 的 API Key / Base URL / Model 后保存。
            </span>
          }
        />
      )}

      <Card
        size="small"
        title={
          <Space>
            <span>今日岗位</span>
            <Typography.Text type="danger" style={{ fontSize: 12 }}>
              *必填
            </Typography.Text>
          </Space>
        }
        extra={
          <Space>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              {jobText.trim() ? '已填写' : '尚未填写'}
            </Typography.Text>
            <Button size="small" onClick={() => setJobText('')} disabled={!jobText}>
              清空
            </Button>
          </Space>
        }
      >
        <Input.TextArea
          value={jobText}
          onChange={(e) => setJobText(e.target.value)}
          autoSize={{ minRows: 8, maxRows: 16 }}
          placeholder={`三种格式都支持：详细带标签 / 简洁一行一段 / 单行 | 分隔。
字段名多别名匹配（岗位名 / 岗位 / 职位 都行），中英冒号都行，多个岗位用 --- 或空行分隔。

【详细版】
岗位名称：外贸业务员
公司：深圳市班那马科技有限公司
薪资：6000-12000 元 / 月
工作地点：深圳市龙岗区
学历要求：大学专科及以上
招聘人数：2 人
工作经验：1-3 年
岗位描述
负责公司外贸平台整体业务运营与客户开发
维护老客户，提升复购与客单价
联系人：赖艳霞 15989380213

【无标签版】（运营从 BOSS/智联直接复制）
医疗器械体系工程师
8000-10000元/月
惠州市鲲鹏义齿有限公司
学历要求:大学本科招聘人数:1人
工作性质:全职 工作经验:1-3年
工作地区:惠州市惠城区
岗位描述
生物医学工程、医学、药学、材料、质量管理等相关专业
联系人 张秀丽
联系电话 18003037236

【单行 | 分隔】
岗位名：烘焙学徒 | 薪资：4000-6000 | 城市：广州 | 备注：包吃包住`}
        />
        <Typography.Paragraph type="secondary" style={{ fontSize: 12, marginTop: 8, marginBottom: 0 }}>
          支持：<b>带标签</b>（最准）/ <b>无标签一行一段</b>（自动识别岗位名/薪资/公司/地点）/ <b>单行 | 分隔</b>。
          字段别名：<Typography.Text code>岗位名/岗位/职位</Typography.Text> / <Typography.Text code>工作地区</Typography.Text> 都能识别。
          联系人姓名/电话仅存本地参考，<b>不会出现在 LLM 生成的文案里</b>。
        </Typography.Paragraph>
      </Card>

      <Card size="small">
        <Space wrap style={{ width: '100%', justifyContent: 'space-between' }}>
          <Space wrap>
            {PLATFORMS.map((p) => {
              const active = p.key === platform
              return (
                <Button
                  key={p.key}
                  type={active ? 'primary' : 'default'}
                  onClick={() => setPlatform(p.key)}
                >
                  {p.label}
                </Button>
              )
            })}
          </Space>
          <Space>
            <Button size="small" onClick={() => setLogOpen(true)}>
              错误日志
            </Button>
            <Button
              size="small"
              danger
              onClick={() => setClearOpen(true)}
            >
              批量清除
            </Button>
            <Typography.Text type="secondary">
              {PLATFORMS.find((x) => x.key === platform)?.label} 素材：
              {sourceCount > 0 ? `${sourceCount} 条` : '暂无，请先采集'}
            </Typography.Text>
            <Button onClick={onBatchCopy} disabled={cards.length === 0}>
              批量复制
            </Button>
            <Button
              type="primary"
              loading={generating}
              onClick={onGenerate}
              disabled={!jobText.trim()}
            >
              文案生成
            </Button>
          </Space>
        </Space>
      </Card>

      {sourceRows.length > 0 && (
        <Card
          size="small"
          title={
            <Space>
              <span>素材选择</span>
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                （可选；勾选后只用选中素材生成，不勾选则用最新素材自动生成）
              </Typography.Text>
            </Space>
          }
          extra={
            <Space>
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                已选 {selectedSourceIds.length} / {sourceRows.length}
              </Typography.Text>
              <Button
                size="small"
                onClick={() => setSelectedSourceIds(sourceRows.map((r) => r.id))}
                disabled={selectedSourceIds.length === sourceRows.length}
              >
                全选
              </Button>
              <Button
                size="small"
                onClick={() => setSelectedSourceIds([])}
                disabled={selectedSourceIds.length === 0}
              >
                清空
              </Button>
            </Space>
          }
        >
          <div
            style={{
              maxHeight: 200,
              overflow: 'auto',
              display: 'flex',
              flexDirection: 'column',
              gap: 4
            }}
          >
            {sourceRows.map((s) => (
              <Checkbox
                key={s.id}
                checked={selectedSourceIds.includes(s.id)}
                onChange={(e) =>
                  setSelectedSourceIds((prev) =>
                    e.target.checked ? [...prev, s.id] : prev.filter((id) => id !== s.id)
                  )
                }
              >
                <span style={{ fontSize: 13 }}>{s.title || '（无标题）'}</span>
                <Typography.Text type="secondary" style={{ fontSize: 11, marginLeft: 8 }}>
                  {s.collected_date}
                </Typography.Text>
              </Checkbox>
            ))}
          </div>
        </Card>
      )}

      {cards.length === 0 ? (
        <Card>
          <Typography.Text type="secondary">
            暂无文案。先在上方「今日岗位」填入岗位信息，再点「文案生成」，会基于岗位 + 热点素材生成 6 条爆款改写。
          </Typography.Text>
        </Card>
      ) : (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))',
            gap: 12
          }}
        >
          {cards.map((c) => (
            <Card
              key={c.key}
              size="small"
              hoverable
              onClick={() => void onCopyCard(c)}
              title={
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {c.item.title || '（无标题）'}
                  </span>
                  {c.source === 'memory' && (
                    <Tag color={c.mock ? 'orange' : 'green'} style={{ marginRight: 0 }}>
                      {c.mock ? '占位' : '新生成'}
                    </Tag>
                  )}
                </div>
              }
              extra={
                <Popconfirm
                  title="删除该文案？"
                  okText="删除"
                  cancelText="取消"
                  onConfirm={(e) => {
                    e?.stopPropagation()
                    void onDeleteCard(c)
                  }}
                  onCancel={(e) => e?.stopPropagation()}
                >
                  <Tooltip title="删除">
                    <Button
                      size="small"
                      type="text"
                      onClick={(e) => e.stopPropagation()}
                      style={{ marginRight: -8 }}
                    >
                      ✕
                    </Button>
                  </Tooltip>
                </Popconfirm>
              }
              style={{ cursor: 'pointer' }}
              bodyStyle={{ padding: 12 }}
            >
              <Typography.Paragraph
                style={{
                  marginBottom: 8,
                  color: '#555',
                  display: '-webkit-box',
                  WebkitLineClamp: 6,
                  WebkitBoxOrient: 'vertical',
                  overflow: 'hidden',
                  minHeight: 96
                }}
                title={c.item.content}
              >
                {c.item.content || '（无正文）'}
              </Typography.Paragraph>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                {c.item.tags.slice(0, MAX_TAGS_VISIBLE).map((t: string, i: number) => (
                  <Tag key={`${c.key}_t_${i}`} style={{ margin: 0 }}>
                    {t}
                  </Tag>
                ))}
                {c.item.tags.length > MAX_TAGS_VISIBLE && (
                  <Tag style={{ margin: 0 }}>+{c.item.tags.length - MAX_TAGS_VISIBLE}</Tag>
                )}
                {c.item.tags.length === 0 && (
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                    （无标签）
                  </Typography.Text>
                )}
              </div>
              <Typography.Text
                type="secondary"
                style={{ fontSize: 11, display: 'block', marginTop: 8 }}
              >
                点击卡片 = 复制「标题 / 正文 / tag」纯文本
              </Typography.Text>
            </Card>
          ))}
        </div>
      )}

      {/* <Typography.Paragraph type="secondary" style={{ fontSize: 12, marginTop: 4 }}>
        复制格式示例：
        <pre
          style={{
            background: '#fafafa',
            border: '1px solid #f0f0f0',
            borderRadius: 4,
            padding: 8,
            marginTop: 4,
            whiteSpace: 'pre-wrap',
            color: '#666'
          }}
        >
{`标题：副业机会！广州招 5 名烘焙学徒，月入 5k 包吃
正文：最近刷到这个热点...
tag：求职 招聘 副业 兼职`}
        </pre>
      </Typography.Paragraph> */}

      {/* 错误详情 Modal — 生成失败时弹 */}
      <Modal
        title={errModal?.title ?? '错误'}
        open={!!errModal}
        onCancel={() => setErrModal(null)}
        footer={[
          <Button key="openLog" onClick={() => { setErrModal(null); setLogOpen(true) }}>
            查看错误日志
          </Button>,
          <Button
            key="copy"
            type="primary"
            onClick={async () => {
              if (!errModal) return
              const text = JSON.stringify(errModal, null, 2)
              const ok = await copyText(text)
              if (ok) message.success('已复制错误信息')
              else message.error('复制失败')
            }}
          >
            复制错误信息
          </Button>,
          <Button key="close" onClick={() => setErrModal(null)}>
            关闭
          </Button>
        ]}
        width={640}
      >
        {errModal && (
          <Space direction="vertical" size="middle" style={{ width: '100%' }}>
            <Alert type="error" showIcon message={errModal.message} />
            {errModal.context && (
              <div>
                <Typography.Text strong>上下文</Typography.Text>
                <pre
                  style={{
                    background: '#fafafa',
                    border: '1px solid #f0f0f0',
                    borderRadius: 4,
                    padding: 8,
                    marginTop: 4,
                    whiteSpace: 'pre-wrap',
                    color: '#444',
                    fontSize: 12,
                    maxHeight: 240,
                    overflow: 'auto'
                  }}
                >
                  {JSON.stringify(errModal.context, null, 2)}
                </pre>
              </div>
            )}
            {errModal.stack && (
              <div>
                <Typography.Text strong>堆栈</Typography.Text>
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
                  {errModal.stack}
                </pre>
              </div>
            )}
          </Space>
        )}
      </Modal>

      {/* 错误日志 Drawer */}
      <Drawer
        title="错误日志（AI 改写模块）"
        open={logOpen}
        onClose={() => setLogOpen(false)}
        width={720}
        extra={
          <Space>
            <Button size="small" onClick={() => void loadLog()} loading={logLoading}>
              刷新
            </Button>
            <Button size="small" onClick={() => void onExportLog()}>
              导出 .log
            </Button>
            <Popconfirm title="清空所有 AI 改写错误日志？" onConfirm={() => void onClearLog()}>
              <Button size="small" danger>清空</Button>
            </Popconfirm>
          </Space>
        }
      >
        {logRows.length === 0 ? (
          <Typography.Text type="secondary">
            暂无错误日志。生成失败时会自动落库。
          </Typography.Text>
        ) : (
          <Space direction="vertical" size="middle" style={{ width: '100%' }}>
            {logRows.map((r) => {
              const ctxObj = (() => {
                try {
                  return r.context ? JSON.parse(r.context) : null
                } catch {
                  return null
                }
              })()
              return (
                <Card
                  key={r.id}
                  size="small"
                  title={
                    <Space>
                      <Tag color={r.level === 'error' ? 'red' : 'orange'}>{r.level}</Tag>
                      <Typography.Text strong>{r.module}</Typography.Text>
                      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                        {r.created_at}
                      </Typography.Text>
                    </Space>
                  }
                  extra={
                    <Button
                      size="small"
                      onClick={async () => {
                        const ok = await copyText(formatRowForDisplay(r))
                        if (ok) message.success('已复制此条日志')
                      }}
                    >
                      复制
                    </Button>
                  }
                >
                  <Typography.Paragraph style={{ marginBottom: 8 }}>
                    {r.message}
                  </Typography.Paragraph>
                  {ctxObj && (
                    <details>
                      <summary style={{ cursor: 'pointer', color: '#888', fontSize: 12 }}>
                        上下文
                      </summary>
                      <pre
                        style={{
                          background: '#fafafa',
                          border: '1px solid #f0f0f0',
                          borderRadius: 4,
                          padding: 8,
                          marginTop: 4,
                          whiteSpace: 'pre-wrap',
                          color: '#444',
                          fontSize: 11,
                          maxHeight: 200,
                          overflow: 'auto'
                        }}
                      >
                        {JSON.stringify(ctxObj, null, 2)}
                      </pre>
                    </details>
                  )}
                  {r.stack && (
                    <details>
                      <summary style={{ cursor: 'pointer', color: '#888', fontSize: 12 }}>
                        堆栈
                      </summary>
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
                </Card>
              )
            })}
          </Space>
        )}
      </Drawer>

      {/* 批量清除 Modal */}
      <Modal
        title="批量清除已生成内容"
        open={clearOpen}
        onCancel={() => !clearRunning && setClearOpen(false)}
        footer={[
          <Button key="cancel" onClick={() => setClearOpen(false)} disabled={clearRunning}>
            取消
          </Button>,
          <Popconfirm
            key="confirm"
            title={
              clearCount === 0
                ? '没有可清除的内容'
                : `确认清除 ${clearCount ?? '?'} 条？此操作不可恢复`
            }
            description={
              clearScope === 'all'
                ? '将清空所有平台的全部 AI 改写结果。'
                : clearScope === 'platform'
                  ? `仅清除当前平台（${PLATFORMS.find((p) => p.key === platform)?.label ?? platform}）的内容。`
                  : '只删除早于指定时间的内容，新内容不受影响。'
            }
            okText="确认清除"
            okButtonProps={{ danger: true }}
            cancelText="取消"
            disabled={clearCount === 0 || clearCount === null}
            onConfirm={() => void onConfirmClear()}
          >
            <Button danger type="primary" loading={clearRunning} disabled={clearCount === 0}>
              清除
            </Button>
          </Popconfirm>
        ]}
      >
        <Space direction="vertical" style={{ width: '100%' }} size="middle">
          <Alert
            type="warning"
            showIcon
            message="不可恢复操作"
            description="清除后 AI 改写历史无法找回，但不影响「热点素材」「今日岗位」「配置」等数据。"
          />
          <div>
            <Typography.Text strong>清除范围</Typography.Text>
            <br />
            <Radio.Group
              value={clearScope}
              onChange={(e) => setClearScope(e.target.value)}
              style={{ marginTop: 4 }}
            >
              <Radio.Button value="all">全部</Radio.Button>
              <Radio.Button value="platform">当前平台</Radio.Button>
              <Radio.Button value="days7">7 天前</Radio.Button>
              <Radio.Button value="days30">30 天前</Radio.Button>
            </Radio.Group>
            <Typography.Paragraph type="secondary" style={{ fontSize: 12, marginTop: 4 }}>
              「全部」会清空所有平台的历史；「当前平台」只清当前选中平台的；「N 天前」按 created_at 删早于 N 天前的。
            </Typography.Paragraph>
          </div>
          <div>
            <Typography.Text>
              匹配条数：
              {clearCounting ? (
                <span style={{ marginLeft: 8 }}>查询中…</span>
              ) : clearCount !== null ? (
                <Typography.Text strong style={{ marginLeft: 8, fontSize: 16, color: clearCount > 0 ? '#cf1322' : '#666' }}>
                  {clearCount} 条
                </Typography.Text>
              ) : (
                <span style={{ marginLeft: 8 }}>—</span>
              )}
            </Typography.Text>
          </div>
        </Space>
      </Modal>
    </Space>
  )
}

function safeParseArray(s: string): string[] {
  try {
    const v = JSON.parse(s)
    return Array.isArray(v) ? v.map((x: unknown) => String(x)) : []
  } catch {
    return []
  }
}
