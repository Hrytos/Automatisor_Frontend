import { Alert, Button, Tag, Typography } from 'antd'
import { ApartmentOutlined } from '@ant-design/icons'
import { borderGray, brandNavy } from '../tagStyles.js'

const { Text } = Typography

const STATUS_LABEL = { valid: 'Connected', expired: 'Expired', disconnected: 'Disconnected' }
const STATUS_COLOR = { valid: 'green', expired: 'orange', disconnected: 'default' }

export default function HubspotCard({ connection, foreignWorkspace, busy, onConnect, onDisconnect, onSync }) {
  const status = connection?.status
  const connected = status === 'valid'
  const expired = status === 'expired'

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 16,
        height: '100%',
        padding: 20,
        background: '#fff',
        border: `1px solid ${borderGray}`,
        borderRadius: 12,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            width: 44,
            height: 44,
            flexShrink: 0,
            background: '#F6F7FB',
            border: '1px solid #E8E9EF',
            borderRadius: 10,
          }}
        >
          <ApartmentOutlined style={{ fontSize: 24, color: '#ff7a59' }} />
        </div>
        <div style={{ minWidth: 0, flex: 1 }}>
          <div style={{ fontSize: 16, fontWeight: 600, lineHeight: '22px', color: brandNavy }}>HubSpot</div>
          <Text type="secondary" style={{ fontSize: 13 }}>
            CRM companies and email
          </Text>
        </div>
        {status ? (
          <Tag color={STATUS_COLOR[status] || 'default'} style={{ margin: 0, borderRadius: 999, padding: '0 10px' }}>
            {STATUS_LABEL[status] || status}
          </Tag>
        ) : null}
      </div>

      <Text type="secondary" style={{ fontSize: 13, lineHeight: 1.5 }}>
        Auto-sync keeps HubSpot and Accounts in step — companies import automatically, and accounts you add here go to
        HubSpot. Imports use plan slots and start research.
      </Text>

      {expired ? (
        <Alert type="warning" showIcon title="HubSpot access was revoked or expired. Connect again to resume syncing." />
      ) : null}
      {connected && connection.last_sync_error ? (
        <Alert type="error" showIcon title={`Last sync failed: ${connection.last_sync_error}`} />
      ) : null}
      {connected && connection.emailSyncReady === false ? (
        <Alert
          type="info"
          showIcon
          title="Reconnect HubSpot to sync email (contacts + sales-email-read). Company sync keeps working until then."
        />
      ) : null}
      {foreignWorkspace ? (
        <Text type="secondary" style={{ fontSize: 13 }}>
          Open your own organization in the org picker, then connect from here.
        </Text>
      ) : null}

      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 'auto' }}>
        <Button type="primary" disabled={foreignWorkspace} loading={busy === 'connect'} onClick={onConnect}>
          {connected || expired ? 'Reconnect HubSpot' : 'Connect HubSpot'}
        </Button>
        {connected ? (
          <Button disabled={foreignWorkspace} onClick={onSync}>
            Run sync
          </Button>
        ) : null}
        {connected ? (
          <Button danger disabled={foreignWorkspace} loading={busy === 'disconnect'} onClick={onDisconnect}>
            Disconnect
          </Button>
        ) : null}
      </div>
    </div>
  )
}
