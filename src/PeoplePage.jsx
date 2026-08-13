import { useState } from 'react'
import { Typography, Table, Select, Avatar, Space, Tooltip, Button, Tag } from 'antd'
import { LinkedinFilled, StarOutlined, StarFilled, SyncOutlined } from '@ant-design/icons'
import { brandOrange } from './tagStyles.js'
import { peopleDirectory } from './peopleDirectory.js'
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

function DepartmentCell({ row }) {
  const [department, setDepartment] = useState(row.department)
  return (
    <Select
      value={department}
      size="small"
      style={{ width: 160 }}
      options={DEPARTMENT_OPTIONS.map((option) => ({ value: option, label: option }))}
      onChange={setDepartment}
    />
  )
}

function SeniorityCell({ row }) {
  const [seniority, setSeniority] = useState(row.seniority)
  return (
    <Select
      value={seniority}
      size="small"
      style={{ width: 180 }}
      options={SENIORITY_OPTIONS.map((option) => ({ value: option, label: option }))}
      onChange={setSeniority}
    />
  )
}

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

function PeoplePage({ filter, onClearFilter }) {
  const [addPeopleOpen, setAddPeopleOpen] = useState(false)
  const [pulling, setPulling] = useState(false)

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
          {account.logo ? (
            <Avatar src={account.logo} shape="square" size={24} />
          ) : (
            <Avatar shape="square" size={24}>
              {account.name.charAt(0)}
            </Avatar>
          )}
          <span>{account.name}</span>
        </Space>
      ),
    },
    { title: 'Cohorts', dataIndex: 'cohorts', key: 'cohorts' },
    {
      title: 'Department',
      key: 'department',
      render: (_, row) => <DepartmentCell row={row} />,
    },
    {
      title: 'Seniority',
      key: 'seniority',
      render: (_, row) => <SeniorityCell row={row} />,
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
      />
      <AddPeopleModal open={addPeopleOpen} onClose={() => setAddPeopleOpen(false)} />
    </div>
  )
}

export default PeoplePage
