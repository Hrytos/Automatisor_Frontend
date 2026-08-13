<<<<<<< HEAD
import { useState } from 'react'
import { Typography, Table, Select, Avatar, Space, Tooltip, Button, Tag } from 'antd'
import { LinkedinFilled, StarOutlined, StarFilled, SyncOutlined } from '@ant-design/icons'
=======
import { useCallback, useEffect, useState } from 'react'
import { Typography, Table, Select, Avatar, Space, Tooltip, Button, Spin, Alert } from 'antd'
import { LinkedinFilled, StarOutlined, StarFilled, UserAddOutlined, SyncOutlined } from '@ant-design/icons'
>>>>>>> 8293ed388aea797d244d886f418ee6f81874c890
import { brandOrange } from './tagStyles.js'
import { listPeopleDirectory, updatePerson } from './api/people.js'
import AddPeopleModal from './AddPeopleModal.jsx'

const { Title, Text } = Typography

const DEPARTMENT_OPTIONS = [
  'Fulfillment',
  'Distribution',
  'Operations',
  'Supply Chain',
  'IT',
  'Transportation',
  'HR',
  'C-Suite',
  'Others',
]

const SENIORITY_OPTIONS = ['C-Suite', 'Functional Leadership', 'Mid-level Management', 'Execution']

function PersonActions() {
  const [starred, setStarred] = useState(false)

  return (
    <Space size={14} style={{ fontSize: 16 }}>
      <Tooltip title="Star">
        {starred ? (
          <StarFilled style={{ cursor: 'pointer', color: brandOrange }} onClick={() => setStarred(false)} />
        ) : (
          <StarOutlined style={{ cursor: 'pointer' }} onClick={() => setStarred(true)} />
        )}
      </Tooltip>
    </Space>
  )
}

<<<<<<< HEAD
function PeoplePage({ filter, onClearFilter }) {
=======
function PeoplePage() {
  const [people, setPeople] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
>>>>>>> 8293ed388aea797d244d886f418ee6f81874c890
  const [addPeopleOpen, setAddPeopleOpen] = useState(false)
  const [pulling, setPulling] = useState(false)

  const loadPeople = useCallback(async () => {
    const rows = await listPeopleDirectory()
    setPeople(rows)
  }, [])

  useEffect(() => {
    setLoading(true)
    setError(null)
    loadPeople()
      .catch((err) => {
        console.error('Failed to load people directory', err)
        setError(err.message || 'Failed to load people')
      })
      .finally(() => setLoading(false))
  }, [loadPeople])

  const updateRow = async (rowKey, patch) => {
    const row = people.find((p) => p.key === rowKey)
    if (!row) return
    setPeople((prev) => prev.map((p) => (p.key === rowKey ? { ...p, ...patch } : p)))
    try {
      await updatePerson(row.accountId, row.personKey, patch)
    } catch (err) {
      console.error('Failed to update person', err)
      await loadPeople()
    }
  }

  const handlePullFromCrm = () => {
    setPulling(true)
    setTimeout(() => setPulling(false), 2000)
  }

  const filteredPeople = filter?.accountName
    ? peopleDirectory.filter((person) => person.account.name === filter.accountName)
    : peopleDirectory

  const columns = [
    {
      title: 'Name',
      dataIndex: 'name',
      key: 'name',
      render: (name, row) => (
        <Space size={6} style={{ whiteSpace: 'nowrap' }}>
          <Text>{name}</Text>
          {row.linkedinUrl && (
            <LinkedinFilled
              style={{ color: '#0a66c2', cursor: 'pointer' }}
              onClick={() => window.open(row.linkedinUrl, '_blank', 'noopener,noreferrer')}
            />
          )}
        </Space>
      ),
    },
    { title: 'Designation', dataIndex: 'designation', key: 'designation' },
    { title: 'Location', dataIndex: 'location', key: 'location' },
    {
      title: 'Account',
      dataIndex: 'account',
      key: 'account',
      render: (account) => (
        <Space size={8} align="center">
          {account?.logo ? (
            <Avatar src={account.logo} shape="square" size={24} />
          ) : (
            <Avatar shape="square" size={24}>
              {(account?.name || '?').charAt(0)}
            </Avatar>
          )}
          <span>{account?.name}</span>
        </Space>
      ),
    },
    {
      title: 'Cohorts',
      dataIndex: 'cohorts',
      key: 'cohorts',
      render: (cohorts) => (cohorts > 0 ? cohorts : '-'),
    },
    {
      title: 'Department',
      key: 'department',
      render: (_, row) => (
        <Select
          value={row.department}
          size="small"
          style={{ width: 160 }}
          options={DEPARTMENT_OPTIONS.map((option) => ({ value: option, label: option }))}
          onChange={(value) => updateRow(row.key, { department: value })}
        />
      ),
    },
    {
      title: 'Seniority',
      key: 'seniority',
      render: (_, row) => (
        <Select
          value={row.seniority}
          size="small"
          style={{ width: 180 }}
          options={SENIORITY_OPTIONS.map((option) => ({ value: option, label: option }))}
          onChange={(value) => updateRow(row.key, { seniority: value })}
        />
      ),
    },
    {
      title: 'Actions',
      key: 'actions',
      render: () => <PersonActions />,
    },
  ]

  return (
    <div>
      <Title level={3} style={{ marginBottom: 4 }}>
        People
      </Title>
      <Text type="secondary" style={{ display: 'block', marginBottom: 24, maxWidth: 720 }}>
        Track and manage all key people or contacts here
      </Text>
      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 12, marginBottom: 12 }}>
        <Button
          type="primary"
          icon={!pulling ? <SyncOutlined /> : undefined}
          loading={pulling}
          onClick={handlePullFromCrm}
          style={{ width: 150 }}
        >
          {pulling ? 'Pulling' : 'Pull from CRM'}
        </Button>
        <Button type="primary" onClick={() => setAddPeopleOpen(true)}>
          + Add People
        </Button>
      </div>
<<<<<<< HEAD
      {filter && (
        <Space size={8} wrap style={{ marginBottom: 12 }}>
          {filter.accountName && (
            <Tag color="blue" closable onClose={onClearFilter}>
              Account: {filter.accountName}
            </Tag>
          )}
          {filter.segments?.map((segment) => (
            <Tag key={segment} color="blue" closable onClose={onClearFilter}>
              ICP Segment: {segment}
            </Tag>
          ))}
        </Space>
      )}
      <Table
        className="app-table-bordered"
        columns={columns}
        dataSource={filteredPeople}
        rowKey="key"
        pagination={false}
        bordered
=======
      {loading ? (
        <Spin />
      ) : error ? (
        <Alert type="error" showIcon title={error} />
      ) : (
        <Table
          className="app-table-bordered"
          columns={columns}
          dataSource={people}
          rowKey="key"
          pagination={false}
          bordered
          locale={{ emptyText: 'No people yet. Add people to an account to see them here.' }}
        />
      )}
      <AddPeopleModal
        open={addPeopleOpen}
        onClose={() => setAddPeopleOpen(false)}
        onAdded={() => loadPeople()}
>>>>>>> 8293ed388aea797d244d886f418ee6f81874c890
      />
    </div>
  )
}

export default PeoplePage
