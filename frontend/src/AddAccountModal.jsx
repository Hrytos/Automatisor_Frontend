import { useEffect, useState } from 'react'
import { Modal, Tabs, Input, Button, Upload, Space, message, Table, Avatar, Alert, Spin, Typography } from 'antd'
import { PlusOutlined, InboxOutlined, DeleteOutlined } from '@ant-design/icons'
import PeopleCountCell from './PeopleCountCell.jsx'
import { addAccounts, addAccountsToProject, listAccounts, listAccountsForProject } from './api/accounts.js'
import { capture, useCaptureOpen } from './lib/analytics.js'
import {
  formatAddAccountSuccess,
  formatCapacityHint,
  getTeamPlanContext,
  refreshTeamPlanContext,
} from './plans/index.js'
import {
  CAMPAIGN_MULTI_ACCOUNT_PLAN_MESSAGE,
  formatCampaignAccountCapMessage,
  getCampaignAccountsPerProjectLimit,
} from './features/prospect/planCampaign.js'

const { Text } = Typography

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
    render: (_, row) => ((row.facilitiesCount ?? 0) > 0 ? String(row.facilitiesCount) : '—'),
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
    .filter((r) => r.companyName || r.companyDomain)
  return rows
}

function AddAccountModal({ open, onClose, onAdded, projectId }) {
  const isCohortMode = !!projectId
  useCaptureOpen(open, { name: isCohortMode ? 'Add Account to Campaign' : 'Add Account' })
  const [activeTab, setActiveTab] = useState('manual')
  const [rows, setRows] = useState([emptyRow()])
  const [file, setFile] = useState(null)
  const [submitting, setSubmitting] = useState(false)
  const [availableAccounts, setAvailableAccounts] = useState([])
  const [selectedKeys, setSelectedKeys] = useState([])
  const [loadingAccounts, setLoadingAccounts] = useState(false)
  const [accountsError, setAccountsError] = useState(null)
  const [capacityHint, setCapacityHint] = useState(null)
  const [campaignLinkedCount, setCampaignLinkedCount] = useState(0)
  const [campaignAccountLimit, setCampaignAccountLimit] = useState(null)

  useEffect(() => {
    if (!open) {
      setCapacityHint(null)
      return undefined
    }
    if (isCohortMode) {
      let cancelled = false
      Promise.all([listAccountsForProject(projectId), getTeamPlanContext()])
        .then(([cohortRows, plan]) => {
          if (cancelled) return
          const limit = getCampaignAccountsPerProjectLimit(plan)
          const linked = (cohortRows || []).length
          setCampaignLinkedCount(linked)
          setCampaignAccountLimit(limit)
          if (limit != null && linked >= limit) {
            setCapacityHint(CAMPAIGN_MULTI_ACCOUNT_PLAN_MESSAGE)
          } else if (limit === 1) {
            setCapacityHint(formatCampaignAccountCapMessage(plan))
          } else {
            setCapacityHint(null)
          }
        })
        .catch(() => {
          if (!cancelled) setCapacityHint(null)
        })
      return () => {
        cancelled = true
      }
    }
    let cancelled = false
    getTeamPlanContext()
      .then((plan) => {
        if (!cancelled) setCapacityHint(formatCapacityHint(plan, 'accounts'))
      })
      .catch(() => {
        if (!cancelled) setCapacityHint(null)
      })
    return () => {
      cancelled = true
    }
  }, [open, isCohortMode])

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

  const removeRow = (index) => {
    setRows((prev) => (prev.length <= 1 ? prev : prev.filter((_, i) => i !== index)))
  }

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
      if (selectedKeys.length > 1 && campaignAccountLimit === 1) {
        message.error(CAMPAIGN_MULTI_ACCOUNT_PLAN_MESSAGE)
        return
      }
      if (
        campaignAccountLimit != null &&
        campaignLinkedCount + selectedKeys.length > campaignAccountLimit
      ) {
        message.error(CAMPAIGN_MULTI_ACCOUNT_PLAN_MESSAGE)
        return
      }
      setSubmitting(true)
      try {
        await addAccountsToProject(projectId, selectedKeys)
        capture('account added', { source: 'cohort', count: selectedKeys.length, project_id: projectId })
        message.success(`Added ${selectedKeys.length} account${selectedKeys.length > 1 ? 's' : ''} to campaign`)
        onClose()
        reset()
        onAdded?.()
      } catch (err) {
        message.error(err.message || CAMPAIGN_MULTI_ACCOUNT_PLAN_MESSAGE)
      } finally {
        setSubmitting(false)
      }
      return
    }

    let toInsert = []

    if (activeTab === 'manual') {
      toInsert = rows.filter((r) => r.companyName.trim() || r.companyDomain.trim())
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
      message.warning('Please enter at least one company domain (name is optional when domain is set)')
      return
    }

    setSubmitting(true)
    try {
      const created = await addAccounts(
        toInsert.map((r) => ({ name: r.companyName, domain: r.companyDomain || undefined })),
      )
      capture('account added', { source: activeTab === 'csv' ? 'csv' : 'manual', count: toInsert.length })
      const plan = await refreshTeamPlanContext()
      const addedIds = (created || []).map((row) => row.id).filter(Boolean)
      message.success(formatAddAccountSuccess(plan, { addedIds }), 8)
      await onAdded?.(plan)
      onClose()
      reset()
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
        <div className="add-account-manual">
          <div className="add-account-row add-account-row--header">
            <Text type="secondary">Company domain</Text>
            <Text type="secondary">Company name (optional)</Text>
            <span aria-hidden />
          </div>
          {rows.map((row, i) => (
            <div key={i} className="add-account-row">
              <Input
                placeholder="e.g. acme.com"
                value={row.companyDomain}
                onChange={(e) => updateRow(i, 'companyDomain', e.target.value)}
              />
              <Input
                placeholder="e.g. Acme Corp"
                value={row.companyName}
                onChange={(e) => updateRow(i, 'companyName', e.target.value)}
              />
              <Button
                type="text"
                icon={<DeleteOutlined />}
                aria-label="Remove account row"
                disabled={rows.length === 1}
                onClick={() => removeRow(i)}
              />
            </div>
          ))}
          <Button type="dashed" block icon={<PlusOutlined />} onClick={addRow}>
            Add another account
          </Button>
        </div>
      ),
    },
    {
      key: 'csv',
      label: 'Upload CSV',
      children: (
        <div className="add-account-csv">
          <Text type="secondary" className="add-account-csv-hint">
            First column: company name. Second column: domain (optional). Header row is fine.
          </Text>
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
            <p className="ant-upload-text">Drop your CSV here, or click to browse</p>
            <p className="ant-upload-hint">One row per company</p>
          </Upload.Dragger>
        </div>
      ),
    },
  ]

  return (
    <Modal
      className="add-account-modal"
      title={isCohortMode ? 'Add Account to Campaign' : 'Add Account'}
      open={open}
      onCancel={handleCancel}
      width={isCohortMode ? 720 : 560}
      destroyOnHidden
      styles={{ body: { paddingTop: 8 } }}
      footer={[
        <Button key="cancel" onClick={handleCancel}>
          Cancel
        </Button>,
        <Button
          key="submit"
          type="primary"
          loading={submitting}
          disabled={
            isCohortMode &&
            (!selectedKeys.length ||
              (campaignAccountLimit != null && campaignLinkedCount >= campaignAccountLimit))
          }
          onClick={handleSubmit}
        >
          {isCohortMode ? 'Add to Campaign' : 'Add Accounts'}
        </Button>,
      ]}
    >
      {isCohortMode ? (
        <>
          <Text type="secondary" style={{ display: 'block', marginBottom: 16 }}>
            Select accounts from your team portfolio to add to this campaign.
          </Text>
          {capacityHint ? (
            <Alert type="warning" showIcon title={capacityHint} style={{ marginBottom: 16 }} />
          ) : null}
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
              rowSelection={{
                type: campaignAccountLimit === 1 ? 'radio' : 'checkbox',
                selectedRowKeys: selectedKeys,
                onChange: (keys) => {
                  if (campaignAccountLimit === 1 && keys.length > 1) {
                    message.warning(CAMPAIGN_MULTI_ACCOUNT_PLAN_MESSAGE)
                    setSelectedKeys([keys[keys.length - 1]])
                    return
                  }
                  if (
                    campaignAccountLimit != null &&
                    campaignLinkedCount + keys.length > campaignAccountLimit
                  ) {
                    message.warning(CAMPAIGN_MULTI_ACCOUNT_PLAN_MESSAGE)
                    return
                  }
                  setSelectedKeys(keys)
                },
              }}
              pagination={false}
              bordered
              scroll={{ y: 360 }}
              locale={{ emptyText: 'All team accounts are already in this campaign.' }}
            />
          )}
        </>
      ) : (
        <>
          <Text type="secondary" style={{ display: 'block', marginBottom: 16 }}>
            Add companies to your portfolio for research and ideal facility profile matching.
          </Text>
          {capacityHint ? (
            <Alert type="info" showIcon title={capacityHint} style={{ marginBottom: 16 }} />
          ) : null}
          <Tabs activeKey={activeTab} onChange={setActiveTab} items={portfolioItems} />
        </>
      )}
    </Modal>
  )
}

export default AddAccountModal
