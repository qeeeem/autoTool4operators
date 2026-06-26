import { useCallback, useEffect, useState } from 'react'
import { App, Button, Space, Select, Input, Table, Tag, Typography, DatePicker } from 'antd'
import type { ColumnsType } from 'antd/es/table'
import type { PostRow, PostFilter } from '../../../preload/index.d'

// 素材库页（技术方案 §11）：按日期/平台/状态筛选，列表展示标题+正文摘要+标签+链接，导出 JSON 供改写。

const PLATFORM_OPTS = [
  { value: 'xiaohongshu', label: '小红书' },
  { value: 'zhihu', label: '知乎' },
  { value: 'weibo', label: '微博' },
  { value: 'toutiao', label: '头条' },
  { value: 'cnblogs', label: '博客园' },
 // { value: 'sohu', label: '搜狐' }
]
const STATUS_OPTS = [
  { value: 'full', label: '完整正文' },
  { value: 'partial', label: '仅标题/部分' }
]
const labelOf = (opts: { value: string; label: string }[], v: string): string =>
  opts.find((o) => o.value === v)?.label ?? v

const PAGE_SIZE = 20

export default function HotMaterials(): JSX.Element {
  const { message } = App.useApp()
  const [rows, setRows] = useState<PostRow[]>([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [loading, setLoading] = useState(false)
  const [filter, setFilter] = useState<PostFilter>({})

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const r = await window.api.collect.listPosts({
        ...filter,
        limit: PAGE_SIZE,
        offset: (page - 1) * PAGE_SIZE
      })
      setRows(r.rows)
      setTotal(r.total)
    } finally {
      setLoading(false)
    }
  }, [filter, page])

  useEffect(() => {
    load()
  }, [load])

  const setF = (patch: Partial<PostFilter>): void => {
    setPage(1)
    setFilter((s) => ({ ...s, ...patch }))
  }

  const exportJson = async (): Promise<void> => {
    const r = await window.api.collect.exportPosts(filter)
    if (!r.canceled && r.ok) message.success(`已导出 ${r.count} 条素材 JSON`)
  }

  const tagsOf = (s: string): string[] => {
    try {
      const v = JSON.parse(s)
      return Array.isArray(v) ? v : []
    } catch {
      return []
    }
  }

  const columns: ColumnsType<PostRow> = [
    { title: '日期', dataIndex: 'collected_date', width: 60 },
    {
      title: '平台',
      dataIndex: 'platform',
      width: 40,
      render: (v: string) => <Tag>{labelOf(PLATFORM_OPTS, v)}</Tag>
    },
    // { title: '排名', dataIndex: 'rank', width: 60, render: (v: number | null) => v ?? '—' },
    { title: '标题', dataIndex: 'title', ellipsis: true,width: 200 },
    { title: '账号', dataIndex: 'account', width: 60, ellipsis: true },
    {
      title: '标签',
      dataIndex: 'tags_json',
      width: 100,
      ellipsis: true,
      render: (s: string) => tagsOf(s).map((t) => <Tag key={t}>{t}</Tag>)
    },
    {
      title: '状态',
      dataIndex: 'content_status',
      width: 60,
      render: (v: string) => (
        <Tag color={v === 'full' ? 'green' : 'orange'}>{labelOf(STATUS_OPTS, v)}</Tag>
      )
    },
    {
      title: '链接',
      dataIndex: 'url',
      width: 40,
      render: (u: string) => (
        <a href={u} target="_blank" rel="noreferrer">
          原文
        </a>
      )
    }
  ]

  return (
    <Space direction="vertical" size="middle" style={{ width: '100%' }}>
      <Space wrap>
        <DatePicker
          placeholder="采集日期"
          onChange={(_, ds) => setF({ collected_date: (ds as string) || undefined })}
        />
        <Select
          allowClear
          placeholder="平台"
          style={{ width: 120 }}
          options={PLATFORM_OPTS}
          value={filter.platform}
          onChange={(v) => setF({ platform: v })}
        />
        <Select
          allowClear
          placeholder="正文状态"
          style={{ width: 150 }}
          options={STATUS_OPTS}
          value={filter.content_status}
          onChange={(v) => setF({ content_status: v })}
        />
        <Input.Search
          placeholder="标题/正文关键词"
          style={{ width: 200 }}
          allowClear
          onSearch={(v) => setF({ keyword: v || undefined })}
        />
        <Button onClick={load}>刷新</Button>
        <Button type="primary" onClick={exportJson}>
          导出 JSON
        </Button>
      </Space>

      <Table<PostRow>
        scroll={{ x: 1400 }}
        rowKey="id"
        size="small"
        loading={loading}
        columns={columns}
        dataSource={rows}
        pagination={{
          current: page,
          pageSize: PAGE_SIZE,
          total,
          showTotal: (t) => `共 ${t} 条`,
          onChange: setPage
        }}
        expandable={{
          expandedRowRender: (r) => (
            <div style={{ whiteSpace: 'pre-wrap', color: '#555' }}>
              {r.content || <Typography.Text type="secondary">（无正文，仅标题+链接）</Typography.Text>}
            </div>
          )
        }}
      />
    </Space>
  )
}
