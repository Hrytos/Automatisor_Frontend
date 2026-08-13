<<<<<<< HEAD
import { useState } from 'react'
import { Typography, Card, Table, Tag, Tooltip, Space, Avatar, Button } from 'antd'
import {
  SelectOutlined,
  PauseOutlined,
  CaretRightFilled,
  StarOutlined,
  StarFilled,
  InboxOutlined,
} from '@ant-design/icons'
import { cohorts } from './cohorts.js'
import { campaign } from './campaign.js'
import { brandOrange } from './tagStyles.js'
import NewCohortModal from './NewCohortModal.jsx'
=======
import { useEffect, useState } from 'react'
import { Typography, Card, Table, Tag, Tooltip, Space, Avatar, Button, Spin, Alert } from 'antd'
import { SelectOutlined, PauseOutlined, CaretRightFilled, StarOutlined, StarFilled, UserAddOutlined } from '@ant-design/icons'
import { brandOrange } from './tagStyles.js'
import { listProjects } from './api/projects.js'
>>>>>>> 8293ed388aea797d244d886f418ee6f81874c890

function OwnerCell({ name }) {
  return (
    <Space size={8} align="center">
      <Avatar size={24} style={{ backgroundColor: '#fa8c16', color: '#fff', fontSize: 12 }}>
        {(name || '?').charAt(0)}
      </Avatar>
      <span>{name || '—'}</span>
    </Space>
  )
}

const { Title, Text } = Typography

function CohortActions() {
  const [paused, setPaused] = useState(false)
  const [starred, setStarred] = useState(false)

  return (
    <Space size={14} style={{ fontSize: 16 }}>
      <Tooltip title={paused ? 'Resume' : 'Pause'}>
        {paused ? (
          <CaretRightFilled style={{ cursor: 'pointer' }} onClick={() => setPaused(false)} />
        ) : (
          <PauseOutlined style={{ cursor: 'pointer' }} onClick={() => setPaused(true)} />
        )}
      </Tooltip>
      <Tooltip title="Star">
        {starred ? (
          <StarFilled style={{ cursor: 'pointer', color: brandOrange }} onClick={() => setStarred(false)} />
        ) : (
          <StarOutlined style={{ cursor: 'pointer' }} onClick={() => setStarred(true)} />
        )}
      </Tooltip>
      <Tooltip title="Archive">
        <InboxOutlined style={{ cursor: 'pointer' }} />
      </Tooltip>
    </Space>
  )
}

function ProspectPage({ onOpenCohort }) {
<<<<<<< HEAD
  const [cohortList, setCohortList] = useState(cohorts)
  const [newCohortOpen, setNewCohortOpen] = useState(false)

  const handleCreateCohort = ({ name, accounts }) => {
    const totalPeople = accounts.reduce((sum, account) => sum + (account.people || 0), 0)
    const totalFacilities = accounts.reduce((sum, account) => sum + (account.facilitiesCount ?? 3), 0)
    const newCohort = {
      id: `${name.toLowerCase().replace(/\s+/g, '-')}-${Date.now()}`,
      name,
      status: 'Active',
      accounts: accounts.length,
      facilitiesActive: 0,
      facilitiesTotal: totalFacilities,
      peopleActive: 0,
      peopleTotal: totalPeople,
      owner: 'Jason Wells',
    }
    setCohortList((prev) => [...prev, newCohort])
  }
=======
  const [projects, setProjects] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError(null)
    listProjects()
      .then((rows) => {
        if (!cancelled) setProjects(rows)
      })
      .catch((err) => {
        console.error('Failed to load projects', err)
        if (!cancelled) setError(err.message || 'Failed to load projects')
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [])
>>>>>>> 8293ed388aea797d244d886f418ee6f81874c890

  const columns = [
    {
      title: 'Cohort name',
      dataIndex: 'name',
      key: 'name',
      render: (name, row) => (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <Text>{name}</Text>
          <Tooltip title="Open cohort">
            <SelectOutlined style={{ cursor: 'pointer' }} onClick={() => onOpenCohort(row.id)} />
          </Tooltip>
        </div>
      ),
    },
    {
      title: 'Status',
      dataIndex: 'status',
      key: 'status',
      render: (status) => <Tag color={status === 'Active' ? 'green' : 'default'}>{status}</Tag>,
    },
    {
      title: 'Accounts',
      dataIndex: 'accounts',
      key: 'accounts',
    },
    {
      title: 'Facilities',
      key: 'facilities',
      render: (_, row) => `${row.facilitiesActive} of ${row.facilitiesTotal}`,
    },
    {
      title: 'People',
      key: 'people',
      render: (_, row) => `${row.peopleActive} of ${row.peopleTotal}`,
    },
    {
      title: 'Owner',
      dataIndex: 'owner',
      key: 'owner',
      render: (owner) => <OwnerCell name={owner} />,
    },
    {
      title: 'Actions',
      key: 'actions',
      render: () => <CohortActions />,
    },
  ]

  return (
    <div>
      <Title level={3} style={{ marginBottom: 4 }}>
        Prospect
      </Title>
      <Text type="secondary" style={{ display: 'block', marginBottom: 24, maxWidth: 720 }}>
        Create, run & manage cohorts to prospect your target accounts with highly personalised and well researched
        outreach campaigns.
      </Text>
      <Card
        title={
          <Title level={3} style={{ margin: 0 }}>
            Cohorts
          </Title>
        }
        extra={
          <Button type="primary" onClick={() => setNewCohortOpen(true)}>
            + New Cohort
          </Button>
        }
      >
<<<<<<< HEAD
        <Table
          className="app-table-bordered"
          columns={columns}
          dataSource={cohortList}
          rowKey="id"
          pagination={false}
          bordered
        />
=======
        {error && <Alert type="error" showIcon title={error} style={{ marginBottom: 16 }} />}
        {loading ? (
          <div style={{ display: 'flex', justifyContent: 'center', padding: 48 }}>
            <Spin />
          </div>
        ) : (
          <Table
            className="app-table-bordered"
            columns={columns}
            dataSource={projects}
            rowKey="id"
            pagination={false}
            bordered
            locale={{ emptyText: 'No projects yet for this team.' }}
          />
        )}
>>>>>>> 8293ed388aea797d244d886f418ee6f81874c890
      </Card>
      <NewCohortModal
        open={newCohortOpen}
        onClose={() => setNewCohortOpen(false)}
        onCreate={handleCreateCohort}
      />
    </div>
  )
}

export default ProspectPage
