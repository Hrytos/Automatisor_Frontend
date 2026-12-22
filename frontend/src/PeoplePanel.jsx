import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react'
import { Table, Select, Checkbox, Button, Space, Typography, Spin, Alert, message, Input } from 'antd'
import { FilterOutlined, LinkedinFilled, SearchOutlined } from '@ant-design/icons'
import { listPeople, listPeopleForCohort, updatePerson, updatePersonInCohort } from './api/people.js'
import { brandOrange } from './tagStyles.js'
import AddPeopleModal from './AddPeopleModal.jsx'
import PersonEmailCell, { isPlausibleEmail } from './components/PersonEmailCell.jsx'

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

function matchesPersonQuery(row, query) {
  const needle = String(query || '').trim().toLowerCase()
  if (!needle) return true
  const fields = [row.name, row.designation, row.location, row.email, row.department, row.seniority]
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

const PeoplePanel = forwardRef(function PeoplePanel(
  {
    accountId,
    projectId,
    onChanged,
    hideAddButton = false,
    dense = false,
    addPeopleOpen: addPeopleOpenProp,
    onAddPeopleOpenChange,
    campaignLive = false,
    enrolledContactIds = null,
  },
  ref,
) {
  const enrolledSet =
    enrolledContactIds instanceof Set
      ? enrolledContactIds
      : new Set((enrolledContactIds || []).map(String))
  const emailCellRefs = useRef(new Map())
  const [rows, setRows] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [departmentFilters, setDepartmentFilters] = useState([])
  const [seniorityFilters, setSeniorityFilters] = useState([])
  const [addPeopleOpenLocal, setAddPeopleOpenLocal] = useState(false)
  const [query, setQuery] = useState('')
  const addPeopleOpen = addPeopleOpenProp ?? addPeopleOpenLocal
  const setAddPeopleOpen = onAddPeopleOpenChange ?? setAddPeopleOpenLocal

  // Edits that are still saving. A reload must not wipe them (it may have read the data before the save finished).
  const inflightRef = useRef(new Map())
  // One save at a time per person. Email blur and Target otherwise race, and Target can write the old address back.
  const rowSaveChainRef = useRef(new Map())
  // Only the newest reload may update the table. Older, slower responses are dropped.
  const loadSeqRef = useRef(0)

  const loadRows = useCallback(async ({ showSpinner = true } = {}) => {
    if (showSpinner) setLoading(true)
    const seq = ++loadSeqRef.current
    try {
      const fetched = projectId
        ? await listPeopleForCohort(projectId, accountId)
        : await listPeople(accountId)
      if (seq !== loadSeqRef.current) return fetched
      setRows(
        fetched.map((row) => {
          const pending = inflightRef.current.get(String(row.key))
          return pending ? { ...row, ...pending.patch } : row
        }),
      )
      setError(null)
      return fetched
    } catch (err) {
      setError(err.message)
      throw err
    } finally {
      if (showSpinner) setLoading(false)
    }
  }, [accountId, projectId])

  useEffect(() => {
    loadRows().catch(() => {})
  }, [loadRows])

  useImperativeHandle(
    ref,
    () => ({
      async flushPendingEmails() {
        const pending = [...emailCellRefs.current.values()]
          .map((cell) => cell?.flush?.())
          .filter(Boolean)
        await Promise.all(pending)
      },
      reload: () => loadRows({ showSpinner: false }),
    }),
    [loadRows],
  )

  const updateRow = async (key, patch) => {
    const rowKey = String(key)
    if (campaignLive) {
      const enrolled = enrolledSet.has(rowKey)
      const current = rows.find((row) => String(row.key) === rowKey)
      if (enrolled && patch.isTarget === false) {
        message.warning('This person is already in the live campaign — target cannot be removed.')
        return
      }
      if (enrolled && (patch.department !== undefined || patch.seniority !== undefined)) {
        message.warning('Department and seniority are locked for enrolled recipients.')
        return
      }
      if (patch.isTarget === true) {
        const email = patch.email !== undefined ? patch.email : current?.email
        if (!isPlausibleEmail(email)) {
          message.warning('Add a valid email before targeting someone for the live campaign.')
          return
        }
      }
    }
    let previous
    setRows((prev) => {
      previous = prev.find((row) => row.key === key)
      return prev.map((row) => (row.key === key ? { ...row, ...patch } : row))
    })
    const pending = inflightRef.current.get(rowKey) || { patch: {}, count: 0 }
    pending.patch = { ...pending.patch, ...patch }
    pending.count += 1
    inflightRef.current.set(rowKey, pending)
    const previousSave = rowSaveChainRef.current.get(rowKey) || Promise.resolve()
    let releaseSave
    const thisSave = new Promise((resolve) => {
      releaseSave = resolve
    })
    rowSaveChainRef.current.set(
      rowKey,
      previousSave.then(
        () => thisSave,
        () => thisSave,
      ),
    )
    try {
      await previousSave.catch(() => {})
      if (projectId) {
        await updatePersonInCohort(projectId, accountId, key, patch)
        if (patch.isTarget !== undefined || patch.email !== undefined) {
          const merged = { ...previous, ...pending.patch, ...patch }
          const readyToEnroll = Boolean(merged.isTarget && isPlausibleEmail(merged.email))
          if (campaignLive && patch.isTarget === true && !readyToEnroll) {
            message.info('Add an email and tab out to enroll them in the live campaign.')
          }
          onChanged?.({ enrollNew: readyToEnroll })
        }
      } else {
        await updatePerson(accountId, key, patch)
        if (patch.email !== undefined || patch.isTarget !== undefined) {
          const merged = { ...previous, ...pending.patch, ...patch }
          const readyToEnroll = Boolean(merged.isTarget && isPlausibleEmail(merged.email))
          if (campaignLive && patch.isTarget === true && !readyToEnroll) {
            message.info('Add an email and tab out to enroll them in the live campaign.')
          }
          onChanged?.({ enrollNew: readyToEnroll })
        }
      }
    } catch (err) {
      // Forget the failed fields, then restore only those fields on the row.
      for (const field of Object.keys(patch)) delete pending.patch[field]
      if (previous) {
        const restore = {}
        for (const field of Object.keys(patch)) restore[field] = previous[field]
        setRows((prev) => prev.map((row) => (row.key === key ? { ...row, ...restore } : row)))
      }
      message.error(err.message || 'Failed to save person')
      throw err
    } finally {
      releaseSave()
      pending.count -= 1
      if (pending.count <= 0 && inflightRef.current.get(rowKey) === pending) {
        inflightRef.current.delete(rowKey)
      }
    }
  }

  const handlePeopleAdded = (added) => {
    setRows((prev) => [...prev, ...added])
    if (projectId && added.length) {
      const enrollNew =
        campaignLive &&
        added.some((row) => row.isTarget && isPlausibleEmail(row.email))
      onChanged?.({ enrollNew })
    }
  }

  const departmentOptions = useMemo(() => distinctLabels(rows.map((row) => row.department)), [rows])
  const seniorityOptions = useMemo(() => distinctLabels(rows.map((row) => row.seniority)), [rows])

  const filteredRows = useMemo(
    () =>
      rows.filter((row) => {
        if (departmentFilters.length && !departmentFilters.includes(row.department)) return false
        if (seniorityFilters.length && !seniorityFilters.includes(row.seniority)) return false
        if (!matchesPersonQuery(row, query)) return false
        return true
      }),
    [rows, departmentFilters, seniorityFilters, query],
  )

  const targetHeaderState = useMemo(() => {
    if (!filteredRows.length) return { checked: false, indeterminate: false }
    const targetedCount = filteredRows.filter((row) => row.isTarget).length
    if (targetedCount === 0) return { checked: false, indeterminate: false }
    if (targetedCount === filteredRows.length) return { checked: true, indeterminate: false }
    return { checked: false, indeterminate: true }
  }, [filteredRows])

  const [bulkTargetUpdating, setBulkTargetUpdating] = useState(false)

  const setAllTargets = useCallback(
    async (checked) => {
      if (campaignLive) {
        message.warning('Use the Target checkbox per person when the campaign is live.')
        return
      }
      const keysInView = new Set(filteredRows.map((row) => row.key))
      const toUpdate = filteredRows.filter((row) => !!row.isTarget !== checked)
      if (!toUpdate.length) return

      setRows((prev) =>
        prev.map((row) => (keysInView.has(row.key) ? { ...row, isTarget: checked } : row)),
      )

      if (!projectId) return

      setBulkTargetUpdating(true)
      try {
        await Promise.all(
          toUpdate.map((row) => updatePersonInCohort(projectId, accountId, row.key, { isTarget: checked })),
        )
        onChanged?.()
      } catch (err) {
        console.error('Failed to update targets', err)
        setRows((prev) =>
          prev.map((row) => {
            const match = toUpdate.find((u) => u.key === row.key)
            return match ? { ...row, isTarget: !checked } : row
          }),
        )
      } finally {
        setBulkTargetUpdating(false)
      }
    },
    [accountId, campaignLive, filteredRows, onChanged, projectId],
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
      title: 'Email',
      dataIndex: 'email',
      key: 'email',
      render: (email, row) => (
        <PersonEmailCell
          ref={(el) => {
            if (el) emailCellRefs.current.set(row.key, el)
            else emailCellRefs.current.delete(row.key)
          }}
          value={email}
          onSave={(next) => updateRow(row.key, { email: next })}
        />
      ),
    },
    {
      title: 'Department',
      dataIndex: 'department',
      key: 'department',
      ...columnFilter(departmentOptions),
      filteredValue: departmentFilters,
      onFilter: (value, row) => row.department === value,
      render: (department, row) => {
        const enrolled = campaignLive && enrolledSet.has(String(row.key))
        return (
          <Select
            value={department}
            size="small"
            style={{ width: 160 }}
            disabled={enrolled}
            options={selectOptions(departmentOptions, department)}
            onChange={(value) => updateRow(row.key, { department: value })}
          />
        )
      },
    },
    {
      title: 'Seniority',
      dataIndex: 'seniority',
      key: 'seniority',
      ...columnFilter(seniorityOptions),
      filteredValue: seniorityFilters,
      onFilter: (value, row) => row.seniority === value,
      render: (seniority, row) => {
        const enrolled = campaignLive && enrolledSet.has(String(row.key))
        return (
          <Select
            value={seniority}
            size="small"
            style={{ width: 180 }}
            disabled={enrolled}
            options={selectOptions(seniorityOptions, seniority)}
            onChange={(value) => updateRow(row.key, { seniority: value })}
          />
        )
      },
    },
    {
      title: projectId ? (
        <Checkbox
          checked={targetHeaderState.checked}
          indeterminate={targetHeaderState.indeterminate}
          disabled={bulkTargetUpdating || !filteredRows.length || campaignLive}
          onChange={(e) => setAllTargets(e.target.checked)}
        >
          Target
        </Checkbox>
      ) : (
        'Target'
      ),
      dataIndex: 'isTarget',
      key: 'target',
      render: (isTarget, row) => {
        const enrolled = campaignLive && enrolledSet.has(String(row.key))
        const targetLocked = enrolled && isTarget
        return (
          <Checkbox
            checked={isTarget}
            disabled={bulkTargetUpdating || targetLocked}
            onChange={(e) => updateRow(row.key, { isTarget: e.target.checked })}
          />
        )
      },
    },
  ]

  if (loading) return <Spin />
  if (error) return <Alert type="error" title={error} />

  return (
    <Space orientation="vertical" size={dense ? 8 : 16} style={{ width: '100%' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        <Input
          allowClear
          size={dense ? 'small' : 'middle'}
          prefix={<SearchOutlined />}
          placeholder="Search name, email, designation"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          style={{ maxWidth: 320, flex: '1 1 180px' }}
        />
        {!hideAddButton ? (
          <Button type="primary" onClick={() => setAddPeopleOpen(true)} style={{ marginLeft: 'auto' }}>
            + Add People
          </Button>
        ) : null}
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
})

export default PeoplePanel
