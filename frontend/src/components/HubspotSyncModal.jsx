import { useState } from 'react'
import { Button, Modal, Typography, message } from 'antd'
import { SyncOutlined } from '@ant-design/icons'
import { syncHubspotNow } from '../api/hubspot.js'
import { borderGray, brandNavy } from '../tagStyles.js'

const { Text, Paragraph } = Typography

function formatLastSynced(iso) {
  if (!iso) return null
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return null
  return date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
}

/** Manual catch-up while auto-sync stays on in the background. */
export default function HubspotSyncModal({ open, onClose, onDone, connection }) {
  const [busy, setBusy] = useState(false)
  const lastSynced = formatLastSynced(connection?.last_synced_at)

  const confirm = async () => {
    setBusy(true)
    try {
      const result = await syncHubspotNow()
      if (result?.skipped) {
        message.info('HubSpot is not connected.')
      } else {
        const imported = (result?.pulledNew || 0) + (result?.pulledLinked || 0)
        const pushed = (result?.pushedNew || 0) + (result?.pushedMatched || 0)
        const parts = []
        if (imported) parts.push(`${imported} from HubSpot`)
        if (pushed) parts.push(`${pushed} to HubSpot`)
        message.success(parts.length ? `Sync complete — ${parts.join(', ')}.` : 'You’re up to date.')
      }
      onDone?.()
      onClose()
    } catch (error) {
      message.error(error.message || 'Sync failed')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      open={open}
      onCancel={busy ? undefined : onClose}
      title={null}
      closable={!busy}
      width={480}
      destroyOnClose
      footer={
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <Button onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="primary" icon={<SyncOutlined />} loading={busy} onClick={confirm}>
            Run sync
          </Button>
        </div>
      }
      styles={{ body: { paddingTop: 8 } }}
    >
      <div style={{ display: 'flex', gap: 14, marginBottom: 20 }}>
        <div
          style={{
            width: 44,
            height: 44,
            flexShrink: 0,
            borderRadius: 10,
            background: '#FFF4F0',
            border: `1px solid ${borderGray}`,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <SyncOutlined style={{ fontSize: 20, color: '#ff7a59' }} />
        </div>
        <div>
          <div style={{ fontSize: 17, fontWeight: 600, color: brandNavy, lineHeight: 1.3 }}>Sync with HubSpot</div>
          <Text type="secondary" style={{ fontSize: 13 }}>
            Auto-sync is on — new HubSpot companies still flow in without this step.
          </Text>
        </div>
      </div>

      <Paragraph style={{ marginBottom: 12, color: 'rgba(0,0,0,0.75)' }}>
        Run a catch-up now to pull in any companies you’re missing and push Automatisor accounts that aren’t in HubSpot yet.
      </Paragraph>

      <ul
        style={{
          margin: '0 0 16px',
          paddingLeft: 20,
          color: 'rgba(0,0,0,0.65)',
          fontSize: 13,
          lineHeight: 1.55,
        }}
      >
        <li>Imports use account slots and kick off account research.</li>
        <li>Safe to run anytime — nothing is deleted in either system.</li>
      </ul>

      {lastSynced ? (
        <Text type="secondary" style={{ fontSize: 12 }}>
          Last successful sync: {lastSynced}
        </Text>
      ) : (
        <Text type="secondary" style={{ fontSize: 12 }}>
          No successful sync recorded yet for this connection.
        </Text>
      )}
    </Modal>
  )
}