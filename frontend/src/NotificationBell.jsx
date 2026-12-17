import { useCallback, useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Badge, Button, Popover, Spin, Typography } from 'antd'
import { BellOutlined } from '@ant-design/icons'
import { brandNavy, brandOrange } from './tagStyles.js'
import { getCurrentAbmUser } from './lib/abmUser.js'
import {
  countUnreadNotifications,
  listNotifications,
  markAllNotificationsRead,
  markNotificationRead,
  subscribeToNotifications,
} from './api/notifications.js'

const { Text } = Typography

function formatWhen(iso) {
  if (!iso) return ''
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  const deltaMs = Date.now() - date.getTime()
  const minutes = Math.round(deltaMs / 60000)
  if (minutes < 1) return 'Just now'
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${hours}h ago`
  const days = Math.round(hours / 24)
  if (days < 7) return `${days}d ago`
  return date.toLocaleDateString()
}

function NotificationBell({ collapsed = false }) {
  const navigate = useNavigate()
  const [open, setOpen] = useState(false)
  const [loading, setLoading] = useState(false)
  const [items, setItems] = useState([])
  const [unread, setUnread] = useState(0)
  const [error, setError] = useState('')
  const [userId, setUserId] = useState('')

  const refresh = useCallback(async () => {
    const [rows, count] = await Promise.all([listNotifications(), countUnreadNotifications()])
    setItems(rows)
    setUnread(count)
    setError('')
  }, [])

  useEffect(() => {
    let cancel = false

    getCurrentAbmUser()
      .then((user) => {
        if (cancel || !user?.user_id) return null
        setUserId(user.user_id)
        return refresh()
      })
      .catch((err) => {
        if (!cancel) setError(err.message || 'Could not load notifications.')
      })

    return () => {
      cancel = true
    }
  }, [refresh])

  useEffect(() => {
    if (!userId) return undefined
    return subscribeToNotifications(userId, () => {
      refresh().catch((err) => setError(err.message || 'Could not load notifications.'))
    })
  }, [userId, refresh])

  const handleOpenChange = (next) => {
    setOpen(next)
    if (!next) return
    setLoading(true)
    refresh()
      .catch((err) => setError(err.message || 'Could not load notifications.'))
      .finally(() => setLoading(false))
  }

  const handleOpenItem = async (item) => {
    setOpen(false)
    if (item.unread) {
      setItems((prev) => prev.map((row) => (row.id === item.id ? { ...row, unread: false, readAt: new Date().toISOString() } : row)))
      setUnread((count) => Math.max(0, count - 1))
      try {
        await markNotificationRead(item.id)
      } catch (err) {
        setError(err.message || 'Could not mark this notification read.')
        refresh().catch(() => {})
      }
    }
    if (item.href) navigate(item.href)
  }

  const handleMarkAll = async () => {
    setItems((prev) => prev.map((row) => ({ ...row, unread: false, readAt: row.readAt || new Date().toISOString() })))
    setUnread(0)
    try {
      await markAllNotificationsRead()
    } catch (err) {
      setError(err.message || 'Could not mark notifications read.')
      refresh().catch(() => {})
    }
  }

  const content = (
    <div style={{ width: 320 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
        <Text strong style={{ color: brandNavy }}>Notifications</Text>
        {unread > 0 ? (
          <Button type="link" size="small" onClick={handleMarkAll} style={{ padding: 0 }}>
            Mark all read
          </Button>
        ) : null}
      </div>
      {loading && !items.length ? (
        <div style={{ display: 'flex', justifyContent: 'center', padding: 16 }}>
          <Spin size="small" />
        </div>
      ) : error ? (
        <Text type="secondary">{error}</Text>
      ) : items.length === 0 ? (
        <Text type="secondary">No notifications yet.</Text>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4, maxHeight: 360, overflowY: 'auto' }}>
          {items.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => handleOpenItem(item)}
              style={{
                textAlign: 'left',
                border: 'none',
                borderRadius: 8,
                padding: '8px 10px',
                cursor: 'pointer',
                background: item.unread ? 'rgba(242, 92, 25, 0.08)' : 'transparent',
                font: 'inherit',
              }}
            >
              <Text strong={item.unread} style={{ display: 'block', color: brandNavy }}>
                {item.title}
              </Text>
              {item.body ? (
                <Text type="secondary" style={{ display: 'block', fontSize: 12 }}>
                  {item.body}
                </Text>
              ) : null}
              <Text type="secondary" style={{ fontSize: 11 }}>{formatWhen(item.createdAt)}</Text>
            </button>
          ))}
        </div>
      )}
    </div>
  )

  return (
    <Popover
      content={content}
      trigger="click"
      placement="rightBottom"
      align={{ offset: [8, 0] }}
      zIndex={1200}
      open={open}
      onOpenChange={handleOpenChange}
    >
      <button
        type="button"
        aria-label={unread ? `Notifications, ${unread} unread` : 'Notifications'}
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 12,
          height: 36,
          padding: '0 12px',
          borderRadius: 8,
          cursor: 'pointer',
          color: brandNavy,
          background: 'transparent',
          border: 'none',
          width: '100%',
          font: 'inherit',
          textAlign: 'left',
        }}
      >
        <Badge count={unread} size="small" color={brandOrange} offset={[2, -2]}>
          <BellOutlined style={{ fontSize: 16, color: brandNavy }} />
        </Badge>
        {!collapsed ? <Text style={{ color: 'inherit' }}>Notifications</Text> : null}
      </button>
    </Popover>
  )
}

export default NotificationBell
