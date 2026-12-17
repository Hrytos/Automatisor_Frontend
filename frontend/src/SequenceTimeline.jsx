import { useEffect, useState } from 'react'
import { Card, Timeline, InputNumber, Space, Tooltip, Typography, message, Input, Button, Tag } from 'antd'
import {
  MailOutlined,
  ClockCircleOutlined,
  EditOutlined,
  LikeOutlined,
  DislikeOutlined,
  CopyOutlined,
  CheckCircleOutlined,
  StopOutlined,
  SyncOutlined,
} from '@ant-design/icons'
import { brandNavy, brandOrange, accentTintBorder } from './tagStyles.js'
import { emailStepIndexInSequence } from './lib/sequenceStepIndex.js'

const { Text } = Typography
const { TextArea } = Input

const actionIconStyle = { cursor: 'pointer' }

async function copyEmailToClipboard(subject, body) {
  const subjectLine = String(subject || '').trim()
  const bodyText = String(body || '').trim()
  const text = subjectLine ? `Subject: ${subjectLine}\n\n${bodyText}` : bodyText
  if (!text.trim()) {
    message.warning('Nothing to copy')
    return
  }
  try {
    await navigator.clipboard.writeText(text)
    message.success('Copied to clipboard')
  } catch {
    message.error('Could not copy to clipboard')
  }
}

const iconBadgeStyle = {
  display: 'flex',
  flexShrink: 0,
  alignItems: 'center',
  justifyContent: 'center',
  width: 28,
  height: 28,
  borderRadius: '50%',
}

function stepStatusLabel(state, stepIndex) {
  if (!state) return null
  const n = state.totalRecipients || 0
  const sent = state.sentCount || 0
  if (state.status === 'sent') {
    return n > 1 ? `Sent to ${sent}/${n}` : 'Sent'
  }
  if (state.status === 'partial') return `Sent ${sent}/${n} · rest queued`
  if (state.status === 'pending') return 'Scheduled'
  if (state.status === 'cancelled') return 'Cancelled'
  if (state.status === 'failed') return 'Send failed'
  return null
}

function MailIcon({ status }) {
  const style = { ...iconBadgeStyle }
  let icon = <MailOutlined style={{ color: '#fff', fontSize: 14 }} />
  if (status === 'sent') {
    style.background = '#52c41a'
    icon = <CheckCircleOutlined style={{ color: '#fff', fontSize: 15 }} />
  } else if (status === 'partial') {
    style.background = brandOrange
    icon = <SyncOutlined style={{ color: '#fff', fontSize: 14 }} />
  } else if (status === 'pending') {
    style.background = brandOrange
  } else if (status === 'cancelled' || status === 'failed') {
    style.background = '#d9d9d9'
    icon = <StopOutlined style={{ color: '#595959', fontSize: 13 }} />
  } else {
    style.background = brandOrange
  }
  return <div style={style}>{icon}</div>
}

function WaitIcon() {
  return (
    <div style={{ ...iconBadgeStyle, background: '#fff', marginTop: 24 }}>
      <ClockCircleOutlined style={{ color: brandNavy, fontSize: 16 }} />
    </div>
  )
}

function EmailCard({ subject, body, disabled, sendState, onSave }) {
  const [editing, setEditing] = useState(false)
  const [draftSubject, setDraftSubject] = useState(subject || '')
  const [draftBody, setDraftBody] = useState(body || '')
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!editing) {
      setDraftSubject(subject || '')
      setDraftBody(body || '')
    }
  }, [subject, body, editing])

  const statusLabel = stepStatusLabel(sendState)

  const startEdit = () => {
    if (disabled) return
    setDraftSubject(subject || '')
    setDraftBody(body || '')
    setEditing(true)
  }

  const cancelEdit = () => {
    setDraftSubject(subject || '')
    setDraftBody(body || '')
    setEditing(false)
  }

  const saveEdit = async () => {
    const nextSubject = draftSubject.trim()
    const nextBody = draftBody
    if (!nextSubject) {
      message.warning('Subject is required')
      return
    }
    if (!String(nextBody || '').trim()) {
      message.warning('Body is required')
      return
    }
    setSaving(true)
    try {
      await onSave?.({ subject: nextSubject, body: nextBody })
      setEditing(false)
      message.success('Email updated')
    } catch (err) {
      message.error(err?.message || 'Failed to save email')
    } finally {
      setSaving(false)
    }
  }

  const locked = disabled || ['sent', 'cancelled', 'failed'].includes(sendState?.status)

  return (
    <Card
      size="small"
      className={`sequence-timeline__email${sendState?.status === 'sent' ? ' sequence-timeline__email--sent' : ''}`}
      style={{ width: 420, border: `1px solid ${accentTintBorder}` }}
    >
      {statusLabel ? (
        <div className="sequence-timeline__status-row">
          <Tag
            color={
              sendState.status === 'sent'
                ? 'success'
                : sendState.status === 'pending' || sendState.status === 'partial'
                  ? 'processing'
                  : 'default'
            }
          >
            {statusLabel}
          </Tag>
        </div>
      ) : null}
      <Space orientation="vertical" size={8} style={{ width: '100%' }}>
        <div>
          <Text type="secondary" style={{ fontSize: 12 }}>
            Subject
          </Text>
          <div>
            {editing ? (
              <Input
                value={draftSubject}
                onChange={(e) => setDraftSubject(e.target.value)}
                disabled={saving}
                aria-label="Email subject"
              />
            ) : (
              <Text strong>{subject}</Text>
            )}
          </div>
        </div>
        <div>
          <Text type="secondary" style={{ fontSize: 12 }}>
            Body
          </Text>
          <div style={{ whiteSpace: 'pre-line' }}>
            {editing ? (
              <TextArea
                value={draftBody}
                onChange={(e) => setDraftBody(e.target.value)}
                disabled={saving}
                autoSize={{ minRows: 6, maxRows: 16 }}
                aria-label="Email body"
              />
            ) : (
              <Text>{body}</Text>
            )}
          </div>
        </div>
      </Space>
      <div style={{ marginTop: 16 }}>
        {editing ? (
          <Space size={8}>
            <Button type="primary" size="small" loading={saving} onClick={saveEdit}>
              Save
            </Button>
            <Button size="small" disabled={saving} onClick={cancelEdit}>
              Cancel
            </Button>
          </Space>
        ) : (
          <Space size={12} style={{ fontSize: 13 }}>
            <Tooltip
              title={
                locked
                  ? sendState?.status === 'sent'
                    ? 'Already sent'
                    : 'Cannot edit this step'
                  : 'Edit upcoming send'
              }
            >
              <EditOutlined
                style={{ ...actionIconStyle, opacity: locked ? 0.4 : 1, cursor: locked ? 'not-allowed' : 'pointer' }}
                role="button"
                tabIndex={locked ? -1 : 0}
                aria-label="Edit email"
                onClick={startEdit}
                onKeyDown={(e) => {
                  if (locked) return
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault()
                    startEdit()
                  }
                }}
              />
            </Tooltip>
            <Tooltip title="Copy to clipboard">
              <CopyOutlined
                style={actionIconStyle}
                role="button"
                tabIndex={0}
                aria-label="Copy email to clipboard"
                onClick={() => copyEmailToClipboard(subject, body)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault()
                    copyEmailToClipboard(subject, body)
                  }
                }}
              />
            </Tooltip>
            <Tooltip title="Helpful">
              <LikeOutlined style={actionIconStyle} />
            </Tooltip>
            <Tooltip title="Not helpful">
              <DislikeOutlined style={actionIconStyle} />
            </Tooltip>
          </Space>
        )}
      </div>
    </Card>
  )
}

function WaitCard({ days, onChange, disabled }) {
  return (
    <Card size="small" style={{ width: 420 }}>
      <Space size={6} align="center">
        <Text>Wait</Text>
        <InputNumber
          min={1}
          max={30}
          size="small"
          value={days}
          disabled={disabled}
          onChange={onChange}
          style={{ width: 60 }}
        />
        <Text>business days</Text>
      </Space>
    </Card>
  )
}

function stepStateByIndex(liveSteps, stepIndex) {
  if (!Array.isArray(liveSteps)) return null
  return liveSteps.find((row) => Number(row.stepIndex) === stepIndex) || null
}

function nextPendingStepIndex(liveSteps) {
  if (!Array.isArray(liveSteps)) return -1
  const row = liveSteps.find((step) => ['pending', 'partial', 'sending'].includes(step.status))
  return row != null ? Number(row.stepIndex) : -1
}

function sequenceNodesForStepIndex(sequence, targetStepIndex) {
  if (targetStepIndex < 0) return []
  let emailIdx = -1
  for (const node of sequence) {
    if (node.type !== 'email') continue
    emailIdx += 1
    if (emailIdx === targetStepIndex) return [node]
  }
  return []
}

function SequenceTimeline({
  sequence,
  onWaitDaysChange,
  onEmailChange,
  readOnly = false,
  liveSteps = null,
  liveNextOnly = false,
}) {
  const liveMode = Array.isArray(liveSteps) && liveSteps.length > 0
  const nextIndex = liveMode && liveNextOnly ? nextPendingStepIndex(liveSteps) : -1
  const displaySequence =
    liveMode && liveNextOnly ? sequenceNodesForStepIndex(sequence, nextIndex) : sequence

  if (liveMode && liveNextOnly && !displaySequence.length) {
    return (
      <Text type="secondary">
        {nextIndex < 0 && liveSteps.some((s) => s.status === 'sent')
          ? 'No further emails are scheduled for this sequence.'
          : 'No upcoming sequence email is queued yet.'}
      </Text>
    )
  }

  return (
    <Timeline
      items={displaySequence.map((node) => {
        const stepIndex = node.type === 'email' ? emailStepIndexInSequence(sequence, node.key) : -1
        const sendState = stepIndex >= 0 ? stepStateByIndex(liveSteps, stepIndex) : null
        const displaySubject = liveMode && sendState?.subject ? sendState.subject : node.subject
        const displayBody = liveMode && sendState?.body ? sendState.body : node.body
        const emailLocked = readOnly && !liveMode
        const emailEditable =
          !emailLocked && (!liveMode || sendState?.status === 'pending' || sendState?.status === 'partial')

        return {
          key: node.key,
          icon: node.type === 'email' ? <MailIcon status={sendState?.status} /> : <WaitIcon />,
          content:
            node.type === 'email' ? (
              <EmailCard
                subject={displaySubject}
                body={displayBody}
                disabled={!emailEditable}
                sendState={sendState}
                onSave={(patch) => onEmailChange?.(node.key, patch)}
              />
            ) : (
              <WaitCard
                days={node.days}
                disabled={readOnly || liveMode}
                onChange={(value) => onWaitDaysChange?.(node.key, value)}
              />
            ),
        }
      })}
    />
  )
}

export default SequenceTimeline
