import { useEffect, useRef, useState } from 'react'
import { Modal, Button, Space, message, Table, Avatar, Alert, Spin, Typography, Tabs, Upload, Tag } from 'antd'
import { DownloadOutlined, InboxOutlined } from '@ant-design/icons'
import AddAccountFacilityForm from './AddAccountFacilityForm.jsx'
import AddAccountProgress from './components/AddAccountProgress.jsx'
import { SITE_SEARCH_VERBS } from './components/siteSearchVerbs.js'
import Drawer from './AppDrawer.jsx'
import PeopleCountCell from './PeopleCountCell.jsx'
import { addAccountsToProject, listAccounts, listAccountsForProject } from './api/accounts.js'
import { normalizeDomain } from './utils/domain.js'
import { NOT_US_LINE } from './services/usPresence.js'
import {
  FINAL_STATES,
  clearCsvRun,
  csvRunActive,
  csvRunCounts,
  resumeCsvRun,
  listenCsvRunAdded,
  startCsvRun,
  useCsvRun,
} from './services/csvAccountRun.js'
import { capture, useCaptureOpen } from './lib/analytics.js'
import { formatCapacityHint, getTeamPlanContext } from './plans/index.js'
import {
  CAMPAIGN_MULTI_ACCOUNT_PLAN_MESSAGE,
  formatCampaignAccountCapMessage,
  getCampaignAccountsPerProjectLimit,
} from './features/prospect/planCampaign.js'

const { Text } = Typography

const DOMAIN_PATTERN = /^[a-z0-9.-]+\.[a-z]{2,}$/

/** The CSV upload steps, as for one company (AddAccountFacilityForm). */
const CSV_STEPS = [
  { key: 'domain', label: 'Verifying the domains and US facilities' },
  { key: 'sites', label: 'Discovering facilities', verbs: SITE_SEARCH_VERBS },
]

/** Each company's state in a CSV upload: the tag, its colour, and a line under it. */
const ROW_STATES = {
  waiting: { tag: 'Waiting', color: 'default' },
  checking: { tag: 'Checking', color: 'processing', line: 'Checking the domain and US facilities.' },
  no_website: { tag: 'Not added', color: 'error', line: 'The domain leads nowhere.' },
  not_us: { tag: 'Not added', color: 'warning', line: `No US facilities. ${NOT_US_LINE}` },
  ready: { tag: 'Adding', color: 'processing' },
  queued: { tag: 'In line', color: 'default', line: 'Waiting for a site search slot.' },
  searching: { tag: 'Finding facilities', color: 'processing' },
  // Sites found now, or searched within the day limit: nothing more to show.
  found: { tag: 'Done', color: 'success' },
  already: { tag: 'Done', color: 'success' },
  none: { tag: 'No facilities found', color: 'default' },
  outside_icp: { tag: 'Added (outside ICP)', color: 'default', line: 'Not a warehousing company — kept for reference only.' },
  failed: { tag: 'Search failed', color: 'error' },
}

function rowLine(row) {
  const base = ROW_STATES[row.state] || ROW_STATES.waiting
  if (row.state === 'failed') return row.error || ''
  return base.line || ''
}


/** The CSV steps (AddAccountProgress), from where the companies are. */
function csvSteps(rows) {
  const checking = rows.some((row) => ['waiting', 'checking'].includes(row.state))
  const searching = rows.some((row) => ['ready', 'queued', 'searching'].includes(row.state))
  const notAdded = rows.filter((row) => ['no_website', 'not_us'].includes(row.state)).length
  return CSV_STEPS.map((step) => {
    if (step.key === 'domain') {
      return { ...step, status: checking ? 'running' : 'done', note: notAdded ? `${notAdded} not added (see the list).` : '' }
    }
    return { ...step, status: checking ? 'waiting' : searching ? 'running' : 'done' }
  })
}

/** "37 of 100 finished · 2 finding facilities · 54 waiting": the list in one line. */
function CsvSummary({ rows }) {
  const c = csvRunCounts(rows)
  const parts = [`${c.finished} of ${c.total} finished`]
  if (c.searching) parts.push(`${c.searching} finding facilities`)
  if (c.waiting) parts.push(`${c.waiting} waiting`)
  if (c.notAdded) parts.push(`${c.notAdded} not added`)
  return <Text type="secondary">{parts.join(' · ')}</Text>
}

/** The companies of a CSV upload and where each one is. */
function CsvRows({ rows }) {
  return (
    <ul className="add-account-csv-rows" aria-live="polite">
      {rows.map((row) => {
        const state = ROW_STATES[row.state] || ROW_STATES.waiting
        const line = rowLine(row)
        return (
          <li key={row.domain}>
            <span className="add-account-csv-name">
              <span>{row.name || row.domain}</span>
              {row.name ? <Text type="secondary">{row.domain}</Text> : null}
            </span>
            <Tag color={state.color}>{state.tag}</Tag>
            {line ? <Text type="secondary" className="add-account-csv-line">{line}</Text> : null}
          </li>
        )
      })}
    </ul>
  )
}

function parseCsvLine(line) {
  const cells = []
  let current = ''
  let quoted = false
  for (let i = 0; i < line.length; i += 1) {
    const char = line[i]
    if (char === '"') {
      if (quoted && line[i + 1] === '"') {
        current += '"'
        i += 1
      } else {
        quoted = !quoted
      }
    } else if (char === ',' && !quoted) {
      cells.push(current.trim())
      current = ''
    } else {
      current += char
    }
  }
  cells.push(current.trim())
  return cells
}

function parseAccountsCsv(text) {
  const lines = String(text || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map(parseCsvLine)
  if (!lines.length) return { rows: [], skipped: 0 }

  const header = lines[0].map((cell) => cell.toLowerCase().replace(/\s+/g, '_'))
  const hasHeader = header.includes('domain') || header.includes('website') || header.includes('account_name')
  const data = hasHeader ? lines.slice(1) : lines
  const column = (names, fallback) => {
    if (!hasHeader) return fallback
    const index = names.findIndex((name) => header.includes(name))
    return index === -1 ? -1 : header.indexOf(names[index])
  }
  const domainIndex = column(['domain', 'website', 'account_domain'], 0)
  const nameIndex = column(['account_name', 'name', 'company', 'company_name'], 1)
  const seen = new Set()
  const rows = []
  let skipped = 0
  for (const cells of data) {
    const domain = normalizeDomain(domainIndex >= 0 ? cells[domainIndex] : '')
    const name = nameIndex >= 0 ? String(cells[nameIndex] || '').trim() : ''
    if (!DOMAIN_PATTERN.test(domain) || seen.has(domain)) {
      skipped += 1
      continue
    }
    seen.add(domain)
    rows.push({ domain, name })
  }
  return { rows, skipped }
}

function downloadAccountTemplate() {
  const csv = 'domain,account_name\nwww.example.com,Example\n'
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = 'accounts-template.csv'
  link.click()
  URL.revokeObjectURL(url)
}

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

/**
 * initialAccount: { name, domain, note } to fill the form (Market Watch: a company in the news).
 * note replaces the line above the form.
 */
function AddAccountModal({ open, onClose, onAdded, projectId, initialAccount = null }) {
  const isCohortMode = !!projectId
  useCaptureOpen(open, { name: isCohortMode ? 'Add Account to Campaign' : 'Add Account' })
  const [submitting, setSubmitting] = useState(false)
  const [availableAccounts, setAvailableAccounts] = useState([])
  const [selectedKeys, setSelectedKeys] = useState([])
  const [loadingAccounts, setLoadingAccounts] = useState(false)
  const [accountsError, setAccountsError] = useState(null)
  const [capacityHint, setCapacityHint] = useState(null)
  const [campaignLinkedCount, setCampaignLinkedCount] = useState(0)
  const [campaignAccountLimit, setCampaignAccountLimit] = useState(null)
  const [csvMode, setCsvMode] = useState(false)
  const [csvFile, setCsvFile] = useState(null)
  // The CSV upload: one run for every drawer, kept in this browser (a refresh carries it on).
  const csvRun = useCsvRun()
  const csvRows = csvRun?.rows || null
  // Busy: a tab is working on it. Unfinished but not busy: it stopped (another team, or too old).
  const csvBusy = csvRunActive(csvRun)
  const csvStopped = !csvBusy && Boolean(csvRows?.some((row) => !FINAL_STATES.has(row.state)))

  // A CSV left unfinished by a refresh carries on (no-op when there is none).
  useEffect(() => {
    if (isCohortMode) return
    resumeCsvRun().catch((err) => console.warn('[accounts] CSV resume', err))
  }, [isCohortMode])
  // This drawer hears about the accounts a CSV adds, open or not (its page loads them again).
  const onAddedRef = useRef(onAdded)
  onAddedRef.current = onAdded
  useEffect(() => {
    if (isCohortMode) return undefined
    return listenCsvRunAdded((...args) => onAddedRef.current?.(...args))
  }, [isCohortMode])
  // Opened with a CSV in the list: show it.
  useEffect(() => {
    if (open && csvRows) setCsvMode(true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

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

  const reset = () => {
    setSelectedKeys([])
    setAvailableAccounts([])
    setAccountsError(null)
    setCsvMode(false)
    setCsvFile(null)
    if (!csvBusy) clearCsvRun()
  }

  const handleCsvSubmit = async () => {
    if (!csvFile || submitting) return
    let parsed
    try {
      parsed = parseAccountsCsv(await csvFile.text())
    } catch {
      message.error('Failed to read the CSV file')
      return
    }
    if (!parsed.rows.length) {
      message.warning('The CSV needs at least one domain')
      return
    }
    setSubmitting(true)
    try {
      await startCsvRun(parsed.rows, { skipped: parsed.skipped })
    } catch (err) {
      message.error(err.message || 'Failed to add accounts')
    } finally {
      setSubmitting(false)
    }
  }

  // Closing does not stop a CSV: it keeps running, and its list is there when the drawer opens.
  const handleCancel = () => {
    onClose()
    if (csvBusy) {
      setCsvFile(null)
      return
    }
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
    }
  }

  if (!isCohortMode) {
    return (
      <Drawer title="Add Account" open={open} onClose={handleCancel} width={480} destroyOnHidden>
        <Tabs
          activeKey={csvMode ? 'csv' : 'one'}
          onChange={(key) => setCsvMode(key === 'csv')}
          items={[
            {
              key: 'one',
              label: 'One company',
              children: (
                <>
                  <Text type="secondary" style={{ display: 'block', marginBottom: 16 }}>
                    {initialAccount?.note || 'Add a company by its domain. Its sites show on the Discover map.'}
                  </Text>
                  {capacityHint ? <Alert type="info" showIcon title={capacityHint} style={{ marginBottom: 16 }} /> : null}
                  <AddAccountFacilityForm
                    open={open && !csvMode}
                    mode="account"
                    showCapacity={false}
                    initialName={initialAccount?.name || ''}
                    initialWebsite={initialAccount?.domain || ''}
                    onCompleted={async (plan, result) => {
                      await onAdded?.(plan, result)
                      if (result?.stayHere) return
                      onClose()
                      reset()
                    }}
                  />
                </>
              ),
            },
            {
              key: 'csv',
              label: 'Upload CSV',
              children: (
                <Space orientation="vertical" size={16} style={{ width: '100%' }}>
                  <Text type="secondary">
                    Upload a CSV of domains. These accounts are added to the list only.
                  </Text>
                  <Button icon={<DownloadOutlined />} onClick={downloadAccountTemplate}>
                    Download template
                  </Button>
                  <Upload.Dragger
                    accept=".csv,text/csv"
                    disabled={csvBusy}
                    maxCount={1}
                    fileList={csvFile ? [csvFile] : []}
                    beforeUpload={(file) => {
                      setCsvFile(file)
                      return false
                    }}
                    onRemove={() => setCsvFile(null)}
                  >
                    <p className="ant-upload-drag-icon">
                      <InboxOutlined />
                    </p>
                    <p>Click or drag a CSV file to upload</p>
                  </Upload.Dragger>
                  {csvBusy ? <AddAccountProgress steps={csvSteps(csvRows)} /> : null}
                  {csvRows ? <CsvSummary rows={csvRows} /> : null}
                  {csvStopped ? (
                    <Alert type="info" showIcon title="This upload stopped before it finished. Upload the CSV again to finish it." />
                  ) : null}
                  {csvRows ? <CsvRows rows={csvRows} /> : null}
                  {csvBusy ? null : csvRows ? (
                    <Space>
                      <Button
                        type="primary"
                        onClick={() => {
                          onClose()
                          reset()
                        }}
                      >
                        Done
                      </Button>
                      <Button
                        onClick={() => {
                          clearCsvRun()
                          setCsvFile(null)
                        }}
                      >
                        Upload another CSV
                      </Button>
                    </Space>
                  ) : (
                    <Button type="primary" onClick={handleCsvSubmit} disabled={!csvFile} loading={submitting}>
                      Add accounts
                    </Button>
                  )}
                </Space>
              ),
            },
          ]}
        />
      </Drawer>
    )
  }

  return (
    <Modal
      className="add-account-modal"
      title="Add Account to Campaign"
      open={open}
      onCancel={handleCancel}
      width={720}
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
            !selectedKeys.length ||
            (campaignAccountLimit != null && campaignLinkedCount >= campaignAccountLimit)
          }
          onClick={handleSubmit}
        >
          Add to Campaign
        </Button>,
      ]}
    >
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
    </Modal>
  )
}

export default AddAccountModal
