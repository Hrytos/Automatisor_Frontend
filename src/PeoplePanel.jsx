import { useEffect, useMemo, useState } from 'react'
import { Table, Select, Checkbox, Button, Space, Typography, Spin, Alert } from 'antd'
import { ArrowDownOutlined, LinkedinFilled } from '@ant-design/icons'
import { listPeople, listPeopleForCohort, updatePerson, updatePersonInCohort } from './api/people.js'
import { brandOrange } from './tagStyles.js'
import AddPeopleModal from './AddPeopleModal.jsx'

const { Text } = Typography

function distinctLabels(values) {
  return [...new Set(values.map((value) => String(value || '').trim()).filter(Boolean))].sort((a, b) =>
    a.localeCompare(b),
  )
}

function selectOptions(labels, current) {
  const values = distinctLabels([...(labels || []), current])
  return values.map((option) => ({ value: option, label: option }))
}

function columnFilter(options) {
  return {
    filters: options.map((option) => ({ text: option, value: option })),
    filterMultiple: true,
    filterIcon: (filtered) => (
      <ArrowDownOutlined style={{ color: filtered ? brandOrange : undefined }} />
    ),
  }
}

function PeoplePanel({ accountId, projectId, onChanged }) {
  const [rows, setRows] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [departmentFilters, setDepartmentFilters] = useState([])
  const [seniorityFilters, setSeniorityFilters] = useState([])
  const [addPeopleOpen, setAddPeopleOpen] = useState(false)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    ;(async () => {
      try {
        const fetched = projectId
          ? await listPeopleForCohort(projectId, accountId)
          : await listPeople(accountId)
        if (!cancelled) {
          setRows(fetched)
          setError(null)
        }
      } catch (err) {
        if (!cancelled) setError(err.message)
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [accountId, projectId])

  const updateRow = async (key, patch) => {
    setRows((prev) => prev.map((row) => (row.key === key ? { ...row, ...patch } : row)))
    try {
      if (projectId) {
        await updatePersonInCohort(projectId, accountId, key, patch)
        if (patch.isTarget !== undefined) {
          onChanged?.()
        }
      } else {
        await updatePerson(accountId, key, patch)
      }
    } catch (err) {
      console.error('Failed to update person', err)
    }
  }

  const handlePeopleAdded = (added) => {
    setRows((prev) => [...prev, ...added])
    if (projectId && added.length) {
      onChanged?.()
    }
  }

  const departmentOptions = useMemo(() => distinctLabels(rows.map((row) => row.department)), [rows])
  const seniorityOptions = useMemo(() => distinctLabels(rows.map((row) => row.seniority)), [rows])

  const filteredRows = useMemo(
    () =>
      rows.filter((row) => {
        if (departmentFilters.length && !departmentFilters.includes(row.department)) return false
        if (seniorityFilters.length && !seniorityFilters.includes(row.seniority)) return false
        return true
      }),
    [rows, departmentFilters, seniorityFilters],
  )

  const columns = [
    {
      title: 'Name',
      dataIndex: 'name',
      key: 'name',
      render: (name, row) => (
        <Space size={6}>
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
      title: 'Department',
      dataIndex: 'department',
      key: 'department',
      ...columnFilter(departmentOptions),
      filteredValue: departmentFilters,
      onFilter: (value, row) => row.department === value,
      render: (department, row) => (
        <Select
          value={department}
          size="small"
          style={{ width: 160 }}
          options={selectOptions(departmentOptions, department)}
          onChange={(value) => updateRow(row.key, { department: value })}
        />
      ),
    },
    {
      title: 'Seniority',
      dataIndex: 'seniority',
      key: 'seniority',
      ...columnFilter(seniorityOptions),
      filteredValue: seniorityFilters,
      onFilter: (value, row) => row.seniority === value,
      render: (seniority, row) => (
        <Select
          value={seniority}
          size="small"
          style={{ width: 180 }}
          options={selectOptions(seniorityOptions, seniority)}
          onChange={(value) => updateRow(row.key, { seniority: value })}
        />
      ),
    },
    {
      title: 'Target',
      dataIndex: 'isTarget',
      key: 'target',
      render: (isTarget, row) => (
        <Checkbox checked={isTarget} onChange={(e) => updateRow(row.key, { isTarget: e.target.checked })} />
      ),
    },
  ]

  if (loading) return <Spin />
  if (error) return <Alert type="error" title={error} />

  return (
    <Space orientation="vertical" size={16} style={{ width: '100%' }}>
      <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
        <Button type="primary" onClick={() => setAddPeopleOpen(true)}>
          + Add People
        </Button>
      </div>

      <Table
        columns={columns}
        dataSource={filteredRows}
        rowKey="key"
        pagination={false}
        size="small"
        onChange={(_pagination, filters) => {
          setDepartmentFilters(filters.department || [])
          setSeniorityFilters(filters.seniority || [])
        }}
      />

      <AddPeopleModal
        open={addPeopleOpen}
        onClose={() => setAddPeopleOpen(false)}
        accountId={accountId}
        projectId={projectId}
        onAdded={handlePeopleAdded}
      />
    </Space>
  )
}

export default PeoplePanel
