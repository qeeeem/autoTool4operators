import { useEffect, useState } from 'react'
import { Card, Descriptions, Tag, Steps, Space, Typography } from 'antd'

// 首页 = 流程概览 + 运行状态自检（IPC + 本地桥）。统计留到后续里程碑再做（按当日维度）。

type Info = {
  version: string
  bridgePort: number
  paths: { dbPath: string; configDir: string; inboxDir: string }
}
type BridgeState = 'checking' | 'ok' | 'fail'

export default function Home(): JSX.Element {
  const [info, setInfo] = useState<Info | null>(null)
  const [bridge, setBridge] = useState<BridgeState>('checking')

  useEffect(() => {
    window.api.getAppInfo().then(setInfo)
  }, [])

  useEffect(() => {
    if (!info) return
    fetch(`http://127.0.0.1:${info.bridgePort}/api/ping`)
      .then((r) => setBridge(r.ok ? 'ok' : 'fail'))
      .catch(() => setBridge('fail'))
  }, [info])

  const bridgeTag = {
    checking: <Tag color="processing">检测中…</Tag>,
    ok: <Tag color="success">正常</Tag>,
    fail: <Tag color="error">异常</Tag>
  }[bridge]

  return (
    <Space direction="vertical" size="large" style={{ width: '100%' }}>
      <Card title="使用流程（向导预览）">
        <Steps
          responsive
          current={-1}
          items={[
            { title: '抓岗位', description: '油猴脚本经本地桥回传' },
            { title: '采联系方式', description: '采集脚本回传，自动合并' },
            { title: '合并入库', description: '有联系方式→可发布' },
            { title: '群发 / 建群', description: '从可发布库取数' }
          ]}
        />
      </Card>

      <Card title="运行状态">
        <Descriptions column={1} size="small">
          <Descriptions.Item label="应用版本">{info?.version ?? '—'}</Descriptions.Item>
          <Descriptions.Item label="本地桥">
            {bridgeTag}
            <Typography.Text type="secondary" style={{ marginLeft: 8 }}>
              http://127.0.0.1:{info?.bridgePort ?? '—'}
            </Typography.Text>
          </Descriptions.Item>
          <Descriptions.Item label="数据库">{info?.paths.dbPath ?? '—'}</Descriptions.Item>
          <Descriptions.Item label="投递目录">{info?.paths.inboxDir ?? '—'}</Descriptions.Item>
        </Descriptions>
      </Card>
    </Space>
  )
}
