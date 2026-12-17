import { useCallback, useEffect, useRef, useState } from 'react'
import { Tooltip, Typography } from 'antd'
import { MessageOutlined, ShareAltOutlined, UnorderedListOutlined } from '@ant-design/icons'
import { CHAT_ACTIVITY_EVENT, CHAT_TOPIC, listRecentChats } from './api/abmChat.js'
import { brandNavy } from './tagStyles.js'
import ChatLogDrawer from './ChatLogDrawer.jsx'

const { Text } = Typography

const RECENT_LIMIT = 3
// Several triggers can fire together (focus + a sent message); one request serves them all.
const MIN_REFRESH_GAP_MS = 4000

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

/** A copy of a shared chat is titled "<title> - <sharer>"; the sharer is shown on its own line. */
function displayTitle(chat) {
  if (!chat.sharedBy) return chat.title
  const stripped = chat.title.replace(/\s+-\s+[^-]*$/, '').trim()
  return stripped || chat.title
}

function RecentChats({ collapsed, activeChatId = '', navOffset = 200, onOpen }) {
  const [chats, setChats] = useState([])
  const [logOpen, setLogOpen] = useState(false)
  const lastFetchRef = useRef(0)
  const mountedRef = useRef(true)

  const load = useCallback(async (force = false) => {
    const now = Date.now()
    if (!force && now - lastFetchRef.current < MIN_REFRESH_GAP_MS) return
    lastFetchRef.current = now
    try {
      const rows = await listRecentChats(RECENT_LIMIT)
      if (mountedRef.current) setChats(rows)
    } catch (err) {
      // The list is a convenience; keep whatever was shown.
      console.warn('[recent chats] could not load:', err?.message || err)
    }
  }, [])

  useEffect(() => {
    mountedRef.current = true
    load(true)
    const onActivity = () => load(true)
    const onFocus = () => load(false)
    window.addEventListener(CHAT_ACTIVITY_EVENT, onActivity)
    window.addEventListener('focus', onFocus)
    return () => {
      mountedRef.current = false
      window.removeEventListener(CHAT_ACTIVITY_EVENT, onActivity)
      window.removeEventListener('focus', onFocus)
    }
  }, [load])

  // Opening or closing a chat can change the list (a shared chat's copy, a new title).
  useEffect(() => {
    load(false)
  }, [activeChatId, load])

  const logButton = (
    <Tooltip title="All chats" placement="right">
      <button
        type="button"
        className="recent-chat-log-btn"
        aria-label="All chats"
        onClick={() => setLogOpen(true)}
      >
        <UnorderedListOutlined />
      </button>
    </Tooltip>
  )

  if (collapsed) {
    return (
      <div style={{ marginTop: 16, display: 'flex', justifyContent: 'center' }}>
        {logButton}
        <ChatLogDrawer
          open={logOpen}
          activeChatId={activeChatId}
          navOffset={navOffset}
          onClose={() => setLogOpen(false)}
          onOpen={onOpen}
        />
      </div>
    )
  }

  return (
    <div style={{ marginTop: 16 }}>
      <div className="recent-chat-head">
        <Text type="secondary" style={{ fontSize: 12, whiteSpace: 'nowrap' }}>
          Recent chats
        </Text>
        {logButton}
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 2, marginTop: 4 }}>
        {chats.map((chat) => {
          const active = chat.sessionId === activeChatId
          const title = displayTitle(chat)
          const shared = Boolean(chat.sharedBy)
          const kind = TOPIC_LABEL[chat.topic] || 'Chat'
          const when = timeAgo(chat.updatedAt)
          const detail = [shared ? `From ${chat.sharedBy}` : kind, when].filter(Boolean).join(' · ')
          return (
            <Tooltip
              key={chat.sessionId}
              placement="right"
              mouseEnterDelay={0.4}
              title={`${title}${shared ? ` (shared by ${chat.sharedBy})` : ''} · ${kind}`}
            >
              <button
                type="button"
                className={active ? 'recent-chat-item recent-chat-item-active' : 'recent-chat-item'}
                onClick={() => onOpen?.(chat.sessionId)}
              >
                <span className="recent-chat-icon" aria-hidden="true">
                  {shared ? <ShareAltOutlined /> : <MessageOutlined />}
                </span>
                <span style={{ minWidth: 0, flex: 1 }}>
                  <span className="recent-chat-title" style={{ color: brandNavy }}>
                    {title}
                  </span>
                  <span className="recent-chat-detail">{detail}</span>
                </span>
              </button>
            </Tooltip>
          )
        })}
      </div>
      <ChatLogDrawer
        open={logOpen}
        activeChatId={activeChatId}
        navOffset={navOffset}
        onClose={() => setLogOpen(false)}
        onOpen={onOpen}
      />
    </div>
  )
}

export default RecentChats
