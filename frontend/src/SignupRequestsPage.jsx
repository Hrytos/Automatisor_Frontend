import { useEffect, useState } from 'react'
import { CheckCircleFilled } from '@ant-design/icons'
import { Typography, Table, Button, Alert, message } from 'antd'
import { approveSignupRequest, listSignupRequests, sendApprovalEmail } from './api/signup.js'

const { Title, Text } = Typography

function SignupRequestsPage({ isActive = true, embedded = false }) {
  const [rows, setRows] = useState([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState(null)
  const [approvingId, setApprovingId] = useState(null)
  const [resendingId, setResendingId] = useState(null)

  const load = async () => {
    setLoading(true)
    setError(null)
    try {
      setRows(await listSignupRequests())
    } catch (err) {
      setError(err.message || 'Failed to load users')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    if (!isActive) return undefined
    load()
    return undefined
  }, [isActive])

  const handleResendEmail = async (row) => {
    setResendingId(row.user_id)
    try {
      await sendApprovalEmail(row.user_id)
      message.success(`Email sent to ${row.email}`)
    } catch (err) {
      message.error(err.message || 'Failed to send email')
    } finally {
      setResendingId(null)
    }
  }

  const handleApprove = async (row) => {
    setApprovingId(row.user_id)
    try {
      const result = await approveSignupRequest(row.user_id)
      if (result?.emailWarning) {
        message.warning(`Approved ${row.email}, but the email failed: ${result.emailWarning}`)
      } else {
        message.success(`Approved ${row.email}`)
      }
      await load()
    } catch (err) {
      message.error(err.message || 'Failed to approve request')
    } finally {
      setApprovingId(null)
    }
  }

  const columns = [
    {
      title: 'Name',
      key: 'name',
      width: 160,
      ellipsis: true,
      render: (_, row) => row.full_name || [row.first_name, row.last_name].filter(Boolean).join(' ') || '—',
    },
    {
      title: 'Email',
      key: 'email',
      ellipsis: true,
      render: (_, row) => (
        <span className="signup-requests__email">
          <span className="signup-requests__email-text">{row.email}</span>
          {row.email_verified ? (
            <CheckCircleFilled style={{ color: '#52c41a', flexShrink: 0 }} aria-label="Verified email" />
          ) : null}
        </span>
      ),
    },
    {
      title: 'Organization',
      key: 'org',
      width: 160,
      ellipsis: true,
      render: (_, row) => row.org?.company_name || '—',
    },
    {
      title: 'Domain',
      key: 'domain',
      width: 150,
      ellipsis: true,
      render: (_, row) => row.org?.company_domain || '—',
    },
    {
      title: 'Verified',
      key: 'email_verified',
      width: 130,
      render: (_, row) => (
        <span className="signup-requests__nowrap">{row.email_verified ? 'Verified' : 'Not verified'}</span>
      ),
    },
    {
      title: 'Status',
      key: 'status',
      width: 110,
      render: (_, row) => (
        <span className="signup-requests__nowrap">{row.access_enabled ? 'Approved' : 'Pending'}</span>
      ),
    },
    {
      title: '',
      key: 'action',
      width: 180,
      render: (_, row) =>
        row.access_enabled ? (
          <Button
            size="small"
            loading={resendingId === row.user_id}
            onClick={() => handleResendEmail(row)}
          >
            Resend email
          </Button>
        ) : (
          <Button
            type="primary"
            size="small"
            loading={approvingId === row.user_id}
            onClick={() => handleApprove(row)}
          >
            Approve
          </Button>
        ),
    },
  ]

  return (
    <div className="signup-requests">
      {embedded ? null : (
        <>
          <Title level={3} style={{ marginBottom: 4 }}>
            Users
          </Title>
          <Text type="secondary" style={{ display: 'block', marginBottom: 24 }}>
            Approve to enable full app access. Verified signups get a “access ready” email; legacy signups get a
            set-password link. If email fails, you will see a warning — check SES secrets on edge functions.
          </Text>
        </>
      )}
      {error && <Alert type="error" showIcon title={error} style={{ marginBottom: 16 }} />}
      <Table
        className="app-table-bordered signup-requests__table"
        loading={loading}
        columns={columns}
        dataSource={rows}
        rowKey="user_id"
        bordered
        pagination={false}
        scroll={{ x: 980 }}
        locale={{ emptyText: 'No users yet.' }}
      />
    </div>
  )
}

export default SignupRequestsPage
