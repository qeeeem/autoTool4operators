import { useLocation, useNavigate, Outlet } from 'react-router-dom'

// 全局外壳：左侧品牌 + 两项导航（内容工作台 / 设置），右侧由各页自渲染 header + 内容。
// 设计稿「界面优化方案」：主色 #00bebd，激活态 = 浅青底 + 3px 左侧色条。
const NAV = [
  { key: '/workbench', label: '内容工作台' },
  { key: '/settings', label: '设置' }
]

export default function AppLayout(): JSX.Element {
  const navigate = useNavigate()
  const { pathname } = useLocation()
  // 根路径归到工作台高亮
  const isActive = (k: string): boolean =>
    pathname === k || (k === '/workbench' && pathname === '/')

  return (
    <div
      style={{
        position: 'relative',
        display: 'flex',
        height: '100vh',
        width: '100%',
        background: '#f6f8f9',
        color: '#1f2733',
        overflow: 'hidden',
        fontSize: 14
      }}
    >
      {/* ============ SIDEBAR ============ */}
      <aside
        style={{
          width: 204,
          flexShrink: 0,
          background: '#fff',
          borderRight: '1px solid #eef1f3',
          display: 'flex',
          flexDirection: 'column'
        }}
      >
        <div
          style={{
            height: 60,
            display: 'flex',
            alignItems: 'center',
            gap: 10,
            padding: '0 18px',
            borderBottom: '1px solid #f3f5f6'
          }}
        >
          <div
            style={{
              width: 30,
              height: 30,
              borderRadius: 8,
              background: '#00bebd',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: '#fff',
              fontWeight: 700,
              fontSize: 15
            }}
          >
            秒
          </div>
          <span style={{ fontWeight: 600, fontSize: 15 }}>秒聘运营台</span>
        </div>

        <nav style={{ display: 'flex', flexDirection: 'column', gap: 2, padding: '14px 10px' }}>
          {NAV.map((n) => {
            const active = isActive(n.key)
            return (
              <div
                key={n.key}
                onClick={() => navigate(n.key)}
                style={{
                  position: 'relative',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 11,
                  height: 44,
                  padding: '0 12px',
                  borderRadius: 9,
                  cursor: 'pointer'
                }}
              >
                {active && (
                  <>
                    <div
                      style={{
                        position: 'absolute',
                        inset: 0,
                        background: 'rgba(0,190,189,0.10)',
                        borderRadius: 9
                      }}
                    />
                    <div
                      style={{
                        position: 'absolute',
                        left: 0,
                        top: 9,
                        bottom: 9,
                        width: 3,
                        background: '#00bebd',
                        borderRadius: '0 3px 3px 0'
                      }}
                    />
                  </>
                )}
                <span style={{ position: 'relative', fontSize: 14, fontWeight: 500 }}>{n.label}</span>
              </div>
            )
          })}
        </nav>
      </aside>

      {/* ============ MAIN（各页自带 header + tabs + 内容）============ */}
      <main style={{ flex: 1, display: 'flex', flexDirection: 'column', minWidth: 0 }}>
        <Outlet />
      </main>
    </div>
  )
}
