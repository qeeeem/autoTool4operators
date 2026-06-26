import { useEffect, useRef, useState } from 'react'
import {
  Alert,
  App,
  Button,
  Input,
  InputNumber,
  Modal,
  Select,
  Switch,
  Tag,
  Typography
} from 'antd'
import type {
  CollectConfig,
  PlatformConfig,
  RewriteConfig,
  SensitiveConfig,
  SensitiveDetectResult,
  XhsSortType,
  XhsNoteType,
  XhsPublishTime
} from '../../../preload/index.d'
import { useCollectLog, ensureProgressSubscribed } from '../stores/collectLog'

// ────────────────────────────────────────────────────────────────────────────
// 设置页（设计稿「界面优化方案」）：左侧锚点 tab + 右侧滚动联动（scroll-spy）。
// 四个分区：常规 / AI 改写 / 内容安全 / 路径信息。
// 全部配置项与原 Settings 一致，AI 改写的高级参数折叠在「高级设置」内（KISS：默认收起）。
// ────────────────────────────────────────────────────────────────────────────

type Info = {
  version: string
  bridgePort: number
  paths: { userData: string; dbPath: string; configDir: string; inboxDir: string; assetsDir: string }
}

// 锚点分区（key 保持 general 不变以减少改动；label 展示为「采集」）
const SECTIONS = [
  { key: 'general', label: '采集' },
  { key: 'ai', label: 'AI 改写' },
  { key: 'safe', label: '内容安全' },
  { key: 'paths', label: '路径信息' }
] as const
type SectionKey = (typeof SECTIONS)[number]['key']

// 采集平台中文名（与采集模块一致）
const PLATFORM_LABEL: Record<string, string> = {
  xiaohongshu: '小红书',
  zhihu: '知乎',
  weibo: '微博',
  toutiao: '头条',
  cnblogs: '博客园',
  sohu: '搜狐'
}

export default function Settings(): JSX.Element {
  const { message } = App.useApp()
  const [info, setInfo] = useState<Info | null>(null)
  const [collectCfg, setCollectCfg] = useState<CollectConfig | null>(null)
  const [collectRunning, setCollectRunning] = useState(false)
  const collectLogs = useCollectLog((s) => s.logs)
  const clearCollectLogs = useCollectLog((s) => s.clear)
  const [cfg, setCfg] = useState<RewriteConfig | null>(null)
  const [sen, setSen] = useState<SensitiveConfig | null>(null)
  const [probeText, setProbeText] = useState('本店绝无隐形消费，包您一次上岸，名额有限快来预约')
  const [probeResult, setProbeResult] = useState<SensitiveDetectResult | null>(null)
  const [probing, setProbing] = useState(false)
  const [advOpen, setAdvOpen] = useState(false)

  // scroll-spy
  const [active, setActive] = useState<SectionKey>('general')
  const scrollRef = useRef<HTMLDivElement>(null)
  const lockRef = useRef(false)

  useEffect(() => {
    window.api.getAppInfo().then((i) => setInfo(i as unknown as Info))
    // 采集关键词录入入口已迁到「工作台」；设置页仅管平台开关 / topN / 搜索筛选等
    window.api.collect.getConfig().then((c) => {
      // 历史配置可能是 note_type='all'/'video'（视频取不到全文）：统一纠正为 image 并落盘
      const xhs = c.platforms?.xiaohongshu
      if (xhs && xhs.note_type !== 'image') {
        const fixed: CollectConfig = {
          ...c,
          platforms: { ...c.platforms, xiaohongshu: { ...xhs, note_type: 'image' } }
        }
        setCollectCfg(fixed)
        void window.api.collect.setConfig(fixed)
      } else {
        setCollectCfg(c)
      }
    })
    window.api.rewrite.getConfig().then(setCfg)
    window.api.sensitive.getConfig().then(setSen)
    ensureProgressSubscribed() // 采集进度写入全局 store
  }, [])

  // ── 修改即保存：节流的「已保存」提示，避免连续操作时刷屏 ──
  const savedAtRef = useRef(0)
  const flashSaved = (msg = '已保存'): void => {
    const now = Date.now()
    if (now - savedAtRef.current > 800) {
      savedAtRef.current = now
      void message.success({ content: msg, duration: 1 })
    }
  }
  const onSaveError = (e: unknown): void => {
    void message.error('保存失败：' + (e as Error).message)
  }

  // 持久化采集配置（采集关键词在工作台维护，这里原样落盘，不再合并关键词）。
  const persistCollect = async (base?: CollectConfig, savedMsg = '已保存'): Promise<void> => {
    const src = base ?? collectCfg
    if (!src) return
    try {
      await window.api.collect.setConfig(src)
      setCollectCfg(src)
      flashSaved(savedMsg)
    } catch (e) {
      onSaveError(e)
    }
  }
  // 仅改 state（数字框配合 onBlur 落盘，避免逐键写库）
  const patchPlatformLocal = (p: string, patchVal: Partial<PlatformConfig>): void => {
    setCollectCfg((prev) =>
      prev
        ? { ...prev, platforms: { ...prev.platforms, [p]: { ...prev.platforms[p], ...patchVal } } }
        : prev
    )
  }
  // 改 state 并即时落盘（开关类）
  const patchPlatformCfg = (p: string, patchVal: Partial<PlatformConfig>): void => {
    if (!collectCfg) return
    const next: CollectConfig = {
      ...collectCfg,
      platforms: { ...collectCfg.platforms, [p]: { ...collectCfg.platforms[p], ...patchVal } }
    }
    setCollectCfg(next)
    void persistCollect(next)
  }
  const runCollect = async (): Promise<void> => {
    await persistCollect() // 采集前落盘最新配置（含关键词）
    useCollectLog.getState().append(`──── ${new Date().toLocaleTimeString()} 开始 ────`)
    setCollectRunning(true)
    try {
      const r = await window.api.collect.runNow()
      if (r.quotaError) {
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
    } catch (e) {
      message.error('采集失败：' + (e as Error).message)
    } finally {
      setCollectRunning(false)
    }
  }

  // ── AI 改写配置：文本框失焦存、其余即时存 ──
  const patch = (p: Partial<RewriteConfig>): void => setCfg((s) => (s ? { ...s, ...p } : s))
  const persistRewrite = async (next: RewriteConfig): Promise<void> => {
    try {
      const r = await window.api.rewrite.setConfig(next)
      setCfg(r.config)
      flashSaved()
    } catch (e) {
      onSaveError(e)
    }
  }
  const patchRewriteSave = (p: Partial<RewriteConfig>): void => {
    if (!cfg) return
    const next = { ...cfg, ...p }
    setCfg(next)
    void persistRewrite(next)
  }
  const blurRewrite = (): void => {
    if (cfg) void persistRewrite(cfg)
  }

  // ── 内容安全配置：同上 ──
  const senPatch = (p: Partial<SensitiveConfig>): void => setSen((s) => (s ? { ...s, ...p } : s))
  const persistSen = async (next: SensitiveConfig): Promise<void> => {
    try {
      const r = await window.api.sensitive.setConfig(next)
      setSen(r.config)
      flashSaved()
    } catch (e) {
      onSaveError(e)
    }
  }
  const senPatchSave = (p: Partial<SensitiveConfig>): void => {
    if (!sen) return
    const next = { ...sen, ...p }
    setSen(next)
    void persistSen(next)
  }
  const blurSen = (): void => {
    if (sen) void persistSen(sen)
  }

  const scrollTo = (key: SectionKey): void => {
    const c = scrollRef.current
    const el = document.getElementById('sec-' + key)
    if (!c || !el) return
    lockRef.current = true
    setActive(key)
    c.scrollTop = Math.max(0, el.offsetTop - 12)
    setTimeout(() => (lockRef.current = false), 220)
  }

  const onScroll = (): void => {
    if (lockRef.current) return
    const c = scrollRef.current
    if (!c) return
    const y = c.scrollTop + 50
    let cur: SectionKey = SECTIONS[0].key
    for (const s of SECTIONS) {
      const el = document.getElementById('sec-' + s.key)
      if (el && el.offsetTop <= y) cur = s.key
    }
    if (cur !== active) setActive(cur)
  }

  const runProbe = async (): Promise<void> => {
    if (!sen?.enabled || !sen.appid.trim() || !sen.secretKey.trim()) {
      message.warning('请先填写 appid / secretKey 并启用检测')
      return
    }
    setProbing(true)
    try {
      const r = await window.api.sensitive.probe(probeText)
      setProbeResult(r)
      if (!r.ok) message.error(`检测失败：${r.error ?? '未知'}`)
      else if (r.riskList.length === 0) message.success('未命中敏感词')
      else message.warning(`命中 ${r.riskList.length} 个敏感词`)
    } catch (e) {
      message.error('探测失败：' + (e as Error).message)
    } finally {
      setProbing(false)
    }
  }

  const cfgKeySet = !!cfg?.api_key.trim()
  const senReady = !!(sen?.enabled && sen.appid && sen.secretKey)

  const sectionTitle = (text: string, extra?: React.ReactNode, tag?: React.ReactNode): JSX.Element => (
    <div style={{ display: 'flex', alignItems: 'center', marginBottom: 18, gap: 8 }}>
      <span style={{ fontSize: 18, fontWeight: 600 }}>{text}</span>
      {tag}
      {extra && <div style={{ marginLeft: 'auto' }}>{extra}</div>}
    </div>
  )
  const okTag = (t: string): JSX.Element => (
    <span
      style={{
        fontSize: 11,
        color: '#16a34a',
        background: 'rgba(22,163,74,0.10)',
        padding: '1px 8px',
        borderRadius: 10
      }}
    >
      {t}
    </span>
  )
  const label = (text: string, suffix?: React.ReactNode): JSX.Element => (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
      <span style={{ fontSize: 13, fontWeight: 500 }}>{text}</span>
      {suffix}
    </div>
  )

  return (
    <>
      {/* header */}
      <header
        style={{
          height: 60,
          flexShrink: 0,
          background: '#fff',
          borderBottom: '1px solid #eef1f3',
          display: 'flex',
          alignItems: 'center',
          padding: '0 22px'
        }}
      >
        <span style={{ fontSize: 16, fontWeight: 600 }}>设置</span>
        <span style={{ marginLeft: 10, fontSize: 12, color: '#a4adb6' }}>修改即时保存</span>
      </header>

      <div style={{ flex: 1, display: 'flex', overflow: 'hidden', minHeight: 0 }}>
        {/* 左：锚点 tab */}
        <div
          style={{
            width: 200,
            flexShrink: 0,
            borderRight: '1px solid #eef1f3',
            background: '#fff',
            padding: '18px 12px',
            overflow: 'auto'
          }}
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            {SECTIONS.map((s) => {
              const on = active === s.key
              return (
                <div
                  key={s.key}
                  onClick={() => scrollTo(s.key)}
                  style={{
                    position: 'relative',
                    display: 'flex',
                    alignItems: 'center',
                    height: 40,
                    padding: '0 12px',
                    borderRadius: 9,
                    cursor: 'pointer'
                  }}
                >
                  {on && (
                    <div
                      style={{
                        position: 'absolute',
                        inset: 0,
                        background: 'rgba(0,190,189,0.10)',
                        borderRadius: 9
                      }}
                    />
                  )}
                  <span
                    style={{
                      position: 'relative',
                      fontSize: 13.5,
                      fontWeight: 500,
                      color: on ? '#00a3a2' : '#1f2733'
                    }}
                  >
                    {s.label}
                  </span>
                </div>
              )
            })}
          </div>
        </div>

        {/* 右：滚动内容 */}
        <div
          ref={scrollRef}
          onScroll={onScroll}
          style={{
            position: 'relative',
            flex: 1,
            minWidth: 0,
            overflow: 'auto',
            background: '#fff',
            padding: '26px 32px'
          }}
        >
          <div style={{ maxWidth: 700 }}>
            {/* ── 采集 ── */}
            <div
              id="sec-general"
              style={{ paddingBottom: 28, borderBottom: '1px solid #f3f5f6', marginBottom: 28 }}
            >
              {sectionTitle(
                '采集',
                // <Button
                //   type="primary"
                //   loading={collectRunning}
                //   onClick={() => void runCollect()}
                //   disabled={!collectCfg}
                // >
                //   立即采集
                // </Button>
              )}

              {collectCfg && !collectCfg.tikhub_api_key.trim() && (
                <Alert
                  type="info"
                  showIcon
                  style={{ marginBottom: 16 }}
                  message="未配置 TikHub Key：以示例数据跑通链路；填入真实 Key 后采集真实热点。"
                />
              )}

              <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
                <div>
                  {label(
                    'TikHub API Key',
                    collectCfg?.tikhub_api_key.trim() ? okTag('已配置') : undefined
                  )}
                  <Input.Password
                    placeholder="本地存储，不硬编码"
                    value={collectCfg?.tikhub_api_key ?? ''}
                    onChange={(e) =>
                      setCollectCfg((prev) =>
                        prev ? { ...prev, tikhub_api_key: e.target.value } : prev
                      )
                    }
                    onBlur={() => void persistCollect()}
                  />
                </div>

                <div>
                  {label(
                    '小红书搜索筛选',
                    <span style={{ fontSize: 11, color: '#99a2ad' }}>仅「搜索关键词」入口生效</span>
                  )}
                  <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
                    <div>
                      <div style={{ fontSize: 12, color: '#99a2ad', marginBottom: 4 }}>排序</div>
                      <Select
                        size="small"
                        style={{ width: 130 }}
                        value={collectCfg?.platforms?.xiaohongshu?.sort_type ?? 'popularity_descending'}
                        onChange={(v) => patchPlatformCfg('xiaohongshu', { sort_type: v as XhsSortType })}
                        options={[
                          { value: 'general', label: '综合' },
                          { value: 'popularity_descending', label: '最多点赞' },
                          { value: 'comment_descending', label: '最多评论' },
                          { value: 'collect_descending', label: '最多收藏' },
                          { value: 'time_descending', label: '最新' }
                        ]}
                      />
                    </div>
                    <div>
                      <div style={{ fontSize: 12, color: '#99a2ad', marginBottom: 4 }}>笔记类型</div>
                      <Select
                        size="small"
                        style={{ width: 110 }}
                        value={collectCfg?.platforms?.xiaohongshu?.note_type ?? 'image'}
                        onChange={(v) => patchPlatformCfg('xiaohongshu', { note_type: v as XhsNoteType })}
                        options={[
                          { value: 'image', label: '图文' }
                          // 仅图文：视频/直播笔记走图文详情接口取不到全文（纯浪费额度），不开放
                        ]}
                      />
                    </div>
                    <div>
                      <div style={{ fontSize: 12, color: '#99a2ad', marginBottom: 4 }}>发布时间</div>
                      <Select
                        size="small"
                        style={{ width: 110 }}
                        value={collectCfg?.platforms?.xiaohongshu?.publish_time ?? 'all'}
                        onChange={(v) => patchPlatformCfg('xiaohongshu', { publish_time: v as XhsPublishTime })}
                        options={[
                          { value: 'all', label: '不限' },
                          { value: 'day', label: '一天内' },
                          { value: 'week', label: '一周内' },
                          { value: 'halfyear', label: '半年内' }
                        ]}
                      />
                    </div>
                  </div>
                  <Typography.Paragraph type="secondary" style={{ fontSize: 12, marginTop: 4 }}>
                    排序走小红书接口；笔记类型 / 发布时间为「接口尽力筛选 + 本地兜底过滤」。采集关键词在「工作台」录入。
                  </Typography.Paragraph>
                </div>

                <div>
                  {label(
                    '正文最少字数',
                    <span style={{ fontSize: 11, color: '#99a2ad' }}>低于则标记「仅标题」</span>
                  )}
                  <InputNumber
                    min={0}
                    value={collectCfg?.content_min_length ?? 200}
                    onChange={(n) =>
                      setCollectCfg((prev) =>
                        prev ? { ...prev, content_min_length: Number(n) || 0 } : prev
                      )
                    }
                    onBlur={() => void persistCollect()}
                  />
                </div>

                <div>
                  {label('平台与抓取量')}
                  <div style={{ border: '1px solid #eef1f3', borderRadius: 10, overflow: 'hidden' }}>
                    <div
                      style={{
                        display: 'grid',
                        gridTemplateColumns: '1.4fr 48px 1fr 80px',
                        columnGap: 16,
                        padding: '9px 14px',
                        fontSize: 12,
                        color: '#99a2ad',
                        background: '#fbfcfc',
                        borderBottom: '1px solid #f3f5f6'
                      }}
                    >
                      <span>平台</span>
                      <span>启用</span>
                      <span>采集源</span>
                      <span>条数</span>
                    </div>
                    {collectCfg &&
                      Object.entries(collectCfg.platforms).map(([key, c]) => (
                        <div
                          key={key}
                          style={{
                            display: 'grid',
                            gridTemplateColumns: '1.4fr 48px 1fr 80px',
                            columnGap: 16,
                            padding: '11px 14px',
                            alignItems: 'center',
                            borderBottom: '1px solid #f7f9fa',
                            fontSize: 13
                          }}
                        >
                          <span style={{ fontWeight: 500 }}>{PLATFORM_LABEL[key] ?? key}</span>
                          <span style={{ justifySelf: 'start' }}>
                            <Switch
                              size="small"
                              checked={c.enabled}
                              onChange={(v) => patchPlatformCfg(key, { enabled: v })}
                            />
                          </span>
                          <span>
                            <Tag>{c.source}</Tag>
                          </span>
                          <InputNumber
                            size="small"
                            min={1}
                            max={100}
                            value={c.top_n}
                            onChange={(n) => patchPlatformLocal(key, { top_n: Number(n) || 1 })}
                            onBlur={() => void persistCollect()}
                            style={{ width: 70 }}
                          />
                        </div>
                      ))}
                  </div>
                </div>

                {collectLogs.length > 0 && (
                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', marginBottom: 6 }}>
                      <span style={{ fontSize: 13, fontWeight: 500 }}>采集进度</span>
                      <Button
                        size="small"
                        type="link"
                        style={{ marginLeft: 'auto', padding: 0 }}
                        onClick={clearCollectLogs}
                      >
                        清空日志
                      </Button>
                    </div>
                    <div
                      style={{
                        whiteSpace: 'pre-wrap',
                        color: '#5b6573',
                        fontSize: 12,
                        maxHeight: 220,
                        overflow: 'auto',
                        background: '#fbfcfc',
                        border: '1px solid #eef1f3',
                        borderRadius: 8,
                        padding: 10
                      }}
                    >
                      {collectLogs.join('\n')}
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* ── AI 改写 ── */}
            <div
              id="sec-ai"
              style={{ paddingBottom: 28, borderBottom: '1px solid #f3f5f6', marginBottom: 28 }}
            >
              {sectionTitle('AI 改写')}

              {cfg && !cfgKeySet && (
                <Alert
                  type="warning"
                  showIcon
                  style={{ marginBottom: 16 }}
                  message="未配置 API Key：AI 改写将输出占位数据"
                  description="按 OpenAI 兼容 chat/completions 协议调用所填 Base URL，请确认 Key 与供应商匹配。"
                />
              )}

              <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
                <div>
                  {label('API Key', cfgKeySet ? okTag('已配置') : undefined)}
                  <Input.Password
                    placeholder="明文存于本地 app_config，禁止硬编码"
                    value={cfg?.api_key ?? ''}
                    onChange={(e) => patch({ api_key: e.target.value })}
                    onBlur={blurRewrite}
                  />
                </div>
                <div style={{ display: 'flex', gap: 12 }}>
                  <div style={{ flex: 1 }}>
                    {label('Base URL')}
                    <Input
                      placeholder="https://api.minimaxi.com/v1"
                      value={cfg?.base_url ?? ''}
                      onChange={(e) => patch({ base_url: e.target.value })}
                      onBlur={blurRewrite}
                    />
                  </div>
                  <div style={{ width: 200 }}>
                    {label('Model')}
                    <Input
                      placeholder="MiniMax-Text-01"
                      value={cfg?.model ?? ''}
                      onChange={(e) => patch({ model: e.target.value })}
                      onBlur={blurRewrite}
                    />
                  </div>
                </div>

                {/* 高级设置（折叠） */}
                <div style={{ borderTop: '1px solid #f3f5f6', paddingTop: 14 }}>
                  <div
                    onClick={() => setAdvOpen((v) => !v)}
                    style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}
                  >
                    <span style={{ color: '#00a3a2' }}>{advOpen ? '▾' : '▸'} 高级设置</span>
                    <span style={{ fontSize: 12, color: '#99a2ad' }}>
                      生成数 · temperature · max_tokens · 超时 · 重试 · 思考模式
                    </span>
                  </div>

                  {advOpen && cfg && (
                    <div
                      style={{
                        display: 'grid',
                        gridTemplateColumns: 'repeat(2, 1fr)',
                        gap: 14,
                        marginTop: 14
                      }}
                    >
                      <div>
                        {label('每次生成素材条数')}
                        <InputNumber
                          min={1}
                          max={5}
                          style={{ width: '100%' }}
                          value={cfg.max_source_posts}
                          onChange={(n) => patch({ max_source_posts: Number(n) || 1 })}
                          onBlur={blurRewrite}
                        />
                      </div>
                      <div>
                        {label('每条素材生成文案数')}
                        <InputNumber
                          min={1}
                          max={20}
                          style={{ width: '100%' }}
                          value={cfg.count_per_post}
                          onChange={(n) => patch({ count_per_post: Number(n) || 6 })}
                          onBlur={blurRewrite}
                        />
                      </div>
                      <div>
                        {label('temperature')}
                        <InputNumber
                          min={0}
                          max={2}
                          step={0.1}
                          style={{ width: '100%' }}
                          value={cfg.temperature}
                          onChange={(n) => patch({ temperature: Number(n) || 0 })}
                          onBlur={blurRewrite}
                        />
                      </div>
                      <div>
                        {label('max_tokens')}
                        <InputNumber
                          min={256}
                          max={8192}
                          step={256}
                          style={{ width: '100%' }}
                          value={cfg.max_tokens}
                          onChange={(n) => patch({ max_tokens: Number(n) || 2048 })}
                          onBlur={blurRewrite}
                        />
                      </div>
                      <div>
                        {label('timeout(ms)')}
                        <InputNumber
                          min={10000}
                          max={600000}
                          step={10000}
                          style={{ width: '100%' }}
                          value={cfg.timeout_ms}
                          onChange={(n) => patch({ timeout_ms: Number(n) || 180_000 })}
                          onBlur={blurRewrite}
                        />
                      </div>
                      <div>
                        {label('失败重试次数')}
                        <InputNumber
                          min={0}
                          max={5}
                          style={{ width: '100%' }}
                          value={cfg.max_retries}
                          onChange={(n) => patch({ max_retries: Number(n) || 0 })}
                          onBlur={blurRewrite}
                        />
                      </div>
                      <div>
                        {label('思考模式')}
                        <Select
                          style={{ width: '100%' }}
                          value={cfg.thinking_mode}
                          onChange={(v) => patchRewriteSave({ thinking_mode: v })}
                          options={[
                            { value: 'disabled', label: 'disabled（输出纯 JSON）' },
                            { value: 'adaptive', label: 'adaptive（保留思考）' }
                          ]}
                        />
                      </div>
                      <div>
                        {label('思考内容分离（兜底）')}
                        <div>
                          <Switch
                            checked={cfg.reasoning_split}
                            onChange={(v) => patchRewriteSave({ reasoning_split: v })}
                            checkedChildren="开启"
                            unCheckedChildren="关闭"
                          />
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* ── 内容安全 ── */}
            <div
              id="sec-safe"
              style={{ paddingBottom: 28, borderBottom: '1px solid #f3f5f6', marginBottom: 28 }}
            >
              {sectionTitle('内容安全', undefined, senReady ? okTag('已启用') : <Tag>未启用</Tag>)}

              {sen && !sen.appid.trim() && (
                <Alert
                  type="warning"
                  showIcon
                  style={{ marginBottom: 16 }}
                  message="未配置 appid / secretKey（句无忧 check51）"
                  description="到 check51.com 注册后在「接口」页获取 appid + secretKey 填入即可启用。"
                />
              )}

              <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
                <div style={{ display: 'flex', gap: 28 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <span style={{ fontSize: 13, fontWeight: 500 }}>启用检测</span>
                    <Switch
                      checked={sen?.enabled ?? false}
                      onChange={(v) => senPatchSave({ enabled: v })}
                    />
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <span style={{ fontSize: 13, fontWeight: 500 }}>严格模式</span>
                    <Switch
                      checked={sen?.strictMode ?? true}
                      onChange={(v) => senPatchSave({ strictMode: v })}
                      checkedChildren="严格"
                      unCheckedChildren="宽松"
                    />
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <span style={{ fontSize: 13, fontWeight: 500 }}>超时(ms)</span>
                    <InputNumber
                      min={5000}
                      max={120000}
                      step={5000}
                      value={sen?.timeoutMs ?? 30_000}
                      onChange={(n) => senPatch({ timeoutMs: Number(n) || 30_000 })}
                      onBlur={blurSen}
                    />
                  </div>
                </div>

                <div>
                  {label('appid', sen?.appid ? okTag('已配置') : undefined)}
                  <Input.Password
                    placeholder="句无忧控制台 → 我的接口 → appid"
                    value={sen?.appid ?? ''}
                    onChange={(e) => senPatch({ appid: e.target.value })}
                    onBlur={blurSen}
                  />
                </div>
                <div>
                  {label('secretKey', sen?.secretKey ? okTag('已配置') : undefined)}
                  <Input.Password
                    placeholder="句无忧控制台 → 我的接口 → secretKey（明文存本地）"
                    value={sen?.secretKey ?? ''}
                    onChange={(e) => senPatch({ secretKey: e.target.value })}
                    onBlur={blurSen}
                  />
                </div>

                <div>
                  {label('替换策略优先级')}
                  <Select
                    mode="multiple"
                    style={{ width: '100%' }}
                    placeholder="按顺序找第一个非空候选；都空则保留原词并写 warnings"
                    value={sen?.replacementStrategy ?? []}
                    onChange={(v) => senPatchSave({ replacementStrategy: v })}
                    options={[
                      { value: 'userWord', label: 'userWord — 个人词库（优先）' },
                      { value: 'teamWord', label: 'teamWord — 团队词库' },
                      { value: 'tongYin', label: 'tongYin — 同音字' },
                      { value: 'english', label: 'english — 英文同义词' },
                      { value: 'partPinYin', label: 'partPinYin — 部分拼音' },
                      { value: 'shortPinYin', label: 'shortPinYin — 拼音缩写' },
                      { value: 'symbolSegmentation', label: 'symbolSegmentation — 符号分隔' },
                      { value: 'huoXingWen', label: 'huoXingWen — 火星文' },
                      { value: 'emoji', label: 'emoji — emoji 替换' },
                      { value: 'firstStar', label: 'firstStar — 首字遮蔽（*炸）' },
                      { value: 'allStar', label: 'allStar — 全遮蔽（**）' }
                    ]}
                  />
                </div>

                {/* 探测 */}
                {/* <div style={{ background: '#fbfcfc', border: '1px solid #eef1f3', borderRadius: 9, padding: 13 }}>
                  <div style={{ fontSize: 13, fontWeight: 500, marginBottom: 8 }}>
                    API 探测（不保存也能跑）
                  </div>
                  <Input.TextArea
                    value={probeText}
                    onChange={(e) => setProbeText(e.target.value)}
                    autoSize={{ minRows: 2, maxRows: 6 }}
                    placeholder="输入一段测试文本，看 check51 返回什么"
                  />
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 8 }}>
                    <Button onClick={() => void runProbe()} loading={probing} disabled={!sen?.enabled}>
                      跑一次
                    </Button>
                    {probeResult && (
                      <span style={{ fontSize: 12, color: '#99a2ad' }}>
                        耗时 {probeResult.elapsedMs}ms
                        {probeResult.ok
                          ? ` · 命中 ${probeResult.riskList.length} 个`
                          : ` · 失败：${probeResult.error ?? '未知'}`}
                      </span>
                    )}
                  </div>
                  {probeResult?.ok && probeResult.riskList.length > 0 && (
                    <div style={{ marginTop: 8 }}>
                      {probeResult.riskList.map((r, i) => (
                        <Tag color={r.type === '禁用词' ? 'red' : 'orange'} key={i}>
                          {r.title}（{r.type}）
                        </Tag>
                      ))}
                    </div>
                  )}
                </div> */}
              </div>
            </div>

            {/* ── 路径信息 ── */}
            <div id="sec-paths" style={{ paddingBottom: 8 }}>
              <div style={{ fontSize: 18, fontWeight: 600, marginBottom: 18 }}>
                路径信息{' '}
                <span style={{ fontSize: 12, fontWeight: 400, color: '#a4adb6' }}>
                  · 运行时路径（只读）
                </span>
              </div>
              {[
                { k: '数据目录', v: info?.paths.userData },
                { k: '数据库', v: info?.paths.dbPath },
                { k: '配置目录', v: info?.paths.configDir },
                { k: '投递目录', v: info?.paths.inboxDir },
                { k: '素材目录', v: info?.paths.assetsDir }
              ].map((row, i, arr) => (
                <div
                  key={row.k}
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    gap: 16,
                    padding: '11px 0',
                    borderBottom: i < arr.length - 1 ? '1px solid #f7f9fa' : 'none',
                    fontSize: 13
                  }}
                >
                  <span style={{ color: '#99a2ad', flexShrink: 0 }}>{row.k}</span>
                  <span
                    style={{
                      color: '#5b6573',
                      fontFamily: 'monospace',
                      fontSize: 12,
                      textAlign: 'right',
                      wordBreak: 'break-all'
                    }}
                  >
                    {row.v ?? '—'}
                  </span>
                </div>
              ))}
            </div>

            {/* 底部留白，保证最后一节也能滚到顶部高亮 */}
            <div style={{ height: '34vh' }} />
          </div>
        </div>
      </div>
    </>
  )
}
