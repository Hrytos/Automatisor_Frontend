import { useEffect, useState } from 'react'
import { Typography, Tooltip, Space } from 'antd'
import {
  BankOutlined,
  ShopOutlined,
  CheckSquareOutlined,
  FileSearchOutlined,
  MailOutlined,
  RobotOutlined,
  SettingOutlined,
  UserOutlined,
  // QuestionCircleOutlined,
  TeamOutlined,
  UserAddOutlined,
  PlayCircleOutlined,
} from '@ant-design/icons'
import iconLogo from './assets/automatisor-logo-short.png'
import wordmarkLogo from './assets/automatisor-wordmark.png'
import { brandNavy, navPanelTint, accentTint, borderGray } from './tagStyles.js'
import TrialPlanBanner from './TrialPlanBanner.jsx'
import NotificationBell from './NotificationBell.jsx'
import RecentChats from './RecentChats.jsx'

const ICON_HEIGHT = 24
const WORDMARK_HEIGHT = 16

const { Text } = Typography

const mainNavItems = [
  { id: 'automatisor-ai', label: 'Automatisor AI', icon: <RobotOutlined /> },
  { id: 'accounts', label: 'Accounts', icon: <BankOutlined /> },
  { id: 'facilities', label: 'Facilities', icon: <ShopOutlined /> },
  { id: 'people', label: 'People', icon: <TeamOutlined /> },

]

const opportunityItems = [
  { id: 'discovery', label: 'Discover', icon: <FileSearchOutlined /> },
  { id: 'qualify', label: 'Qualify', icon: <CheckSquareOutlined /> },
  { id: 'prospect', label: 'Prospect', icon: <MailOutlined /> },
]

function opportunityNavItems() {
  return opportunityItems
}

const gettingStartedItems = [
  { id: 'getting-started', label: 'Getting Started', icon: <PlayCircleOutlined /> },
]

const bottomItems = [
  //{ id: 'integrations', label: 'Integrations', icon: <AppstoreOutlined /> },
  { id: 'settings', label: 'Settings', icon: <SettingOutlined /> },
  { id: 'profile', label: 'Profile', icon: <UserOutlined /> },
]

function NavItem({ icon, label, collapsed, active, onClick }) {
  const content = (
    <button
      type="button"
      onClick={onClick}
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 12,
        height: 36,
        padding: '0 12px',
        borderRadius: 8,
        cursor: onClick ? 'pointer' : 'default',
        color: brandNavy,
        background: active ? accentTint : 'transparent',
        justifyContent: 'flex-start',
        border: 'none',
        width: '100%',
        font: 'inherit',
        textAlign: 'left',
      }}
    >
      <span style={{ fontSize: 16, display: 'flex', flexShrink: 0, lineHeight: 0 }}>{icon}</span>
      {!collapsed && <Text style={{ color: 'inherit' }}>{label}</Text>}
    </button>
  )

  return collapsed ? (
    <Tooltip title={label} placement="right">
      {content}
    </Tooltip>
  ) : (
    content
  )
}

function NavigationPanel({
  activeNavId,
  onNavChange,
  onSupportClick,
  superAdmin = false,
  showGettingStarted = false,
  activeChatId = '',
  onOpenChat,
}) {
  const [collapsed, setCollapsed] = useState(false)
  const adminItems = superAdmin ? [{ id: 'requests', label: 'Users', icon: <UserAddOutlined /> }] : []
  const startItems = showGettingStarted ? gettingStartedItems : []

  const opportunityItems = opportunityNavItems()
  const activeItem = [...startItems, ...mainNavItems, ...opportunityItems, ...adminItems, ...bottomItems]
    .filter((item) => !item.opensSupport)
    .find((item) => item.id === activeNavId)

  useEffect(() => {
    document.title = activeItem ? `${activeItem.label} - Automatisor` : 'Automatisor'
  }, [activeItem])

  return (
    <div
      style={{
        width: collapsed ? 64 : 200,
        flexShrink: 0,
        borderRight: `1px solid ${borderGray}`,
        borderLeft: collapsed ? 'none' : `1px solid ${borderGray}`,
        boxShadow: '4px 0 30px rgba(0, 0, 0, 0.2)',
        background: navPanelTint,
        display: 'flex',
        flexDirection: 'column',
        height: '100vh',
        position: 'sticky',
        top: 0,
        overflow: 'hidden',
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'flex-start',
          padding: 16,
        }}
      >
        <div
          style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}
          onClick={() => setCollapsed((prev) => !prev)}
        >
          <img src={iconLogo} alt="Automatisor" style={{ height: ICON_HEIGHT, flexShrink: 0 }} />
          {!collapsed && <img src={wordmarkLogo} alt="automatisor" style={{ height: WORDMARK_HEIGHT }} />}
        </div>
      </div>

      <div className="nav-scroll" style={{ flex: 1, overflowY: 'auto', padding: '8px 12px' }}>
        <Space orientation="vertical" size={2} style={{ width: '100%' }}>
          {mainNavItems.map((item) => (
            <NavItem
              key={item.id}
              {...item}
              collapsed={collapsed}
              active={item.id === activeNavId}
              onClick={() => onNavChange(item.id)}
            />
          ))}
        </Space>

        <div style={{ marginTop: 16 }}>
          <div style={{ height: 20, paddingLeft: 12, overflow: 'hidden', visibility: collapsed ? 'hidden' : 'visible' }}>
            <Text type="secondary" style={{ fontSize: 12, whiteSpace: 'nowrap' }}>
              Automation Projects
            </Text>
          </div>
          <Space orientation="vertical" size={2} style={{ width: '100%', marginTop: 4 }}>
            {opportunityItems.map((item) => (
              <NavItem
                key={item.id}
                {...item}
                collapsed={collapsed}
                active={item.id === activeNavId}
                onClick={() => onNavChange(item.id)}
              />
            ))}
          </Space>
        </div>

        <RecentChats collapsed={collapsed} activeChatId={activeChatId} onOpen={onOpenChat} />
      </div>

      <div style={{ padding: '12px 12px 24px' }}>
        <Space orientation="vertical" size={2} style={{ width: '100%' }}>
          {adminItems.map((item) => (
            <NavItem
              key={item.id}
              {...item}
              collapsed={collapsed}
              active={item.id === activeNavId}
              onClick={() => onNavChange(item.id)}
            />
          ))}
          {showGettingStarted
            ? gettingStartedItems.map((item) => (
                <NavItem
                  key={item.id}
                  {...item}
                  collapsed={collapsed}
                  active={item.id === activeNavId}
                  onClick={() => onNavChange(item.id)}
                />
              ))
            : null}
          <TrialPlanBanner collapsed={collapsed} />
          <NotificationBell collapsed={collapsed} />
          {bottomItems.map((item) => (
            <NavItem
              key={item.id}
              {...item}
              collapsed={collapsed}
              active={!item.opensSupport && item.id === activeNavId}
              onClick={
                item.opensSupport
                  ? () => onSupportClick?.()
                  : () => onNavChange(item.id)
              }
            />
          ))}
        </Space>
      </div>
    </div>
  )
}

export default NavigationPanel
