import { useEffect, useState } from 'react'
import { Typography, Card, Table, Tag, Tooltip, Space, Avatar, Button, Spin, Alert, message, Modal } from 'antd'
import {
  SelectOutlined,
  StarOutlined,
  StarFilled,
  InboxOutlined,
} from '@ant-design/icons'
import { brandOrange, syncedIcpTagStyle } from './tagStyles.js'
import { archiveProject, listProjects, createProject } from './api/projects.js'
import { CAMPAIGN_STATUS } from './lib/campaignBuilderState.js'
import NewCohortModal from './NewCohortModal.jsx'
import PeopleCountCell from './PeopleCountCell.jsx'
import { capture } from './lib/analytics.js'

function OwnerCell({ name }) {
  const label = name && name !== '—' ? name : '—'
  if (label === '—') return <span>—</span>
  return (
    <Space size={8} align="center">
      <Avatar size={24} style={{ backgroundColor: '#fa8c16', color: '#fff', fontSize: 12 }}>
        {label.charAt(0)}
      </Avatar>
      <span>{label}</span>
    </Space>
  )
}

const { Title, Text } = Typography

function CohortActions({ row, onArchived }) {
  const [starred, setStarred] = useState(false)
  const [archiving, setArchiving] = useState(false)
  const isArchived = row?.status === CAMPAIGN_STATUS.ARCHIVED

  const handleArchive = () => {
    if (!row?.id || isArchived || archiving) return
    Modal.confirm({
      title: 'Archive this campaign?',
      content: `“${row.name}” and its campaigns will be archived and removed from this list.`,
      okText: 'Archive',
      okButtonProps: { danger: true },
      onOk: async () => {
        setArchiving(true)
        try {
          await archiveProject(row.id)
          message.success(`Archived “${row.name}”`)
          onArchived?.(row.id)
        } catch (err) {
          message.error(err.message || 'Failed to archive campaign')
          throw err
        } finally {
          setArchiving(false)
        }
      },
    })
  }

  return (
    <Space size={14} style={{ fontSize: 16 }}>
      <Tooltip title="Star">
        {starred ? (
          <StarFilled style={{ cursor: 'pointer', color: brandOrange }} onClick={() => setStarred(false)} />
        ) : (
          <StarOutlined style={{ cursor: 'pointer' }} onClick={() => setStarred(true)} />
        )}
      </Tooltip>
      <Tooltip title={isArchived ? 'Archived' : 'Archive'}>
        <InboxOutlined
          style={{
            cursor: isArchived ? 'default' : 'pointer',
            color: isArchived ? brandOrange : undefined,
            opacity: archiving ? 0.5 : 1,
          }}
          onClick={handleArchive}
        />
      </Tooltip>
    </Space>
  )
}

function ProspectPage({ onOpenCohort, isActive = true, refreshToken = 0 }) {
  const [projects, setProjects] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [newCohortOpen, setNewCohortOpen] = useState(false)
  const [creatingCohort, setCreatingCohort] = useState(false)

  const loadProjects = () => {
    let cancelled = false
    setLoading(true)
    setError(null)
    listProjects()
      .then((rows) => {
        if (!cancelled) {
          setProjects((rows || []).filter((p) => p.status !== CAMPAIGN_STATUS.ARCHIVED))
        }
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
  }

  useEffect(() => {
    if (!isActive) return undefined
    return loadProjects()
  }, [isActive, refreshToken])

  const handleCreateCohort = async ({ name, accounts }) => {
    setCreatingCohort(true)
    try {
      const row = await createProject({
        name,
        accountIds: accounts.map((account) => account.id),
      })
      setProjects((prev) => [row, ...prev])
      capture('cohort created', { account_count: accounts.length })
      message.success(`Created campaign "${name}"`)
    } catch (err) {
      console.error('Failed to create cohort', err)
      message.error(err.message || 'Failed to create campaign')
      throw err
    } finally {
      setCreatingCohort(false)
    }
  }

  const columns = [
    {
      title: 'Campaign name',
      dataIndex: 'name',
      key: 'name',
      render: (name, row) => (
        <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12 }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, minWidth: 0, flex: 1 }}>
            <Text className="wrap-cell">{name}</Text>
            {row.icpId ? <Tag style={syncedIcpTagStyle}>Synced to ideal facility profile</Tag> : null}
          </div>
          <Tooltip title="Open campaign">
            <SelectOutlined style={{ cursor: 'pointer', flexShrink: 0 }} onClick={() => onOpenCohort(row.id)} />
          </Tooltip>
        </div>
      ),
    },
    {
      title: 'Status',
      dataIndex: 'status',
      key: 'status',
      render: (status) => (
        <Tag color={status === 'Active' ? 'green' : status === CAMPAIGN_STATUS.ARCHIVED ? 'default' : 'default'}>
          {status}
        </Tag>
      ),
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
      render: (_, row) => (
        <PeopleCountCell>
          {row.peopleActive} of {row.peopleTotal}
        </PeopleCountCell>
      ),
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
      render: (_, row) => (
        <CohortActions
          row={row}
          onArchived={(id) => setProjects((prev) => prev.filter((p) => p.id !== id))}
        />
      ),
    },
  ]

  return (
    <div>
      <Title level={3} style={{ marginBottom: 4 }}>
        Prospect
      </Title>
      <Text type="secondary" style={{ display: 'block', marginBottom: 24, maxWidth: 720 }}>
        Create, run & manage campaigns to prospect your target accounts with highly personalised and well researched
        outreach campaigns.
      </Text>
      <Card
        title={
          <Title level={4} style={{ margin: 0 }}>
            Campaigns
          </Title>
        }
        extra={
          <Button type="primary" onClick={() => setNewCohortOpen(true)}>
            + New Campaign
          </Button>
        }
      >
        {error && <Alert type="error" showIcon title={error} style={{ marginBottom: 16 }} />}
        {loading ? (
          <div style={{ display: 'flex', justifyContent: 'center', padding: 48 }}>
            <Spin />
          </div>
        ) : (
          <Table
            className="app-table-bordered"
            size="middle"
            columns={columns}
            dataSource={projects}
            rowKey="id"
            pagination={{ defaultPageSize: 20, showSizeChanger: true, pageSizeOptions: [10, 20, 50] }}
            bordered
            locale={{ emptyText: 'No projects yet for this team.' }}
          />
        )}
      </Card>
      <NewCohortModal
        open={newCohortOpen}
        onClose={() => setNewCohortOpen(false)}
        onCreate={handleCreateCohort}
        creating={creatingCohort}
      />
    </div>
  )
}

export default ProspectPage
