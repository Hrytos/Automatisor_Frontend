import { useEffect, useState } from 'react'
import { CheckCircleFilled } from '@ant-design/icons'
import { Typography, Table, Button, Alert, message, Space } from 'antd'
import { approveSignupRequest, listSignupRequests, sendApprovalEmail } from './api/signup.js'

const { Title, Text } = Typography

function SignupRequestsPage({ isActive = true }) {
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
      render: (_, row) => row.full_name || [row.first_name, row.last_name].filter(Boolean).join(' ') || '—',
    },
    {
      title: 'Email',
      key: 'email',
      render: (_, row) => (
        <Space size={6}>
          <span>{row.email}</span>
          {row.email_verified ? (
            <CheckCircleFilled style={{ color: '#52c41a' }} aria-label="Verified email" />
          ) : null}
        </Space>
      ),
    },
    {
      title: 'Organization',
      key: 'org',
      render: (_, row) => row.org?.company_name || '—',
    },
    {
      title: 'Domain',
      key: 'domain',
      render: (_, row) => row.org?.company_domain || '—',
    },
    {
      title: 'Verified',
      key: 'email_verified',
      width: 120,
      render: (_, row) => (row.email_verified ? 'Verified' : 'Not verified'),
    },
    {
      title: 'Status',
      key: 'status',
      width: 120,
      render: (_, row) => (row.access_enabled ? 'Approved' : 'Pending'),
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
    <div>
      <Title level={3} style={{ marginBottom: 4 }}>
        Users
      </Title>
      <Text type="secondary" style={{ display: 'block', marginBottom: 24 }}>
        Approve to enable full app access. Verified signups get a “access ready” email; legacy signups get a
        set-password link. If email fails, you will see a warning — check SES secrets on edge functions.
      </Text>
      {error && <Alert type="error" showIcon title={error} style={{ marginBottom: 16 }} />}
      <Table
        className="app-table-bordered"
        loading={loading}
        columns={columns}
        dataSource={rows}
        rowKey="user_id"
        bordered
        pagination={false}
        locale={{ emptyText: 'No users yet.' }}
      />
    </div>
  )
}

export default SignupRequestsPage
