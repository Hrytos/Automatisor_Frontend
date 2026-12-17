import { useCallback, useEffect, useState } from 'react'
import { Typography, Table, Select, Avatar, Space, Tooltip, Button, Spin, Alert, message, Tag, Input } from 'antd'
import { FilterOutlined, FileTextOutlined, LinkedinFilled, StarOutlined, StarFilled, SyncOutlined, SearchOutlined } from '@ant-design/icons'
import { brandOrange } from './tagStyles.js'
import { listPeopleDirectory, updatePerson } from './api/people.js'
import PersonEmailCell from './components/PersonEmailCell.jsx'
import AddPeopleModal from './AddPeopleModal.jsx'
import Drawer from './AppDrawer.jsx'
import NotesPanel from './NotesPanel.jsx'
import { getTeamPlanContext, hasIntegration } from './plans/index.js'
import { capture } from './lib/analytics.js'
import { subscribePortfolioChanged } from './lib/portfolioEvents.js'

const { Title, Text } = Typography

function distinctLabels(values) {
  return [...new Set(values.map((value) => String(value || '').trim()).filter(Boolean))].sort((a, b) =>
    a.localeCompare(b),
  )
}

function selectOptions(labels, current) {
  const values = distinctLabels([...(labels || []), current])
  return values.map((option) => ({ value: option, label: option }))
}

function matchesPersonQuery(person, query) {
  const needle = String(query || '').trim().toLowerCase()
  if (!needle) return true
  const fields = [
    person.name,
    person.designation,
    person.location,
    person.email,
    person.account?.name,
    person.department,
    person.seniority,
  ]
  return fields.some((value) => String(value || '').toLowerCase().includes(needle))
}

function columnFilter(options) {
  return {
    filters: options.map((option) => ({ text: option, value: option })),
    filterMultiple: true,
    filterIcon: (filtered) => (
      <FilterOutlined style={{ color: filtered ? brandOrange : undefined }} />
    ),
  }
}

function PersonActions({ onNotes }) {
  const [starred, setStarred] = useState(false)

  return (
    <Space size={14} style={{ fontSize: 16 }}>
      <Tooltip title="Notes">
        <FileTextOutlined style={{ cursor: 'pointer' }} onClick={onNotes} />
      </Tooltip>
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
  const [people, setPeople] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [addPeopleOpen, setAddPeopleOpen] = useState(false)
  const [notesAccountId, setNotesAccountId] = useState(null)
  const [planContext, setPlanContext] = useState(null)
  const [departmentFilters, setDepartmentFilters] = useState([])
  const [accountFilters, setAccountFilters] = useState([])
  const [seniorityFilters, setSeniorityFilters] = useState([])
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(20)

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

  useEffect(() => {
    if (!notesAccountId) return
    if (people.some((row) => row.accountId === notesAccountId)) return
    setNotesAccountId(null)
  }, [people, notesAccountId])

  useEffect(() => {
    return subscribePortfolioChanged(() => {
      loadPeople().catch((err) => console.error('Failed to refresh people after portfolio change', err))
    })
  }, [loadPeople])

  useEffect(() => {
    getTeamPlanContext()
      .then(setPlanContext)
      .catch((err) => console.error('Failed to load team plan', err))
  }, [])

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
    capture('crm pull clicked', { surface: 'people' })
    if (!planContext || !hasIntegration(planContext.entitlements, 'crm')) {
      message.info('CRM integrations are not available on your current plan.')
      return
    }
    message.info('HubSpot sync covers companies for now. Pull contacts from CRM is coming soon.')
  }

  let filteredPeople = people
  if (filter?.accountName) {
    filteredPeople = filteredPeople.filter((person) => person.account?.name === filter.accountName)
  }
  if (departmentFilters.length) {
    filteredPeople = filteredPeople.filter((person) => departmentFilters.includes(person.department))
  }
  if (accountFilters.length) {
    filteredPeople = filteredPeople.filter((person) => accountFilters.includes(person.account?.name))
  }
  if (seniorityFilters.length) {
    filteredPeople = filteredPeople.filter((person) => seniorityFilters.includes(person.seniority))
  }
  if (query.trim()) {
    filteredPeople = filteredPeople.filter((person) => matchesPersonQuery(person, query))
  }

  const departmentOptions = distinctLabels(people.map((person) => person.department))
  const accountOptions = distinctLabels(people.map((person) => person.account?.name))
  const seniorityOptions = distinctLabels(people.map((person) => person.seniority))

  const columns = [
    {
      title: (
        <span>
          Name{' '}
          <Text type="secondary" style={{ fontWeight: 400 }}>
            ({filteredPeople.length})
          </Text>
        </span>
      ),
      dataIndex: 'name',
      key: 'name',
      width: '13%',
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
    {
      title: 'Designation',
      dataIndex: 'designation',
      key: 'designation',
      width: '17%',
      render: (designation) => (
        <Tooltip title={designation}>
          <span className="ellipsis-cell">{designation}</span>
        </Tooltip>
      ),
    },
    { title: 'Location', dataIndex: 'location', key: 'location', width: '12%' },
    {
      title: 'Email',
      dataIndex: 'email',
      key: 'email',
      width: '18%',
      render: (email, row) => (
        <PersonEmailCell value={email} onSave={(next) => updateRow(row.key, { email: next })} />
      ),
    },
    {
      title: 'Account',
      dataIndex: 'account',
      key: 'account',
      width: '12%',
      ...columnFilter(accountOptions),
      filteredValue: accountFilters,
      onFilter: (value, row) => row.account?.name === value,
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
      title: 'Department',
      key: 'department',
      width: '13%',
      ...columnFilter(departmentOptions),
      filteredValue: departmentFilters,
      onFilter: (value, row) => row.department === value,
      render: (_, row) => (
        <Select
          value={row.department}
          size="small"
          style={{ width: '100%' }}
          options={selectOptions(departmentOptions, row.department)}
          onChange={(value) => updateRow(row.key, { department: value })}
        />
      ),
    },
    {
      title: 'Seniority',
      key: 'seniority',
      width: '14%',
      ...columnFilter(seniorityOptions),
      filteredValue: seniorityFilters,
      onFilter: (value, row) => row.seniority === value,
      render: (_, row) => (
        <Select
          value={row.seniority}
          size="small"
          style={{ width: '100%' }}
          options={selectOptions(seniorityOptions, row.seniority)}
          onChange={(value) => updateRow(row.key, { seniority: value })}
        />
      ),
    },
    {
      title: 'Actions',
      key: 'actions',
      width: '8%',
      render: (_, row) => <PersonActions onNotes={() => setNotesAccountId(row.accountId)} />,
    },
  ]

  return (
    <div>
      <Title level={3} style={{ marginBottom: 4 }}>
        People
      </Title>
      <Text type="secondary" style={{ display: 'block', marginBottom: 16, maxWidth: 720 }}>
        Track and manage all key people or contacts here
      </Text>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, marginBottom: 12, flexWrap: 'wrap' }}>
        <Input
          allowClear
          prefix={<SearchOutlined />}
          placeholder="Search name, email, account"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value)
            setPage(1)
          }}
          style={{ maxWidth: 340, flex: '1 1 220px' }}
        />
        <div style={{ display: 'flex', gap: 12, marginLeft: 'auto' }}>
          <Button type="primary" icon={<SyncOutlined />} onClick={handlePullFromCrm} style={{ width: 150 }}>
            Pull from CRM
          </Button>
          <Button type="primary" onClick={() => setAddPeopleOpen(true)}>
            + Add People
          </Button>
        </div>
      </div>
      {filter && (
        <Space size={8} wrap className="filter-tags-row">
          {filter?.accountName && (
            <Tag color="blue" closable className="filter-tag-wrap" onClose={onClearFilter}>
              Account: {filter.accountName}
            </Tag>
          )}
        </Space>
      )}
      {loading ? (
        <Spin />
      ) : error ? (
        <Alert type="error" showIcon title={error} />
      ) : (
        <Table
          className="app-table-bordered"
          size="middle"
          tableLayout="fixed"
          columns={columns}
          dataSource={filteredPeople}
          rowKey="key"
          onChange={(_pagination, filters) => {
            setDepartmentFilters(filters.department || [])
            setAccountFilters(filters.account || [])
            setSeniorityFilters(filters.seniority || [])
          }}
          pagination={{
            current: page,
            pageSize,
            showSizeChanger: true,
            pageSizeOptions: [20, 50, 100],
            onChange: (nextPage, nextPageSize) => {
              setPage(nextPage)
              setPageSize(nextPageSize)
            },
          }}
          bordered
          locale={{ emptyText: 'No people yet. Add people to an account to see them here.' }}
        />
      )}
      <AddPeopleModal
        open={addPeopleOpen}
        onClose={() => setAddPeopleOpen(false)}
        onAdded={() => loadPeople()}
      />
      <Drawer title="Notes" open={!!notesAccountId} onClose={() => setNotesAccountId(null)}>
        {notesAccountId && <NotesPanel accountId={notesAccountId} />}
      </Drawer>
    </div>
  )
}

export default PeoplePage
