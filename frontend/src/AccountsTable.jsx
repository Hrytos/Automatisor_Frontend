import { useState, useEffect, useCallback, useRef, useMemo, forwardRef, useImperativeHandle } from 'react'
import { Table, Tag, Avatar, Button, Progress, Space, Typography, Alert, Card, Modal, message, Tooltip } from 'antd'
import Drawer from './AppDrawer.jsx'
import {
  FileTextOutlined,
  EditOutlined,
  InboxOutlined,
  LoadingOutlined,
} from '@ant-design/icons'
import CohortFacilityAddresses from './components/CohortFacilityAddresses.jsx'
import PeopleCountCell from './PeopleCountCell.jsx'
import { primaryTagStyle, brandOrange, circleTagStyle } from './tagStyles.js'
import { listAccounts, listAccountsForProject } from './api/accounts.js'
import { runFitmentForAccount } from './services/fitment.js'
import FacilitiesPanel from './FacilitiesPanel.jsx'
import AccountLevelSignalsPanel from './AccountLevelSignalsPanel.jsx'
import FacilityLevelSignalsPanel from './FacilityLevelSignalsPanel.jsx'
import PeoplePanel from './PeoplePanel.jsx'
import EngagementPanel from './EngagementPanel.jsx'
import NotesPanel from './NotesPanel.jsx'
import EditPanel from './EditPanel.jsx'
import { EngagementLevelSquare } from './engagementLevels.jsx'
import {
  STAGE,
  DISCOVER_FACILITIES_DELAY_MS,
  ACCOUNT_SIGNALS_DELAY_MS,
  FACILITY_SIGNALS_DELAY_MS,
  DISCOVER_PEOPLE_DELAY_MS,
  canShowFacilities,
  canShowAccountSignals,
  canShowFacilitySignals,
  canShowPeople,
  canStartPostSelectionDiscovery,
  canOpenCampaignBuilder,
  isDiscoveringFacilities,
  isDiscoveringAccountSignals,
  isDiscoveringFacilitySignals,
  isDiscoveringPeople,
  stageIndex,
} from './workflow.js'
import PortfolioMetricCell from './PortfolioMetricCell.jsx'
import { resolvePortfolioCellState } from './lib/portfolioCellState.js'
import {
  CAMPAIGN_STATUS,
  canAccessCampaignBuilder,
  inferCampaignTableAction,
  isCohortArchived,
  resolveAccountWorkflowStage,
} from './lib/campaignBuilderState.js'
import { archiveCampaignForProjectAccount, ensureCampaignForProjectAccount } from './api/campaigns.js'
import {
  isWarehousingUsableRow,
  warehousingLimitedLabel,
  warehousingLimitedTooltip,
} from './services/warehousingCompany.js'

const { Title, Text } = Typography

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

function LoadingTag({ label = 'Loading' }) {
  return (
    <Tag style={primaryTagStyle} icon={<LoadingOutlined spin />}>
      {label}
    </Tag>
  )
}

function EngagementProgress({ engagement }) {
  return (
    <Space orientation="vertical" size={6} style={{ width: '100%' }}>
      {engagement.engagementLevels && (
        <div>
          <Text type="secondary" style={{ fontSize: 12, display: 'block' }}>
            Engagement
          </Text>
          <Space size={6} style={{ marginTop: 2 }}>
            {['high', 'medium', 'low'].map((level) => (
              <EngagementLevelSquare key={level} level={level} count={engagement.engagementLevels[level]} />
            ))}
          </Space>
        </div>
      )}
      <div>
        <Text type="secondary" style={{ fontSize: 12, display: 'block' }}>
          Progress
        </Text>
        <Progress percent={engagement.progress} size="small" />
      </div>
    </Space>
  )
}

function facilitiesCountForRow(row, projectId) {
  if (projectId != null) {
    return row.cohortFacilitiesCount ?? row.facilitiesCount ?? 0
  }
  return row.portfolioFacilitiesCount ?? row.facilitiesCount ?? 0
}

function facilitiesDenominatorForRow(row, projectId) {
  if (projectId != null) {
    return row.facilitiesDenominator ?? row.portfolioFacilitiesCount ?? facilitiesCountForRow(row, projectId)
  }
  return row.portfolioFacilitiesCount ?? row.facilitiesCount ?? 0
}

function inferWorkflowStage(row, projectId, campaign) {
  const hasPeople =
    (row.teamPeopleCount ?? row.peopleCount ?? 0) > 0 ||
    (row.cohortTargetCount ?? row.cohortLinkedCount ?? 0) > 0
  const hasFacilitySignals = (row.facilityLevelBuyingSignals?.length ?? 0) > 0
  const hasAccountSignals = (row.accountLevelBuyingSignals?.length ?? 0) > 0
  const hasFacilities = facilitiesCountForRow(row, projectId) > 0

  let fromPortfolio = STAGE.NEW_ACCOUNT
  if (hasPeople && hasFacilitySignals) fromPortfolio = STAGE.PEOPLE_READY
  else if (hasFacilitySignals) fromPortfolio = STAGE.FACILITY_SIGNALS_READY
  else if (hasAccountSignals) fromPortfolio = STAGE.ACCOUNT_SIGNALS_READY
  else if (hasFacilities) fromPortfolio = STAGE.FACILITIES_READY

  return resolveAccountWorkflowStage({ portfolioStage: fromPortfolio, campaign })
}

const AccountsTable = forwardRef(function AccountsTable(
  {
    refreshToken,
    projectId,
    cohortStatus,
    campaignsByAccountId = {},
    onCampaignChange,
    onOpenFacilityResearch,
    isActive = true,
    hideRowActions = false,
    selectedAccountId,
    onSelectedAccountChange,
  },
  ref,
) {
  const cohortArchived = isCohortArchived(cohortStatus)
  const [accounts, setAccounts] = useState([])

  const visibleAccounts = useMemo(() => {
    if (!projectId) return accounts
    return accounts.filter((row) => {
      const rowCampaign = campaignsByAccountId[row.id]
      if (String(rowCampaign?.status || '') === CAMPAIGN_STATUS.ARCHIVED) return false
      return true
    })
  }, [accounts, projectId, campaignsByAccountId])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [panel, setPanel] = useState(null)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [stages, setStages] = useState({})
  const timersRef = useRef({})
  const autoDiscoverAttemptRef = useRef(new Set())
  const stagesRef = useRef(stages)
  stagesRef.current = stages

  const getStage = (accountId) => stages[accountId] || STAGE.NEW_ACCOUNT

  const setStage = useCallback((accountId, stage) => {
    setStages((prev) => ({ ...prev, [accountId]: stage }))
  }, [])

  const clearAccountTimers = useCallback((accountId) => {
    const timers = timersRef.current[accountId]
    if (!timers) return
    timers.forEach((id) => clearTimeout(id))
    delete timersRef.current[accountId]
  }, [])

  const schedule = useCallback((accountId, fn, ms) => {
    const id = setTimeout(fn, ms)
    if (!timersRef.current[accountId]) timersRef.current[accountId] = []
    timersRef.current[accountId].push(id)
    return id
  }, [])

  useEffect(() => {
    return () => {
      Object.values(timersRef.current).forEach((timers) => timers.forEach((id) => clearTimeout(id)))
      timersRef.current = {}
    }
  }, [])

  const loadAccountRows = useCallback(async () => {
    return projectId ? listAccountsForProject(projectId) : listAccounts()
  }, [projectId])

  const fetchAccounts = useCallback(async () => {
    setLoading(true)
    try {
      const rows = await loadAccountRows()
      setAccounts(rows)
      setError(null)
    } catch (err) {
      setError(err.message)
    } finally {
      setLoading(false)
    }
  }, [loadAccountRows])

  // Initial load — do not wipe campaign messaging or chats on refresh.
  useEffect(() => {
    let cancelled = false
    ;(async () => {
      setLoading(true)
      try {
        const rows = await loadAccountRows()
        if (!cancelled) {
          setAccounts(rows)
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
  }, [loadAccountRows])

  useEffect(() => {
    if (!accounts.length) return
    setStages((prev) => {
      let changed = false
      const next = { ...prev }
      for (const row of accounts) {
        const campaign = campaignsByAccountId[row.id] || null
        const inferred = inferWorkflowStage(row, projectId, campaign)
        const current = next[row.id]
        if (!current || stageIndex(inferred) > stageIndex(current)) {
          next[row.id] = inferred
          changed = true
        }
      }
      return changed ? next : prev
    })
  }, [accounts, campaignsByAccountId])

  useEffect(() => {
    if (refreshToken === 0) return
    fetchAccounts()
  }, [fetchAccounts, refreshToken])

  useEffect(() => {
    if (!isActive) return
    fetchAccounts()
  }, [isActive, fetchAccounts])

  // This page stays mounted while hidden. Close the side panel when the user leaves,
  // so it does not float over another page with its campaign data cleared.
  useEffect(() => {
    if (!isActive) setDrawerOpen(false)
  }, [isActive])

  const openPanel = (title, record) => {
    const fresh = accounts.find((a) => a.id === record.id) || record
    setPanel({ title, record: fresh })
    setDrawerOpen(true)
  }

  const closePanel = () => {
    // Keep panel mounted (especially Edit) so in-flight LLM work is not torn down
    setDrawerOpen(false)
    fetchAccounts()
  }

  const handlePortfolioChange = useCallback(() => {
    fetchAccounts().catch((err) =>
      console.error('Failed to refresh cohort accounts after facility work', err),
    )
  }, [fetchAccounts])

  const campaignForRow = (recordId) => campaignsByAccountId[String(recordId)] || null

  const openCampaignBuilder = async (record) => {
    if (!isWarehousingUsableRow(record)) return
    const rowCampaign = campaignForRow(record.id)
    if (!canAccessCampaignBuilder({ stage: getStage(record.id), campaign: rowCampaign })) return
    if (projectId) {
      try {
        const ensured = await ensureCampaignForProjectAccount(projectId, record.id)
        onCampaignChange?.(record.id, ensured)
      } catch (err) {
        console.error('Failed to ensure account campaign', err)
        return
      }
    }
    openPanel('Edit', record)
  }

  useImperativeHandle(
    ref,
    () => ({
      openPanel,
      openCampaignBuilder,
      getStage,
      campaignForRow,
      getAccountRow: (id) => visibleAccounts.find((row) => row.id === id) || null,
      getVisibleAccounts: () => visibleAccounts,
    }),
    [openPanel, openCampaignBuilder, getStage, campaignForRow, visibleAccounts],
  )

  useEffect(() => {
    if (!projectId || !onSelectedAccountChange || !visibleAccounts.length) return
    if (selectedAccountId && visibleAccounts.some((row) => row.id === selectedAccountId)) return
    if (visibleAccounts.length === 1) {
      onSelectedAccountChange(visibleAccounts[0])
    }
  }, [projectId, onSelectedAccountChange, selectedAccountId, visibleAccounts])

  const kickDiscoverFacilities = useCallback(
    (record, { force = false } = {}) => {
      const accountId = record.id
      const stage = getStage(accountId)
      if (isDiscoveringFacilities(stage)) return
      if (!force && stage !== STAGE.NEW_ACCOUNT) return

      clearAccountTimers(accountId)
      setStage(accountId, STAGE.DISCOVERING_FACILITIES)

      schedule(accountId, async () => {
        try {
          try {
            await runFitmentForAccount(accountId)
          } catch (fitmentErr) {
            console.error('[fitment] Fitment classification failed (facilities will still surface):', fitmentErr)
          }
          const updated = await loadAccountRows()
          setAccounts(updated)
          setStage(accountId, STAGE.FACILITIES_READY)
        } catch (err) {
          console.error('Failed to discover facilities', err)
          setStage(accountId, STAGE.NEW_ACCOUNT)
        }
      }, DISCOVER_FACILITIES_DELAY_MS)
    },
    [clearAccountTimers, getStage, loadAccountRows, schedule, setStage],
  )

  const startDiscoverFacilities = (record) => kickDiscoverFacilities(record)

  useEffect(() => {
    if (refreshToken) autoDiscoverAttemptRef.current.clear()
  }, [refreshToken])

  // Prospect 2: discover facilities when an account is selected (no manual "Discover Facilities" click).
  useEffect(() => {
    if (!projectId || !hideRowActions || !isActive) return

    const targets = selectedAccountId
      ? visibleAccounts.filter((row) => row.id === selectedAccountId)
      : visibleAccounts.length === 1
        ? visibleAccounts
        : []

    for (const row of targets) {
      if (autoDiscoverAttemptRef.current.has(row.id)) continue
      const facilityCount = facilitiesCountForRow(row, projectId)
      if (facilityCount > 0) {
        autoDiscoverAttemptRef.current.add(row.id)
        continue
      }
      const stage = stagesRef.current[row.id] || inferWorkflowStage(row, projectId)
      if (isDiscoveringFacilities(stage)) continue

      autoDiscoverAttemptRef.current.add(row.id)
      kickDiscoverFacilities(row, { force: true })
    }
  }, [
    projectId,
    hideRowActions,
    isActive,
    selectedAccountId,
    visibleAccounts,
    kickDiscoverFacilities,
  ])

  const startPostSelectionDiscovery = useCallback(
    (accountId) => {
      const stage = stagesRef.current[accountId] || STAGE.NEW_ACCOUNT
      if (!canStartPostSelectionDiscovery(stage)) return

      clearAccountTimers(accountId)
      setStage(accountId, STAGE.DISCOVERING_ACCOUNT_SIGNALS)

      schedule(accountId, () => {
        setStage(accountId, STAGE.ACCOUNT_SIGNALS_READY)
        schedule(accountId, () => {
          setStage(accountId, STAGE.DISCOVERING_FACILITY_SIGNALS)
          schedule(accountId, () => {
            setStage(accountId, STAGE.FACILITY_SIGNALS_READY)
            schedule(accountId, () => {
              setStage(accountId, STAGE.DISCOVERING_PEOPLE)
              schedule(accountId, () => {
                setStage(accountId, STAGE.PEOPLE_READY)
              }, DISCOVER_PEOPLE_DELAY_MS)
            }, 400)
          }, FACILITY_SIGNALS_DELAY_MS)
        }, 400)
      }, ACCOUNT_SIGNALS_DELAY_MS)
    },
    [clearAccountTimers, schedule, setStage],
  )

  const handleCohortChange = useCallback(
    async ({ accountId, previouslySelected, nowSelected }) => {
      let updated = []
      try {
        updated = await loadAccountRows()
        setAccounts(updated)
      } catch (err) {
        console.error('Failed to refresh accounts after cohort change', err)
      }
      if (previouslySelected === 0 && nowSelected > 0) {
        const row = updated.find((r) => r.id === accountId)
        if (row?.facilityLevelBuyingSignals?.length) return
        startPostSelectionDiscovery(accountId)
      }
    },
    [startPostSelectionDiscovery, loadAccountRows],
  )

  const buttonTextStyle = {
    maxWidth: '100%',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  }

  const campaignButtonStyle = {
    maxWidth: '100%',
    backgroundColor: brandOrange,
    borderColor: brandOrange,
    color: '#fff',
  }

  const clickableCell = (title, isClickable, cellStyle = {}) => (record) => {
    if (!isClickable(record)) return { style: cellStyle }
    return {
      onClick: () => openPanel(title, record),
      style: { cursor: 'pointer', ...cellStyle },
    }
  }

  const signalCellStyle = { overflow: 'hidden', maxWidth: 0 }

  const columns = [
    {
      title: 'Accounts',
      dataIndex: 'name',
      key: 'accounts',
      width: 200,
      render: (name, record) => (
        <Space size={8} align="center" wrap>
          {record.logo && <Avatar src={record.logo} shape="square" alt={name} />}
          <span>{name}</span>
          {!isWarehousingUsableRow(record) ? (
            <Tooltip title={warehousingLimitedTooltip(record)}>
              <Tag style={{ margin: 0 }}>{warehousingLimitedLabel(record)}</Tag>
            </Tooltip>
          ) : null}
        </Space>
      ),
    },
    {
      title: 'Facilities',
      key: 'facilities',
      width: 220,
      onCell: (record) => {
        const stage = getStage(record.id)
        const facilityTotal = facilitiesDenominatorForRow(record, projectId)
        const canOpenFacilities =
          canShowFacilities(stage) || (projectId != null && facilityTotal > 0)
        if (canOpenFacilities) {
          return {
            onClick: () => openPanel('Facilities', record),
            style: { cursor: 'pointer' },
          }
        }
        return {}
      },
      render: (_, record) => {
        if (!isWarehousingUsableRow(record)) {
          return <Text type="secondary">—</Text>
        }
        const stage = getStage(record.id)
        let main = null
        if (isDiscoveringFacilities(stage)) {
          main = <PortfolioMetricCell state="processing" kind="facilities" label="Discovering" />
        } else if (
          projectId == null &&
          stage === STAGE.NEW_ACCOUNT &&
          !record.processing?.accountSignalsProcessing
        ) {
          main = (
            <Tag
              style={{ ...primaryTagStyle, cursor: 'pointer' }}
              onClick={(e) => {
                e.stopPropagation()
                startDiscoverFacilities(record)
              }}
            >
              Discover Facilities
            </Tag>
          )
        } else if (projectId != null) {
          const facilityCount = facilitiesCountForRow(record, projectId)
          const state = resolvePortfolioCellState({
            kind: 'facilities',
            row: { ...record, facilitiesCount: facilityCount },
            processing: record.processing,
          })
          if (state === 'processing' || state === 'queued') {
            main = (
              <PortfolioMetricCell state={state} kind="facilities" label="Processing" showEmptyHint />
            )
          } else {
            main = <CohortFacilityAddresses addresses={record.cohortFacilityAddresses} />
          }
        } else {
          const facilityCount = facilitiesCountForRow(record, projectId)
          const state = resolvePortfolioCellState({
            kind: 'facilities',
            row: { ...record, facilitiesCount: facilityCount },
            processing: record.processing,
          })
          if (state === 'ready' && facilityCount > 0) main = <span>{facilityCount}</span>
          else main = <PortfolioMetricCell state={state} kind="facilities" label="Processing" showEmptyHint />
        }
        return main
      },
    },
    {
      title: 'Account Signals',
      key: 'accountLevelBuyingSignals',
      width: 220,
      ellipsis: true,
      onCell: clickableCell(
        'Account level buying signals',
        (record) => {
          const stage = getStage(record.id)
          return canShowAccountSignals(stage) && record.accountLevelBuyingSignals?.length > 0
        },
        signalCellStyle,
      ),
      render: (_, record) => {
        const stage = getStage(record.id)
        const processing = record.processing || {}
        if (processing.planQueued || record.planQueued) {
          return <PortfolioMetricCell state="empty" kind="accountSignals" showEmptyHint />
        }
        if (isDiscoveringAccountSignals(stage) || processing.accountSignalsProcessing) {
          return <PortfolioMetricCell state="processing" kind="accountSignals" label="Processing" />
        }
        const state = resolvePortfolioCellState({
          kind: 'accountSignals',
          row: record,
          processing,
        })
        if (state === 'ready') return <SignalTags tags={record.accountLevelBuyingSignals} />
        return <PortfolioMetricCell state={state} kind="accountSignals" showEmptyHint />
      },
    },
    {
      title: 'Facility Signals',
      key: 'facilityLevelBuyingSignals',
      width: 220,
      ellipsis: true,
      onCell: clickableCell(
        'Facility level buying signals',
        (record) => {
          const stage = getStage(record.id)
          return canShowFacilitySignals(stage) && record.facilityLevelBuyingSignals?.length > 0
        },
        signalCellStyle,
      ),
      render: (_, record) => {
        const stage = getStage(record.id)
        const processing = record.processing || {}
        if (processing.planQueued || record.planQueued || processing.sitesBlockedByQueue) {
          return <PortfolioMetricCell state="empty" kind="accountSignals" showEmptyHint />
        }
        const hasSites = facilitiesCountForRow(record, projectId) > 0
        const hasSignals = (record.facilityLevelBuyingSignals?.length ?? 0) > 0
        const sitesBusy =
          (record.siteActivity?.running ?? 0) > 0 || (record.processing?.solutionFitProcessing ?? false)
        if (isDiscoveringFacilitySignals(stage) || (hasSites && !hasSignals && sitesBusy)) {
          return <PortfolioMetricCell state="processing" kind="accountSignals" label="Processing" />
        }
        if (!canShowFacilitySignals(stage) && !hasSignals) {
          return <PortfolioMetricCell state="empty" kind="accountSignals" showEmptyHint />
        }
        if (!hasSignals) return <PortfolioMetricCell state="empty" kind="accountSignals" showEmptyHint />
        return <SignalTags tags={record.facilityLevelBuyingSignals} />
      },
    },
    {
      title: 'People',
      key: 'people',
      width: 90,
      onCell: (record) => {
        const stage = getStage(record.id)
        if (canShowPeople(stage) && (record.teamPeopleCount ?? record.peopleCount ?? 0) > 0) {
          return {
            onClick: () => openPanel('People', record),
            style: { cursor: 'pointer' },
          }
        }
        return {}
      },
      render: (_, record) => {
        const stage = getStage(record.id)
        if (isDiscoveringPeople(stage)) {
          return <PortfolioMetricCell state="processing" kind="people" label="Processing" />
        }
        const state = resolvePortfolioCellState({ kind: 'people', row: record })
        if (state !== 'ready') {
          return <PortfolioMetricCell state={state} kind="people" showEmptyHint />
        }
        const inCohort = record.cohortTargetCount ?? 0
        const peopleTotal =
          record.peopleDenominator ?? record.teamPeopleCount ?? record.peopleCount ?? 0
        const peopleLabel = projectId
          ? `${inCohort} of ${peopleTotal}`
          : String(record.teamPeopleCount ?? record.peopleCount ?? 0)
        return <PeopleCountCell>{peopleLabel}</PeopleCountCell>
      },
    },
    {
      title: 'Campaign',
      key: 'campaign',
      width: 140,
      onCell: (record) => {
        const rowCampaign = campaignForRow(record.id)
        const launched = String(rowCampaign?.status || '') === CAMPAIGN_STATUS.LAUNCHED
        if (launched && (record.engagement != null || record.engagement_heatmap != null || rowCampaign?.engagementHeatmap)) {
          return {
            onClick: () => openPanel('Campaign', record),
            style: { cursor: 'pointer' },
          }
        }
        return {}
      },
      render: (_, record) => {
        if (!isWarehousingUsableRow(record)) return <EmptyCell />
        const stage = getStage(record.id)
        if (!canOpenCampaignBuilder(stage)) return <EmptyCell />

        const rowCampaign = campaignForRow(record.id)
        const action = projectId ? inferCampaignTableAction(rowCampaign || {}, record.id) : 'create'
        if (action === 'none') return <EmptyCell />
        if (action === 'archived' || cohortArchived) {
          return (
            <Tag style={{ margin: 0 }} color="default">
              Archived
            </Tag>
          )
        }
        if (action === 'creating') {
          return (
            <Button size="small" loading style={campaignButtonStyle}>
              <span style={buttonTextStyle}>Creating</span>
            </Button>
          )
        }
        if (action === 'launch') {
          return (
            <Button
              size="small"
              style={campaignButtonStyle}
              onClick={(e) => {
                e.stopPropagation()
                openCampaignBuilder(record)
              }}
            >
              <span style={buttonTextStyle}>Launch</span>
            </Button>
          )
        }
        if (action === 'in_progress') {
          if (record.engagement) return <EngagementProgress engagement={record.engagement} />
          return (
            <Button
              size="small"
              style={campaignButtonStyle}
              onClick={(e) => {
                e.stopPropagation()
                openCampaignBuilder(record)
              }}
            >
              <span style={buttonTextStyle}>In progress</span>
            </Button>
          )
        }
        return (
          <Button
            size="small"
            style={campaignButtonStyle}
            onClick={(e) => {
              e.stopPropagation()
              openCampaignBuilder(record)
            }}
          >
            <span style={buttonTextStyle}>Create</span>
          </Button>
        )
      },
    },
    {
      title: 'Actions',
      key: 'actions',
      width: 110,
      render: (_, record) => {
        const stage = getStage(record.id)
        const rowCampaign = campaignForRow(record.id)
        const canEdit =
          isWarehousingUsableRow(record) &&
          canAccessCampaignBuilder({ stage, campaign: rowCampaign }) &&
          !cohortArchived
        const campaignArchived =
          cohortArchived || String(rowCampaign?.status || '') === CAMPAIGN_STATUS.ARCHIVED
        const canArchiveCampaign = Boolean(projectId) && !cohortArchived && !campaignArchived

        const handleArchiveCampaign = () => {
          if (!canArchiveCampaign) return
          Modal.confirm({
            title: 'Archive this campaign?',
            content: `Archive the campaign for ${record.name || 'this account'}? Any live sends and queued follow-ups will stop.`,
            okText: 'Archive',
            okButtonProps: { danger: true },
            onOk: async () => {
              try {
                const updated = await archiveCampaignForProjectAccount(projectId, record.id)
                onCampaignChange?.(record.id, updated)
                message.success('Campaign archived')
              } catch (err) {
                message.error(err.message || 'Failed to archive campaign')
                throw err
              }
            },
          })
        }

        return (
          <Space orientation="vertical" size={6}>
            <div
              style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}
              onClick={() => openPanel('Notes', record)}
            >
              <FileTextOutlined />
              <Text>Notes</Text>
            </div>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                cursor: canEdit ? 'pointer' : 'not-allowed',
                opacity: canEdit ? 1 : 0.35,
              }}
              onClick={() => canEdit && openCampaignBuilder(record)}
            >
              <EditOutlined />
              <Text>Edit</Text>
            </div>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                cursor: canArchiveCampaign ? 'pointer' : 'not-allowed',
                opacity: canArchiveCampaign ? 1 : campaignArchived ? 0.65 : 0.35,
                color: campaignArchived ? brandOrange : undefined,
              }}
              onClick={handleArchiveCampaign}
            >
              <InboxOutlined />
              <Text>{campaignArchived ? 'Archived' : 'Archive'}</Text>
            </div>
          </Space>
        )
      },
    },
  ].filter((col) => !(hideRowActions && (col.key === 'actions' || col.key === 'campaign')))

  const isProspectCohortTable = Boolean(hideRowActions && projectId)
  const prospectColumnWidths = {
    accounts: '14%',
    facilities: '22%',
    accountLevelBuyingSignals: '24%',
    facilityLevelBuyingSignals: '24%',
    people: '16%',
  }
  const tableColumns = columns.map((col) => ({
    ...col,
    align: 'left',
    ...(isProspectCohortTable && prospectColumnWidths[col.key]
      ? { width: prospectColumnWidths[col.key] }
      : {}),
  }))

  const useProspectAccountPicker =
    projectId && onSelectedAccountChange && hideRowActions && visibleAccounts.length > 1

  const rowSelection = useProspectAccountPicker
    ? {
        type: 'radio',
        selectedRowKeys: selectedAccountId ? [selectedAccountId] : [],
        onChange: (keys) => {
          const id = keys[0]
          const record = visibleAccounts.find((row) => row.id === id) || null
          onSelectedAccountChange(record)
        },
        columnWidth: 40,
      }
    : undefined

  if (error) {
    return <Alert type="error" title="Failed to load accounts" description={error} />
  }

  return (
    <>
      <Card
        className={['accounts-table', hideRowActions && projectId ? 'prospect-campaign-accounts' : null]
          .filter(Boolean)
          .join(' ')}
        styles={{ body: { padding: isProspectCohortTable ? '8px 12px 10px' : 12 } }}
        style={{
          width: '100%',
          borderRadius: 12,
          border: 'none',
        }}
      >
        <Table
          columns={tableColumns}
          dataSource={visibleAccounts}
          rowKey="id"
          tableLayout="fixed"
          loading={loading}
          size="middle"
          pagination={false}
          rowSelection={rowSelection}
          onRow={(record) =>
            !isWarehousingUsableRow(record)
              ? { style: { opacity: 0.55 }, className: 'account-row-outside-icp' }
              : {}
          }
        />
      </Card>
      <Drawer
        styles={{
          wrapper: { width: '75%' },
          body:
            panel?.title === 'Edit'
              ? {
                  display: 'flex',
                  flexDirection: 'column',
                  flex: 1,
                  minHeight: 0,
                  paddingBottom: 12,
                }
              : undefined,
        }}
        open={drawerOpen}
        onClose={closePanel}
        destroyOnClose={false}
        title={panel?.title}
      >
        {panel && panel.title === 'Edit' ? (
          <div className="edit-panel-drawer-shell">
            <EditPanel
              key={`${panel.record.id}-${projectId}`}
              record={panel.record}
              projectId={projectId}
              campaign={campaignForRow(panel.record.id)}
              onCampaignChange={(updated) => onCampaignChange?.(panel.record.id, updated)}
            />
          </div>
        ) : panel ? (
          <Space orientation="vertical" size={16} style={{ width: '100%' }}>
            {panel.title === 'Facilities' ? (
              <FacilitiesPanel
                accountId={panel.record.id}
                projectId={projectId}
                onCohortChange={handleCohortChange}
                onPortfolioChange={handlePortfolioChange}
                onOpenResearch={(row) => {
                  onOpenFacilityResearch?.({
                    accountId: panel.record.id,
                    account: { name: panel.record.name },
                    address: row.address,
                    siteId: row.siteId || row.facilityKey || row.key,
                  })
                  closePanel()
                }}
              />
            ) : panel.title === 'Account level buying signals' ? (
              <AccountLevelSignalsPanel accountId={panel.record.id} />
            ) : panel.title === 'Facility level buying signals' ? (
              <FacilityLevelSignalsPanel accountId={panel.record.id} projectId={projectId} />
            ) : panel.title === 'People' ? (
              <PeoplePanel
                accountId={panel.record.id}
                projectId={projectId}
                onChanged={handlePortfolioChange}
              />
            ) : panel.title === 'Campaign' ? (
              <EngagementPanel heatmap={panel.record.engagement_heatmap} />
            ) : panel.title === 'Notes' ? (
              <NotesPanel accountId={panel.record.id} />
            ) : (
              <Title level={5} style={{ margin: 0 }}>
                {panel.record.name}
              </Title>
            )}
          </Space>
        ) : null}
      </Drawer>
    </>
  )
})

export default AccountsTable
