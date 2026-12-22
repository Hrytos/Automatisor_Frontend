import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Typography, Table, Tag, Avatar, Space, Tooltip, Button, Spin, Alert, message, Modal } from 'antd'
import {
  FileTextOutlined,
  FolderAddOutlined,
  StarOutlined,
  StarFilled,
  SyncOutlined,
  DeleteOutlined,
} from '@ant-design/icons'
import { brandNavy, brandOrange } from './tagStyles.js'
import { listAccounts } from './api/accounts.js'
import { getHubspotStatus, syncHubspotNow } from './api/hubspot.js'
import CreateCampaignDrawer from './components/CreateCampaignDrawer.jsx'
import {
  computeAccountIcpFitCounts,
  computeAccountIcpFitPercent,
  accountFitmentInSegment,
  listIcpSegments,
} from './api/icp.js'

let lastHubspotSyncAt = 0
import AddAccountModal from './AddAccountModal.jsx'
import { PATH } from './appRoutes.js'
import Drawer from './AppDrawer.jsx'
import FacilitiesPanel from './FacilitiesPanel.jsx'
import AccountLevelSignalsPanel from './AccountLevelSignalsPanel.jsx'
import SignalsInsightsIcon from './SignalsInsightsIcon.jsx'
import NotesPanel from './NotesPanel.jsx'
import AccountIcpFitPanel from './AccountIcpFitPanel.jsx'
import PeopleCountCell from './PeopleCountCell.jsx'
import { FitCell, FitCountBars, ICP_FIT_BANDS, ICP_FIT_TAG, SOLUTION_FIT_BANDS } from './FitCountBars.jsx'
import {
  compareIcpFitmentAsc,
  comparePortfolioFitRowsAsc,
  comparePresentFit,
  DEFAULT_FIT_SORT_DIR,
  fitSortSign,
  isFitResultState,
} from './lib/fitSort.js'
import PortfolioMetricCell from './PortfolioMetricCell.jsx'
import IfpColumnTitle from './components/IfpColumnTitle.jsx'
import SortToggleIcon from './components/SortToggleIcon.jsx'
import ProcessingTimeline from './components/ProcessingTimeline.jsx'
import { hasAccountContext } from './lib/facilityResearchState.js'
import { getCurrentAbmUser } from './lib/abmUser.js'
import {
  buildAccountProcessingFlags,
  accountFacilitiesCountParts,
  resolvePortfolioCellState,
} from './lib/portfolioCellState.js'
import FacilitiesCountLabel from './components/FacilitiesCountLabel.jsx'
import {
  getTeamPlanContext,
  hasIntegration,
  isAccountPlanQueued,
  refreshTeamPlanContext,
} from './plans/index.js'
import { capture } from './lib/analytics.js'
import { removeAccountFromPortfolio, removalFollowUp } from './api/portfolioRemoval.js'
import { subscribePortfolioChanged } from './lib/portfolioEvents.js'
import { isOpenAiCreditsExhausted, isOpenAiPaused } from './lib/openAiRateLimit.js'
import { MapPin } from 'lucide-react'
import {
  isWarehousingUsableRow,
  warehousingLimitedLabel,
  warehousingLimitedTooltip,
} from './services/warehousingCompany.js'

const { Title, Text } = Typography

function hasBandCounts(counts, bands) {
  return bands.some(({ key }) => (counts?.[key] || 0) > 0)
}

/** Keep polling when rollups may have updated server-side but local row is stale. */
function accountNeedsPolling(row, segments) {
  if (
    row.processing?.accountResearchPending ||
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
  if (
    segments.length > 0 &&
    !row.processing?.icpNoMatch &&
    !hasBandCounts(row.icpFitCounts || {}, ICP_FIT_BANDS)
  ) {
    return true
  }
  return false
}

/** Opens the account's sites on the Discover map. */
function FacilitiesMapButton({ onClick }) {
  return (
    <Tooltip title="Show on map">
      <MapPin
        role="button"
        aria-label="Show on map"
        className="facilities-map-icon"
        size={26}
        color={brandNavy}
        strokeWidth={1.6}
        onClick={(event) => {
          event.stopPropagation()
          onClick()
        }}
      />
    </Tooltip>
  )
}

function FacilitiesCell({ row, onOpen, onMap, planQueued }) {
  const state = resolvePortfolioCellState({
    kind: 'facilities',
    row,
    processing: row.processing,
    planQueued,
  })
  const hasSites = (row.facilitiesCount ?? 0) > 0
  const count = (
    <span style={{ display: 'flex', alignItems: 'center', width: '100%' }}>
      <span style={{ cursor: 'pointer' }} onClick={onOpen}>
        <FacilitiesCountLabel {...accountFacilitiesCountParts(row)} />
      </span>
      {/* The icon sits at the right edge of the cell. */}
      {hasSites ? (
        <span style={{ flex: 1, display: 'flex', justifyContent: 'flex-end' }}>
          <FacilitiesMapButton onClick={onMap} />
        </span>
      ) : null}
    </span>
  )
  const awaitingResearch = !planQueued && !hasAccountContext(row.accountResearchRow)
  if (awaitingResearch && state === 'processing') {
    return hasSites ? count : <Text type="secondary">—</Text>
  }
  return (
    <PortfolioMetricCell state={state} kind="facilities" showEmptyHint>
      {count}
    </PortfolioMetricCell>
  )
}

function AccountActions({ onNotes, onCampaign, removing, onRemove }) {
  const [starred, setStarred] = useState(false)

  return (
    <Space size={14} style={{ fontSize: 16 }}>
      <Tooltip title="Notes">
        <FileTextOutlined style={{ cursor: 'pointer' }} onClick={onNotes} />
      </Tooltip>
      <Tooltip title="Create campaign">
        <FolderAddOutlined style={{ cursor: 'pointer' }} onClick={onCampaign} />
      </Tooltip>
      <Tooltip title="Star">
        {starred ? (
          <StarFilled style={{ cursor: 'pointer', color: brandOrange }} onClick={() => setStarred(false)} />
        ) : (
          <StarOutlined style={{ cursor: 'pointer' }} onClick={() => setStarred(true)} />
        )}
      </Tooltip>
      <Tooltip title="Delete account">
        <DeleteOutlined
          style={{ cursor: removing ? 'default' : 'pointer' }}
          onClick={removing ? undefined : onRemove}
        />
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
  const navigate = useNavigate()
  const [accounts, setAccounts] = useState([])
  const [segments, setSegments] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [addAccountOpen, setAddAccountOpen] = useState(false)
  const [removingAccountId, setRemovingAccountId] = useState(null)
  const [panel, setPanel] = useState(null)
  const [campaignSites, setCampaignSites] = useState(null)
  const [hubspotSyncing, setHubspotSyncing] = useState(false)
  const [activeFitSort, setActiveFitSort] = useState({ column: 'solution', dir: DEFAULT_FIT_SORT_DIR })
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
    const queuedSites = new Set((row.queuedSiteIds || []).map(String))
    const icpFitCounts = computeAccountIcpFitCounts(row.id, segs, row.icpIds, queuedSites)
    const planQueued = Boolean(onboarding && isAccountPlanQueued(row.id, plan?.processing))
    const processing = buildAccountProcessingFlags({
      accountResearchRow: row.accountResearchRow || null,
      accountSignals: row.accountLevelBuyingSignals || [],
      facilitiesCount: row.facilitiesCount ?? 0,
      solutionFitCounts: row.solutionFitCounts || {},
      icpFitCounts,
      siteActivity: row.siteActivity || {},
      hasIcpSegments: segs.length > 0,
      planQueued,
      icpCountsKnown: true,
      solutionReady: row.solutionReady !== false,
      siteRequested: row.siteRequested !== false,
    })
    return {
      ...row,
      icpFit: computeAccountIcpFitPercent(row.id, segs, row.icpIds, queuedSites),
      icpFitCounts,
      processing,
    }
  }, [])

  const fetchAccounts = useCallback(async ({ refreshPlan = false } = {}) => {
    const loadPlan = refreshPlan ? refreshTeamPlanContext : getTeamPlanContext
    const { fetchTeamOnboardingComplete } = await import('./lib/teamOnboarding.js')
    const [rows, segs, plan, onboardingComplete] = await Promise.all([
      listAccounts(),
      listIcpSegments(),
      loadPlan(),
      fetchTeamOnboardingComplete().catch(() => true),
    ])
    const onboarding = Boolean(onboardingComplete)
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
          isWarehousingUsableRow(row) &&
          (row.processing?.accountResearchPending ||
            row.processing?.solutionFitProcessing ||
            row.processing?.icpFitProcessing),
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
      return rows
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

  useEffect(() => {
    setPanel((current) => {
      if (!current?.row?.id) return current
      const fresh = accounts.find((row) => row.id === current.row.id)
      if (!fresh) return null
      return fresh === current.row ? current : { ...current, row: fresh }
    })
  }, [accounts])

  useEffect(() => {
    // Fresh plan too, so Queued and the slot counts follow the change.
    return subscribePortfolioChanged(() => {
      loadAccounts({ refreshPlan: true }).catch((err) =>
        console.error('Failed to refresh accounts after portfolio change', err),
      )
    })
  }, [loadAccounts])

  // The page stays loaded while hidden: reload when it is shown again, in case
  // something changed elsewhere (another tab, a teammate).
  // HubSpot catch-up whenever the page is shown (at most once a minute). A no-op when not connected.
  useEffect(() => {
    if (!isActive) return
    if (Date.now() - lastHubspotSyncAt < 60_000) return
    lastHubspotSyncAt = Date.now()
    syncHubspotNow().catch((err) => console.warn('[hubspot] sync failed', err))
  }, [isActive])

  const wasActiveRef = useRef(isActive)
  useEffect(() => {
    const cameBack = isActive && !wasActiveRef.current
    wasActiveRef.current = isActive
    if (!cameBack) return
    loadAccounts({ refreshPlan: true }).catch((err) =>
      console.error('Failed to refresh accounts on return', err),
    )
  }, [isActive, loadAccounts])

  const removeAccount = (row) => {
    if (!row?.id || removingAccountId) return
    Modal.confirm({
      title: 'Delete this account?',
      content: (
        <>
          <div>
            This removes the account from your pipeline. Ideal facility profiles and campaigns that
            only included it are archived. A profile that still has other facilities stays active.
          </div>
          <div style={{ marginTop: 12 }}>Are you sure you want to proceed?</div>
        </>
      ),
      okText: 'Delete',
      okButtonProps: { danger: true },
      onOk: async () => {
        setRemovingAccountId(row.id)
        if (panel?.row?.id === row.id) setPanel(null)
        try {
          const { backfill } = await removeAccountFromPortfolio(row.id)
          message.success(removalFollowUp(backfill, 'account'))
        } catch (err) {
          console.error('Failed to remove account', err)
          message.error(err.message || 'Failed to remove account')
          throw err
        } finally {
          setRemovingAccountId(null)
        }
      },
    })
  }

  // Waiting for a slot. An account that was only saved uses no slot, so it is not queued.
  const isPlanQueued = (accountId) =>
    Boolean(onboardingComplete && isAccountPlanQueued(accountId, planContext?.processing))

  const aiPaused = isOpenAiCreditsExhausted()

  // Create campaign for one account. Its facilities are listed for reference only; none are added.
  const openCampaignFor = async (row) => {
    const base = { accountId: row.id, accountName: row.name, accountLogo: row.logo }
    try {
      const { listTeamFacilities } = await import('./api/portfolio.js')
      const sites = await listTeamFacilities(undefined, { accountId: row.id })
      setCampaignSites(
        sites.length
          ? sites.map((site) => ({
              ...base,
              siteId: site.siteId || site.facilityKey,
              address: site.address || site.fullAddress || '',
            }))
          : [{ ...base, siteId: null, address: 'No facilities saved yet.' }],
      )
    } catch (err) {
      message.error(err.message || 'Could not load facilities for this account')
    }
  }

  const handlePullFromCrm = async () => {
    capture('crm pull clicked', { surface: 'accounts' })
    if (!planContext || !hasIntegration(planContext.entitlements, 'crm')) {
      message.info('CRM integrations are not available on your current plan.')
      return
    }
    try {
      const status = await getHubspotStatus()
      if (status?.connection?.status !== 'valid') {
        message.info('Connect HubSpot first on the Integrations page.')
        navigate(PATH.integrations)
        return
      }
      setHubspotSyncing(true)
      const hide = message.loading('Syncing HubSpot companies…', 0)
      try {
        const result = await syncHubspotNow()
        hide()
        if (result) {
          const total = (result.pulledNew || 0) + (result.pulledLinked || 0)
          message.success(total ? `Synced ${total} compan${total === 1 ? 'y' : 'ies'} from HubSpot.` : 'HubSpot is up to date.')
          await loadAccounts({ fullScan: false, refreshPlan: true })
        }
      } catch (syncErr) {
        hide()
        message.error(syncErr.message || 'HubSpot sync failed')
      } finally {
        setHubspotSyncing(false)
      }
    } catch (err) {
      message.error(err.message || 'Could not reach HubSpot')
    }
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

  const toggleFitSort = (column) => {
    setActiveFitSort((prev) =>
      prev.column === column
        ? { column, dir: prev.dir === 'desc' ? 'asc' : 'desc' }
        : { column, dir: 'desc' },
    )
  }
  const solutionFitSortDir = activeFitSort.column === 'solution' ? activeFitSort.dir : null
  const icpFitSortDir = activeFitSort.column === 'icp' ? activeFitSort.dir : null

  let sortedAccounts = accounts
  const filteredSegment = filter?.segment
    ? segments.find((segment) => segment.segment === filter.segment) || null
    : null
  if (filteredSegment) {
    const ids = new Set((filteredSegment.matches || []).map((m) => m.account_id).filter(Boolean))
    if (ids.size) sortedAccounts = sortedAccounts.filter((row) => ids.has(row.id))
  }
  const accountSegmentFit = (row) =>
    filteredSegment ? accountFitmentInSegment(filteredSegment, row.id) : null
  const accountFitState = (row, kind) =>
    resolvePortfolioCellState({
      kind,
      row,
      processing: row.processing,
      hasIcpSegments: segments.length > 0,
      planQueued: isPlanQueued(row.id),
    })
  sortedAccounts = [...sortedAccounts].sort((a, b) => {
    if (solutionFitSortDir) {
      const sign = fitSortSign(solutionFitSortDir)
      const cmp = comparePresentFit(
        isFitResultState(accountFitState(a, 'solutionFit')),
        isFitResultState(accountFitState(b, 'solutionFit')),
        sign * comparePortfolioFitRowsAsc(a, b, {
          percentKey: 'solutionFit',
          countsKey: 'solutionFitCounts',
          bands: SOLUTION_FIT_BANDS,
        }),
      )
      if (cmp !== 0) return cmp
    }
    if (icpFitSortDir) {
      const sign = fitSortSign(icpFitSortDir)
      if (filteredSegment) {
        return comparePresentFit(
          Boolean(accountSegmentFit(a)),
          Boolean(accountSegmentFit(b)),
          sign * compareIcpFitmentAsc(accountSegmentFit(a), accountSegmentFit(b)),
        )
      }
      return comparePresentFit(
        isFitResultState(accountFitState(a, 'icpFit')),
        isFitResultState(accountFitState(b, 'icpFit')),
        sign * comparePortfolioFitRowsAsc(a, b, {
          percentKey: 'icpFit',
          countsKey: 'icpFitCounts',
          bands: ICP_FIT_BANDS,
        }),
      )
    }
    return 0
  })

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
      render: (name, row) => {
        const signalState = aiPaused
          ? 'error'
          : resolvePortfolioCellState({
              kind: 'accountSignals',
              row,
              processing: row.processing,
              planQueued: isPlanQueued(row.id),
            })
        const iconState =
          signalState === 'ready'
            ? 'ready'
            : signalState === 'processing'
              ? 'processing'
              : signalState === 'queued'
                ? 'queued'
                : 'empty'
        return (
          <Space size={8} align="center">
            <SignalsInsightsIcon
              state={iconState}
              title="Account signals & insights"
              emptyLabel="Signals unlock when one of this account's facilities is researched"
              onClick={() => openPanel('signals', row)}
            />
            {row.logo ? (
              <Avatar src={row.logo} shape="square" size={24} />
            ) : (
              <Avatar shape="square" size={24}>
                {(name || '?').charAt(0)}
              </Avatar>
            )}
            <span>{name}</span>
            {isPlanQueued(row.id) ? (
              <Tag color="default">Queued</Tag>
            ) : null}
            {!isWarehousingUsableRow(row) ? (
              <Tooltip title={warehousingLimitedTooltip(row)}>
                <Tag color="default" style={{ margin: 0 }}>
                  {warehousingLimitedLabel(row)}
                </Tag>
              </Tooltip>
            ) : null}
          </Space>
        )
      },
    },
    {
      title: 'Facilities',
      key: 'facilities',
      render: (_, row) => (
        <FacilitiesCell
          row={row}
          planQueued={isPlanQueued(row.id)}
          onOpen={() => openPanel('facilities', row)}
          onMap={() => navigate(`${PATH.discover}?account=${encodeURIComponent(row.id)}`)}
        />
      ),
    },
    {
      title: (
        <span>
          Solution Fit
          <SortToggleIcon direction={solutionFitSortDir} onClick={() => toggleFitSort('solution')} />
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
        if (state === 'processing' && !hasAccountContext(row.accountResearchRow)) {
          return <ProcessingTimeline startedAt={row.portfolioCreatedAt} />
        }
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
        <IfpColumnTitle
          count={filteredSegment ? 1 : segments.length}
          suffix={<SortToggleIcon direction={icpFitSortDir} onClick={() => toggleFitSort('icp')} />}
        />
      ),
      key: 'icpFit',
      align: 'center',
      onHeaderCell: () => ({ style: { textAlign: 'center' } }),
      onCell: () => ({ style: { textAlign: 'center' } }),
      render: (_, row) => {
        const counts = row.icpFitCounts || {}
        const awaitingResearch = !isPlanQueued(row.id) && !hasAccountContext(row.accountResearchRow)
        const state = aiPaused
          ? 'error'
          : resolvePortfolioCellState({
              kind: 'icpFit',
              row,
              processing: row.processing,
              hasIcpSegments: segments.length > 0,
              planQueued: isPlanQueued(row.id),
            })
        if (!aiPaused && awaitingResearch && state === 'processing') {
          return <Text type="secondary">—</Text>
        }
        if (filteredSegment) {
          const fitment = accountSegmentFit(row)
          if (!fitment) return <Text type="secondary">—</Text>
          return (
            <Tag
              color={ICP_FIT_TAG[fitment]}
              style={{ cursor: 'pointer', marginInlineEnd: 0 }}
              onClick={() => openPanel('icpFit', row)}
            >
              {fitment}
            </Tag>
          )
        }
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
        const awaitingResearch = !isPlanQueued(row.id) && !hasAccountContext(row.accountResearchRow)
        const state = resolvePortfolioCellState({
          kind: 'people',
          row,
          processing: row.processing,
          planQueued: isPlanQueued(row.id),
        })
        // No account research yet: a dash, like the other columns, never Processing.
        if (awaitingResearch) return <Text type="secondary">—</Text>
        return (
          <PortfolioMetricCell state={state} kind="people" showEmptyHint>
            <PeopleCountCell onClick={() => onOpenPeople?.(row.name)}>
              {count}
            </PeopleCountCell>
          </PortfolioMetricCell>
        )
      },
    },
    {
      title: 'Actions',
      key: 'actions',
      render: (_, row) => (
        <AccountActions
          removing={removingAccountId === row.id}
          onNotes={() => openPanel('notes', row)}
          onCampaign={() => openCampaignFor(row)}
          onRemove={() => removeAccount(row)}
        />
      ),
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
        <Button
          type="primary"
          icon={<SyncOutlined />}
          loading={hubspotSyncing}
          onClick={handlePullFromCrm}
          style={{ width: 150 }}
        >
          Pull from CRM
        </Button>
        <Button type="primary" onClick={() => setAddAccountOpen(true)}>
          + Add Account
        </Button>
      </div>
      {filter?.segment && (
        <div className="filter-tags-row">
          <Tag color="blue" closable className="filter-tag-wrap" onClose={onClearFilter}>
            Ideal facility profile: {filter.segment}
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
          onRow={(row) =>
            !isWarehousingUsableRow(row)
              ? { style: { opacity: 0.55 }, className: 'account-row-outside-icp' }
              : {}
          }
        />
      )}
      <CreateCampaignDrawer
        open={!!campaignSites}
        onClose={() => setCampaignSites(null)}
        sites={campaignSites}
        accountOnly
        source="accounts"
      />
      <AddAccountModal
        open={addAccountOpen}
        onClose={() => setAddAccountOpen(false)}
        onAdded={async (plan, result) => {
          if (plan) {
            setPlanContext(plan)
            planContextRef.current = plan
          }
          const rows = await loadAccounts({ refreshPlan: !plan }).catch((err) => {
            console.error('Failed to refresh accounts', err)
            return null
          })
          if (result?.accountId && result?.warehousingCompany && rows) {
            setAccounts((prev) =>
              prev.map((row) =>
                row.id === result.accountId
                  ? {
                      ...row,
                      warehousingCompany: result.warehousingCompany,
                      warehousingCompanyReason: result.warehousingCompanyReason || '',
                    }
                  : row,
              ),
            )
          }
          // CSV, closed drawer, or outside warehouse ICP: stay on Accounts.
          if (result?.bulk || result?.stayHere) return
          if (result?.warehousingCompany !== 'yes') return
          const accountId = result?.accountId
          if (!accountId) return
          navigate(`${PATH.discover}?account=${encodeURIComponent(accountId)}`)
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
                  ? 'IFP'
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
