import { Routes, Route, Navigate } from 'react-router-dom'
import AppLayout from './components/AppLayout'
import Workbench from './pages/Workbench'
import Settings from './pages/Settings'

// 路由收敛为两项（设计稿「界面优化方案」）：内容工作台（采集素材 + AI 改写合并）/ 设置。
export function AppRouter(): JSX.Element {
  return (
    <Routes>
      <Route path="/" element={<AppLayout />}>
        <Route index element={<Navigate to="/workbench" replace />} />
        <Route path="workbench" element={<Workbench />} />
        <Route path="settings" element={<Settings />} />
        <Route path="*" element={<Navigate to="/workbench" replace />} />
      </Route>
    </Routes>
  )
}
