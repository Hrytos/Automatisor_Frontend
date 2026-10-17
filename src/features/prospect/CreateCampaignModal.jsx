import { useEffect, useMemo, useState } from 'react'
import { Modal, Steps, Input, Button, Typography, Table, Space, Avatar, Tag, Alert, ConfigProvider, Spin, message } from 'antd'
import { CloseOutlined } from '@ant-design/icons'
import PeopleCountCell from '../../PeopleCountCell.jsx'
import { primaryTagStyle, circleTagStyle, brandOrange, borderGray } from '../../tagStyles.js'
import { listAccounts } from '../../api/accounts.js'
import { computeAccountIcpFitCounts, listIcpSegments } from '../../api/icp.js'
import { FitCountBars, hasFitCounts, ICP_FIT_BANDS } from '../../FitCountBars.jsx'
import IfpColumnTitle from '../../components/IfpColumnTitle.jsx'
import { useCaptureOpen } from '../../lib/analytics.js'
import { getTeamPlanContext } from '../../plans/index.js'
import {
  CAMPAIGN_MULTI_ACCOUNT_PLAN_MESSAGE,
  formatCampaignAccountCapMessage,
  getCampaignAccountsPerProjectLimit,
} from './planCampaign.js'

const MODAL_WIDTH = 900
const MODAL_BODY_MAX_HEIGHT = 560

const { Text } = Typography
const { TextArea } = Input

function EmptyCell() {
  return <span>-</span>
}

function SignalTags({ tags }) {
  if (!tags?.length) return <EmptyCell />
  const visible = tags.slice(0, 2)
  const overflow = tags.length - visible.length
  return (
    <Space orientation="vertical" size={6} style={{ alignItems: 'flex-start', width: '100%' }}>
      {visible.map((tag, i) => (
        <Tag
          key={`${i}-${tag}`}
          style={{
            ...primaryTagStyle,
            whiteSpace: 'normal',
            wordBreak: 'break-word',
            maxWidth: '100%',
            margin: 0,
            fontWeight: 400,
          }}
        >
          {tag}
        </Tag>
      ))}
      {overflow > 0 && <Tag style={circleTagStyle}>+{overflow}</Tag>}
    </Space>
  )
}

function facilitiesLabel(row) {
  if ((row.facilitiesCount ?? 0) > 0) return `${row.facilitiesCount} found`
  return 'Find'
}

function mapAccountRow(row, segments) {
  return {
    key: row.id,
    id: row.id,
    name: row.name,
    logo: row.logo,
    facilitiesCount: row.facilitiesCount ?? 0,
    accountLevelSignals: row.accountLevelBuyingSignals || [],
    icpFitCounts: computeAccountIcpFitCounts(row.id, segments, row.icpIds),
    people: row.peopleCount ?? 0,
  }
}

const accountColumns = [
  {
    title: 'Account',
    dataIndex: 'name',
    key: 'account',
    width: 180,
    render: (name, row) => (
      <Space size={8} align="center" style={{ whiteSpace: 'nowrap' }}>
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
    width: 90,
    render: (_, row) => facilitiesLabel(row),
  },
  {
    title: 'Account level Signals',
    dataIndex: 'accountLevelSignals',
    key: 'accountLevelSignals',
    width: 260,
    render: (tags) => <SignalTags tags={tags} />,
  },
  {
    title: <IfpColumnTitle />,
    dataIndex: 'icpFitCounts',
    key: 'icpFit',
    width: 130,
    render: (counts) =>
      hasFitCounts(counts, ICP_FIT_BANDS) ? (
        <FitCountBars counts={counts} bands={ICP_FIT_BANDS} />
      ) : (
        <span>-</span>
      ),
  },
  {
    title: 'People',
    dataIndex: 'people',
    key: 'people',
    width: 90,
    render: (count) => <PeopleCountCell>{count ?? 0}</PeopleCountCell>,
  },
]

function CreateCampaignModal({ open, onClose, onCreate, creating = false }) {
  useCaptureOpen(open, { name: 'New Campaign' })
  const [step, setStep] = useState(0)
  const [name, setName] = useState('')
  const [selectedKeys, setSelectedKeys] = useState([])
  const [accounts, setAccounts] = useState([])
  const [loadingAccounts, setLoadingAccounts] = useState(false)
  const [accountsError, setAccountsError] = useState(null)
  const [planContext, setPlanContext] = useState(null)

  const accountLimit = getCampaignAccountsPerProjectLimit(planContext)
  const singleAccountMode = accountLimit === 1
  const capMessage = formatCampaignAccountCapMessage(planContext)

  useEffect(() => {
    if (!open) return
    let cancelled = false
    setLoadingAccounts(true)
    setAccountsError(null)
    Promise.all([listAccounts(), listIcpSegments(), getTeamPlanContext()])
      .then(([rows, segments, plan]) => {
        if (cancelled) return
        setPlanContext(plan)
        setAccounts(rows.map((row) => mapAccountRow(row, segments)))
      })
      .catch((err) => {
        if (cancelled) return
        setAccountsError(err.message || 'Failed to load accounts')
      })
      .finally(() => {
        if (!cancelled) setLoadingAccounts(false)
      })
    return () => {
      cancelled = true
    }
  }, [open])

  const reset = () => {
    setStep(0)
    setName('')
    setSelectedKeys([])
  }

  const handleClose = () => {
    onClose()
    reset()
  }

  const selectedAccounts = accounts.filter((account) => selectedKeys.includes(account.key))

  const removeAccount = (key) => setSelectedKeys((prev) => prev.filter((k) => k !== key))

  const rowSelection = useMemo(() => {
    const onChange = (keys) => {
      if (singleAccountMode) {
        if (keys.length > 1) {
          message.warning(CAMPAIGN_MULTI_ACCOUNT_PLAN_MESSAGE)
        }
        setSelectedKeys(keys.length ? [keys[keys.length - 1]] : [])
        return
      }
      if (accountLimit != null && keys.length > accountLimit) {
        message.warning(CAMPAIGN_MULTI_ACCOUNT_PLAN_MESSAGE)
        setSelectedKeys(keys.slice(0, accountLimit))
        return
      }
      setSelectedKeys(keys)
    }
    return {
      type: singleAccountMode ? 'radio' : 'checkbox',
      selectedRowKeys: selectedKeys,
      onChange,
    }
  }, [selectedKeys, singleAccountMode, accountLimit])

  const handleCreate = async () => {
    if (accountLimit === 1 && selectedAccounts.length > 1) {
      message.error(CAMPAIGN_MULTI_ACCOUNT_PLAN_MESSAGE)
      return
    }
    try {
      await onCreate({ name, accounts: selectedAccounts })
      handleClose()
    } catch {
      // Parent shows error; keep modal open for retry.
    }
  }

  const canAdvanceFromAccounts = selectedKeys.length > 0

  return (
    <Modal
      title="New Campaign"
      open={open}
      onCancel={handleClose}
      footer={null}
      width={MODAL_WIDTH}
      destroyOnHidden
      styles={{ body: { maxHeight: MODAL_BODY_MAX_HEIGHT, overflowY: 'auto' } }}
    >
      <ConfigProvider theme={{ components: { Steps: { colorPrimary: brandOrange } } }}>
        <Steps
          current={step}
          items={[{ title: 'Name the Campaign' }, { title: 'Select Accounts' }, { title: 'Review' }]}
          style={{ marginBottom: 32 }}
        />
      </ConfigProvider>

      {step === 0 && (
        <div>
          <Text strong style={{ display: 'block', marginBottom: 8 }}>
            Name
          </Text>
          <Input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Modex 2026 Target list"
            style={{ marginBottom: 24 }}
          />
          <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
            <Button type="primary" disabled={!name.trim()} onClick={() => setStep(1)}>
              Select Accounts
            </Button>
          </div>
        </div>
      )}

      {step === 1 && (
        <div>
          <Alert
            type="info"
            showIcon
            title={`Select accounts for campaign: ${name}`}
            description={capMessage || undefined}
            style={{ marginBottom: 16 }}
          />
          {loadingAccounts ? (
            <Spin />
          ) : accountsError ? (
            <Alert type="error" showIcon title={accountsError} />
          ) : (
            <Table
              className="app-table-bordered account-picker-table"
              size="middle"
              tableLayout="fixed"
              columns={accountColumns}
              dataSource={accounts}
              rowKey="key"
              rowSelection={rowSelection}
              pagination={false}
              bordered
              scroll={{ y: 320 }}
              locale={{ emptyText: 'No accounts on your team portfolio yet.' }}
            />
          )}
          <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 16 }}>
            <Button type="primary" disabled={!canAdvanceFromAccounts} onClick={() => setStep(2)}>
              Review
            </Button>
          </div>
        </div>
      )}

      {step === 2 && (
        <div>
          <Text strong style={{ display: 'block', marginBottom: 8 }}>
            Name
          </Text>
          <TextArea
            value={name}
            onChange={(e) => setName(e.target.value)}
            autoSize={{ minRows: 2, maxRows: 4 }}
            style={{ marginBottom: 24 }}
          />
          <Text strong style={{ display: 'block', marginBottom: 8 }}>
            Accounts
          </Text>
          <Space orientation="vertical" size={10} style={{ width: '100%', marginBottom: 24 }}>
            {selectedAccounts.map((account) => (
              <div
                key={account.key}
                style={{
                  border: `1px solid ${borderGray}`,
                  borderRadius: 8,
                  padding: 12,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 10,
                }}
              >
                <Space size={10} align="center">
                  {account.logo ? (
                    <Avatar src={account.logo} shape="square" size={24} />
                  ) : (
                    <Avatar shape="square" size={24}>
                      {account.name.charAt(0)}
                    </Avatar>
                  )}
                  <Text>{account.name}</Text>
                </Space>
                {!singleAccountMode ? (
                  <CloseOutlined style={{ cursor: 'pointer' }} onClick={() => removeAccount(account.key)} />
                ) : null}
              </div>
            ))}
          </Space>
          <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
            <Button type="primary" loading={creating} disabled={!selectedAccounts.length} onClick={handleCreate}>
              Create Campaign
            </Button>
          </div>
        </div>
      )}
    </Modal>
  )
}

export default CreateCampaignModal
