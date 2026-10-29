import { useEffect, useMemo, useState } from 'react'
import { Avatar, Select, Tag, Typography } from 'antd'
import {
  CheckCircleFilled,
  ExclamationCircleFilled,
  MailOutlined,
} from '@ant-design/icons'
import { listChatShareCandidates } from '../api/teamMembers.js'
import { workEmailError } from '../lib/workEmail.js'
import { brandNavy, chatBubbleTint } from '../tagStyles.js'

const { Text } = Typography

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

function initials(person) {
  const source = person.name || person.email
  const parts = source.split(/[\s@.]+/).filter(Boolean)
  return (parts[0]?.[0] || '?').toUpperCase() + (parts.length > 1 && person.name ? parts[1][0].toUpperCase() : '')
}

export function PersonAvatar({ person, size = 28 }) {
  return (
    <Avatar size={size} style={{ background: chatBubbleTint, color: brandNavy, fontSize: size * 0.4, flex: 'none' }}>
      {initials(person)}
    </Avatar>
  )
}

/**
 * Pick teammates from a list, or type a new work email to invite.
 * `value` is an array of lowercase emails.
 */
export function RecipientPicker({ sessionId, value, onChange, disabled }) {
  const [people, setPeople] = useState([])
  const [loading, setLoading] = useState(false)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    listChatShareCandidates(sessionId)
      .then((rows) => {
        if (!cancelled) setPeople(rows)
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [sessionId])

  const byEmail = useMemo(() => new Map(people.map((person) => [person.email, person])), [people])

  const options = useMemo(
    () =>
      people.map((person) => ({
        value: person.email,
        search: `${person.name} ${person.email}`.toLowerCase(),
        person,
      })),
    [people],
  )

  const handleChange = (next) => {
    const cleaned = [...new Set((next || []).map((item) => String(item).trim().toLowerCase()).filter(Boolean))]
    onChange(cleaned)
  }

  return (
    <Select
      mode="tags"
      value={value}
      onChange={handleChange}
      options={options}
      loading={loading}
      disabled={disabled}
      style={{ width: '100%' }}
      size="large"
      classNames={{ popup: { root: 'recipient-picker-dropdown' } }}
      placeholder={people.length ? 'Pick teammates or type a work email' : 'Type work emails, e.g. nina@company.com'}
      tokenSeparators={[',', ' ', ';', '\n']}
      maxTagCount="responsive"
      filterOption={(input, option) => String(option?.search || '').includes(input.trim().toLowerCase())}
      notFoundContent={<Text type="secondary">Type a work email to invite someone new</Text>}
      optionRender={(option) => {
        const person = option.data?.person
        // Tags mode adds a row for whatever is being typed; it has no teammate attached.
        if (!person) {
          const typed = String(option.value ?? option.label ?? '').trim()
          return (
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <Avatar size={28} icon={<MailOutlined />} style={{ background: chatBubbleTint, color: brandNavy, flex: 'none' }} />
              <div style={{ minWidth: 0, lineHeight: 1.25 }}>
                <div style={{ fontWeight: 500 }}>{typed}</div>
                <Text type="secondary" style={{ fontSize: 12 }}>
                  Invite this email
                </Text>
              </div>
            </div>
          )
        }
        return (
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <PersonAvatar person={person} />
            <div style={{ minWidth: 0, lineHeight: 1.25 }}>
              <div style={{ fontWeight: 500 }}>{person.name || person.email}</div>
              {person.name ? (
                <Text type="secondary" style={{ fontSize: 12 }}>
                  {person.email}
                </Text>
              ) : null}
            </div>
          </div>
        )
      }}
      tagRender={({ value: email, closable, onClose }) => {
        const person = byEmail.get(email)
        const invalid = !person && (!EMAIL_RE.test(email) || Boolean(workEmailError(email)))
        return (
          <Tag
            closable={closable && !disabled}
            onClose={onClose}
            color={invalid ? 'error' : undefined}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              margin: '2px 4px 2px 0',
              padding: '2px 8px',
              borderRadius: 999,
              background: invalid ? undefined : '#EDEEF2',
              borderColor: invalid ? undefined : '#D5D7DD',
              color: invalid ? undefined : 'rgba(0,0,0,0.85)',
            }}
          >
            {person ? <PersonAvatar person={person} size={18} /> : <MailOutlined />}
            {person?.name || email}
          </Tag>
        )
      }}
    />
  )
}

const OK = new Set(['granted', 'granted_email_failed', 'invited', 'invited_email_failed'])

/** Per-person outcome list shown after submitting. `copy` maps status → sentence. */
export function RecipientResults({ results, copy }) {
  if (!results?.length) return null
  return (
    <div style={{ marginTop: 16, display: 'flex', flexDirection: 'column', gap: 8 }}>
      {results.map((row) => {
        const ok = OK.has(row.status)
        return (
          <div key={`${row.email}-${row.status}`} style={{ display: 'flex', gap: 10, alignItems: 'flex-start' }}>
            {ok ? (
              <CheckCircleFilled style={{ color: '#52c41a', marginTop: 4 }} />
            ) : (
              <ExclamationCircleFilled style={{ color: '#faad14', marginTop: 4 }} />
            )}
            <div style={{ lineHeight: 1.35 }}>
              <Text strong>{row.email}</Text>
              <Text type="secondary" style={{ display: 'block', fontSize: 12 }}>
                {copy[row.status] || row.status}
              </Text>
            </div>
          </div>
        )
      })}
    </div>
  )
}
