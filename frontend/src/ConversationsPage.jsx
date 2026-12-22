import { useCallback, useEffect, useMemo, useState } from 'react'
import { Alert, Button, Empty, Input, Popconfirm, Spin, Tag, Typography, message } from 'antd'
import { InboxOutlined, SearchOutlined } from '@ant-design/icons'
import { useNavigate, useSearchParams } from 'react-router-dom'
import CampaignThreadPanel from './features/prospect/CampaignThreadPanel.jsx'
import {
  archiveConversation,
  getHubspotThread,
  listTeamConversations,
  unarchiveConversation,
} from './api/conversations.js'
import { stopEnrollmentMail } from './api/campaignLaunch.js'
import { prospectPath } from './appRoutes.js'
const { Title, Text } = Typography

const FILTERS = {
  all: () => true,
  replied: (row) => row.status === 'replied',
  active: (row) => row.status === 'active' || row.status === 'paused',
  closed: (row) => ['completed', 'stopped', 'bounced', 'failed'].includes(row.status),
}

const STATUS_LABEL = {
  active: 'Active',
  paused: 'Paused',
  replied: 'Replied',
  completed: 'Completed',
  stopped: 'Stopped',
  bounced: 'Bounced',
  failed: 'Failed',
}

const STATUS_COLOR = {
  active: 'blue',
  paused: 'orange',
  completed: 'default',
  stopped: 'default',
  bounced: 'red',
  failed: 'red',
}

function shortWhen(value) {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  const now = new Date()
  if (date.toDateString() === now.toDateString()) {
    return date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
  }
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
}

function StatusTag({ status }) {
  return (
    <Tag color={STATUS_COLOR[status] || 'default'} style={{ margin: 0, borderRadius: 999 }}>
      {STATUS_LABEL[status] || status || 'Unknown'}
    </Tag>
  )
}

function ConversationRow({ row, selected, onSelect }) {
  const preview = row.lastMessage
    ? `${row.lastMessage.direction === 'inbound' ? '' : 'You: '}${row.lastMessage.body || row.lastMessage.subject}`
    : 'Waiting for the first email to send.'
  return (
    <button
      type="button"
      className={`conversations-row${selected ? ' conversations-row--selected' : ''}`}
      onClick={() => onSelect(row.id)}
    >
      <div className="conversations-row__top">
        <span className="conversations-row__who">
          <span className="conversations-row__name">{row.name || row.email}</span>
          {row.designation ? <span className="conversations-row__designation">{row.designation}</span> : null}
        </span>
        <span className="conversations-row__time">{shortWhen(row.lastMessage?.occurredAt || row.updatedAt)}</span>
      </div>
      <div className="conversations-row__campaign">
        <span className="conversations-row__campaign-label">Company</span>
        <span className="conversations-company">{row.accountName}</span>
      </div>
      <div className="conversations-row__preview">{preview}</div>
      <div className="conversations-row__status">
        {row.hasHubspot || row.kind === 'hubspot' ? (
          <Tag color="orange" style={{ margin: 0, borderRadius: 999 }}>
            HubSpot
          </Tag>
        ) : null}
        {row.status === 'replied' || row.kind === 'hubspot' ? null : <StatusTag status={row.status} />}
      </div>
    </button>
  )
}

export default function ConversationsPage({ isActive = true }) {
  const navigate = useNavigate()
  const [searchParams, setSearchParams] = useSearchParams()
  const linkedId = searchParams.get('c') || ''
  const [rows, setRows] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [filter, setFilter] = useState('all')
  const [query, setQuery] = useState('')
  const [selectedId, setSelectedId] = useState(null)
  const [stopping, setStopping] = useState(false)
  const [archiving, setArchiving] = useState(false)
  const [inboxView, setInboxView] = useState('active')
  const [threadRefresh, setThreadRefresh] = useState(0)
  const [hubspotThread, setHubspotThread] = useState(null)

  const load = useCallback(async ({ quiet = false } = {}) => {
    if (!quiet) setLoading(true)
    try {
      const all = await listTeamConversations({ inbox: inboxView })
      const filtered =
        inboxView === 'archived'
          ? all
          : all.filter((row) => row.kind === 'hubspot' || row.hasHubspot || row.status === 'replied' || row.repliedAt)
      setRows(filtered)
      setError('')
    } catch (err) {
      setError(err.message || 'Could not load conversations')
    } finally {
      if (!quiet) setLoading(false)
    }
  }, [inboxView])

  useEffect(() => {
    if (!isActive) return undefined
    load()
    const timer = window.setInterval(() => load({ quiet: true }), 30000)
    return () => window.clearInterval(timer)
  }, [isActive, load])

  const counts = useMemo(
    () => ({
      all: rows.length,
      replied: rows.filter(FILTERS.replied).length,
      active: rows.filter(FILTERS.active).length,
      closed: rows.filter(FILTERS.closed).length,
    }),
    [rows],
  )

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return rows.filter((row) => {
      if (!FILTERS[filter](row)) return false
      if (!needle) return true
      return [row.name, row.email, row.accountName, row.cohortName].some((value) =>
        String(value || '').toLowerCase().includes(needle),
      )
    })
  }, [rows, filter, query])

  // A link from the bell or a reply email (?c=<conversation id>) opens that conversation.
  useEffect(() => {
    if (!linkedId || loading) return
    if (rows.some((row) => row.id === linkedId)) {
      setFilter('all')
      setQuery('')
      setSelectedId(linkedId)
    }
    // Clear the link either way, so a stale or unknown id does not block the normal selection.
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev)
        next.delete('c')
        return next
      },
      { replace: true },
    )
  }, [linkedId, loading, rows, setSearchParams])

  // Keep a valid selection: stay on the chosen one, else the first in view.
  useEffect(() => {
    if (linkedId) return // the link above picks the selection first
    if (selectedId && visible.some((row) => row.id === selectedId)) return
    setSelectedId(visible[0]?.id || null)
  }, [visible, selectedId])

  const selected = visible.find((row) => row.id === selectedId) || null
  const canStop = selected && selected.kind !== 'hubspot' && (selected.status === 'active' || selected.status === 'paused')

  useEffect(() => {
    if (!selected || selected.kind !== 'hubspot') {
      setHubspotThread(null)
      return undefined
    }
    let cancelled = false
    getHubspotThread(selected.id)
      .then((thread) => {
        if (!cancelled) setHubspotThread(thread)
      })
      .catch(() => {
        if (!cancelled) setHubspotThread(null)
      })
    return () => {
      cancelled = true
    }
  }, [selected, threadRefresh])

  const toggleArchive = async () => {
    if (!selected) return
    setArchiving(true)
    try {
      if (inboxView === 'archived') {
        await unarchiveConversation(selected.id)
        message.success('Moved back to inbox')
      } else {
        await archiveConversation(selected.id)
        message.success('Conversation archived')
      }
      setSelectedId(null)
      await load({ quiet: true })
    } catch (err) {
      message.error(err.message || 'Could not update this conversation')
    } finally {
      setArchiving(false)
    }
  }

  const stopSequence = async () => {
    if (!selected) return
    setStopping(true)
    try {
      await stopEnrollmentMail({ enrollmentId: selected.id })
      message.success('Sequence stopped for this person')
      await load({ quiet: true })
      setThreadRefresh((value) => value + 1)
    } catch (err) {
      message.error(err.message || 'Could not stop the sequence')
    } finally {
      setStopping(false)
    }
  }

  if (loading) return <Spin />

  return (
    <div className="conversations-page">
      <Title level={3} style={{ marginBottom: 4 }}>
        Conversations
      </Title>
      <Text type="secondary" style={{ display: 'block', marginBottom: 16 }}>
        People who replied to your campaign emails, and HubSpot mail on linked companies.
      </Text>
      {error ? <Alert type="error" showIcon title={error} style={{ marginBottom: 16 }} /> : null}

      <div className="conversations-toolbar">
        <div className="conversations-toolbar__primary">
          <Input
            allowClear
            prefix={<SearchOutlined />}
            placeholder="Search name, email, account"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            className="conversations-toolbar__search"
          />
          <Button
            type={inboxView === 'archived' ? 'primary' : 'default'}
            icon={<InboxOutlined />}
            className="conversations-toolbar__inbox-toggle"
            onClick={() => {
              setInboxView((view) => (view === 'archived' ? 'active' : 'archived'))
              setFilter('all')
              setSelectedId(null)
            }}
          >
            {inboxView === 'archived' ? 'Inbox' : 'Archived'}
          </Button>
        </div>
        <Text type="secondary" className="conversations-toolbar__count">
          {counts.all} {counts.all === 1 ? 'conversation' : 'conversations'}
        </Text>
      </div>

      {!rows.length ? (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={
            inboxView === 'archived'
              ? 'No archived conversations.'
              : 'No conversations yet. A thread appears here after a campaign reply or HubSpot email on a linked company.'
          }
        />
      ) : (
        <div className="conversations-layout">
          <div className="conversations-list" role="list">
            {visible.length ? (
              visible.map((row) => (
                <ConversationRow key={row.id} row={row} selected={row.id === selectedId} onSelect={setSelectedId} />
              ))
            ) : (
              <Text type="secondary" style={{ padding: 16, display: 'block' }}>
                Nothing matches this filter.
              </Text>
            )}
          </div>

          <div className="conversations-detail">
            {selected ? (
              <>
                <div className="conversations-detail__head">
                  <div className="conversations-detail__info">
                    <div className="conversations-detail__name">
                      {selected.name || selected.email}
                      {selected.designation ? (
                        <span className="conversations-row__designation">{selected.designation}</span>
                      ) : null}
                    </div>
                    <div className="conversations-row__campaign">
                      <span className="conversations-row__campaign-label">Company</span>
                      <span className="conversations-company">{selected.accountName}</span>
                    </div>
                    {selected.kind === 'hubspot' ? null : (
                      <div className="conversations-row__campaign">
                        <span className="conversations-row__campaign-label">Campaign</span>
                        <span className="conversations-row__campaign-name conversations-row__campaign-name--full">
                          {selected.cohortName}
                        </span>
                      </div>
                    )}
                  </div>
                  <div className="conversations-detail__actions">
                    {selected.kind === 'hubspot' ? (
                      <Tag color="orange" style={{ margin: 0, borderRadius: 999 }}>
                        HubSpot
                      </Tag>
                    ) : (
                      <Button onClick={() => navigate(prospectPath(selected.projectId))}>Open campaign</Button>
                    )}
                    {canStop ? (
                      <Popconfirm
                        title="Stop this sequence?"
                        description="No more automated emails go to this person. Sent mail stays in the thread."
                        okText="Stop sequence"
                        okButtonProps={{ danger: true, loading: stopping }}
                        onConfirm={stopSequence}
                      >
                        <Button danger loading={stopping}>
                          Stop sequence
                        </Button>
                      </Popconfirm>
                    ) : null}
                    <Popconfirm
                      title={inboxView === 'archived' ? 'Move to inbox?' : 'Archive this conversation?'}
                      description={
                        inboxView === 'archived'
                          ? 'It will show in your main Conversations list again.'
                          : 'Hides it from the inbox. Email history is kept; you can restore it from Archived.'
                      }
                      okText={inboxView === 'archived' ? 'Move to inbox' : 'Archive'}
                      okButtonProps={{ loading: archiving }}
                      onConfirm={toggleArchive}
                    >
                      <Button loading={archiving}>{inboxView === 'archived' ? 'Move to inbox' : 'Archive'}</Button>
                    </Popconfirm>
                  </div>
                </div>
                {selected.kind === 'hubspot' ? (
                  <div className="campaign-thread__messages" aria-label="HubSpot thread">
                    {(hubspotThread?.messages || []).map((item) => (
                      <article
                        key={item.id}
                        className={
                          item.direction === 'outbound'
                            ? 'campaign-thread__bubble campaign-thread__bubble--out'
                            : 'campaign-thread__bubble campaign-thread__bubble--in'
                        }
                      >
                        <div className="campaign-thread__bubble-meta">
                          <Text strong>
                            {item.direction === 'outbound' ? 'You' : item.from_name || item.from_email || 'HubSpot'}
                          </Text>
                          <Tag style={{ margin: 0 }}>HubSpot</Tag>
                          <Text type="secondary">{item.occurred_at ? new Date(item.occurred_at).toLocaleString() : ''}</Text>
                        </div>
                        {item.subject ? <Text className="campaign-thread__bubble-subject">{item.subject}</Text> : null}
                        <Text className="campaign-thread__bubble-body">{item.body}</Text>
                      </article>
                    ))}
                    {!hubspotThread?.messages?.length ? (
                      <Text type="secondary">No HubSpot messages on this thread yet.</Text>
                    ) : null}
                  </div>
                ) : (
                  <CampaignThreadPanel
                    key={selected.id}
                    embedded
                    hideRecipientPicker
                    projectId={selected.projectId}
                    accountId={selected.accountId}
                    focusEnrollmentId={selected.id}
                    refreshToken={threadRefresh}
                  />
                )}
              </>
            ) : (
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="Select a conversation" />
            )}
          </div>
        </div>
      )}
    </div>
  )
}
