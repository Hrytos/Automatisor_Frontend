import { useState } from 'react'
import { Alert, Input, Modal, Typography } from 'antd'
import { ShareAltOutlined } from '@ant-design/icons'
import { MAX_SHARE_MESSAGE, shareAskChat } from './api/chatShare.js'
import { reportError } from './lib/sentry.js'
import { RecipientPicker, RecipientResults } from './components/RecipientPicker.jsx'
import { brandNavy } from './tagStyles.js'

const { Text } = Typography

const STATUS_COPY = {
  granted: 'Invited to this chat. They got an email and a notification.',
  granted_email_failed: 'Shared, and they have a notification. The email did not send.',
  invited: 'Invite email sent. They join this team, then see the chat.',
  invited_email_failed: 'The invite was saved, but the email did not send.',
  already_granted: 'Already has this chat.',
  invite_conflict: 'This email already has an invite to a different team.',
  other_team: 'Already on another team, so they cannot be invited.',
  self: 'That is your own email.',
  invalid: 'Enter a work email.',
}

function ShareChatModal({ open, sessionId, askContext = null, chatContext = null, onClose }) {
  const [emails, setEmails] = useState([])
  const [message, setMessage] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  const [results, setResults] = useState([])

  const handleClose = () => {
    if (sending) return
    setEmails([])
    setMessage('')
    setError('')
    setResults([])
    onClose()
  }

  const handleShare = async () => {
    setError('')
    setResults([])
    setSending(true)
    try {
      const rows = await shareAskChat({ sessionId, emails, askContext, message, chatContext })
      setResults(rows)
      const sent = new Set(
        rows.filter((row) => row.status === 'granted' || row.status === 'invited').map((row) => row.email),
      )
      // Keep only the ones that still need attention so they can be fixed and resent.
      if (sent.size) setEmails((prev) => prev.filter((email) => !sent.has(email)))
    } catch (err) {
      reportError(err, { area: 'ask.share', sessionId: sessionId || '' })
      setError(err.message || 'Could not share this chat.')
    } finally {
      setSending(false)
    }
  }

  return (
    <Modal
      title={
        <span style={{ color: brandNavy }}>
          <ShareAltOutlined style={{ marginRight: 8 }} />
          Share chat
        </span>
      }
      open={open}
      onCancel={handleClose}
      okText="Share"
      okButtonProps={{ disabled: emails.length === 0 }}
      confirmLoading={sending}
      onOk={handleShare}
      width={520}
      destroyOnHidden
    >
      <Text type="secondary" style={{ display: 'block', marginBottom: 14 }}>
        Choose teammates, or type a work email to invite someone new. They join this same chat and can continue it with you.
      </Text>
      <RecipientPicker sessionId={sessionId} value={emails} onChange={setEmails} disabled={sending} />
      {/* Bottom padding leaves room for the character counter, which antd draws below the box. */}
      <div style={{ marginTop: 12, paddingBottom: 22 }}>
        <Input.TextArea
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          placeholder="Add a note (optional)"
          maxLength={MAX_SHARE_MESSAGE}
          showCount
          autoSize={{ minRows: 2, maxRows: 5 }}
          disabled={sending}
        />
      </div>
      {error ? <Alert type="error" showIcon title={error} style={{ marginTop: 12 }} /> : null}
      <RecipientResults results={results} copy={STATUS_COPY} />
    </Modal>
  )
}

export default ShareChatModal
