import { useEffect } from 'react'
import { Alert, Col, Row, Spin, Typography, message } from 'antd'
import { useSearchParams } from 'react-router-dom'
import MailboxProviderCard from './components/MailboxProviderCard.jsx'
import { useMailboxConnection } from './components/useMailboxConnection.js'
import HubspotCard from './components/HubspotCard.jsx'
import HubspotSyncModal from './components/HubspotSyncModal.jsx'
import { useHubspotConnection } from './components/useHubspotConnection.js'
import { syncHubspotNow } from './api/hubspot.js'

const { Title, Text } = Typography

export default function IntegrationsPage() {
  const [searchParams, setSearchParams] = useSearchParams()
  const { mailbox, loading, busy, foreignWorkspace, connect, disconnect } = useMailboxConnection()
  const hubspot = useHubspotConnection()

  useEffect(() => {
    const mailboxParam = searchParams.get('mailbox')
    if (!mailboxParam) return

    if (window.opener && window.opener !== window) {
      if (mailboxParam === 'connected') {
        window.opener.postMessage({ type: 'nylas-mailbox-connected' }, window.location.origin)
      } else {
        window.opener.postMessage(
          {
            type: 'nylas-mailbox-error',
            reason: searchParams.get('reason') || 'Could not connect the mailbox.',
          },
          window.location.origin,
        )
      }
      window.close()
      return
    }

    if (mailboxParam === 'connected') message.success('Mailbox connected')
    else message.error(searchParams.get('reason') || 'Could not connect the mailbox')
    const next = new URLSearchParams(searchParams)
    next.delete('mailbox')
    next.delete('reason')
    setSearchParams(next, { replace: true })
  }, [searchParams, setSearchParams])

  useEffect(() => {
    const hubspotParam = searchParams.get('hubspot')
    if (!hubspotParam) return
    if (hubspotParam === 'connected') {
      message.loading('HubSpot connected. Syncing companies…', 0)
      hubspot.load().then(async () => {
        try {
          const result = await syncHubspotNow()
          message.destroy()
          if (result) {
            const total = (result.pulledNew || 0) + (result.pulledLinked || 0)
            message.success(
              total
                ? `HubSpot is connected. ${total} compan${total === 1 ? 'y' : 'ies'} synced; new HubSpot companies will be added automatically.`
                : 'HubSpot is connected. Companies will sync automatically.',
            )
          } else {
            message.success('HubSpot is connected. Companies will sync automatically.')
          }
          await hubspot.load()
        } catch (err) {
          message.destroy()
          message.warning(err.message || 'Connected, but the first sync failed. Use Sync HubSpot to try again.')
          await hubspot.load()
        }
      })
    } else {
      message.error(searchParams.get('reason') || 'Could not connect HubSpot')
    }
    const next = new URLSearchParams(searchParams)
    next.delete('hubspot')
    next.delete('reason')
    setSearchParams(next, { replace: true })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams, setSearchParams])

  if (loading) return <Spin />

  return (
    <div style={{ maxWidth: 960 }}>
      <Title level={3} style={{ marginBottom: 4 }}>
        Integrations
      </Title>
      <Text type="secondary" style={{ display: 'block', marginBottom: 24 }}>
        Connect the inbox your campaigns send from. Replies sync back into the campaign thread.
      </Text>
      {foreignWorkspace ? (
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 24 }}
          title="Mailbox is tied to your login"
          description="You are viewing another team’s workspace. Switch to your own organization or team in the org picker to connect your inbox."
        />
      ) : null}
      <Text strong style={{ display: 'block', marginBottom: 12, fontSize: 15 }}>
        Email
      </Text>
      <Row gutter={[16, 16]} align="stretch">
        <Col xs={24} md={12}>
          <MailboxProviderCard
            provider="google"
            mailbox={mailbox}
            foreignWorkspace={foreignWorkspace}
            busy={busy}
            onConnect={connect}
            onDisconnect={disconnect}
          />
        </Col>
        <Col xs={24} md={12}>
          <MailboxProviderCard
            provider="microsoft"
            mailbox={mailbox}
            foreignWorkspace={foreignWorkspace}
            busy={busy}
            onConnect={connect}
            onDisconnect={disconnect}
          />
        </Col>
      </Row>

      <Text strong style={{ display: 'block', margin: '28px 0 12px', fontSize: 15 }}>
        CRM
      </Text>
      <Row gutter={[16, 16]} align="stretch">
        <Col xs={24} md={12}>
          <HubspotCard
            connection={hubspot.connection}
            foreignWorkspace={hubspot.foreignWorkspace}
            busy={hubspot.busy}
            onConnect={hubspot.connect}
            onDisconnect={hubspot.disconnect}
            onSync={hubspot.openSync}
          />
        </Col>
      </Row>
      <HubspotSyncModal
        open={hubspot.syncOpen}
        onClose={hubspot.closeSync}
        onDone={hubspot.load}
        connection={hubspot.connection}
      />
    </div>
  )
}
