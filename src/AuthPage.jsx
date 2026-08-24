import { useEffect, useState } from 'react'
import { Typography, Input, Button, Alert, Space, Checkbox, Modal, ConfigProvider } from 'antd'
import { MailOutlined, ArrowLeftOutlined } from '@ant-design/icons'
import iconLogo from './assets/automatisor-logo-short.png'
import wordmarkLogo from './assets/automatisor-wordmark.png'
import { brandNavy, borderGray } from './tagStyles.js'
import { sendOtp, verifyOtp, getSession } from './api/auth.js'
import { acceptUserPolicies, lookupUserVerified, refreshCurrentAbmUser } from './lib/abmUser.js'
import { LEGAL_POLICIES } from './legal/policyContent.js'
import PolicyDocument from './legal/PolicyDocument.jsx'

const { Title, Text } = Typography

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

const authCardStyle = {
  width: 420,
  background: '#fff',
  border: `1px solid ${borderGray}`,
  borderRadius: 16,
  padding: '40px 36px',
  boxShadow: '0 4px 24px rgba(0, 0, 0, 0.06)',
}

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

function PolicyCheckbox({ policy, checked, onChange, onOpenPolicy }) {
  return (
    <Checkbox
      checked={checked}
      onChange={(e) => onChange(e.target.checked)}
      style={{ alignItems: 'flex-start', marginInlineStart: 0 }}
    >
      <span style={{ fontSize: 13, lineHeight: 1.55, color: 'rgba(0,0,0,0.72)' }}>
        I agree to the <PolicyLink onClick={() => onOpenPolicy(policy.id)}>{policy.title}</PolicyLink>
      </span>
    </Checkbox>
  )
}

function PolicyCheckboxes({ termsAccepted, privacyAccepted, cookiesAccepted, onTermsChange, onPrivacyChange, onCookiesChange, onOpenPolicy }) {
  return (
    <Space orientation="vertical" size={12} style={{ width: '100%' }}>
      <PolicyCheckbox
        policy={LEGAL_POLICIES.terms}
        checked={termsAccepted}
        onChange={onTermsChange}
        onOpenPolicy={onOpenPolicy}
      />
      <PolicyCheckbox
        policy={LEGAL_POLICIES.privacy}
        checked={privacyAccepted}
        onChange={onPrivacyChange}
        onOpenPolicy={onOpenPolicy}
      />
      <PolicyCheckbox
        policy={LEGAL_POLICIES.cookies}
        checked={cookiesAccepted}
        onChange={onCookiesChange}
        onOpenPolicy={onOpenPolicy}
      />
    </Space>
  )
}

function AuthPage({ onAuthenticated, initialEmail = '', onAuthInProgressChange }) {
  const [step, setStep] = useState('email')
  const [email, setEmail] = useState(initialEmail)
  const [otp, setOtp] = useState('')
  const [sending, setSending] = useState(false)
  const [verifying, setVerifying] = useState(false)
  const [error, setError] = useState(null)
  const [termsAccepted, setTermsAccepted] = useState(false)
  const [privacyAccepted, setPrivacyAccepted] = useState(false)
  const [cookiesAccepted, setCookiesAccepted] = useState(false)
  const [openPolicyId, setOpenPolicyId] = useState(null)
  const [policiesRequired, setPoliciesRequired] = useState(false)

  const allPoliciesAccepted = termsAccepted && privacyAccepted && cookiesAccepted
  const openPolicy = openPolicyId ? LEGAL_POLICIES[openPolicyId] : null
  const otpReady = otp.length === 6
  const canContinue = otpReady && (!policiesRequired || allPoliciesAccepted)
  const policyCheckboxProps = {
    termsAccepted,
    privacyAccepted,
    cookiesAccepted,
    onTermsChange: setTermsAccepted,
    onPrivacyChange: setPrivacyAccepted,
    onCookiesChange: setCookiesAccepted,
    onOpenPolicy: setOpenPolicyId,
  }

  useEffect(() => {
    if (initialEmail) setEmail(initialEmail)
  }, [initialEmail])

  const finishLogin = (user) => {
    onAuthenticated?.(user)
  }

  const handleSendOtp = async () => {
    if (!EMAIL_RE.test(email)) {
      setError('Enter a valid email address.')
      return
    }
    setSending(true)
    setError(null)
    try {
      const verified = await lookupUserVerified(email.trim())
      setPoliciesRequired(verified === false)
      setTermsAccepted(false)
      setPrivacyAccepted(false)
      setCookiesAccepted(false)
      await sendOtp(email.trim())
      setStep('otp')
    } catch (err) {
      setError(err.message)
    } finally {
      setSending(false)
    }
  }

  const handleContinue = async () => {
    if (!otpReady) {
      setError('Enter the 6-digit code sent to your email.')
      return
    }

    setVerifying(true)
    setError(null)
    onAuthInProgressChange?.(true)
    try {
      const existingSession = await getSession()
      if (!existingSession) {
        await verifyOtp(email.trim(), otp)
      }

      const user = await refreshCurrentAbmUser()
      if (user.user_verified) {
        finishLogin(user)
        return
      }

      if (!allPoliciesAccepted) {
        setPoliciesRequired(true)
        setError('Please accept all policies to continue.')
        onAuthInProgressChange?.(false)
        return
      }
      const verified = await acceptUserPolicies()
      finishLogin(verified)
    } catch (err) {
      setError(err.message)
      onAuthInProgressChange?.(false)
    } finally {
      setVerifying(false)
    }
  }

  const handleChangeEmail = () => {
    setStep('email')
    setOtp('')
    setPoliciesRequired(false)
    setTermsAccepted(false)
    setPrivacyAccepted(false)
    setCookiesAccepted(false)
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
              <Title level={4} style={{ marginBottom: 4 }}>
                Log in
              </Title>
              <Text type="secondary" style={{ display: 'block', marginBottom: 24 }}>
                Enter your work email to receive a one-time login code.
              </Text>
              <Space orientation="vertical" size={16} style={{ width: '100%' }}>
                <Input
                  size="large"
                  prefix={<MailOutlined style={{ color: 'rgba(0,0,0,0.35)' }} />}
                  placeholder="you@company.com"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  onPressEnter={handleSendOtp}
                  autoFocus
                />
                {error && <Alert type="error" showIcon title={error} />}
                <Button type="primary" size="large" block loading={sending} onClick={handleSendOtp}>
                  Send code
                </Button>
              </Space>
            </>
          )}

          {step === 'otp' && (
            <>
              <Title level={4} style={{ marginBottom: 4 }}>
                Enter your code
              </Title>
              <Text type="secondary" style={{ display: 'block', marginBottom: 24 }}>
                We sent a 6-digit code to <Text strong>{email}</Text>.
              </Text>
              <Space orientation="vertical" size={16} style={{ width: '100%' }}>
                <Input.OTP
                  length={6}
                  value={otp}
                  onChange={setOtp}
                  onInput={() => setError(null)}
                  style={{ width: '100%' }}
                />
                {policiesRequired && <PolicyCheckboxes {...policyCheckboxProps} />}
                {error && <Alert type="error" showIcon title={error} />}
                <Button
                  type="primary"
                  size="large"
                  block
                  loading={verifying}
                  disabled={!canContinue}
                  onClick={handleContinue}
                >
                  Continue
                </Button>
                <Button
                  type="link"
                  icon={<ArrowLeftOutlined />}
                  style={{ color: brandNavy, paddingLeft: 0 }}
                  onClick={handleChangeEmail}
                >
                  Use a different email
                </Button>
              </Space>
            </>
          )}

          <PolicyModal policy={openPolicy} open={!!openPolicy} onClose={() => setOpenPolicyId(null)} />
        </div>
      </div>
    </ConfigProvider>
  )
}

export default AuthPage
