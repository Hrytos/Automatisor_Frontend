import { Alert, Button, Tag, Typography } from 'antd'
import { GoogleOutlined, WindowsOutlined } from '@ant-design/icons'
import ComingSoonTag from './ComingSoonTag.jsx'
import { isProviderComingSoon } from '../constants/integrations.js'
import { borderGray, brandNavy } from '../tagStyles.js'

const { Text } = Typography

const PROVIDER_META = {
  google: {
    title: 'Google',
    subtitle: 'Gmail',
    icon: <GoogleOutlined style={{ fontSize: 24, color: '#ea4335' }} />,
    blurb: 'Send campaigns from Gmail and read replies in Automatisor.',
  },
  microsoft: {
    title: 'Microsoft',
    subtitle: 'Outlook',
    icon: <WindowsOutlined style={{ fontSize: 24, color: '#0078d4' }} />,
    blurb: 'Send campaigns from Outlook and read replies in Automatisor.',
  },
}

const STATUS_LABEL = { valid: 'Connected', expired: 'Expired', disconnected: 'Disconnected' }
const STATUS_COLOR = { valid: 'green', expired: 'orange', disconnected: 'default' }

const cardStyle = (dimmed) => ({
  display: 'flex',
  flexDirection: 'column',
  gap: 16,
  height: '100%',
  padding: 20,
  background: '#fff',
  border: `1px solid ${borderGray}`,
  borderRadius: 12,
  opacity: dimmed ? 0.72 : 1,
})

const logoStyle = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: 44,
  height: 44,
  flexShrink: 0,
  background: '#F6F7FB',
  border: '1px solid #E8E9EF',
  borderRadius: 10,
}

export default function MailboxProviderCard({
  provider,
  mailbox,
  foreignWorkspace,
  busy,
  onConnect,
  onDisconnect,
}) {
  const meta = PROVIDER_META[provider]
  const comingSoon = isProviderComingSoon(provider)
  const isThisProvider = !comingSoon && mailbox?.provider === provider
  const connectedHere = isThisProvider && mailbox?.status === 'valid'
  const expiredHere = isThisProvider && mailbox?.status === 'expired'
  const otherConnected =
    !comingSoon && mailbox?.status === 'valid' && mailbox?.provider && mailbox.provider !== provider

  return (
    <div style={cardStyle(comingSoon)}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
        <div style={logoStyle}>{meta.icon}</div>
        <div style={{ minWidth: 0, flex: 1 }}>
          <div style={{ fontSize: 16, fontWeight: 600, lineHeight: '22px', color: brandNavy }}>{meta.title}</div>
          <Text type="secondary" style={{ fontSize: 13 }}>
            {meta.subtitle}
          </Text>
        </div>
        {comingSoon ? (
          <ComingSoonTag />
        ) : isThisProvider && mailbox?.status ? (
          <Tag
            color={STATUS_COLOR[mailbox.status] || 'default'}
            style={{ margin: 0, borderRadius: 999, padding: '0 10px' }}
          >
            {STATUS_LABEL[mailbox.status] || mailbox.status}
          </Tag>
        ) : null}
      </div>

      <Text type="secondary" style={{ fontSize: 13 }}>
        {meta.blurb}
      </Text>

      {isThisProvider && mailbox?.email ? (
        <div
          style={{
            padding: '8px 12px',
            background: '#F6F7FB',
            border: '1px solid #E8E9EF',
            borderRadius: 8,
            fontSize: 13,
            fontWeight: 500,
            wordBreak: 'break-all',
          }}
        >
          {mailbox.email}
        </div>
      ) : null}

      {expiredHere ? (
        <Alert type="warning" showIcon title="This connection expired. Connect again to resume sending." />
      ) : null}
      {otherConnected ? (
        <Text type="secondary" style={{ fontSize: 13 }}>
          Campaigns send from {mailbox.email}. Disconnect it to switch to {meta.title}.
        </Text>
      ) : null}
      {foreignWorkspace && !comingSoon ? (
        <Text type="secondary" style={{ fontSize: 13 }}>
          Open your own organization in the org picker, then connect from here.
        </Text>
      ) : null}

      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 'auto' }}>
        {comingSoon ? (
          <Button disabled>Coming soon</Button>
        ) : (
          <Button
            type="primary"
            disabled={foreignWorkspace || otherConnected}
            loading={busy === provider}
            onClick={() => onConnect(provider)}
          >
            {connectedHere || expiredHere ? `Reconnect ${meta.title}` : `Connect ${meta.title}`}
          </Button>
        )}
        {isThisProvider && mailbox ? (
          <Button danger disabled={foreignWorkspace} loading={busy === 'disconnect'} onClick={onDisconnect}>
            Disconnect
          </Button>
        ) : null}
      </div>
    </div>
  )
}
