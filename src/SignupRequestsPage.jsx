import { useEffect, useState } from 'react'
import { Typography, Table, Button, Alert, message } from 'antd'
import { approveSignupRequest, listSignupRequests } from './api/signup.js'

const { Title, Text } = Typography

function SignupRequestsPage() {
  const [rows, setRows] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [approvingId, setApprovingId] = useState(null)

  const load = async () => {
    setLoading(true)
    setError(null)
    try {
      setRows(await listSignupRequests())
    } catch (err) {
      setError(err.message || 'Failed to load signup requests')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    load()
  }, [])

  const handleApprove = async (row) => {
    setApprovingId(row.user_id)
    try {
      const result = await approveSignupRequest(row.user_id)
      if (result?.emailWarning) {
        message.warning(`Approved ${row.email}, but the approval email did not send.`)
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
    { title: 'Email', dataIndex: 'email', key: 'email' },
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
      title: '',
      key: 'action',
      width: 120,
      render: (_, row) => (
        <Button
          type="primary"
          size="small"
          disabled={!row.email_verified}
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
        Signup requests
      </Title>
      <Text type="secondary" style={{ display: 'block', marginBottom: 24 }}>
        Approve after they confirm their email. They get their own team. We email them when access is
        ready.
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
        locale={{ emptyText: 'No pending signup requests.' }}
      />
    </div>
  )
}

export default SignupRequestsPage
