import { useEffect, useRef, useState } from 'react'
import { Alert, AutoComplete, Input, Select, Space, Spin, Typography } from 'antd'
import { borderGray } from './tagStyles.js'
import {
  EMAIL_FORMALITY,
  EMAIL_LENGTHS,
  EMAIL_TONES,
  EMPTY_EMAIL_SETTINGS,
  getEmailSettings,
  normalizeEmailSettings,
  saveEmailSettings,
} from './api/emailSettings.js'
import { capture } from './lib/analytics.js'

const { Title, Text } = Typography
const { TextArea } = Input

const AUTO = 'Let Automatisor decide'

function Field({ label, hint, children }) {
  return (
    <div>
      <Text strong style={{ display: 'block', marginBottom: hint ? 2 : 8 }}>
        {label}
      </Text>
      {hint ? (
        <Text type="secondary" style={{ display: 'block', fontSize: 13, marginBottom: 8 }}>
          {hint}
        </Text>
      ) : null}
      {children}
    </div>
  )
}

function SettingsGroup({ title, description, children }) {
  return (
    <div style={{ border: `1px solid ${borderGray}`, borderRadius: 8, padding: 20 }}>
      <Text strong style={{ display: 'block', fontSize: 16, color: '#030149' }}>
        {title}
      </Text>
      <Text type="secondary" style={{ display: 'block', fontSize: 13, marginBottom: 16 }}>
        {description}
      </Text>
      <Space orientation="vertical" size={20} style={{ width: '100%' }}>
        {children}
      </Space>
    </div>
  )
}

// Suggestions narrow as the person types; when none match, the list closes.
const matchesTyped = (input, option) =>
  String(option?.value || '').toLowerCase().includes(String(input || '').trim().toLowerCase())

const asOptions = (values) => values.map((value) => ({ value, label: value }))

/** Settings → Email settings: how Automatisor writes your emails. Each person has their own. Saves as you type. */
export default function EmailSettingsSection() {
  const [settings, setSettings] = useState(EMPTY_EMAIL_SETTINGS)
  const [loading, setLoading] = useState(true)
  const [saveState, setSaveState] = useState('idle')
  const [error, setError] = useState('')
  const savedRef = useRef('')

  useEffect(() => {
    getEmailSettings()
      .then((loaded) => {
        savedRef.current = JSON.stringify(normalizeEmailSettings(loaded))
        setSettings(loaded)
      })
      .catch((err) => setError(err.message))
      .finally(() => setLoading(false))
  }, [])

  // Autosave a moment after the last change.
  useEffect(() => {
    if (loading) return undefined
    const snapshot = JSON.stringify(normalizeEmailSettings(settings))
    if (snapshot === savedRef.current) return undefined
    const timer = window.setTimeout(() => {
      setSaveState('saving')
      saveEmailSettings(settings)
        .then(() => {
          savedRef.current = snapshot
          setSaveState('saved')
          setError('')
          capture('email settings saved')
        })
        .catch((err) => {
          setSaveState('error')
          setError(err.message || 'Failed to save email settings')
        })
    }, 800)
    return () => window.clearTimeout(timer)
  }, [settings, loading])

  const set = (field) => (value) => setSettings((prev) => ({ ...prev, [field]: value ?? '' }))
  const setText = (field) => (event) => set(field)(event.target.value)

  return (
    <div style={{ marginTop: 40 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 4 }}>
        <Title level={4} style={{ margin: 0 }}>
          Section 2: Email settings
        </Title>
        <Text type="secondary" style={{ fontSize: 13 }}>
          {saveState === 'saving' ? 'Saving…' : ''}
        </Text>
      </div>
      <Text type="secondary" style={{ display: 'block', marginBottom: 16 }}>
        Your own settings, used for the emails Automatisor drafts for you. Leave anything blank to let Automatisor decide.
      </Text>

      {error ? <Alert type="error" showIcon title={error} style={{ marginBottom: 16 }} /> : null}

      {loading ? (
        <Spin />
      ) : (
        <Space orientation="vertical" size={16} style={{ width: '100%' }}>
          <SettingsGroup
            title="Email context"
            description="These settings help Automatisor write better emails for you."
          >
            <div className="email-settings-row">
              <Field label="Tone">
                <AutoComplete
                  allowClear
                  placeholder={`${AUTO}, or type your own`}
                  value={settings.tone || undefined}
                  onChange={set('tone')}
                  options={asOptions(EMAIL_TONES)}
                  filterOption={matchesTyped}
                  maxLength={120}
                  style={{ width: '100%' }}
                />
              </Field>
              <Field label="Formality">
                <AutoComplete
                  allowClear
                  placeholder={`${AUTO}, or type your own`}
                  value={settings.formality || undefined}
                  onChange={set('formality')}
                  options={asOptions(EMAIL_FORMALITY)}
                  filterOption={matchesTyped}
                  maxLength={120}
                  style={{ width: '100%' }}
                />
              </Field>
              <Field label="Length">
                <Select
                  allowClear
                  placeholder={AUTO}
                  value={settings.length || undefined}
                  onChange={set('length')}
                  options={EMAIL_LENGTHS}
                  style={{ width: '100%' }}
                />
              </Field>
            </div>

            <Field label="Words or phrases to avoid" hint="Type a word or phrase and press Enter.">
              <Select
                mode="tags"
                value={settings.avoidWords}
                onChange={set('avoidWords')}
                placeholder="just checking in, synergy, touch base"
                tokenSeparators={[',']}
                open={false}
                suffixIcon={null}
                style={{ width: '100%' }}
              />
            </Field>

            <Field label="Anything else Automatisor should know">
              <TextArea
                value={settings.otherNotes}
                onChange={setText('otherNotes')}
                placeholder="We never cold-call. Refer security questions to security@yourcompany.com."
                autoSize={{ minRows: 2, maxRows: 6 }}
              />
            </Field>
          </SettingsGroup>

          <SettingsGroup title="Email format" description="How every email opens and closes.">
            <div className="email-settings-row">
              <Field label="Greeting">
                <Input value={settings.greeting} onChange={setText('greeting')} placeholder="Hi {first name}," />
              </Field>
              <Field label="Sign-off">
                <Input value={settings.signOff} onChange={setText('signOff')} placeholder="Best," />
              </Field>
              <Field label="Booking link">
                <Input
                  value={settings.bookingLink}
                  onChange={setText('bookingLink')}
                  placeholder="https://calendly.com/your-name"
                />
              </Field>
            </div>

            <Field label="Signature" hint="Added under the sign-off. Name, title, phone, anything you always include.">
              <TextArea
                value={settings.signature}
                onChange={setText('signature')}
                placeholder={'Alex Morgan\nAccount Executive, Acme Robotics\n+1 555 010 2030'}
                autoSize={{ minRows: 3, maxRows: 6 }}
              />
            </Field>
          </SettingsGroup>
        </Space>
      )}
    </div>
  )
}
