import { useEffect, useState, useSyncExternalStore } from 'react'
import { Divider, Popover, Typography } from 'antd'
import { CaretDownOutlined, CaretRightOutlined, EnvironmentOutlined } from '@ant-design/icons'
import { loadChatContext } from './api/chatContext.js'
import { borderGray, brandNavy, pillTagStyle } from './tagStyles.js'

const { Text } = Typography

const cardStyle = {
  border: `1px solid ${borderGray}`,
  borderRadius: 8,
  background: '#fafbfd',
  padding: '12px 14px',
}

// One preference for every Ask drawer, kept across chats and reloads. Drawers stay mounted
// after they close, so a small shared store keeps all of them in step.
const OPEN_STORAGE_KEY = 'automatisor.askContextCardOpen'
const openListeners = new Set()

function writeOpen(next) {
  try {
    localStorage.setItem(OPEN_STORAGE_KEY, next ? 'open' : 'closed')
  } catch {
    // Storage can be unavailable (private mode); the toggle still works until reload.
    memoryOpen = next
  }
  openListeners.forEach((listener) => listener())
}

let memoryOpen = true

function subscribeOpen(listener) {
  openListeners.add(listener)
  return () => openListeners.delete(listener)
}

function getOpenSnapshot() {
  try {
    return localStorage.getItem(OPEN_STORAGE_KEY) !== 'closed'
  } catch {
    return memoryOpen
  }
}

const toggleStyle = {
  display: 'flex',
  alignItems: 'center',
  gap: 6,
  width: '100%',
  border: 'none',
  background: 'none',
  padding: '0 0 6px',
  cursor: 'pointer',
  textAlign: 'left',
}

const kindStyle = {
  display: 'block',
  fontSize: 11,
  fontWeight: 600,
  letterSpacing: 0.8,
  textTransform: 'uppercase',
  color: 'rgba(0,0,0,0.45)',
  marginBottom: 4,
}

/**
 * What this chat is about, shown at the top of the Ask drawer for every chat.
 * Many addresses: the first three, then "+N more" with the full list in a popover.
 */
function ChatContextCard({
  topic,
  accountId,
  siteId,
  signal,
  signalMeta,
  contextScope,
  mapUrl = '',
  hasDecision = false,
  children = null,
}) {
  const [context, setContext] = useState(null)
  const open = useSyncExternalStore(subscribeOpen, getOpenSnapshot, () => true)
  // A page-supplied decision block (fitment control, signal details) already shows the
  // signal and verdict, so the card leaves those out and hosts the block instead.
  const showSignalLines = !hasDecision

  // Re-run only when the chat's identity changes, not on every parent render.
  const metaKey = JSON.stringify(signalMeta ?? null)
  useEffect(() => {
    let cancelled = false
    setContext(null)
    loadChatContext({
      topic,
      accountId,
      siteId,
      signal,
      signalMeta: metaKey ? JSON.parse(metaKey) : null,
      contextScope,
      showSignalLines,
    })
      .then((next) => {
        if (!cancelled) setContext(next)
      })
      .catch(() => {
        if (!cancelled) setContext(null)
      })
    return () => {
      cancelled = true
    }
  }, [topic, accountId, siteId, signal, metaKey, contextScope, showSignalLines])

  if (!context) return null

  const { kind, primary, lines, addresses, addressTotal } = context
  const tag = hasDecision ? '' : context.tag
  const extra = Math.max(0, addressTotal - addresses.length)
  // Single-address chats already show the address as the heading.
  const showAddressList = addresses.length > 0 && !(addresses.length === 1 && addresses[0] === primary)

  const Caret = open ? CaretDownOutlined : CaretRightOutlined

  return (
    <div style={{ marginBottom: 12 }}>
      <button
        type="button"
        style={toggleStyle}
        aria-expanded={open}
        aria-label={open ? 'Hide context' : 'Show context'}
        onClick={() => writeOpen(!open)}
      >
        <Caret style={{ fontSize: 11, color: 'rgba(0,0,0,0.45)' }} />
        <Text style={{ fontSize: 12, fontWeight: 600, color: 'rgba(0,0,0,0.65)', flex: 'none' }}>Context</Text>
        {!open && primary ? (
          <Text type="secondary" ellipsis style={{ fontSize: 12, minWidth: 0 }}>
            {primary}
          </Text>
        ) : null}
      </button>
      {/* Hidden, not unmounted, so the decision control keeps its state while collapsed. */}
      <div style={{ ...cardStyle, display: open ? 'block' : 'none' }}>
      <Text style={kindStyle}>{kind}</Text>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        {mapUrl ? (
          <a href={mapUrl} target="_blank" rel="noopener noreferrer" style={{ fontWeight: 600, fontSize: 14 }}>
            {primary}
          </a>
        ) : (
          <Text strong style={{ color: brandNavy, fontSize: 14 }}>
            {primary}
          </Text>
        )}
        {tag ? <span style={{ ...pillTagStyle, fontSize: 12 }}>{tag}</span> : null}
      </div>
      {lines.map((line) => (
        <Text key={line} type="secondary" style={{ display: 'block', fontSize: 12, marginTop: 4 }}>
          {line}
        </Text>
      ))}
      {showAddressList ? (
        <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 2 }}>
          {addresses.map((address) => (
            <Text key={address} style={{ fontSize: 12 }}>
              <EnvironmentOutlined style={{ marginRight: 6, color: 'rgba(0,0,0,0.45)' }} />
              {address}
            </Text>
          ))}
          {extra > 0 ? <MoreAddresses signalMeta={signalMeta} count={extra} /> : null}
        </div>
      ) : null}
      {children ? (
        <>
          <Divider style={{ margin: '12px 0', borderColor: borderGray }} />
          {children}
        </>
      ) : null}
      </div>
    </div>
  )
}

/** "+N more" — lists every address the card could not fit. */
function MoreAddresses({ signalMeta, count }) {
  const rest = remainingAddresses(signalMeta)
  const label = <Text style={{ fontSize: 12, color: brandNavy }}>+{count} more</Text>
  if (!rest.length) return <span style={{ marginLeft: 20 }}>{label}</span>
  return (
    <Popover
      trigger="click"
      placement="bottomLeft"
      content={
        <div style={{ maxWidth: 360, maxHeight: 260, overflow: 'auto' }}>
          {rest.map((address) => (
            <Text key={address} style={{ display: 'block', fontSize: 12, padding: '2px 0' }}>
              {address}
            </Text>
          ))}
        </div>
      }
    >
      <button
        type="button"
        style={{
          border: 'none',
          background: 'none',
          padding: 0,
          marginLeft: 20,
          cursor: 'pointer',
          textAlign: 'left',
        }}
      >
        {label}
      </button>
    </Popover>
  )
}

// ICP chats carry their matches in the saved context, so the full list is free.
// The portfolio list is not loaded in full; there the count alone is shown.
function remainingAddresses(signalMeta) {
  const matches = Array.isArray(signalMeta?.matches) ? signalMeta.matches : []
  if (!matches.length) return []
  const seen = new Set()
  const all = []
  for (const match of matches) {
    const address = String(
      match?.facility_address || match?.facilityAddress || match?.facility || match?.address || '',
    ).trim()
    const key = address.toLowerCase()
    if (!address || seen.has(key)) continue
    seen.add(key)
    all.push(address)
  }
  return all
}

export default ChatContextCard
