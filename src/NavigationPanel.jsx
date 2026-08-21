import { useEffect, useState } from 'react'
import { Typography, Tooltip, Space } from 'antd'
import {
  BankOutlined,
  ShopOutlined,
  FileSearchOutlined,
  MailOutlined,
  BellOutlined,
  AppstoreOutlined,
  SettingOutlined,
  UserOutlined,
  QuestionCircleOutlined,
  FullscreenOutlined,
  BorderOuterOutlined,
  TeamOutlined
} from '@ant-design/icons'
import iconLogo from './assets/automatisor-logo-short.png'
import wordmarkLogo from './assets/automatisor-wordmark.png'
import { brandNavy, navPanelTint, accentTint, borderGray } from './tagStyles.js'

const ICON_HEIGHT = 24
const WORDMARK_HEIGHT = 16

const { Text } = Typography

const mainNavItems = [
  { id: 'ask', label: 'Ask Automatisor', icon: <QuestionCircleOutlined /> },
  { id: 'accounts', label: 'Accounts', icon: <BankOutlined /> },
  { id: 'facilities', label: 'Facilities', icon: <ShopOutlined /> },
  { id: 'people', label: 'People', icon: <TeamOutlined /> },

]

const opportunityItems = [
  { id: 'discover', label: 'Discover', icon: <FileSearchOutlined /> },
  // { id: 'qualify', label: 'Qualify', icon: <CheckSquareOutlined /> },
  { id: 'prospect', label: 'Prospect', icon: <MailOutlined /> },
  //{ id: 'expand', label: 'Expand', icon: <FullscreenOutlined /> },
  //{ id: 'retain', label: 'Retain', icon: <BorderOuterOutlined /> },
]

const bottomItems = [
  //{ id: 'notifications', label: 'Notifications', icon: <BellOutlined /> },
  //{ id: 'integrations', label: 'Integrations', icon: <AppstoreOutlined /> },
  { id: 'settings', label: 'Settings', icon: <SettingOutlined /> },
  { id: 'profile', label: 'Profile', icon: <UserOutlined /> },
]

// const recentChats = [
//   { key: '1', title: 'What is the labor situation at the Oconomowac site?' },
//   { key: '2', title: 'Current state of picking automation at the Indianapolis facility?' },
//   { key: '3', title: 'Financial performance of G&B Fulfillment?' },
//   { key: '4', title: 'Is G&B Fulfillment a good fit for our needs?' },
// ]

function NavItem({ icon, label, collapsed, active, onClick }) {
  const content = (
    <div
      onClick={onClick}
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 12,
        height: 36,
        padding: '0 12px',
        borderRadius: 8,
        cursor: 'pointer',
        color: brandNavy,
        background: active ? accentTint : 'transparent',
        justifyContent: 'flex-start',
      }}
    >
      <span style={{ fontSize: 16, display: 'flex', flexShrink: 0, lineHeight: 0 }}>{icon}</span>
      {!collapsed && <Text style={{ color: 'inherit' }}>{label}</Text>}
    </div>
  )

  return collapsed ? (
    <Tooltip title={label} placement="right">
      {content}
    </Tooltip>
  ) : (
    content
  )
}

function NavigationPanel({ activeNavId, onNavChange }) {
  const [collapsed, setCollapsed] = useState(false)

  const activeItem = [...mainNavItems, ...opportunityItems].find((item) => item.id === activeNavId)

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

      <div style={{ flex: 1, overflowY: 'auto', padding: '8px 12px' }}>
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

        {/* Recent Conversations — hidden until wired to user-scoped chat sessions
        {!collapsed && (
          <div style={{ marginTop: 24 }}>
            <Text type="secondary" style={{ fontSize: 12, paddingLeft: 12 }}>
              Recent Conversations
            </Text>
            <Space orientation="vertical" size={12} style={{ width: '100%', marginTop: 8 }}>
              {recentChats.map((chat) => (
                <div key={chat.key} style={{ padding: '0 12px', cursor: 'pointer' }}>
                  <Text
                    style={{
                      display: 'block',
                      fontSize: 11,
                      whiteSpace: 'nowrap',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      color: brandNavy,
                    }}
                  >
                    {chat.title}
                  </Text>
                </div>
              ))}
            </Space>
          </div>
        )}
        */}
      </div>

      <div style={{ padding: '12px 12px 24px' }}>
        <Space orientation="vertical" size={2} style={{ width: '100%' }}>
          {bottomItems.map((item) => (
            <NavItem
              key={item.id}
              {...item}
              collapsed={collapsed}
              active={item.id === activeNavId}
              onClick={item.id === 'profile' || item.id === 'settings' ? () => onNavChange(item.id) : undefined}
            />
          ))}
        </Space>
      </div>
    </div>
  )
}

export default NavigationPanel
