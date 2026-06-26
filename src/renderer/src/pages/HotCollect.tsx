import { useCallback, useEffect, useState } from 'react'
import {
  App,
  Button,
  Card,
  Input,
  InputNumber,
  Space,
  Switch,
  Table,
  Tag,
  Typography,
  Alert
} from 'antd'
import type { ColumnsType } from 'antd/es/table'
import type { CollectConfig, PlatformConfig } from '../../../preload/index.d'
import { useCollectLog, ensureProgressSubscribed } from '../stores/collectLog'
import { useCollectUi } from '../stores/collectUi'

// 热点采集页（技术方案 §11）：平台开关 / topN / source / API Key / 立即采集 + 进度汇总。

const PLATFORM_LABEL: Record<string, string> = {
  xiaohongshu: '小红书',
  zhihu: '知乎',
  weibo: '微博',
  toutiao: '头条',
  cnblogs: '博客园',
  sohu: '搜狐'
}

interface PlatformRow extends PlatformConfig {
  platform: string
}

export default function HotCollect(): JSX.Element {
  const { message } = App.useApp()
  const [config, setConfig] = useState<CollectConfig | null>(null)
  const [running, setRunning] = useState(false)
  // 日志走全局 store：切换导航不丢，仅手动清空。
  const logs = useCollectLog((s) => s.logs)
  const clearLogs = useCollectLog((s) => s.clear)
  // 关键词 / 详情 note_id 走会话内存态：重启不回填，切换导航不丢。
  const kwInput = useCollectUi((s) => s.kw)
  const setKwInput = useCollectUi((s) => s.setKw)
  const detailNoteId = useCollectUi((s) => s.detailNoteId)
  const setDetailNoteId = useCollectUi((s) => s.setDetailNoteId)

  const load = useCallback(async () => {
    // 仅载入平台开关 / topN / Key 等配置；关键词不回填（用户要求重启后为空）。
    setConfig(await window.api.collect.getConfig())
  }, [])

  // 把当前 UI 状态（含解析后的关键词）合成为待保存配置
  const buildConfig = (): CollectConfig | null => {
    if (!config) return null
    const keywords = kwInput
      .split(/[,，]/)
      .map((s) => s.trim())
      .filter(Boolean)
    return {
      ...config,
      platforms: {
        ...config.platforms,
        xiaohongshu: { ...config.platforms.xiaohongshu, keywords }
      }
    }
  }

  useEffect(() => {
    load()
    ensureProgressSubscribed() // 进程级订阅一次，进度写入全局日志 store
  }, [load])

  const rows: PlatformRow[] = config
    ? Object.entries(config.platforms).map(([platform, c]) => ({ platform, ...c }))
    : []

  const patchPlatform = (platform: string, patch: Partial<PlatformConfig>): void => {
    setConfig((prev) =>
      prev
        ? { ...prev, platforms: { ...prev.platforms, [platform]: { ...prev.platforms[platform], ...patch } } }
        : prev
    )
  }

  const save = async (): Promise<void> => {
    const cfg = buildConfig()
    if (!cfg) return
    await window.api.collect.setConfig(cfg)
    setConfig(cfg)
    message.success('配置已保存')
  }

  const runNow = async (): Promise<void> => {
    const cfg = buildConfig()
    if (!cfg) return
    await window.api.collect.setConfig(cfg) // 采集前落盘最新配置
    setConfig(cfg)
    useCollectLog.getState().append(`──── ${new Date().toLocaleTimeString()} 开始 ────`)
    setRunning(true)
    try {
      const r = await window.api.collect.runNow()
      const total = r.stats.reduce(
        (s, x) => ({ ins: s.ins + x.inserted, skip: s.skip + x.skipped, fail: s.fail + x.failed }),
        { ins: 0, skip: 0, fail: 0 }
      )
      message.success(`采集完成：新增 ${total.ins}，跳过 ${total.skip}（今日已采集），失败 ${total.fail}`)
    } catch (e) {
      message.error('采集失败：' + (e as Error).message)
    } finally {
      setRunning(false)
    }
  }

  const probe = async (target: string): Promise<void> => {
    // 详情探针用独立 note_id 输入；其余用关键词框第一个词。
    const arg =
      target === 'xiaohongshu-detail'
        ? detailNoteId.trim()
        : kwInput
            .split(/[,，]/)
            .map((s) => s.trim())
            .filter(Boolean)[0]
    const r = await window.api.collect.probeRaw(target, arg)
    if (r.canceled) return
    if (r.ok) message.success(`已导出原始响应：${r.path}`)
    else message.error('导出失败：' + (r.error ?? '未知错误'))
  }

  const columns: ColumnsType<PlatformRow> = [
    {
      title: '平台',
      dataIndex: 'platform',
      width: 120,
      render: (v: string) => PLATFORM_LABEL[v] ?? v
    },
    {
      title: '启用',
      dataIndex: 'enabled',
      width: 90,
      render: (v: boolean, r) => (
        <Switch checked={v} onChange={(c) => patchPlatform(r.platform, { enabled: c })} />
      )
    },
    {
      title: '采集源',
      dataIndex: 'source',
      width: 120,
      render: (v: string) => <Tag>{v}</Tag>
    },
    {
      title: 'topN',
      dataIndex: 'top_n',
      width: 120,
      render: (v: number, r) => (
        <InputNumber
          min={1}
          max={100}
          value={v}
          onChange={(n) => patchPlatform(r.platform, { top_n: Number(n) || 1 })}
        />
      )
    }
  ]

  return (
    <Space direction="vertical" size="middle" style={{ width: '100%' }}>
      {config && !config.tikhub_api_key.trim() && (
        <Alert
          type="info"
          showIcon
          message="未配置 TikHub API Key：当前以示例(mock)数据跑通采集链路。填入真实 Key 后即采集真实热点。"
        />
      )}

      <Card size="small" title="TikHub 配置">
        <Space direction="vertical" style={{ width: '100%' }}>
          <Input.Password
            placeholder="TikHub API Key（本地存储，不硬编码）"
            value={config?.tikhub_api_key ?? ''}
            onChange={(e) =>
              setConfig((prev) => (prev ? { ...prev, tikhub_api_key: e.target.value } : prev))
            }
            style={{ maxWidth: 480 }}
          />
          <Space>
            <Typography.Text type="secondary">正文最少字数（低于则标 partial）：</Typography.Text>
            <InputNumber
              min={0}
              value={config?.content_min_length ?? 200}
              onChange={(n) =>
                setConfig((prev) => (prev ? { ...prev, content_min_length: Number(n) || 0 } : prev))
              }
            />
          </Space>
          <div>
            <Typography.Text type="secondary">
              小红书搜索关键词（逗号分隔）：填了用「搜索」代替「热榜」；留空用热榜（无正文）。
            </Typography.Text>
            <Input
              placeholder="例：私域引流，招聘运营，副业兼职"
              value={kwInput}
              onChange={(e) => setKwInput(e.target.value)}
              style={{ maxWidth: 480, marginTop: 4 }}
            />
          </div>
        </Space>
      </Card>

      <Table<PlatformRow>
        rowKey="platform"
        size="small"
        pagination={false}
        columns={columns}
        dataSource={rows}
      />

      <Space>
        <Button onClick={save}>保存配置</Button>
        <Button type="primary" loading={running} onClick={runNow}>
          立即采集
        </Button>
      </Space>

      {/* <Card size="small" title="调试：导出原始响应（校准字段用）">
        <Space wrap>
          <Button onClick={() => probe('weibo')}>导出微博热搜原始</Button>
          <Button onClick={() => probe('xiaohongshu-hotlist')}>导出小红书热榜原始</Button>
          <Button onClick={() => probe('xiaohongshu-search')}>
            导出小红书搜索原始（用上方第一个关键词）
          </Button>
        </Space>
        <Space style={{ marginTop: 8 }}>
          <Input
            placeholder="note_id（详情调试用）"
            value={detailNoteId}
            onChange={(e) => setDetailNoteId(e.target.value)}
            style={{ width: 280 }}
            allowClear
          />
          <Button onClick={() => probe('xiaohongshu-detail')}>导出小红书详情原始</Button>
        </Space>
      </Card> */}

      {logs.length > 0 && (
        <Card
          size="small"
          title="采集进度"
          extra={
            <Button size="small" onClick={clearLogs}>
              清空日志
            </Button>
          }
        >
          <div
            style={{
              whiteSpace: 'pre-wrap',
              color: '#555',
              fontSize: 13,
              maxHeight: 300,
              overflow: 'auto'
            }}
          >
            {logs.join('\n')}
          </div>
        </Card>
      )}
    </Space>
  )
}
