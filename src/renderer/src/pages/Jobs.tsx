import { useCallback, useEffect, useState } from 'react'
import { App, Table, Button, Space, Select, Input, Tag, Modal, Form, Popconfirm, Typography } from 'antd'
import type { ColumnsType } from 'antd/es/table'

// 前端视角的岗位数据类型（结构与主进程 jobs 表一致）
interface JobRow {
  id: number
  company: string
  job_name: string
  salary: string
  city: string
  district: string
  experience: string
  education: string
  jd: string
  category: string
  region_key: string
  phone: string
  wechat: string
  contact_state: string
  status: string
  source_account: string
  extra: string
  dedup_hash: string
  created_at: string
  updated_at: string
}
interface JobFilter {
  category?: string
  region_key?: string
  status?: string
  keyword?: string
}

const CATEGORY_OPTS = [
  { value: 'full-time', label: '全职' },
  { value: 'part-time', label: '兼职' },
  { value: 'newmedia', label: '新媒体' },
  { value: 'remotework', label: '线上' }
]
const REGION_OPTS = [
  { value: 'guangzhou', label: '广州' },
  { value: 'shenzhen', label: '深圳' },
  { value: 'zhongshan', label: '中山' },
  { value: 'dongguan', label: '东莞' },
  { value: 'foshan', label: '佛山' },
  { value: 'huizhou', label: '惠州' },
  { value: 'beijing', label: '北京' },
  { value: 'other', label: '其他' }
]
const STATUS_OPTS = [
  { value: 'pending_contact', label: '待补联系方式' },
  { value: 'publishable', label: '可发布' },
  { value: 'abandoned', label: '已放弃' }
]
const STATUS_COLOR: Record<string, string> = {
  pending_contact: 'orange',
  publishable: 'green',
  abandoned: 'default'
}
const labelOf = (opts: { value: string; label: string }[], v: string): string =>
  opts.find((o) => o.value === v)?.label ?? v

export default function Jobs(): JSX.Element {
  const { message, modal } = App.useApp()
  const [rows, setRows] = useState<JobRow[]>([])
  const [loading, setLoading] = useState(false)
  const [filter, setFilter] = useState<JobFilter>({})
  const [editing, setEditing] = useState<JobRow | null>(null)
  const [form] = Form.useForm()

  const load = useCallback(async () => {
    setLoading(true)
    try {
      setRows(await window.api.jobs.list(filter))
    } finally {
      setLoading(false)
    }
  }, [filter])

  useEffect(() => {
    load()
  }, [load])

  const importJobs = async (): Promise<void> => {
    const r = await window.api.jobs.importFile()
    if (r.canceled) return
    if (r.ok) {
      message.success(`入库 ${r.inserted} 条，去重跳过 ${r.skipped} 条`)
      load()
    } else message.error('导入失败')
  }
  const importContacts = async (): Promise<void> => {
    const r = await window.api.contacts.importResult()
    if (r.canceled) return
    if (r.ok) {
      message.success(`合并命中 ${r.matched}，未匹配 ${r.unmatched}`)
      load()
    } else message.error('导入失败')
  }
  const exportTodo = async (): Promise<void> => {
    const r = await window.api.contacts.todoExport()
    if (!r.canceled && r.ok) message.success(`已导出待补清单 ${r.count} 条`)
  }
  const exportClassified = async (): Promise<void> => {
    const r = await window.api.jobs.exportClassified()
    if (!r.canceled && r.ok) message.success('已导出分类 JSON')
  }
  const abandon = (): void => {
    modal.confirm({
      title: '放弃未获取联系方式的岗位？',
      content: '会把所有"待补联系方式"的岗位标记为已放弃，不进入可发布库。',
      onOk: async () => {
        const r = await window.api.jobs.abandonPending()
        message.success(`已放弃 ${r.count} 条`)
        load()
      }
    })
  }
  const removeJob = async (id: number): Promise<void> => {
    await window.api.jobs.remove(id)
    message.success('已删除')
    load()
  }
  const openEdit = (r: JobRow): void => {
    setEditing(r)
    form.setFieldsValue(r)
  }
  const submitEdit = async (): Promise<void> => {
    const v = (await form.validateFields()) as Record<string, string>
    if (editing) await window.api.jobs.update(editing.id, v)
    message.success('已保存')
    setEditing(null)
    load()
  }

  const columns: ColumnsType<JobRow> = [
    { title: '公司', dataIndex: 'company', width: 150, ellipsis: true },
    { title: '岗位', dataIndex: 'job_name', width: 160, ellipsis: true },
    { title: '薪资', dataIndex: 'salary', width: 110 },
    {
      title: '地区',
      width: 130,
      render: (_, r) => [r.city, r.district].filter(Boolean).join('·')
    },
    {
      title: '分类',
      dataIndex: 'category',
      width: 90,
      render: (v: string) => <Tag>{labelOf(CATEGORY_OPTS, v)}</Tag>
    },
    {
      title: '联系方式',
      width: 170,
      render: (_, r) => {
        const parts: string[] = []
        if (r.phone) parts.push('电话:' + r.phone)
        if (r.wechat) parts.push('微信:' + r.wechat)
        return parts.length ? parts.join(' ') : <Typography.Text type="secondary">—</Typography.Text>
      }
    },
    {
      title: '状态',
      dataIndex: 'status',
      width: 120,
      render: (v: string) => <Tag color={STATUS_COLOR[v]}>{labelOf(STATUS_OPTS, v)}</Tag>
    },
    {
      title: '操作',
      width: 110,
      render: (_, r) => (
        <Space>
          <a onClick={() => openEdit(r)}>编辑</a>
          <Popconfirm title="删除该岗位?" onConfirm={() => removeJob(r.id)}>
            <a>删除</a>
          </Popconfirm>
        </Space>
      )
    }
  ]

  return (
    <Space direction="vertical" size="middle" style={{ width: '100%' }}>
      <Space wrap>
        <Button type="primary" onClick={importJobs}>
          导入岗位文件
        </Button>
        <Button onClick={importContacts}>导入联系方式结果</Button>
        <Button onClick={exportTodo}>导出待补清单</Button>
        <Button onClick={exportClassified}>导出分类JSON</Button>
        <Button danger onClick={abandon}>
          放弃未获取
        </Button>
      </Space>

      <Space wrap>
        <Select
          allowClear
          placeholder="分类"
          style={{ width: 120 }}
          options={CATEGORY_OPTS}
          value={filter.category}
          onChange={(v) => setFilter((s) => ({ ...s, category: v }))}
        />
        <Select
          allowClear
          placeholder="地区"
          style={{ width: 120 }}
          options={REGION_OPTS}
          value={filter.region_key}
          onChange={(v) => setFilter((s) => ({ ...s, region_key: v }))}
        />
        <Select
          allowClear
          placeholder="状态"
          style={{ width: 140 }}
          options={STATUS_OPTS}
          value={filter.status}
          onChange={(v) => setFilter((s) => ({ ...s, status: v }))}
        />
        <Input.Search
          placeholder="公司/岗位关键词"
          style={{ width: 200 }}
          allowClear
          onSearch={(v) => setFilter((s) => ({ ...s, keyword: v || undefined }))}
        />
        <Button onClick={load}>刷新</Button>
      </Space>

      <Table<JobRow>
        rowKey="id"
        size="small"
        loading={loading}
        columns={columns}
        dataSource={rows}
        pagination={{ pageSize: 20, showTotal: (t) => `共 ${t} 条` }}
        expandable={{
          expandedRowRender: (r) => (
            <div style={{ whiteSpace: 'pre-wrap', color: '#555' }}>
              {r.jd || <Typography.Text type="secondary">（无 JD）</Typography.Text>}
            </div>
          )
        }}
      />

      <Modal
        title="编辑岗位"
        open={!!editing}
        onCancel={() => setEditing(null)}
        onOk={submitEdit}
        destroyOnClose
      >
        <Form form={form} layout="vertical">
          <Form.Item name="job_name" label="岗位名">
            <Input />
          </Form.Item>
          <Form.Item name="salary" label="薪资">
            <Input />
          </Form.Item>
          <Space>
            <Form.Item name="city" label="城市">
              <Input />
            </Form.Item>
            <Form.Item name="district" label="区">
              <Input />
            </Form.Item>
          </Space>
          <Space wrap>
            <Form.Item name="category" label="分类">
              <Select style={{ width: 130 }} options={CATEGORY_OPTS} />
            </Form.Item>
            <Form.Item name="region_key" label="地区">
              <Select style={{ width: 130 }} options={REGION_OPTS} />
            </Form.Item>
            <Form.Item name="status" label="状态">
              <Select style={{ width: 150 }} options={STATUS_OPTS} />
            </Form.Item>
          </Space>
          <Space>
            <Form.Item name="phone" label="电话">
              <Input />
            </Form.Item>
            <Form.Item name="wechat" label="微信">
              <Input />
            </Form.Item>
          </Space>
        </Form>
      </Modal>
    </Space>
  )
}
