import { useEffect, useMemo, useState } from 'react'
import { Table, Select, Checkbox, Button, Space, Typography, Spin, Alert } from 'antd'
import { LinkedinFilled } from '@ant-design/icons'
import { listPeople, listPeopleForCohort, updatePerson, updatePersonInCohort } from './api/people.js'
import AddPeopleModal from './AddPeopleModal.jsx'

const { Text } = Typography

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

function PeoplePanel({ accountId, projectId, onChanged }) {
  const [rows, setRows] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [departmentFilter, setDepartmentFilter] = useState('All')
  const [seniorityFilter, setSeniorityFilter] = useState('All')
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

  const filteredRows = useMemo(
    () =>
      rows.filter((row) => {
        if (departmentFilter !== 'All' && row.department !== departmentFilter) return false
        if (seniorityFilter !== 'All' && row.seniority !== seniorityFilter) return false
        return true
      }),
    [rows, departmentFilter, seniorityFilter],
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
      render: (department, row) => (
        <Select
          value={department}
          size="small"
          style={{ width: 160 }}
          options={DEPARTMENT_OPTIONS.map((option) => ({ value: option, label: option }))}
          onChange={(value) => updateRow(row.key, { department: value })}
        />
      ),
    },
    {
      title: 'Seniority',
      dataIndex: 'seniority',
      key: 'seniority',
      render: (seniority, row) => (
        <Select
          value={seniority}
          size="small"
          style={{ width: 180 }}
          options={SENIORITY_OPTIONS.map((option) => ({ value: option, label: option }))}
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

      <Space size="middle">
        <Space size={8}>
          <Text strong>Department</Text>
          <Select
            value={departmentFilter}
            onChange={setDepartmentFilter}
            style={{ minWidth: 180 }}
            options={[
              { value: 'All', label: 'All' },
              ...DEPARTMENT_OPTIONS.map((option) => ({ value: option, label: option })),
            ]}
          />
        </Space>
        <Space size={8}>
          <Text strong>Seniority</Text>
          <Select
            value={seniorityFilter}
            onChange={setSeniorityFilter}
            style={{ minWidth: 200 }}
            options={[
              { value: 'All', label: 'All' },
              ...SENIORITY_OPTIONS.map((option) => ({ value: option, label: option })),
            ]}
          />
        </Space>
      </Space>

      <Table columns={columns} dataSource={filteredRows} rowKey="key" pagination={false} size="small" />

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
