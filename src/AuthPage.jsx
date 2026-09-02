import { useEffect, useState } from 'react'
import { Typography, Input, Button, Alert, Checkbox, Modal, ConfigProvider } from 'antd'
import { MailOutlined, ArrowLeftOutlined, LockOutlined } from '@ant-design/icons'
import iconLogo from './assets/automatisor-logo-short.png'
import wordmarkLogo from './assets/automatisor-wordmark.png'
import { brandNavy, borderGray } from './tagStyles.js'
import { getSession, signInWithPassword, signOut, signUpWithPassword } from './api/auth.js'
import { acceptUserPolicies, lookupUserVerified, refreshCurrentAbmUser } from './lib/abmUser.js'
import { LEGAL_POLICIES } from './legal/policyContent.js'
import PolicyDocument from './legal/PolicyDocument.jsx'

const { Title, Text } = Typography

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const MIN_PASSWORD_LENGTH = 8

const authCardStyle = {
  width: 420,
  background: '#fff',
  border: `1px solid ${borderGray}`,
  borderRadius: 16,
  padding: '44px 40px',
  boxShadow: '0 4px 24px rgba(0, 0, 0, 0.06)',
}

const authTitleStyle = { marginBottom: 8 }
const authSubtitleStyle = { display: 'block', marginBottom: 28 }
const authFormStyle = { display: 'flex', flexDirection: 'column', gap: 24, width: '100%' }
const authActionsStyle = { display: 'flex', flexDirection: 'column', gap: 12, width: '100%' }

function PolicyModal({ policy, open, onClose }) {
  if (!policy) return null
  return (
    <Modal
      title={policy.title}
      open={open}
      onCancel={onClose}
      footer={[
        <Button key="close" type="primary" onClick={onClose}>
          Close
        </Button>,
      ]}
      width={640}
      styles={{ body: { maxHeight: '70vh', overflowY: 'auto', paddingTop: 8 } }}
    >
      <PolicyDocument html={policy.bodyHtml} />
    </Modal>
  )
}

function PolicyLink({ children, onClick }) {
  return (
    <span
      role="button"
      tabIndex={0}
      onClick={(e) => {
        e.preventDefault()
        e.stopPropagation()
        onClick()
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          e.stopPropagation()
          onClick()
        }
      }}
      style={{
        color: brandNavy,
        fontWeight: 500,
        cursor: 'pointer',
        textDecoration: 'underline',
        textUnderlineOffset: 3,
      }}
    >
      {children}
    </span>
  )
}

function PolicyAcceptanceCheckbox({ checked, onChange, onOpenPolicy }) {
  return (
    <Checkbox
      checked={checked}
      onChange={(e) => onChange(e.target.checked)}
      style={{ alignItems: 'flex-start', marginInlineStart: 0, width: '100%', padding: '4px 0' }}
    >
      <span
        style={{
          fontSize: 14,
          lineHeight: 1.65,
          color: 'rgba(0,0,0,0.72)',
          display: 'inline-block',
          paddingTop: 2,
          paddingLeft: 4,
        }}
      >
        By signing up, you agree to the{' '}
        <PolicyLink onClick={() => onOpenPolicy('terms')}>{LEGAL_POLICIES.terms.title}</PolicyLink>,{' '}
        <PolicyLink onClick={() => onOpenPolicy('privacy')}>{LEGAL_POLICIES.privacy.title}</PolicyLink>, and{' '}
        <PolicyLink onClick={() => onOpenPolicy('cookies')}>{LEGAL_POLICIES.cookies.title}</PolicyLink>.
      </span>
    </Checkbox>
  )
}

function AuthPage({ onAuthenticated, initialEmail = '', onAuthInProgressChange }) {
  const [step, setStep] = useState('email')
  const [email, setEmail] = useState(initialEmail)
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [checkingEmail, setCheckingEmail] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState(null)
  const [policiesAccepted, setPoliciesAccepted] = useState(false)
  const [openPolicyId, setOpenPolicyId] = useState(null)

  const openPolicy = openPolicyId ? LEGAL_POLICIES[openPolicyId] : null
  const isSignUp = step === 'signup'
  const passwordReady = password.length >= MIN_PASSWORD_LENGTH
  const confirmReady = !isSignUp || password === confirmPassword
  const canSubmit =
    passwordReady && confirmReady && (!isSignUp || policiesAccepted)

  useEffect(() => {
    if (initialEmail) setEmail(initialEmail)
  }, [initialEmail])

  const finishLogin = (user) => {
    onAuthenticated?.(user)
  }

  const completeAfterSession = async () => {
    const user = await refreshCurrentAbmUser()
    if (user.user_verified) {
      finishLogin(user)
      return
    }
    if (!isSignUp || !policiesAccepted) {
      setError('Please accept the policies to continue.')
      onAuthInProgressChange?.(false)
      return
    }
    const verified = await acceptUserPolicies()
    finishLogin(verified)
  }

  const handleContinueEmail = async () => {
    if (!EMAIL_RE.test(email)) {
      setError('Enter a valid email address.')
      return
    }
    setCheckingEmail(true)
    setError(null)
    try {
      const verified = await lookupUserVerified(email.trim())
      setPoliciesAccepted(false)
      setPassword('')
      setConfirmPassword('')
      setStep(verified === true ? 'signin' : 'signup')
    } catch (err) {
      setError(err.message)
    } finally {
      setCheckingEmail(false)
    }
  }

  const handleSubmitPassword = async () => {
    if (!passwordReady) {
      setError(`Password must be at least ${MIN_PASSWORD_LENGTH} characters.`)
      return
    }
    if (isSignUp && password !== confirmPassword) {
      setError('Passwords do not match.')
      return
    }
    if (isSignUp && !policiesAccepted) {
      setError('Please accept the policies to continue.')
      return
    }

    setSubmitting(true)
    setError(null)
    onAuthInProgressChange?.(true)
    try {
      const existingSession = await getSession()
      if (existingSession) await signOut()
      if (isSignUp) await signUpWithPassword(email.trim(), password)
      else await signInWithPassword(email.trim(), password)
      await completeAfterSession()
    } catch (err) {
      setError(err.message)
      onAuthInProgressChange?.(false)
    } finally {
      setSubmitting(false)
    }
  }

  const handleChangeEmail = () => {
    setStep('email')
    setPassword('')
    setConfirmPassword('')
    setPoliciesAccepted(false)
    setError(null)
  }

  return (
    <ConfigProvider
      theme={{
        components: {
          Checkbox: {
            colorPrimary: brandNavy,
            colorPrimaryHover: '#1A1766',
          },
        },
      }}
    >
      <div
        style={{
          minHeight: '100vh',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          background: '#FAFAF8',
        }}
      >
        <div style={authCardStyle}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 32 }}>
            <img src={iconLogo} alt="Automatisor" style={{ height: 28 }} />
            <img src={wordmarkLogo} alt="automatisor" style={{ height: 18 }} />
          </div>

          {step === 'email' && (
            <>
              <Title level={4} style={authTitleStyle}>
                Log in
              </Title>
              <Text type="secondary" style={authSubtitleStyle}>
                Enter your work email to continue.
              </Text>
              <div style={authFormStyle}>
                <Input
                  size="large"
                  prefix={<MailOutlined style={{ color: 'rgba(0,0,0,0.35)' }} />}
                  placeholder="you@company.com"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  onPressEnter={handleContinueEmail}
                  autoFocus
                />
                {error && <Alert type="error" showIcon title={error} />}
                <Button type="primary" size="large" block loading={checkingEmail} onClick={handleContinueEmail}>
                  Continue
                </Button>
              </div>
            </>
          )}

          {(step === 'signup' || step === 'signin') && (
            <>
              <Title level={4} style={authTitleStyle}>
                {isSignUp ? 'Create your password' : 'Enter your password'}
              </Title>
              <Text type="secondary" style={authSubtitleStyle}>
                {isSignUp ? (
                  <>
                    Create a password for <Text strong>{email}</Text>.
                  </>
                ) : (
                  <>
                    Sign in as <Text strong>{email}</Text>.
                  </>
                )}
              </Text>
              <div style={authFormStyle}>
                <Input.Password
                  size="large"
                  prefix={<LockOutlined style={{ color: 'rgba(0,0,0,0.35)' }} />}
                  placeholder="Password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  onPressEnter={handleSubmitPassword}
                  autoFocus
                />
                {isSignUp && (
                  <Input.Password
                    size="large"
                    prefix={<LockOutlined style={{ color: 'rgba(0,0,0,0.35)' }} />}
                    placeholder="Confirm password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    onPressEnter={handleSubmitPassword}
                  />
                )}
                {isSignUp && (
                  <PolicyAcceptanceCheckbox
                    checked={policiesAccepted}
                    onChange={setPoliciesAccepted}
                    onOpenPolicy={setOpenPolicyId}
                  />
                )}
                <div style={authActionsStyle}>
                  {error && <Alert type="error" showIcon title={error} />}
                  <Button
                    type="primary"
                    size="large"
                    block
                    loading={submitting}
                    disabled={!canSubmit}
                    onClick={handleSubmitPassword}
                  >
                    {isSignUp ? 'Sign up' : 'Sign in'}
                  </Button>
                  <Button
                    type="link"
                    icon={<ArrowLeftOutlined />}
                    style={{ color: brandNavy, paddingLeft: 0, marginTop: 4 }}
                    onClick={handleChangeEmail}
                  >
                    Use a different email
                  </Button>
                </div>
              </div>
            </>
          )}

          <PolicyModal policy={openPolicy} open={!!openPolicy} onClose={() => setOpenPolicyId(null)} />
        </div>
      </div>
    </ConfigProvider>
  )
}

export default AuthPage
