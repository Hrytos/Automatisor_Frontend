import { useEffect, useMemo, useState } from 'react'
import { Select, Spin, Typography } from 'antd'
import { MessageOutlined, ShareAltOutlined } from '@ant-design/icons'
import AppDrawer from './AppDrawer.jsx'
import { CHAT_ACTIVITY_EVENT, CHAT_TOPIC, listRecentChats } from './api/abmChat.js'
import { brandNavy } from './tagStyles.js'

const { Text } = Typography

const LOG_LIMIT = 200

const TOPIC_LABEL = {
  [CHAT_TOPIC.ACCOUNT_SIGNALS]: 'Account signal',
  [CHAT_TOPIC.FACILITY_SIGNALS]: 'Facility signal',
  [CHAT_TOPIC.FITMENT]: 'Fitment',
  [CHAT_TOPIC.FACILITY_REPORT]: 'Facility report',
  [CHAT_TOPIC.MESSAGING_SIGNALS]: 'Messaging',
  [CHAT_TOPIC.MESSAGING_STRATEGY]: 'Messaging',
  [CHAT_TOPIC.ICP]: 'Ideal facility profile',
  [CHAT_TOPIC.FACILITY_ICP]: 'Ideal facility profile',
  [CHAT_TOPIC.FACILITIES]: 'Facilities',
  [CHAT_TOPIC.REPLY_DRAFT]: 'Reply draft',
}

const SORTS = [
  { value: 'newest', label: 'Newest' },
  { value: 'oldest', label: 'Oldest' },
  { value: 'title-asc', label: 'Title A–Z' },
  { value: 'title-desc', label: 'Title Z–A' },
]

function timeAgo(value) {
  const then = new Date(value).getTime()
  if (!Number.isFinite(then)) return ''
  const minutes = Math.max(0, Math.round((Date.now() - then) / 60000))
  if (minutes < 1) return 'now'
  if (minutes < 60) return `${minutes}m`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${hours}h`
  const days = Math.round(hours / 24)
  if (days < 7) return `${days}d`
  return new Date(then).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

function displayTitle(chat) {
  if (!chat.sharedBy) return chat.title
  const stripped = chat.title.replace(/\s+-\s+[^-]*$/, '').trim()
  return stripped || chat.title
}

function ChatLogDrawer({ open, activeChatId = '', navOffset = 200, onClose, onOpen }) {
  const [chats, setChats] = useState([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [sort, setSort] = useState('newest')

  useEffect(() => {
    if (!open) return undefined
    let cancel = false
    const load = () => {
      setLoading(true)
      listRecentChats(LOG_LIMIT)
        .then((rows) => {
          if (!cancel) {
            setChats(rows)
            setError('')
          }
        })
        .catch((err) => {
          if (!cancel) setError(err?.message || 'Could not load chats.')
        })
        .finally(() => {
          if (!cancel) setLoading(false)
        })
    }
    load()
    window.addEventListener(CHAT_ACTIVITY_EVENT, load)
    return () => {
      cancel = true
      window.removeEventListener(CHAT_ACTIVITY_EVENT, load)
    }
  }, [open])

  const sorted = useMemo(() => {
    const rows = chats.map((chat) => ({ ...chat, label: displayTitle(chat), shared: Boolean(chat.sharedBy) }))
    rows.sort((a, b) => {
      if (sort === 'oldest') return new Date(a.updatedAt).getTime() - new Date(b.updatedAt).getTime()
      if (sort === 'title-asc') return a.label.localeCompare(b.label)
      if (sort === 'title-desc') return b.label.localeCompare(a.label)
      return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()
    })
    return rows
  }, [chats, sort])

  return (
    <AppDrawer
      analyticsName="Chat log"
      title={<Text style={{ fontWeight: 600, color: brandNavy }}>Chat log</Text>}
      placement="left"
      size={420}
      zIndex={1000}
      open={open}
      onClose={onClose}
      destroyOnClose={false}
      styles={{
        mask: { left: navOffset },
        wrapper: { left: navOffset },
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginBottom: 12 }}>
        <Text type="secondary" style={{ fontSize: 12 }}>
          Your chats and chats shared with you
        </Text>
        <Select
          size="small"
          value={sort}
          options={SORTS}
          onChange={setSort}
          aria-label="Sort chats"
          style={{ width: 130, flex: 'none' }}
          popupMatchSelectWidth={false}
        />
      </div>
      {loading && !sorted.length ? (
        <div style={{ padding: 24, textAlign: 'center' }}>
          <Spin size="small" />
        </div>
      ) : null}
      {error ? (
        <Text type="danger" style={{ fontSize: 13 }}>{error}</Text>
      ) : null}
      {!loading && !error && !sorted.length ? (
        <Text type="secondary">No chats yet.</Text>
      ) : null}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
        {sorted.map((chat) => {
          const active = chat.sessionId === activeChatId
          const kind = TOPIC_LABEL[chat.topic] || 'Chat'
          const when = timeAgo(chat.updatedAt)
          const detail = [
            chat.shared ? 'Shared' : 'Personal',
            chat.shared ? `From ${chat.sharedBy}` : kind,
            when,
          ].filter(Boolean).join(' · ')
          return (
            <button
              key={chat.sessionId}
              type="button"
              className={active ? 'chat-log-item chat-log-item-active' : 'chat-log-item'}
              onClick={() => {
                onOpen?.(chat.sessionId)
                onClose?.()
              }}
            >
              <span className="recent-chat-icon" aria-hidden="true">
                {chat.shared ? <ShareAltOutlined /> : <MessageOutlined />}
              </span>
              <span style={{ minWidth: 0, flex: 1 }}>
                <span className="recent-chat-title" style={{ color: brandNavy, fontSize: 13 }}>
                  {chat.label}
                </span>
                <span className="recent-chat-detail">{detail}</span>
              </span>
            </button>
          )
        })}
      </div>
    </AppDrawer>
  )
}

export default ChatLogDrawer
