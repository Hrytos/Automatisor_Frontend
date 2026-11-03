import { useEffect, useState } from 'react'
import { Alert } from 'antd'
import AskAutomatisorPanel from './AskAutomatisorPanel.jsx'
import { CHAT_TOPIC, getReadableChatSession } from './api/abmChat.js'

function contextScopeFor(topic, siteId) {
  if (topic === CHAT_TOPIC.MESSAGING_SIGNALS || topic === CHAT_TOPIC.MESSAGING_STRATEGY) return 'messaging'
  if (topic === CHAT_TOPIC.FACILITIES) return ''
  if (
    siteId &&
    (topic === CHAT_TOPIC.FACILITY_SIGNALS ||
      topic === CHAT_TOPIC.FITMENT ||
      topic === CHAT_TOPIC.FACILITY_REPORT ||
      topic === CHAT_TOPIC.FACILITY_ICP)
  ) {
    return siteId
  }
  return 'account'
}

function SharedAskChat({ sessionId, onClose }) {
  const [session, setSession] = useState(null)
  const [error, setError] = useState('')

  useEffect(() => {
    let cancel = false
    setSession(null)
    setError('')
    getReadableChatSession(sessionId)
      .then((row) => {
        if (!cancel) setSession(row)
      })
      .catch((err) => {
        if (!cancel) setError(err.message || 'Could not open this chat.')
      })
    return () => {
      cancel = true
    }
  }, [sessionId])

  if (error) {
    return (
      <div style={{ position: 'fixed', right: 24, bottom: 24, zIndex: 1000, width: 360 }}>
        <Alert type="error" showIcon title={error} closable onClose={onClose} />
      </div>
    )
  }

  if (!session) return null

  // Archived shared chats can be read, not continued. Everything else can be continued in a copy.
  const viewOnly = session.access !== 'owner' && session.archived

  return (
    <AskAutomatisorPanel
      open
      onClose={onClose}
      accountId={session.accountId}
      contextScope={session.contextScope ?? contextScopeFor(session.topic, session.siteId)}
      signalMeta={session.signalMeta}
      teamId={session.teamId}
      topic={session.topic}
      siteRef={session.siteId}
      icpId={session.icpId}
      signal={session.signal}
      titleSuffix={session.title || undefined}
      viewOnly={viewOnly}
      lockedSession={session}
      persist
    />
  )
}

export default SharedAskChat
