import { Result } from 'antd'

// 未完成模块的统一占位页。
export default function Placeholder({
  title,
  desc
}: {
  title: string
  desc?: string
}): JSX.Element {
  return (
    <Result
      status="info"
      title={title}
      subTitle={desc ?? '该模块将在后续里程碑实现，当前为占位页。'}
    />
  )
}
