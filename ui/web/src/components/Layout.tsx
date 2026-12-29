import React from 'react'
import { Button, Layout as AntLayout, Menu, Typography, Tooltip } from 'antd'
import { Outlet, Link, useLocation } from 'react-router-dom'
import {
  HomeOutlined,
  FileImageOutlined,
  KeyOutlined,
  SettingOutlined,
  BlockOutlined,
  AppstoreOutlined,
  PlayCircleOutlined,
  BookOutlined,
  DatabaseOutlined,
  RocketOutlined,
  MenuFoldOutlined,
  MenuUnfoldOutlined,
  ExperimentOutlined,
  CloudServerOutlined,
} from '@ant-design/icons'
import './Layout.css'

const { Content, Sider } = AntLayout
const { Text } = Typography

export default function Layout() {
  const location = useLocation()
  const [isMobileViewport, setIsMobileViewport] = React.useState(() => {
    if (typeof window === 'undefined') return false
    return window.matchMedia('(max-width: 768px)').matches
  })
  const [mobileMenuOpen, setMobileMenuOpen] = React.useState(false)
  const [sidebarCollapsed, setSidebarCollapsed] = React.useState(() => {
    try {
      return localStorage.getItem('mangaforge.sidebar.collapsed') === '1'
    } catch {
      return false
    }
  })

  React.useEffect(() => {
    try {
      localStorage.setItem('mangaforge.sidebar.collapsed', sidebarCollapsed ? '1' : '0')
    } catch {
      // Ignore storage failures in private mode.
    }
  }, [sidebarCollapsed])

  React.useEffect(() => {
    if (typeof window === 'undefined') return undefined
    const mediaQuery = window.matchMedia('(max-width: 768px)')
    const handleChange = () => {
      setIsMobileViewport(mediaQuery.matches)
      if (!mediaQuery.matches) setMobileMenuOpen(false)
    }

    handleChange()
    mediaQuery.addEventListener('change', handleChange)
    return () => mediaQuery.removeEventListener('change', handleChange)
  }, [])

  React.useEffect(() => {
    setMobileMenuOpen(false)
  }, [location.pathname])

  const getSelectedKey = () => {
    const path = location.pathname
    if (path === '/' || path === '/dashboard') return 'dashboard'
    if (path.startsWith('/studio') || path.startsWith('/home')) return 'studio'
    if (path.startsWith('/assets')) return 'assets'
    if (path.startsWith('/keys')) return 'keys'
    if (path.startsWith('/models')) return 'models'
    if (path.startsWith('/providers')) return 'providers'
    if (path.startsWith('/fingerprint-contracts')) return 'fingerprint-contracts'
    if (path.startsWith('/mcp-services')) return 'mcp-services'
    if (path.startsWith('/rules')) return 'rules'
    if (path.startsWith('/pipeline')) return 'pipeline'
    if (path.startsWith('/novel')) return 'novel'
    if (path.startsWith('/canvas')) return 'canvas'
    return 'dashboard'
  }

  const selectedKey = getSelectedKey()
  const secondaryKeys = new Set(['studio', 'canvas', 'pipeline', 'assets', 'mcp-services', 'fingerprint-contracts', 'rules'])
  const [openKeys, setOpenKeys] = React.useState<string[]>(() => (secondaryKeys.has(selectedKey) ? ['more-workspaces'] : []))
  const isFullScreenWorkspace = location.pathname.startsWith('/novel/workspace')
  const effectiveSidebarCollapsed = isMobileViewport ? false : sidebarCollapsed
  const siderClassName = [
    'studio-sider',
    effectiveSidebarCollapsed ? 'studio-sider-collapsed' : '',
    isMobileViewport ? 'studio-sider-mobile' : '',
    isMobileViewport && mobileMenuOpen ? 'studio-sider-mobile-open' : '',
  ].filter(Boolean).join(' ')

  return (
    <AntLayout className={isMobileViewport ? 'studio-layout studio-layout-mobile' : 'studio-layout'} style={{ minHeight: '100vh', background: '#f5f7fb' }}>
      {isMobileViewport && (
        <>
          <Button
            type="primary"
            shape="circle"
            size="large"
            icon={<MenuUnfoldOutlined />}
            onClick={() => setMobileMenuOpen(true)}
            className="studio-mobile-menu-trigger"
            aria-label="打开导航栏"
          />
          {mobileMenuOpen && (
            <button
              type="button"
              className="studio-mobile-menu-backdrop"
              aria-label="关闭导航栏"
              onClick={() => setMobileMenuOpen(false)}
            />
          )}
        </>
      )}

      <Sider
        width={248}
        collapsedWidth={72}
        collapsed={effectiveSidebarCollapsed}
        trigger={null}
        className={siderClassName}
        style={{
          background: 'linear-gradient(180deg, #111827 0%, #172036 48%, #1e293b 100%)',
          boxShadow: '10px 0 30px rgba(15, 23, 42, 0.22)',
          position: isMobileViewport ? 'fixed' : 'relative',
          overflow: 'hidden',
        }}
      >
        <div style={{ position: 'absolute', inset: 0, background: 'radial-gradient(circle at 18% 12%, rgba(56,189,248,0.16), transparent 22%), radial-gradient(circle at 84% 22%, rgba(139,92,246,0.18), transparent 24%), radial-gradient(circle at 50% 100%, rgba(14,165,233,0.08), transparent 26%)', pointerEvents: 'none' }} />

        <div style={{ position: 'relative' }}>
          <div style={{ height: 84, display: 'flex', alignItems: 'center', justifyContent: effectiveSidebarCollapsed ? 'center' : 'flex-start', padding: effectiveSidebarCollapsed ? '0 10px' : '0 22px', gap: 12, borderBottom: '1px solid rgba(255,255,255,0.08)' }}>
            <div style={{ width: 42, height: 42, borderRadius: 14, background: 'linear-gradient(135deg, #38bdf8 0%, #8b5cf6 100%)', display: 'grid', placeItems: 'center', color: '#fff', boxShadow: '0 14px 28px rgba(56, 189, 248, 0.28)' }}>
              <RocketOutlined />
            </div>
            {!effectiveSidebarCollapsed && <div style={{ minWidth: 0 }}>
              <div style={{ color: '#fff', fontSize: 19, fontWeight: 900, letterSpacing: 0.6, lineHeight: 1.05 }}>MangaForge Studio</div>
              <Text style={{ color: 'rgba(255,255,255,0.58)', fontSize: 12 }}>Creative model workspace</Text>
            </div>}
          </div>

          {!isMobileViewport && (
            <Tooltip title={sidebarCollapsed ? '展开导航栏' : '收起导航栏'} placement="right">
              <Button
                type="text"
                size="small"
                icon={sidebarCollapsed ? <MenuUnfoldOutlined /> : <MenuFoldOutlined />}
                onClick={() => setSidebarCollapsed(prev => !prev)}
                className="studio-sider-toggle"
                aria-label={sidebarCollapsed ? '展开导航栏' : '收起导航栏'}
              />
            </Tooltip>
          )}

          <div style={{ padding: effectiveSidebarCollapsed ? '14px 10px' : 14 }}>
            <Menu
              theme="dark"
              mode="inline"
              selectedKeys={[selectedKey]}
              openKeys={effectiveSidebarCollapsed ? undefined : openKeys}
              onOpenChange={keys => setOpenKeys(keys)}
              inlineCollapsed={effectiveSidebarCollapsed}
              style={{ borderRight: 0, background: 'transparent' }}
              className="studio-sider-menu"
              items={[
                { key: 'novel', icon: <BookOutlined />, label: <Link to="/novel">小说工作台</Link> },
                { key: 'dashboard', icon: <HomeOutlined />, label: <Link to="/">我的项目</Link> },
                { type: 'divider' },
                { key: 'providers', icon: <BlockOutlined />, label: <Link to="/providers">厂商中枢</Link> },
                { key: 'models', icon: <DatabaseOutlined />, label: <Link to="/models">模型管理</Link> },
                { key: 'keys', icon: <KeyOutlined />, label: <Link to="/keys">Key 管理</Link> },
                { type: 'divider' },
                {
                  key: 'more-workspaces',
                  icon: <AppstoreOutlined />,
                  label: '更多工作台',
                  children: [
                    { key: 'studio', icon: <AppstoreOutlined />, label: <Link to="/studio">Studio Home</Link> },
                    { key: 'canvas', icon: <PlayCircleOutlined />, label: <Link to="/canvas">画布工作台</Link> },
                    { key: 'pipeline', icon: <BookOutlined />, label: <Link to="/pipeline">Pipeline 工作台</Link> },
                    { key: 'assets', icon: <FileImageOutlined />, label: <Link to="/assets">全局资产库</Link> },
                    { key: 'mcp-services', icon: <CloudServerOutlined />, label: <Link to="/mcp-services">MCP Services</Link> },
                    { key: 'fingerprint-contracts', icon: <ExperimentOutlined />, label: <Link to="/fingerprint-contracts">指纹合同</Link> },
                    { key: 'rules', icon: <SettingOutlined />, label: <Link to="/rules">推荐规则</Link> },
                  ],
                },
              ]}
            />
          </div>
        </div>
      </Sider>

      <AntLayout style={{ background: 'transparent', minHeight: 0 }}>
        <Content style={{
          margin: 0,
          height: isFullScreenWorkspace ? '100vh' : undefined,
          minHeight: 0,
          overflow: isFullScreenWorkspace ? 'hidden' : 'auto',
          background: isFullScreenWorkspace ? '#fff' : 'linear-gradient(180deg, #f8fafc 0%, #eef2ff 100%)',
        }}>
          <Outlet />
        </Content>
      </AntLayout>
    </AntLayout>
  )
}
