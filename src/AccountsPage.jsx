import { useCallback, useEffect, useRef, useState } from 'react'
import { Typography, Table, Tag, Avatar, Space, Tooltip, Button, Spin, Alert, message } from 'antd'
import {
  FileTextOutlined,
  StarOutlined,
  StarFilled,
  SyncOutlined,
  ArrowUpOutlined,
  ArrowDownOutlined,
} from '@ant-design/icons'
import { primaryTagStyle, circleTagStyle, brandOrange } from './tagStyles.js'
import { listAccounts } from './api/accounts.js'
import { computeAccountIcpFitCounts, computeAccountIcpFitPercent, listIcpSegments } from './api/icp.js'
import AddAccountModal from './AddAccountModal.jsx'
import Drawer from './AppDrawer.jsx'
import FacilitiesPanel from './FacilitiesPanel.jsx'
import AccountLevelSignalsPanel from './AccountLevelSignalsPanel.jsx'
import NotesPanel from './NotesPanel.jsx'
import AccountIcpFitPanel from './AccountIcpFitPanel.jsx'
import PeopleCountCell from './PeopleCountCell.jsx'
import { FitCell, FitCountBars, ICP_FIT_BANDS, SOLUTION_FIT_BANDS } from './FitCountBars.jsx'
import PortfolioMetricCell from './PortfolioMetricCell.jsx'
import { getCurrentAbmUser } from './lib/abmUser.js'
import {
  buildAccountProcessingFlags,
  formatAccountFacilitiesLabel,
  resolvePortfolioCellState,
} from './lib/portfolioCellState.js'
import {
  getTeamPlanContext,
  hasIntegration,
  isSeedAccount,
  refreshTeamPlanContext,
} from './plans/index.js'
import { capture } from './lib/analytics.js'
import { isOpenAiCreditsExhausted, isOpenAiPaused } from './lib/openAiRateLimit.js'

const { Title, Text } = Typography

function hasBandCounts(counts, bands) {
  return bands.some(({ key }) => (counts?.[key] || 0) > 0)
}

/** Keep polling when rollups may have updated server-side but local row is stale. */
function accountNeedsPolling(row, segments) {
  if (
    row.processing?.accountSignalsProcessing ||
    row.processing?.solutionFitProcessing ||
    row.processing?.icpFitProcessing
  ) {
    return true
  }
  if (row.processing?.planQueued) return false
  const facilitiesCount = row.facilitiesCount ?? 0
  if (facilitiesCount === 0) return false
  if (!(row.accountLevelBuyingSignals || []).length) return true
  if (!hasBandCounts(row.solutionFitCounts || {}, SOLUTION_FIT_BANDS)) return true
  if (segments.length > 0 && !hasBandCounts(row.icpFitCounts || {}, ICP_FIT_BANDS)) return true
  return false
}

function SignalTags({ tags, processingState }) {
  if (processingState === 'processing') {
    return <PortfolioMetricCell state="processing" kind="accountSignals" label="Processing" />
  }
  if (!tags?.length) {
    return <PortfolioMetricCell state="empty" kind="accountSignals" showEmptyHint />
  }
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

function FacilitiesCell({ row, onOpen, planQueued }) {
  const state = resolvePortfolioCellState({
    kind: 'facilities',
    row,
    processing: row.processing,
    planQueued,
  })
  return (
    <PortfolioMetricCell state={state} kind="facilities" showEmptyHint>
      <span style={{ cursor: 'pointer' }} onClick={onOpen}>
        {formatAccountFacilitiesLabel(row)}
      </span>
    </PortfolioMetricCell>
  )
}

function SortToggleIcon({ direction, onClick }) {
  const Icon = direction === 'asc' ? ArrowUpOutlined : ArrowDownOutlined
  return (
    <Icon
      style={{ cursor: 'pointer', marginLeft: 6, color: direction ? brandOrange : undefined }}
      onClick={(e) => {
        e.stopPropagation()
        onClick()
      }}
    />
  )
}

function AccountActions({ onNotes }) {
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

function AccountsPage({
  isActive = true,
  onOpenFacilities,
  onOpenPeople,
  onOpenFacilityResearch,
  filter,
  onClearFilter,
}) {
  const [accounts, setAccounts] = useState([])
  const [segments, setSegments] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [addAccountOpen, setAddAccountOpen] = useState(false)
  const [panel, setPanel] = useState(null)
  const [solutionFitSortDir, setSolutionFitSortDir] = useState(null)
  const [icpFitSortDir, setIcpFitSortDir] = useState(null)
  const [planContext, setPlanContext] = useState(null)
  const [onboardingComplete, setOnboardingComplete] = useState(false)
  const accountsRef = useRef([])
  const planContextRef = useRef(null)
  const onboardingRef = useRef(false)
  const segmentsRef = useRef([])
  accountsRef.current = accounts
  planContextRef.current = planContext
  onboardingRef.current = onboardingComplete
  segmentsRef.current = segments

  const enrichAccountRow = useCallback((row, segs, plan, onboarding) => {
    const icpFitCounts = computeAccountIcpFitCounts(row.id, segs, row.icpIds)
    const eligibleAccountIds = new Set(plan?.processing?.eligibleAccountIds || [])
    const planQueued = Boolean(
      onboarding && plan && !isSeedAccount(row.id) && !eligibleAccountIds.has(String(row.id)),
    )
    const processing = buildAccountProcessingFlags({
      accountResearchRow: row.accountResearchRow || null,
      accountSignals: row.accountLevelBuyingSignals || [],
      facilitiesCount: row.facilitiesCount ?? 0,
      solutionFitCounts: row.solutionFitCounts || {},
      icpFitCounts,
      siteActivity: row.siteActivity || {},
      hasIcpSegments: segs.length > 0,
      planQueued,
    })
    return {
      ...row,
      icpFit: computeAccountIcpFitPercent(row.id, segs, row.icpIds),
      icpFitCounts,
      processing,
    }
  }, [])

  const fetchAccounts = useCallback(async ({ refreshPlan = false } = {}) => {
    const loadPlan = refreshPlan ? refreshTeamPlanContext : getTeamPlanContext
    const [rows, segs, plan, user] = await Promise.all([
      listAccounts(),
      listIcpSegments(),
      loadPlan(),
      getCurrentAbmUser(),
    ])
    const onboarding = Boolean(user?.onboarding_complete)
    setSegments(segs)
    setPlanContext(plan)
    setOnboardingComplete(onboarding)
    planContextRef.current = plan
    onboardingRef.current = onboarding
    const enriched = rows.map((row) => enrichAccountRow(row, segs, plan, onboarding))
    setAccounts(enriched)
    return enriched
  }, [enrichAccountRow])

  const kickMissingAccountPipelines = useCallback(async (rows, { fullScan = false } = {}) => {
    if (isOpenAiPaused()) return
    const { processAllPendingAccountPipelines, processPendingAccountPipelines } = await import(
      './services/researchPipeline.js',
    )
    if (fullScan) {
      await processAllPendingAccountPipelines().catch((err) =>
        console.error('[pipeline] Pending account pipelines failed', err),
      )
      return
    }
    const pendingIds = (rows || [])
      .filter(
        (row) =>
          row.processing?.accountSignalsProcessing ||
          row.processing?.solutionFitProcessing ||
          row.processing?.icpFitProcessing,
      )
      .map((row) => row.id)
      .filter(Boolean)
    if (!pendingIds.length) return
    await processPendingAccountPipelines(pendingIds).catch((err) =>
      console.error('[pipeline] Pending account pipelines failed', err),
    )
  }, [])

  const loadAccounts = useCallback(
    async ({ fullScan = false, refreshPlan = false } = {}) => {
      const rows = await fetchAccounts({ refreshPlan })
      await kickMissingAccountPipelines(rows, { fullScan })
    },
    [fetchAccounts, kickMissingAccountPipelines],
  )

  useEffect(() => {
    setLoading(true)
    setError(null)
    loadAccounts({ fullScan: false })
      .catch((err) => {
        console.error('Failed to load accounts', err)
        setError(err.message || 'Failed to load accounts')
      })
      .finally(() => setLoading(false))
  }, [loadAccounts])

  // Poll while any account is processing or rollups may have landed server-side.
  useEffect(() => {
    if (!isActive) return undefined
    const id = setInterval(() => {
      if (!accountsRef.current.some((row) => accountNeedsPolling(row, segmentsRef.current))) {
        return
      }
      loadAccounts({ fullScan: false }).catch((err) =>
        console.error('Failed to refresh account signals', err),
      )
    }, 12000)
    return () => clearInterval(id)
  }, [isActive, loadAccounts])

  const eligibleAccountIds = new Set(planContext?.processing?.eligibleAccountIds || [])

  const isAccountProcessed = (accountId) =>
    isSeedAccount(accountId) || eligibleAccountIds.has(String(accountId))

  const isPlanQueued = (accountId) =>
    Boolean(onboardingComplete && planContext && !isAccountProcessed(accountId))

  const aiPaused = isOpenAiCreditsExhausted()

  const handlePullFromCrm = () => {
    capture('crm pull clicked', { surface: 'accounts' })
    if (!planContext || !hasIntegration(planContext.entitlements, 'crm')) {
      message.info('CRM integrations are not available on your current plan.')
      return
    }
    message.info('CRM pull is not connected yet.')
  }

  const openPanel = (type, row) => setPanel({ type, row })
  const closePanel = () => {
    if (panel?.type === 'facilities') {
      loadAccounts({ fullScan: false }).catch((err) =>
        console.error('Failed to refresh accounts after facilities panel', err),
      )
    }
    setPanel(null)
  }

  const handlePortfolioChange = useCallback(() => {
    loadAccounts({ fullScan: false, refreshPlan: true }).catch((err) =>
      console.error('Failed to refresh accounts after facility work', err),
    )
  }, [loadAccounts])

  const toggleIcpFitSort = () => {
    setSolutionFitSortDir(null)
    setIcpFitSortDir((prev) => (prev === 'desc' ? 'asc' : 'desc'))
  }
  const toggleSolutionFitSort = () => {
    setIcpFitSortDir(null)
    setSolutionFitSortDir((prev) => (prev === 'desc' ? 'asc' : 'desc'))
  }

  const matchingSegmentIds = (row) => {
    const names = segments
      .filter((seg) => (seg.matches || []).some((m) => m.account_id === row.id))
      .filter((seg) => String(seg.fitment || '').toLowerCase() !== 'low')
      .map((seg) => seg.segment)
    return names
  }

  let sortedAccounts = accounts
  if (filter?.segment) {
    const seg = segments.find((s) => s.segment === filter.segment)
    const ids = new Set((seg?.matches || []).map((m) => m.account_id).filter(Boolean))
    if (ids.size) sortedAccounts = sortedAccounts.filter((row) => ids.has(row.id))
  }
  if (icpFitSortDir) {
    const sign = icpFitSortDir === 'asc' ? -1 : 1
    sortedAccounts = [...sortedAccounts].sort((a, b) => sign * ((b.icpFit ?? -1) - (a.icpFit ?? -1)))
  } else if (solutionFitSortDir) {
    const sign = solutionFitSortDir === 'asc' ? -1 : 1
    sortedAccounts = [...sortedAccounts].sort(
      (a, b) => sign * ((b.solutionFit ?? -1) - (a.solutionFit ?? -1)),
    )
  }

  const columns = [
    {
      title: (
        <span>
          Account{' '}
          <Text type="secondary" style={{ fontWeight: 400 }}>
            ({sortedAccounts.length})
          </Text>
        </span>
      ),
      dataIndex: 'name',
      key: 'account',
      render: (name, row) => (
        <Space size={8} align="center">
          {row.logo ? (
            <Avatar src={row.logo} shape="square" size={24} />
          ) : (
            <Avatar shape="square" size={24}>
              {(name || '?').charAt(0)}
            </Avatar>
          )}
          <span>{name}</span>
          {onboardingComplete && planContext && !isAccountProcessed(row.id) ? (
            <Tag color="default">Queued</Tag>
          ) : null}
        </Space>
      ),
    },
    {
      title: 'Facilities',
      key: 'facilities',
      render: (_, row) => (
        <FacilitiesCell row={row} planQueued={isPlanQueued(row.id)} onOpen={() => openPanel('facilities', row)} />
      ),
    },
    {
      title: 'Account level Signals',
      dataIndex: 'accountLevelBuyingSignals',
      key: 'accountLevelSignals',
      render: (tags, row) => {
        const state = aiPaused
          ? 'error'
          : resolvePortfolioCellState({
              kind: 'accountSignals',
              row,
              processing: row.processing,
              planQueued: isPlanQueued(row.id),
            })
        return (
          <div
            style={{ cursor: tags?.length ? 'pointer' : 'default' }}
            onClick={() => tags?.length && openPanel('signals', row)}
          >
            {state === 'ready' ? (
              <SignalTags tags={tags} />
            ) : (
              <PortfolioMetricCell state={state} kind="accountSignals" label="Processing" showEmptyHint />
            )}
          </div>
        )
      },
    },
    {
      title: (
        <span>
          Solution Fit
          <SortToggleIcon direction={solutionFitSortDir} onClick={toggleSolutionFitSort} />
        </span>
      ),
      key: 'solutionFit',
      align: 'center',
      onHeaderCell: () => ({ style: { textAlign: 'center' } }),
      onCell: () => ({ style: { textAlign: 'center' } }),
      render: (_, row) => {
        const counts = row.solutionFitCounts || {}
        const state = aiPaused
          ? 'error'
          : resolvePortfolioCellState({
              kind: 'solutionFit',
              row,
              processing: row.processing,
              planQueued: isPlanQueued(row.id),
            })
        return (
          <PortfolioMetricCell
            state={state}
            kind="solutionFit"
            label="Processing"
            showEmptyHint
            onClick={state === 'ready' ? () => onOpenFacilities?.(row.name) : undefined}
          >
            <FitCell onClick={() => onOpenFacilities?.(row.name)}>
              <FitCountBars counts={counts} bands={SOLUTION_FIT_BANDS} />
            </FitCell>
          </PortfolioMetricCell>
        )
      },
    },
    {
      title: (
        <span>
          ICP Fit
          <SortToggleIcon direction={icpFitSortDir} onClick={toggleIcpFitSort} />
        </span>
      ),
      key: 'icpFit',
      align: 'center',
      onHeaderCell: () => ({ style: { textAlign: 'center' } }),
      onCell: () => ({ style: { textAlign: 'center' } }),
      render: (_, row) => {
        const counts = row.icpFitCounts || {}
        const state = aiPaused
          ? 'error'
          : resolvePortfolioCellState({
              kind: 'icpFit',
              row,
              processing: row.processing,
              hasIcpSegments: segments.length > 0,
              planQueued: isPlanQueued(row.id),
            })
        return (
          <PortfolioMetricCell
            state={state}
            kind="icpFit"
            label="Processing"
            showEmptyHint
            onClick={state === 'ready' ? () => openPanel('icpFit', row) : undefined}
          >
            <FitCell onClick={() => openPanel('icpFit', row)}>
              <FitCountBars counts={counts} bands={ICP_FIT_BANDS} />
            </FitCell>
          </PortfolioMetricCell>
        )
      },
    },
    {
      title: 'People',
      key: 'people',
      render: (_, row) => {
        const count = row.peopleCount ?? row.people?.length ?? 0
        const state = resolvePortfolioCellState({
          kind: 'people',
          row,
          processing: row.processing,
          planQueued: isPlanQueued(row.id),
        })
        return (
          <PortfolioMetricCell state={state} kind="people" showEmptyHint>
            <PeopleCountCell onClick={() => onOpenPeople?.(row.name, matchingSegmentIds(row))}>
              {count}
            </PeopleCountCell>
          </PortfolioMetricCell>
        )
      },
    },
    {
      title: 'Actions',
      key: 'actions',
      render: (_, row) => <AccountActions onNotes={() => openPanel('notes', row)} />,
    },
  ]

  const panelTitle =
    panel?.type === 'facilities' ? 'Facilities' :
    panel?.type === 'signals' ? 'Account level buying signals' :
    panel?.type === 'notes' ? 'Notes' :
    panel?.type === 'icpFit' ? (
      <Space size={8} align="center">
        {panel.row.logo ? (
          <Avatar src={panel.row.logo} shape="square" size={24} />
        ) : (
          <Avatar shape="square" size={24}>
            {(panel.row.name || '?').charAt(0)}
          </Avatar>
        )}
        <span>{panel.row.name}</span>
      </Space>
    ) : undefined

  return (
    <div>
      <Title level={3} style={{ marginBottom: 4 }}>
        Accounts
      </Title>
      <Text type="secondary" style={{ display: 'block', marginBottom: 16, maxWidth: 720 }}>
        Manage and track target accounts. Evaluate solution fit and plan actions on them.
      </Text>
      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 12, marginBottom: 12 }}>
        <Button type="primary" icon={<SyncOutlined />} onClick={handlePullFromCrm} style={{ width: 150 }}>
          Pull from CRM
        </Button>
        <Button type="primary" onClick={() => setAddAccountOpen(true)}>
          + Add Account
        </Button>
      </div>
      {filter?.segment && (
        <div className="filter-tags-row">
          <Tag color="blue" closable className="filter-tag-wrap" onClose={onClearFilter}>
            ICP Segment: {filter.segment}
          </Tag>
        </div>
      )}
      {loading ? (
        <Spin />
      ) : error ? (
        <Alert type="error" showIcon title={error} />
      ) : (
        <Table
          className="app-table-bordered"
          size="middle"
          columns={columns}
          dataSource={sortedAccounts}
          rowKey="id"
          pagination={{ defaultPageSize: 20, showSizeChanger: true, pageSizeOptions: [10, 20, 50] }}
          bordered
        />
      )}
      <AddAccountModal
        open={addAccountOpen}
        onClose={() => setAddAccountOpen(false)}
        onAdded={async (plan) => {
          if (plan) {
            setPlanContext(plan)
            planContextRef.current = plan
          }
          await loadAccounts({ refreshPlan: !plan }).catch((err) =>
            console.error('Failed to refresh accounts', err),
          )
        }}
      />
      <Drawer
        open={!!panel}
        onClose={closePanel}
        title={panelTitle}
        analyticsName={
          panel?.type === 'facilities'
            ? 'Facilities'
            : panel?.type === 'signals'
              ? 'Account level buying signals'
              : panel?.type === 'notes'
                ? 'Notes'
                : panel?.type === 'icpFit'
                  ? 'ICP fit'
                  : 'Account panel'
        }
      >
        {panel?.type === 'facilities' && (
          <FacilitiesPanel
            accountId={panel.row.id}
            onPortfolioChange={handlePortfolioChange}
            onOpenResearch={(row) => {
              onOpenFacilityResearch?.({
                accountId: panel.row.id,
                account: { name: panel.row.name },
                address: row.address,
                siteId: row.siteId || row.facilityKey || row.key,
              })
              closePanel()
            }}
          />
        )}
        {panel?.type === 'signals' && <AccountLevelSignalsPanel accountId={panel.row.id} />}
        {panel?.type === 'notes' && <NotesPanel accountId={panel.row.id} />}
        {panel?.type === 'icpFit' && (
          <AccountIcpFitPanel
            accountId={panel.row.id}
            onOpenFacilities={(segment) => onOpenFacilities?.(panel.row.name, segment)}
          />
        )}
      </Drawer>
    </div>
  )
}

export default AccountsPage
