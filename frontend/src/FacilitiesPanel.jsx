import { useCallback, useEffect, useRef, useState } from 'react'
import { Table, Tag, Button, Switch, Input, Tooltip, Typography, Alert, message } from 'antd'
import {
  CaretRightFilled,
  EyeOutlined,
  CheckCircleFilled,
  FilterOutlined,
} from '@ant-design/icons'
import { pillTagStyle, brandOrange } from './tagStyles.js'
import { SOLUTION_FIT_FILTERS, SOLUTION_FIT_TAG } from './FitCountBars.jsx'
import AskTag from './AskTag.jsx'
import AskAutomatisorPanel from './AskAutomatisorPanel.jsx'
import SortToggleIcon from './components/SortToggleIcon.jsx'
import { listAccountSiteCatalogForPanel, listFacilities, updateFacility } from './api/facilities.js'
import AppSpin from './AppSpin.jsx'
import { hasFitmentVerdict } from './services/fitment.js'
import { sortRowsBySolutionFitDesc } from './lib/fitSort.js'
import {
  isAnySiteProcessing,
  runFacilityResearch,
  startAccountBackgroundJobs,
} from './services/facilityResearch.js'
import { facilityAddressToScope } from './utils/contextSerialize.js'
import { CHAT_TOPIC } from './services/askAutomatisorChat.js'
import { formatRequestSiteSuccess, getTeamPlanContext, refreshTeamPlanContext } from './plans/index.js'
import { RESEARCH_STATE, siteResearchState } from './lib/researchState.js'
import { confirmResearch } from './components/confirmResearch.js'
import ProcessingTimeline from './components/ProcessingTimeline.jsx'
import { subscribePortfolioChanged } from './lib/portfolioEvents.js'

function displayFitment(fitment) {
  return hasFitmentVerdict(fitment) ? fitment : null
}

const { TextArea } = Input
const { Text } = Typography

const clickableTagStyle = { ...pillTagStyle, cursor: 'pointer' }
const preAssessmentTagStyle = {
  ...clickableTagStyle,
  width: 108,
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: 6,
}
const fitmentOptions = ['Yes', 'No', 'Maybe']

/** Waiting for a plan slot. Same order on every screen: Queued wins over a countdown. */
function isResearchPlanQueued(row, catalogMode) {
  if (row.planQueued) return true
  return catalogMode && row.inPortfolio && row.canRequestResearch === false
}

function researchRank(status) {
  if (status === 'done') return 0
  if (status === 'running') return 1
  return 2
}

function FitmentDecision({ fitment, onChange }) {
  const current = fitmentOptions.includes(fitment) ? fitment : 'Maybe'
  const toggleFitment = () => {
    const nextIndex = (fitmentOptions.indexOf(current) + 1) % fitmentOptions.length
    onChange(fitmentOptions[nextIndex])
  }

  return (
    <>
      <Text strong style={{ fontSize: 16 }}>
        Decision
      </Text>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginTop: 8 }}>
        <Text>Is this facility a good solution fit?</Text>
        <Button type="primary" icon={<CheckCircleFilled />} onClick={toggleFitment}>
          {current}
        </Button>
      </div>
    </>
  )
}

/**
 * Research state lives on each facility as preAssessmentStatus in Supabase
 * (shared with Facilities page via runFacilityResearch):
 *   '' | 'running' | 'done'  →  Request → Processing timeline → View
 *
 * View only when facility_level_signals + site_level_context exist for that address
 * (signals on team_site_data; context on site_research).
 * Running persists across refresh until that data appears (account_sites.metadata.preAssessmentStatus).
 */
function rowsNeedingPoll(rows) {
  if (isAnySiteProcessing(rows, { hasIcpSegments: true })) return true
  return (rows || []).some(
    (row) =>
      row.preAssessmentStatus === 'running' ||
      row.storedPreAssessmentStatus === 'running' ||
      row.icpProcessing,
  )
}

/** Catalog Request promotes into portfolio — include running rows even before refresh. */
function jobCandidateRows(rows, catalogMode) {
  const list = rows || []
  if (!catalogMode) return list
  const seen = new Set()
  const out = []
  for (const row of list) {
    if (!row?.key || seen.has(row.key)) continue
    if (row.inPortfolio || row.preAssessmentStatus === 'running' || row.storedPreAssessmentStatus === 'running') {
      seen.add(row.key)
      out.push(row)
    }
  }
  return out
}

function FacilitiesPanel({ accountId, projectId, onCohortChange, onOpenResearch, onPortfolioChange }) {
  const catalogMode = !projectId
  const [rows, setRows] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [chatKey, setChatKey] = useState(null)
  const [researchSortDir, setResearchSortDir] = useState(null)
  const rowsRef = useRef([])
  rowsRef.current = rows
  const refreshInFlightRef = useRef(null)
  const onPortfolioChangeRef = useRef(onPortfolioChange)
  onPortfolioChangeRef.current = onPortfolioChange

  const toggleSort = (setDir) => setDir((prev) => (prev === 'desc' ? 'asc' : 'desc'))

  const persistFacility = useCallback(
    async (key, patch) => {
      await updateFacility(accountId, key, patch, { projectId })
    },
    [accountId, projectId],
  )

  const normalizeRows = useCallback(
    (facilities) =>
      facilities.map((row) => ({
        ...row,
        researchReady: !!row.researchReady,
        fitment: displayFitment(row.fitment),
        preAssessmentStatus: row.preAssessmentStatus === 'none' ? '' : row.preAssessmentStatus || '',
        icpScoredAt: row.icpScoredAt ?? null,
        icpProcessing: !!row.icpProcessing,
      })),
    [],
  )

  const refreshFacilities = useCallback(async () => {
    if (refreshInFlightRef.current) return refreshInFlightRef.current

    const load = (async () => {
      const facilities = catalogMode
        ? await listAccountSiteCatalogForPanel(accountId)
        : await listFacilities(accountId, { projectId })
      const normalized = normalizeRows(facilities)
      setRows(normalized)
      return normalized
    })()

    refreshInFlightRef.current = load
    try {
      return await load
    } finally {
      if (refreshInFlightRef.current === load) {
        refreshInFlightRef.current = null
      }
    }
  }, [accountId, catalogMode, projectId, normalizeRows])

  const kickBackgroundJobs = useCallback(
    (currentRows) => {
      const activeRows = jobCandidateRows(currentRows ?? rowsRef.current, catalogMode)
      const handleComplete = () => {
        refreshFacilities()
          .then(() => onPortfolioChangeRef.current?.())
          .catch((err) =>
            console.error('Failed to refresh facilities after background jobs', err),
          )
      }
      startAccountBackgroundJobs(accountId, activeRows, {
        onComplete: handleComplete,
      })
    },
    [accountId, catalogMode, refreshFacilities],
  )

  const refreshFacilitiesRef = useRef(refreshFacilities)
  refreshFacilitiesRef.current = refreshFacilities
  const kickBackgroundJobsRef = useRef(kickBackgroundJobs)
  kickBackgroundJobsRef.current = kickBackgroundJobs

  useEffect(() => {
    setLoading(true)
    setError(null)
    refreshFacilitiesRef
      .current()
      .then((normalized) => kickBackgroundJobsRef.current(normalized))
      .catch((err) => setError(err.message))
      .finally(() => setLoading(false))
  }, [accountId, projectId, catalogMode])

  useEffect(() => {
    return subscribePortfolioChanged(() => {
      refreshFacilitiesRef
        .current()
        .then((normalized) => kickBackgroundJobsRef.current(normalized))
        .catch((err) => console.error('Failed to refresh facilities after portfolio change', err))
    })
  }, [])

  // Poll while any facility needs pipeline or ICP work (including catalog rows mid-Request).
  useEffect(() => {
    const id = setInterval(() => {
      if (!rowsNeedingPoll(rowsRef.current)) return
      refreshFacilitiesRef
        .current()
        .then((normalized) => kickBackgroundJobsRef.current(normalized))
        .catch((err) => console.error('Failed to refresh research status', err))
    }, 15000)

    return () => clearInterval(id)
  }, [accountId])

  const updateRow = async (key, patch) => {
    const previousSelected = rows.filter((row) => row.inCohort).length
    const nextRows = rows.map((row) => (row.key === key ? { ...row, ...patch } : row))
    setRows(nextRows)
    try {
      await persistFacility(key, patch)
      if ('inCohort' in patch && onCohortChange) {
        const nowSelected = nextRows.filter((row) => row.inCohort).length
        onCohortChange({ accountId, previouslySelected: previousSelected, nowSelected })
      }
    } catch (err) {
      console.error('Failed to update facility', err)
    }
  }

  const startResearch = async (row) => {
    // The same rule as the button: when it shows Research, the click must work. A site that
    // was only saved shows Research even when its research is done (for another team, or before).
    const state = siteResearchState({
      inTeam: !catalogMode || row.inPortfolio,
      requestedAt: row.researchRequestedAt,
      planQueued: isResearchPlanQueued(row, catalogMode),
      status: row.preAssessmentStatus,
    })
    if (state !== RESEARCH_STATE.REQUEST) return
    // Request uses a plan slot: say so first.
    const plan = await getTeamPlanContext().catch(() => null)
    if (!(await confirmResearch(plan))) return

    if (!catalogMode) {
      setRows((prev) =>
        prev.map((f) =>
          f.key === row.key
            ? { ...f, preAssessmentStatus: 'running', storedPreAssessmentStatus: 'running', researchStartedAt: f.researchStartedAt && f.preAssessmentStatus === 'running' ? f.researchStartedAt : new Date().toISOString() }
            : f,
        ),
      )
    }
    try {
      const result = await runFacilityResearch(accountId, row.key, { catalogMode })
      if (catalogMode && result?.started) {
        setRows((prev) =>
          prev.map((f) =>
            f.key === row.key
              ? { ...f, inPortfolio: true, preAssessmentStatus: 'running', storedPreAssessmentStatus: 'running', researchStartedAt: f.researchStartedAt && f.preAssessmentStatus === 'running' ? f.researchStartedAt : new Date().toISOString() }
              : f,
          ),
        )
      }
      const normalized = await refreshFacilities()
      kickBackgroundJobs(normalized)
      if (catalogMode) {
        try {
          const plan = await refreshTeamPlanContext()
          message.success(
            formatRequestSiteSuccess(plan, {
              accountId,
              siteId: row.key,
              promoted: Boolean(result?.promoted),
              started: Boolean(result?.started),
            }),
            8,
          )
        } catch (err) {
          console.warn('[FacilitiesPanel] Failed to load plan for Request toast', err)
        }
      }
      onPortfolioChangeRef.current?.()
    } catch (err) {
      console.error('[research] Research failed', err)
      await refreshFacilities()
    }
  }

  const chatRow = rows.find((row) => row.key === chatKey) || null
  const chatScope = chatRow
    ? chatRow.researchReady
      ? chatRow.address
      : facilityAddressToScope(chatRow.address) || 'account'
    : undefined

  let displayedRows = sortRowsBySolutionFitDesc(rows, (row) =>
    isResearchPlanQueued(row, catalogMode) ? null : row.fitment,
  )
  if (researchSortDir) {
    const sign = researchSortDir === 'asc' ? -1 : 1
    displayedRows = [...displayedRows].sort(
      (a, b) => sign * (researchRank(a.preAssessmentStatus) - researchRank(b.preAssessmentStatus)),
    )
  }

  const columns = [
    {
      title: 'Address',
      dataIndex: 'address',
      key: 'address',
      render: (address, row) => (
        <a
          href={row.google_map_url || '#'}
          target={row.google_map_url ? '_blank' : undefined}
          rel={row.google_map_url ? 'noopener noreferrer' : undefined}
          onClick={row.google_map_url ? undefined : (e) => e.preventDefault()}
        >
          {address}
        </a>
      ),
    },
    {
      title: 'Notes',
      dataIndex: 'notes',
      key: 'notes',
      render: (notes, row) => (
        <TextArea
          placeholder="Add notes"
          autoSize={{ minRows: 1, maxRows: 4 }}
          value={notes}
          onChange={(e) => updateRow(row.key, { notes: e.target.value })}
        />
      ),
    },
    {
      title: (
        <span>
          Research
          <SortToggleIcon
            direction={researchSortDir}
            onClick={() => toggleSort(setResearchSortDir)}
          />
        </span>
      ),
      dataIndex: 'preAssessmentStatus',
      key: 'preAssessment',
      render: (status, row) => {
        const state = siteResearchState({
          inTeam: !catalogMode || row.inPortfolio,
          requestedAt: row.researchRequestedAt,
          planQueued: isResearchPlanQueued(row, catalogMode),
          status,
        })
        if (state === RESEARCH_STATE.QUEUED) {
          return (
            <Tooltip
              title={
                row.requestBlockedReason === 'account_queued'
                  ? 'Account is queued on your plan'
                  : 'Waiting for a processing slot on your plan'
              }
            >
              <Tag style={{ ...preAssessmentTagStyle, cursor: 'default', opacity: 0.72 }}>
                Queued
              </Tag>
            </Tooltip>
          )
        }
        if (state === RESEARCH_STATE.DONE) {
          return (
            <Tooltip title="View site report">
              <Tag
                style={{ ...preAssessmentTagStyle, cursor: 'pointer' }}
                onClick={() => onOpenResearch?.(row)}
              >
                <EyeOutlined />
                View
              </Tag>
            </Tooltip>
          )
        }
        if (state === RESEARCH_STATE.RUNNING) {
          return (
            <ProcessingTimeline
              startedAt={row.researchStartedAt || row.portfolioCreatedAt}
              eta
              tooltip="Your facility is processing"
            />
          )
        }
        return (
          <Tag style={preAssessmentTagStyle} onClick={() => startResearch(row)}>
            <CaretRightFilled />
            Research
          </Tag>
        )
      },
    },
    {
      title: 'Solution Fit',
      dataIndex: 'fitment',
      key: 'fitment',
      width: 150,
      filters: SOLUTION_FIT_FILTERS,
      filterMultiple: true,
      onFilter: (value, row) => row.fitment === value,
      filterIcon: (filtered) => (
        <FilterOutlined style={{ color: filtered ? brandOrange : undefined }} />
      ),
      render: (fitment, row) => {
        if (isResearchPlanQueued(row, catalogMode)) {
          return <Text>-</Text>
        }
        if (row.preAssessmentStatus === 'running') {
          return <Text>-</Text>
        }
        if (!row.researchReady || row.preAssessmentStatus !== 'done' || !hasFitmentVerdict(fitment)) {
          return <Text>-</Text>
        }
        return (
          <span
            style={{
              display: 'inline-grid',
              gridTemplateColumns: '52px auto',
              alignItems: 'center',
              columnGap: 8,
            }}
          >
            <Tag color={SOLUTION_FIT_TAG[fitment]}>{fitment}</Tag>
            <AskTag onClick={() => setChatKey(row.key)} />
          </span>
        )
      },
    },
    ...(projectId
      ? [
          {
            title: 'Add to Campaign ?',
            dataIndex: 'inCohort',
            key: 'cohort',
            align: 'center',
            render: (inCohort, row) => {
              const canAdd = row.preAssessmentStatus === 'done'
              if (!canAdd && !inCohort) {
                return (
                  <Tooltip title="Complete pre-assessment before adding to campaign">
                    <Switch checked={false} disabled />
                  </Tooltip>
                )
              }
              return (
                <Switch
                  checked={!!inCohort}
                  onChange={(checked) => updateRow(row.key, { inCohort: checked })}
                />
              )
            },
          },
        ]
      : []),
  ]

  if (loading) return <AppSpin />
  if (error) return <Alert type="error" title={error} />

  return (
    <>
      <Table columns={columns} dataSource={displayedRows} rowKey="key" pagination={false} size="small" />
      <AskAutomatisorPanel
        key={chatKey}
        open={!!chatRow}
        onClose={() => setChatKey(null)}
        accountId={accountId}
        contextScope={chatScope}
        topic={CHAT_TOPIC.FITMENT}
        topicRef={chatRow?.siteId || chatRow?.key || ''}
        siteRef={chatRow?.siteId || chatRow?.key || ''}
        signalMeta={
          chatRow
            ? {
                signal: 'Facility solution fit assessment',
                description: chatRow.address,
                fitmentVerdict: chatRow.fitment || 'Maybe',
              }
            : undefined
        }
        initialQuestion="Is this facility a good solution fit?"
        mapUrl={chatRow?.google_map_url || ''}
        decision={
          chatRow && (
            <FitmentDecision
              fitment={chatRow.fitment}
              onChange={(value) => updateRow(chatRow.key, { fitment: value })}
            />
          )
        }
      />
    </>
  )
}

export default FacilitiesPanel
