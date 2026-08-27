import { useEffect, useState } from 'react'
import { Modal, Tabs, Input, Button, Upload, Space, message, Table, Avatar, Alert, Spin } from 'antd'
import { PlusOutlined, InboxOutlined } from '@ant-design/icons'
import PeopleCountCell from './PeopleCountCell.jsx'
import { addAccounts, addAccountsToProject, listAccounts, listAccountsForProject } from './api/accounts.js'
import { capture, useCaptureOpen } from './lib/analytics.js'

const emptyRow = () => ({ companyName: '', companyDomain: '' })

const cohortAccountColumns = [
  {
    title: 'Account',
    dataIndex: 'name',
    key: 'account',
    render: (name, row) => (
      <Space size={8} align="center">
        {row.logo ? (
          <Avatar src={row.logo} shape="square" size={24} />
        ) : (
          <Avatar shape="square" size={24}>
            {name.charAt(0)}
          </Avatar>
        )}
        <span>{name}</span>
      </Space>
    ),
  },
  {
    title: 'Facilities',
    key: 'facilities',
    width: 110,
    render: (_, row) => ((row.facilitiesCount ?? 0) > 0 ? `${row.facilitiesCount} found` : '—'),
  },
  {
    title: 'People',
    dataIndex: 'peopleCount',
    key: 'people',
    width: 90,
    render: (count) => <PeopleCountCell>{count ?? 0}</PeopleCountCell>,
  },
]

function parseCSV(text) {
  const lines = text.trim().split('\n')
  const rows = lines
    .map((line) => {
      const cols = line.split(',').map((c) => c.trim().replace(/^"|"$/g, ''))
      return { companyName: cols[0] ?? '', companyDomain: cols[1] ?? '' }
    })
    .filter((r) => r.companyName)
  return rows
}

function AddAccountModal({ open, onClose, onAdded, projectId }) {
  const isCohortMode = !!projectId
  useCaptureOpen(open, { name: isCohortMode ? 'Add Account to Cohort' : 'Add Account' })
  const [activeTab, setActiveTab] = useState('manual')
  const [rows, setRows] = useState([emptyRow()])
  const [file, setFile] = useState(null)
  const [submitting, setSubmitting] = useState(false)
  const [availableAccounts, setAvailableAccounts] = useState([])
  const [selectedKeys, setSelectedKeys] = useState([])
  const [loadingAccounts, setLoadingAccounts] = useState(false)
  const [accountsError, setAccountsError] = useState(null)

  useEffect(() => {
    if (!open || !isCohortMode) return undefined
    let cancelled = false
    setLoadingAccounts(true)
    setAccountsError(null)
    setSelectedKeys([])
    Promise.all([listAccounts(), listAccountsForProject(projectId)])
      .then(([teamAccounts, cohortAccounts]) => {
        if (cancelled) return
        const inCohort = new Set((cohortAccounts || []).map((row) => row.id))
        setAvailableAccounts((teamAccounts || []).filter((row) => !inCohort.has(row.id)))
      })
      .catch((err) => {
        if (!cancelled) setAccountsError(err.message || 'Failed to load accounts')
      })
      .finally(() => {
        if (!cancelled) setLoadingAccounts(false)
      })
    return () => {
      cancelled = true
    }
  }, [open, isCohortMode, projectId])

  const updateRow = (index, field, value) => {
    setRows((prev) => prev.map((row, i) => (i === index ? { ...row, [field]: value } : row)))
  }

  const addRow = () => setRows((prev) => [...prev, emptyRow()])

  const reset = () => {
    setRows([emptyRow()])
    setFile(null)
    setActiveTab('manual')
    setSelectedKeys([])
    setAvailableAccounts([])
    setAccountsError(null)
  }

  const handleCancel = () => {
    onClose()
    reset()
  }

  const handleSubmit = async () => {
    if (isCohortMode) {
      if (!selectedKeys.length) {
        message.warning('Select at least one account')
        return
      }
      setSubmitting(true)
      try {
        await addAccountsToProject(projectId, selectedKeys)
        capture('account added', { source: 'cohort', count: selectedKeys.length, project_id: projectId })
        message.success(`Added ${selectedKeys.length} account${selectedKeys.length > 1 ? 's' : ''} to cohort`)
        onClose()
        reset()
        onAdded?.()
      } catch (err) {
        message.error(`Failed to add accounts: ${err.message}`)
      } finally {
        setSubmitting(false)
      }
      return
    }

    let toInsert = []

    if (activeTab === 'manual') {
      toInsert = rows.filter((r) => r.companyName.trim())
    } else if (activeTab === 'csv' && file) {
      try {
        const text = await file.text()
        toInsert = parseCSV(text)
      } catch {
        message.error('Failed to read CSV file')
        return
      }
    }

    if (!toInsert.length) {
      message.warning('Please enter at least one company name')
      return
    }

    setSubmitting(true)
    try {
      await addAccounts(toInsert.map((r) => ({ name: r.companyName, domain: r.companyDomain || undefined })))
      capture('account added', { source: activeTab === 'csv' ? 'csv' : 'manual', count: toInsert.length })
      message.success(`Added ${toInsert.length} account${toInsert.length > 1 ? 's' : ''}`)
      onClose()
      reset()
      onAdded?.()
    } catch (err) {
      message.error(`Failed to add accounts: ${err.message}`)
    } finally {
      setSubmitting(false)
    }
  }

  const portfolioItems = [
    {
      key: 'manual',
      label: 'Manually',
      children: (
        <Space orientation="vertical" size={12} style={{ width: '100%' }}>
          {rows.map((row, i) => (
            <Space key={i} size={8}>
              <Input
                placeholder="Company name"
                value={row.companyName}
                onChange={(e) => updateRow(i, 'companyName', e.target.value)}
              />
              <Input
                placeholder="Company domain"
                value={row.companyDomain}
                onChange={(e) => updateRow(i, 'companyDomain', e.target.value)}
              />
            </Space>
          ))}
          <Button icon={<PlusOutlined />} onClick={addRow}>
            Add more
          </Button>
        </Space>
      ),
    },
    {
      key: 'csv',
      label: 'Upload CSV',
      children: (
        <Upload.Dragger
          accept=".csv"
          maxCount={1}
          fileList={file ? [file] : []}
          beforeUpload={(newFile) => {
            setFile(newFile)
            return false
          }}
          onRemove={() => setFile(null)}
        >
          <p className="ant-upload-drag-icon">
            <InboxOutlined />
          </p>
          <p>Click or drag a CSV file to this area to upload</p>
        </Upload.Dragger>
      ),
    },
  ]

  return (
    <Modal
      title={isCohortMode ? 'Add Account to Cohort' : 'Add Account'}
      open={open}
      onCancel={handleCancel}
      width={isCohortMode ? 720 : undefined}
      footer={[
        <Button
          key="submit"
          type="primary"
          loading={submitting}
          disabled={isCohortMode && !selectedKeys.length}
          onClick={handleSubmit}
        >
          {isCohortMode ? 'Add to Cohort' : 'Add Accounts'}
        </Button>,
      ]}
    >
      {isCohortMode ? (
        <>
          <Alert
            type="info"
            showIcon
            title="Select accounts from your team portfolio to add to this cohort."
            style={{ marginBottom: 16 }}
          />
          {loadingAccounts ? (
            <div style={{ display: 'flex', justifyContent: 'center', padding: 32 }}>
              <Spin />
            </div>
          ) : accountsError ? (
            <Alert type="error" showIcon title={accountsError} />
          ) : (
            <Table
              className="app-table-bordered"
              size="middle"
              columns={cohortAccountColumns}
              dataSource={availableAccounts}
              rowKey="id"
              rowSelection={{ selectedRowKeys: selectedKeys, onChange: setSelectedKeys }}
              pagination={false}
              bordered
              scroll={{ y: 360 }}
              locale={{ emptyText: 'All team accounts are already in this cohort.' }}
            />
          )}
        </>
      ) : (
        <Tabs activeKey={activeTab} onChange={setActiveTab} items={portfolioItems} />
      )}
    </Modal>
  )
}

export default AddAccountModal
