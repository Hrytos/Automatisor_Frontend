import { useEffect, useState } from 'react'
import { Card, Timeline, InputNumber, Space, Tooltip, Typography, message, Input, Button } from 'antd'
import {
  MailOutlined,
  ClockCircleOutlined,
  EditOutlined,
  LikeOutlined,
  DislikeOutlined,
  CopyOutlined,
} from '@ant-design/icons'
import { brandNavy, brandOrange, accentTintBorder } from './tagStyles.js'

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

function MailIcon() {
  return (
    <div style={{ ...iconBadgeStyle, background: brandOrange }}>
      <MailOutlined style={{ color: '#fff', fontSize: 14 }} />
    </div>
  )
}

function WaitIcon() {
  return (
    <div style={{ ...iconBadgeStyle, background: '#fff', marginTop: 24 }}>
      <ClockCircleOutlined style={{ color: brandNavy, fontSize: 16 }} />
    </div>
  )
}

function EmailCard({ subject, body, disabled, onSave }) {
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
    } catch {
      message.error('Failed to save email')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Card size="small" style={{ width: 420, border: `1px solid ${accentTintBorder}` }}>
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
            <Tooltip title={disabled ? 'Cannot edit after launch' : 'Edit'}>
              <EditOutlined
                style={{ ...actionIconStyle, opacity: disabled ? 0.4 : 1, cursor: disabled ? 'not-allowed' : 'pointer' }}
                role="button"
                tabIndex={disabled ? -1 : 0}
                aria-label="Edit email"
                onClick={startEdit}
                onKeyDown={(e) => {
                  if (disabled) return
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

function SequenceTimeline({ sequence, onWaitDaysChange, onEmailChange, readOnly = false }) {
  return (
    <Timeline
      items={sequence.map((node) => ({
        key: node.key,
        icon: node.type === 'email' ? <MailIcon /> : <WaitIcon />,
        content:
          node.type === 'email' ? (
            <EmailCard
              subject={node.subject}
              body={node.body}
              disabled={readOnly}
              onSave={(patch) => onEmailChange?.(node.key, patch)}
            />
          ) : (
            <WaitCard
              days={node.days}
              disabled={readOnly}
              onChange={(value) => onWaitDaysChange(node.key, value)}
            />
          ),
      }))}
    />
  )
}

export default SequenceTimeline
