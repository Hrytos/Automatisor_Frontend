import { useState } from 'react'
import { Typography, Input, Button, Alert, Space } from 'antd'
import { MailOutlined, ArrowLeftOutlined } from '@ant-design/icons'
import iconLogo from './assets/automatisor-logo-short.png'
import wordmarkLogo from './assets/automatisor-wordmark.png'
import { brandNavy, borderGray } from './tagStyles.js'
import { sendOtp, verifyOtp } from './api/auth.js'

const { Title, Text } = Typography

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

function AuthPage({ onAuthenticated }) {
  const [step, setStep] = useState('email')
  const [email, setEmail] = useState('')
  const [otp, setOtp] = useState('')
  const [sending, setSending] = useState(false)
  const [verifying, setVerifying] = useState(false)
  const [error, setError] = useState(null)

  const handleSendOtp = async () => {
    if (!EMAIL_RE.test(email)) {
      setError('Enter a valid email address.')
      return
    }
    setSending(true)
    setError(null)
    try {
      await sendOtp(email.trim())
      setStep('otp')
    } catch (err) {
      setError(err.message)
    } finally {
      setSending(false)
    }
  }

  const handleVerifyOtp = async () => {
    if (otp.length !== 6) {
      setError('Enter the 6-digit code sent to your email.')
      return
    }
    setVerifying(true)
    setError(null)
    try {
      const session = await verifyOtp(email.trim(), otp)
      onAuthenticated?.(session)
    } catch (err) {
      setError(err.message)
    } finally {
      setVerifying(false)
    }
  }

  const handleChangeEmail = () => {
    setStep('email')
    setOtp('')
    setError(null)
  }

  return (
    <div
      style={{
        minHeight: '100vh',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        background: '#FAFAF8',
      }}
    >
      <div
        style={{
          width: 380,
          background: '#fff',
          border: `1px solid ${borderGray}`,
          borderRadius: 16,
          padding: '40px 36px',
          boxShadow: '0 4px 24px rgba(0, 0, 0, 0.06)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 32 }}>
          <img src={iconLogo} alt="Automatisor" style={{ height: 28 }} />
          <img src={wordmarkLogo} alt="automatisor" style={{ height: 18 }} />
        </div>

        {step === 'email' ? (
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
        ) : (
          <>
            <Title level={4} style={{ marginBottom: 4 }}>
              Enter your code
            </Title>
            <Text type="secondary" style={{ display: 'block', marginBottom: 24 }}>
              We sent a 6-digit code to <Text strong>{email}</Text>.
            </Text>
            <Space orientation="vertical" size={16} style={{ width: '100%' }}>
              <Input.OTP length={6} value={otp} onChange={setOtp} onInput={() => setError(null)} style={{ width: '100%' }} />
              {error && <Alert type="error" showIcon title={error} />}
              <Button type="primary" size="large" block loading={verifying} onClick={handleVerifyOtp}>
                Verify and continue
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
      </div>
    </div>
  )
}

export default AuthPage
