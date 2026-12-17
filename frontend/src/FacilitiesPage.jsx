import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'

import { Typography, Table, Tag, Tooltip, Space, Avatar, Button, Spin, Alert, Breadcrumb, Modal, message } from 'antd'

import {

  CaretRightFilled,

  LoadingOutlined,

  EyeOutlined,

  FileTextOutlined,

  FolderAddOutlined,

  ShareAltOutlined,

  StarOutlined,

  StarFilled,


  FilterOutlined,

  CheckCircleFilled,

  DeleteOutlined,

} from '@ant-design/icons'

import { pillTagStyle, brandOrange } from './tagStyles.js'

import AskTag from './AskTag.jsx'

import AskButton from './AskButton.jsx'

import AskAutomatisorPanel from './AskAutomatisorPanel.jsx'

import ShareFacilityModal from './ShareFacilityModal.jsx'

import NotesPanel from './NotesPanel.jsx'

import AccountIcpFitPanel from './AccountIcpFitPanel.jsx'
import IfpColumnTitle from './components/IfpColumnTitle.jsx'
import SortToggleIcon from './components/SortToggleIcon.jsx'

import FacilityLevelSignalsPanel from './FacilityLevelSignalsPanel.jsx'

import SignalsInsightsIcon from './SignalsInsightsIcon.jsx'

import Drawer from './AppDrawer.jsx'

import { PATH } from './appRoutes.js'
import CreateCampaignDrawer from './components/CreateCampaignDrawer.jsx'

import { updateFacility } from './api/facilities.js'

import { icpFacilityContextScope } from './api/icpAskContext.js'
import {
  icpMatchAccountId,
  icpMatchSiteId,
  listIcpSegments,
  computeSiteIcpFitCounts,
  computeSiteIcpFitPercent,
  normalizeSiteIdFilter,
  segmentMatchedSiteIds,
  siteFitmentInSegment,
} from './api/icp.js'
import IfpSegmentCriteriaExpand from './components/IfpSegmentCriteriaExpand.jsx'
import { FitCell, FitCountBars, hasFitCounts, ICP_FIT_BANDS, ICP_FIT_TAG, SOLUTION_FIT_FILTERS, SOLUTION_FIT_TAG } from './FitCountBars.jsx'
import PortfolioMetricCell from './PortfolioMetricCell.jsx'
import { resolvePortfolioCellState } from './lib/portfolioCellState.js'
import { isOpenAiCreditsExhausted } from './lib/openAiRateLimit.js'

import { hasFitmentVerdict } from './services/fitment.js'
import {
  compareBandCountsAsc,
  compareIcpFitmentAsc,
  comparePresentFit,
  compareSolutionFitAsc,
  DEFAULT_FIT_SORT_DIR,
  fitSortSign,
  isFitResultState,
} from './lib/fitSort.js'

import {

  fetchFacilitiesDirectory,

  isAnySiteProcessing,

  runFacilityResearch,

  startDirectoryBackgroundJobs,

} from './services/facilityResearch.js'

import { getCurrentAbmUser } from './lib/abmUser.js'
import {
  formatResearchQueuedMessage,
  formatResearchSlotUsage,
  getTeamPlanContext,
  isFacilityPlanQueued,
  processingGateFromPlanContext,
  refreshTeamPlanContext,
} from './plans/index.js'
import { facilityAddressToScope } from './utils/contextSerialize.js'
import { CHAT_TOPIC, ICP_ASK_SITE_INITIAL_QUESTION } from './services/askAutomatisorChat.js'
import ProcessingTimeline from './components/ProcessingTimeline.jsx'
import { confirmResearch } from './components/confirmResearch.js'
import { RESEARCH_STATE, siteResearchState } from './lib/researchState.js'
import { removeFacilityFromPortfolio, removalFollowUp } from './api/portfolioRemoval.js'
import { subscribePortfolioChanged } from './lib/portfolioEvents.js'



const { Title, Text } = Typography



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



function RowSpinner() {

  return <LoadingOutlined spin style={{ color: brandOrange }} />

}



function siteIcpPending(row, icpSegments) {

  return (

    !!icpSegments.length &&

    row.researchReady &&

    row.preAssessmentStatus === 'done' &&

    !row.icpScoredAt &&

    !row.icpProcessing

  )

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



function researchRank(status) {

  if (status === 'done') return 0

  if (status === 'running') return 1

  return 2

}






/** `status` is a RESEARCH_STATE from siteResearchState (lib/researchState.js). */
function ResearchTag({ status, startedAt, onOpenResearch, onRequest }) {

  if (status === 'done') {

    return (

      <Tag style={{ ...preAssessmentTagStyle, cursor: 'pointer' }} onClick={onOpenResearch}>

        <EyeOutlined />

        View

      </Tag>

    )

  }

  if (status === 'running') {

    return (
      <ProcessingTimeline
        startedAt={startedAt}
        eta
        tooltip="Your facility is processing"
      />
    )

  }

  return (

    <Tag style={preAssessmentTagStyle} onClick={onRequest}>

      <CaretRightFilled />

      Research

    </Tag>

  )

}



function RowActions({ accountId, onCampaign, removing, onRemove }) {

  const [shareOpen, setShareOpen] = useState(false)

  const [notesOpen, setNotesOpen] = useState(false)

  const [starred, setStarred] = useState(false)



  return (

    <>

      <Space size={14} style={{ fontSize: 16 }}>

        <Tooltip title="Notes">

          <FileTextOutlined style={{ cursor: 'pointer' }} onClick={() => setNotesOpen(true)} />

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

        <Tooltip title="Delete facility">

          <DeleteOutlined
            style={{ cursor: removing ? 'default' : 'pointer' }}
            onClick={removing ? undefined : onRemove}
          />

        </Tooltip>

      </Space>

      <ShareFacilityModal open={shareOpen} onClose={() => setShareOpen(false)} />

      <Drawer title="Notes" open={notesOpen} onClose={() => setNotesOpen(false)}>

        {notesOpen && accountId && <NotesPanel accountId={accountId} />}

      </Drawer>

    </>

  )

}



function FacilitiesPage({ isActive = true, onOpenFacility, filter, onClearFilter }) {
  const navigate = useNavigate()
  const [campaignSites, setCampaignSites] = useState(null)
  // Create campaign for one facility: the facility and its account.
  const openCampaignFor = (row) => {
    const siteId = row?.siteId || row?.facilityKey
    if (!row?.accountId || !siteId) return
    setCampaignSites([
      {
        accountId: row.accountId,
        siteId,
        accountName: row.account?.name || '',
        accountLogo: row.account?.logo || '',
        address: row.address || row.fullAddress || '',
      },
    ])
  }

  const [facilities, setFacilities] = useState([])

  const [loading, setLoading] = useState(true)

  const [error, setError] = useState(null)

  const [chatKey, setChatKey] = useState(null)
  const [icpAskKey, setIcpAskKey] = useState(null)

  const [removingKey, setRemovingKey] = useState(null)

  const [portfolioAskOpen, setPortfolioAskOpen] = useState(false)



  const [activeTableSort, setActiveTableSort] = useState({ column: 'solution', dir: DEFAULT_FIT_SORT_DIR })
  const [accountColumnFilters, setAccountColumnFilters] = useState([])
  const [solutionFitFilters, setSolutionFitFilters] = useState([])

  const [icpSegments, setIcpSegments] = useState([])

  const [icpFitPanelRow, setIcpFitPanelRow] = useState(null)

  const [signalsPanelRow, setSignalsPanelRow] = useState(null)

  const [planContext, setPlanContext] = useState(null)

  const [onboardingComplete, setOnboardingComplete] = useState(false)

  const facilitiesRef = useRef([])

  const icpSegmentsRef = useRef([])
  const wasProcessingRef = useRef(false)
  const refreshInFlightRef = useRef(null)
  const icpSegmentsKickRef = useRef(false)

  facilitiesRef.current = facilities

  icpSegmentsRef.current = icpSegments

  const processingGate = useMemo(
    () => processingGateFromPlanContext(planContext, { onboardingComplete }),
    [planContext, onboardingComplete],
  )

  const processingGateRef = useRef(processingGate)
  processingGateRef.current = processingGate

  const isFacilityQueued = useCallback(
    (row) => {
      const siteId = row?.siteId || row?.facilityKey
      return Boolean(siteId && isFacilityPlanQueued(row.accountId, siteId, processingGate))
    },
    [processingGate],
  )

  const refreshPlanContext = useCallback(async () => {
    try {
      const plan = await refreshTeamPlanContext()
      setPlanContext(plan)
      return plan
    } catch (err) {
      console.error('Failed to refresh plan context', err)
      return null
    }
  }, [])

  const refreshFacilities = useCallback(async () => {
    if (refreshInFlightRef.current) return refreshInFlightRef.current

    const load = (async () => {
      const [rows, segments] = await Promise.all([fetchFacilitiesDirectory(), listIcpSegments()])
      setFacilities(rows)
      setIcpSegments(segments)
      return rows
    })()

    refreshInFlightRef.current = load
    try {
      return await load
    } finally {
      if (refreshInFlightRef.current === load) {
        refreshInFlightRef.current = null
      }
    }
  }, [])

  const kickBackgroundJobs = useCallback(
    (rows) => {
      const handleComplete = () => {
        refreshFacilities().catch((err) =>
          console.error('Failed to refresh facilities after background jobs', err),
        )
      }
      startDirectoryBackgroundJobs(rows ?? facilitiesRef.current, { onComplete: handleComplete })
    },
    [refreshFacilities],
  )

  const refreshFacilitiesRef = useRef(refreshFacilities)
  refreshFacilitiesRef.current = refreshFacilities
  const kickBackgroundJobsRef = useRef(kickBackgroundJobs)
  kickBackgroundJobsRef.current = kickBackgroundJobs

  useEffect(() => {
    if (!isActive) return undefined

    setLoading(true)
    setError(null)

    refreshFacilitiesRef
      .current()
      .then((rows) => {
        if (
          isAnySiteProcessing(rows, {
            hasIcpSegments: icpSegmentsRef.current.length > 0,
            processingGate: processingGateRef.current,
          })
        ) {
          kickBackgroundJobsRef.current(rows)
        }
      })
      .catch((err) => {
        console.error('Failed to load facilities directory', err)
        setError(err.message || 'Failed to load facilities')
      })
      .finally(() => setLoading(false))
  }, [isActive, planContext, onboardingComplete])



  useEffect(() => {

    Promise.all([
      getTeamPlanContext(),
      import('./lib/teamOnboarding.js').then(({ fetchTeamOnboardingComplete }) =>
        fetchTeamOnboardingComplete().catch(() => true),
      ),
    ])

      .then(([plan, onboardingComplete]) => {

        setPlanContext(plan)

        setOnboardingComplete(Boolean(onboardingComplete))

      })

      .catch((err) => console.error('Failed to load team plan', err))

  }, [])



  useEffect(() => {
    if (!isActive) return undefined

    const hasSegments = icpSegmentsRef.current.length > 0
    const processing = isAnySiteProcessing(facilitiesRef.current, {
      hasIcpSegments: hasSegments,
      processingGate,
    })

    if (wasProcessingRef.current && !processing) {
      refreshFacilities().catch((err) =>
        console.error('Failed to refresh facilities after processing finished', err),
      )
    }
    wasProcessingRef.current = processing
  }, [facilities, isActive, processingGate, refreshFacilities])

  useEffect(() => {
    if (!isActive || !icpSegments.length || icpSegmentsKickRef.current) return undefined
    if (
      !isAnySiteProcessing(facilitiesRef.current, {
        hasIcpSegments: true,
        processingGate: processingGateRef.current,
      })
    ) {
      return undefined
    }
    icpSegmentsKickRef.current = true
    kickBackgroundJobsRef.current(facilitiesRef.current)
  }, [isActive, icpSegments.length])

  useEffect(() => {
    if (!isActive) return undefined

    const id = setInterval(() => {
      const hasSegments = icpSegmentsRef.current.length > 0

      if (
        !isAnySiteProcessing(facilitiesRef.current, {
          hasIcpSegments: hasSegments,
          processingGate: processingGateRef.current,
        })
      ) {
        return
      }

      refreshFacilitiesRef
        .current()
        .then((rows) => kickBackgroundJobsRef.current(rows))
        .catch((err) => console.error('Failed to refresh research status', err))
    }, 15000)

    return () => clearInterval(id)
  }, [isActive])

  useEffect(() => {
    if (!filter?.segment) setIcpAskKey(null)
  }, [filter?.segment])

  useEffect(() => {
    const keys = new Set(facilities.map((row) => row.key))
    if (chatKey && !keys.has(chatKey)) setChatKey(null)
    if (signalsPanelRow?.key && !keys.has(signalsPanelRow.key)) setSignalsPanelRow(null)
    if (icpFitPanelRow?.key && !keys.has(icpFitPanelRow.key)) setIcpFitPanelRow(null)
    if (icpAskKey && !keys.has(icpAskKey)) setIcpAskKey(null)
  }, [facilities, chatKey, signalsPanelRow, icpFitPanelRow, icpAskKey])

  // The page stays loaded while hidden: reload facilities and the slot banner
  // when it is shown again.
  const wasActiveRef = useRef(isActive)
  useEffect(() => {
    const cameBack = isActive && !wasActiveRef.current
    wasActiveRef.current = isActive
    if (!cameBack) return
    refreshPlanContext()
      .catch(() => null)
      .finally(() => {
        refreshFacilitiesRef.current().catch((err) => console.error('Failed to refresh facilities on return', err))
      })
  }, [isActive, refreshPlanContext])

  useEffect(() => {
    return subscribePortfolioChanged(() => {
      refreshPlanContext()
        .catch((err) => console.error('Failed to refresh plan after portfolio change', err))
        .finally(() => {
          refreshFacilitiesRef.current()
            .then((rows) => kickBackgroundJobsRef.current(rows))
            .catch((err) => console.error('Failed to refresh facilities after portfolio change', err))
        })
    })
  }, [refreshPlanContext])

  const removeFacility = (row) => {
    const siteId = row?.siteId || row?.facilityKey
    if (!row?.accountId || !siteId || removingKey) return
    Modal.confirm({
      title: 'Delete this facility?',
      content: (
        <>
          <div>
            This removes the facility from your pipeline. Ideal facility profiles and campaigns that
            only included it are archived. A profile or campaign that still has other facilities stays
            active.
          </div>
          <div style={{ marginTop: 12 }}>Are you sure you want to proceed?</div>
        </>
      ),
      okText: 'Delete',
      okButtonProps: { danger: true },
      onOk: async () => {
        setRemovingKey(row.key)
        if (chatKey === row.key) setChatKey(null)
        if (signalsPanelRow?.key === row.key) setSignalsPanelRow(null)
        if (icpFitPanelRow?.key === row.key) setIcpFitPanelRow(null)
        if (icpAskKey === row.key) setIcpAskKey(null)
        try {
          const { backfill } = await removeFacilityFromPortfolio(row.accountId, siteId)
          message.success(removalFollowUp(backfill, 'facility'))
        } catch (err) {
          console.error('Failed to remove facility', err)
          message.error(err.message || 'Failed to remove facility')
          throw err
        } finally {
          setRemovingKey(null)
        }
      },
    })
  }

  const updateRow = async (rowKey, patch) => {

    const row = facilities.find((f) => f.key === rowKey)

    if (!row) return

    setFacilities((prev) => prev.map((f) => (f.key === rowKey ? { ...f, ...patch } : f)))

    try {

      await updateFacility(row.accountId, row.facilityKey, patch)

    } catch (err) {

      console.error('Failed to update facility', err)

      await refreshFacilities()

    }

  }



  const startResearch = async (row) => {

    const siteId = row?.siteId || row?.facilityKey
    // The same rule as the Request button: when it shows, the click must work. A site that was
    // only saved shows Request even when its research is done or running (for another team, or before).
    const state = siteResearchState({
      inTeam: true,
      requestedAt: row?.researchRequestedAt,
      planQueued: Boolean(row?.planQueued ?? isFacilityQueued(row)),
      status: row?.preAssessmentStatus,
    })
    if (!row?.accountId || state !== RESEARCH_STATE.REQUEST) {
      return
    }

    // Request uses a plan slot: say so first.
    if (!(await confirmResearch(planContext))) return



    setFacilities((prev) =>

      prev.map((f) => (f.key === row.key ? { ...f, preAssessmentStatus: 'running', researchStartedAt: f.preAssessmentStatus === 'running' ? f.researchStartedAt : new Date().toISOString() } : f)),

    )



    try {

      const run = await runFacilityResearch(row.accountId, row.facilityKey)
      if (run?.queued) {
        // Over the plan limit: nothing starts now, the row shows Queued.
        setFacilities((prev) => prev.map((f) => (f.key === row.key ? { ...f, preAssessmentStatus: '' } : f)))
        const plan = await refreshPlanContext()
        message.warning(formatResearchQueuedMessage(plan || planContext), 8)
        return
      }
      if (run?.done) {
        // Research was already done (for another team): it opens now, no countdown.
        await refreshPlanContext()
        await refreshFacilities()
        return
      }

      await refreshPlanContext()

      kickBackgroundJobs(

        facilitiesRef.current.map((f) =>

          f.key === row.key ? { ...f, preAssessmentStatus: 'running', researchStartedAt: f.preAssessmentStatus === 'running' ? f.researchStartedAt : new Date().toISOString() } : f,

        ),

      )

    } catch (err) {

      console.error('[research] Facilities research failed', err)

      await refreshFacilities()

    }

  }



  const toggleSort = (column) => {
    setActiveTableSort((prev) =>
      prev.column === column
        ? { column, dir: prev.dir === 'desc' ? 'asc' : 'desc' }
        : { column, dir: 'desc' },
    )
  }
  const researchSortDir = activeTableSort.column === 'research' ? activeTableSort.dir : null
  const solutionFitSortDir = activeTableSort.column === 'solution' ? activeTableSort.dir : null
  const icpFitSortDir = activeTableSort.column === 'icp' ? activeTableSort.dir : null



  const icpFitFor = (row) =>
    computeSiteIcpFitPercent(row.accountId, row.siteId || row.facilityKey, icpSegments)

  let displayedFacilities = facilities

  if (filter?.segment) {

    const seg = icpSegments.find((s) => s.segment === filter.segment)

    const siteIds = segmentMatchedSiteIds(seg)

    if (siteIds.size) {

      displayedFacilities = displayedFacilities.filter((f) =>

        siteIds.has(String(f.siteId || f.facilityKey)),

      )

    }

  }

  if (filter?.accountName) {

    displayedFacilities = displayedFacilities.filter((f) => f.account?.name === filter.accountName)

  }

  const filteredSegment = filter?.segment
    ? icpSegments.find((segment) => segment.segment === filter.segment) || null
    : null
  const siteSegmentFit = (row) =>
    filteredSegment
      ? siteFitmentInSegment(filteredSegment, row.accountId, row.siteId || row.facilityKey)
      : null

  const hiddenByQueue = (row) => Boolean(row.planQueued ?? isFacilityQueued(row))

  if (researchSortDir) {

    const sign = researchSortDir === 'asc' ? -1 : 1

    displayedFacilities = [...displayedFacilities].sort(

      (a, b) =>
        sign *
        (researchRank(hiddenByQueue(a) ? '' : a.preAssessmentStatus) -
          researchRank(hiddenByQueue(b) ? '' : b.preAssessmentStatus)),

    )

  }

  const sitePlanQueued = (row) => Boolean(row.planQueued ?? isFacilityQueued(row))
  const siteFitState = (row, kind) => {
    if (!sitePlanQueued(row) && row.preAssessmentStatus === 'running') return 'processing'
    const counts =
      kind === 'facilityIcpFit'
        ? computeSiteIcpFitCounts(row.accountId, row.siteId || row.facilityKey, icpSegments)
        : null
    return resolvePortfolioCellState({
      kind,
      row: {
        ...row,
        planQueued: sitePlanQueued(row),
        ...(counts ? { icpFitCounts: counts } : {}),
      },
      hasIcpSegments: icpSegments.length > 0,
    })
  }
  displayedFacilities = [...displayedFacilities].sort((a, b) => {
    if (solutionFitSortDir) {
      const sign = fitSortSign(solutionFitSortDir)
      const fitCmp = comparePresentFit(
        isFitResultState(siteFitState(a, 'facilitySolutionFit')),
        isFitResultState(siteFitState(b, 'facilitySolutionFit')),
        sign * compareSolutionFitAsc(a.fitment, b.fitment),
      )
      if (fitCmp !== 0) return fitCmp
    }
    if (icpFitSortDir) {
      const sign = fitSortSign(icpFitSortDir)
      if (filteredSegment) {
        return comparePresentFit(
          Boolean(siteSegmentFit(a)),
          Boolean(siteSegmentFit(b)),
          sign * compareIcpFitmentAsc(siteSegmentFit(a), siteSegmentFit(b)),
        )
      }
      const rankedIcp = (left, right) => {
        const pctCmp = (icpFitFor(right) ?? -1) - (icpFitFor(left) ?? -1)
        if (pctCmp !== 0) return pctCmp
        return compareBandCountsAsc(
          computeSiteIcpFitCounts(left.accountId, left.siteId || left.facilityKey, icpSegments),
          computeSiteIcpFitCounts(right.accountId, right.siteId || right.facilityKey, icpSegments),
          ICP_FIT_BANDS,
        )
      }
      return comparePresentFit(
        isFitResultState(siteFitState(a, 'facilityIcpFit')),
        isFitResultState(siteFitState(b, 'facilityIcpFit')),
        sign * rankedIcp(a, b),
      )
    }
    return 0
  })

  const accountFilterOptions = [...new Set(displayedFacilities.map((row) => row.account?.name).filter(Boolean))].sort(
    (a, b) => a.localeCompare(b),
  )

  if (accountColumnFilters.length) {
    displayedFacilities = displayedFacilities.filter((row) => accountColumnFilters.includes(row.account?.name))
  }
  if (solutionFitFilters.length) {
    displayedFacilities = displayedFacilities.filter((row) => solutionFitFilters.includes(row.fitment))
  }



  const chatRow = facilities.find((row) => row.key === chatKey) || null

  const chatScope = chatRow

    ? chatRow.researchReady

      ? chatRow.address

      : facilityAddressToScope(chatRow.address) || 'account'

    : undefined

  const icpAskRow = facilities.find((row) => row.key === icpAskKey) || null
  const icpAskSiteId = icpAskRow
    ? normalizeSiteIdFilter(icpAskRow.siteId || icpAskRow.facilityKey)
    : ''
  const icpAskSignalMeta =
    icpAskRow && filteredSegment
      ? {
          icpCriteria: filteredSegment.criteria,
          segmentName: filteredSegment.segment,
          segmentFitment: siteFitmentInSegment(filteredSegment, icpAskRow.accountId, icpAskSiteId),
          matches: (filteredSegment.matches || []).filter(
            (m) =>
              icpMatchAccountId(m) === String(icpAskRow.accountId || '') && icpMatchSiteId(m) === icpAskSiteId,
          ),
          siteIdFilter: icpAskSiteId,
        }
      : undefined

  const columns = [

    {

      title: (

        <span>

          Facility{' '}

          <Text type="secondary" style={{ fontWeight: 400 }}>

            ({displayedFacilities.length})

          </Text>

        </span>

      ),

      dataIndex: 'address',

      key: 'address',

      width: 340,

      render: (address, row) => {
        const planQueued = row.planQueued ?? isFacilityQueued(row)
        const iconState = planQueued
          ? 'queued'
          : row.researchReady && row.preAssessmentStatus === 'done'
            ? 'ready'
            : 'empty'
        return (
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, maxWidth: '100%' }}>
            <SignalsInsightsIcon
              state={iconState}
              title="Site signals & insights"
              processingLabel="Research in progress…"
              emptyLabel="Signals unlock when this facility is researched"
              onClick={() => setSignalsPanelRow(row)}
            />
            <Tooltip title={address}>
              <span className="ellipsis-cell" style={{ flex: '1 1 auto', minWidth: 0 }}>
                {address}
              </span>
            </Tooltip>
          </div>
        )
      },

    },

    {

      title: 'Account',

      dataIndex: 'account',

      key: 'account',

      width: 200,

      filters: accountFilterOptions.map((name) => ({ text: name, value: name })),

      filterMultiple: true,

      filteredValue: accountColumnFilters,

      filterIcon: (filtered) => (

        <FilterOutlined style={{ color: filtered ? brandOrange : undefined }} />

      ),

      onFilter: (value, row) => row.account?.name === value,

      render: (account) => (

        <Space size={8} align="center">

          {account.logo ? (

            <Avatar src={account.logo} shape="square" size={24} />

          ) : (

            <Avatar shape="square" size={24}>

              {account.name.charAt(0)}

            </Avatar>

          )}

          <span>{account.name}</span>

        </Space>

      ),

    },

    {

      title: (

        <span>

          Research

          <SortToggleIcon direction={researchSortDir} onClick={() => toggleSort('research')} />

        </span>

      ),

      dataIndex: 'preAssessmentStatus',

      key: 'research',

      width: 160,

      render: (status, row) => {
        const state = siteResearchState({
          inTeam: true,
          requestedAt: row.researchRequestedAt,
          planQueued: Boolean(row.planQueued ?? isFacilityQueued(row)),
          status,
        })
        if (state === RESEARCH_STATE.QUEUED) {
          return <Tag style={preAssessmentTagStyle}>Queued</Tag>
        }
        return (
          <ResearchTag
            status={state}
            startedAt={row.researchStartedAt || row.portfolioCreatedAt}
            onOpenResearch={() => onOpenFacility?.(row)}
            onRequest={() => startResearch(row)}
          />
        )
      },

    },

    {

      title: (
        <span>
          Solution Fit
          <SortToggleIcon direction={solutionFitSortDir} onClick={() => toggleSort('solution')} />
        </span>
      ),

      dataIndex: 'fitment',

      key: 'fitment',

      width: 160,

      filters: SOLUTION_FIT_FILTERS,

      filterMultiple: true,

      filteredValue: solutionFitFilters,

      onFilter: (value, row) => row.fitment === value,

      filterIcon: (filtered) => (

        <FilterOutlined style={{ color: filtered ? brandOrange : undefined }} />

      ),

      render: (fitment, row) => {
        const planQueued = row.planQueued ?? isFacilityQueued(row)
        if (!planQueued && row.preAssessmentStatus === 'running') {
          return <Text type="secondary">—</Text>
        }
        const state = isOpenAiCreditsExhausted()
          ? 'error'
          : resolvePortfolioCellState({
              kind: 'facilitySolutionFit',
              row: { ...row, fitment, planQueued },
            })

        return (
          <PortfolioMetricCell state={state} kind="solutionFit" label="Processing" showEmptyHint>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
              <Tag color={SOLUTION_FIT_TAG[fitment]}>{fitment}</Tag>
              <AskTag onClick={() => setChatKey(row.key)} />
            </div>
          </PortfolioMetricCell>
        )
      },

    },

    {

      title: (
        <IfpColumnTitle
          count={filteredSegment ? 1 : icpSegments.length}
          suffix={<SortToggleIcon direction={icpFitSortDir} onClick={() => toggleSort('icp')} />}
        />
      ),

      key: 'icpFit',

      width: filteredSegment ? 200 : 180,

      align: 'center',

      onHeaderCell: () => ({ style: { textAlign: 'center' } }),

      onCell: () => ({ style: { textAlign: 'center' } }),

      render: (_, row) => {
        const planQueued = row.planQueued ?? isFacilityQueued(row)
        if (!planQueued && row.preAssessmentStatus === 'running') {
          return <Text type="secondary">—</Text>
        }
        if (filteredSegment) {
          const fitment = siteSegmentFit(row)
          if (!fitment) return <Text type="secondary">—</Text>
          return (
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
              <Tag
                color={ICP_FIT_TAG[fitment]}
                style={{ cursor: 'pointer', marginInlineEnd: 0 }}
                onClick={() => setIcpFitPanelRow(row)}
              >
                {fitment}
              </Tag>
              <AskTag onClick={() => setIcpAskKey(row.key)} />
            </div>
          )
        }
        const counts = computeSiteIcpFitCounts(row.accountId, row.siteId || row.facilityKey, icpSegments)
        const state = isOpenAiCreditsExhausted()
          ? 'error'
          : resolvePortfolioCellState({
              kind: 'facilityIcpFit',
              row: {
                ...row,
                icpFitCounts: counts,
                planQueued: row.planQueued ?? isFacilityQueued(row),
              },
              hasIcpSegments: icpSegments.length > 0,
            })

        return (
          <PortfolioMetricCell
            state={state}
            kind="icpFit"
            label="Processing"
            showEmptyHint
            onClick={state === 'ready' ? () => setIcpFitPanelRow(row) : undefined}
          >
            <FitCell onClick={() => setIcpFitPanelRow(row)}>
              <FitCountBars counts={counts} bands={ICP_FIT_BANDS} />
            </FitCell>
          </PortfolioMetricCell>
        )
      },

    },

    {

      title: 'Actions',

      key: 'actions',

      width: 140,

      render: (_, row) => (
        <RowActions
          accountId={row.accountId}
          onCampaign={() => openCampaignFor(row)}
          removing={removingKey === row.key}
          onRemove={() => removeFacility(row)}
        />
      ),

    },

  ]

  return (

    <div>

      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 24, marginBottom: 16 }}>

        <div style={{ minWidth: 0 }}>

          <Title level={3} style={{ marginBottom: 4 }}>

            Facilities

          </Title>

          <Text type="secondary" style={{ display: 'block', maxWidth: 720 }}>

            Find all facilities you target at one place. You can research, evaluate solution fit for the solutions you offer

            and take actions.

          </Text>
          {formatResearchSlotUsage(planContext) ? (
            <Text type="secondary" style={{ display: 'block', marginTop: 4, fontSize: 13 }}>
              {formatResearchSlotUsage(planContext)} Facilities saved from Discover don't use a slot until you request research. Add facility and Add account start research, so they use a slot.
            </Text>
          ) : null}

        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>

          <AskButton onClick={() => setPortfolioAskOpen(true)} />

          <Button type="primary" onClick={() => navigate(PATH.discover)}>

            + Add Facility

          </Button>

        </div>

      </div>

      {filter && (

        <Space size={8} wrap className="filter-tags-row">

          {filter?.accountName && (

            <Tag color="blue" closable className="filter-tag-wrap" onClose={onClearFilter}>

              Account: {filter.accountName}

            </Tag>

          )}

          {filter?.segment && (

            <Tag color="blue" closable className="filter-tag-wrap" onClose={onClearFilter}>

              Ideal facility profile: {filter.segment}

            </Tag>

          )}

        </Space>

      )}

      {filteredSegment ? (
        <div style={{ marginBottom: 16, maxWidth: '100%' }}>
          <IfpSegmentCriteriaExpand row={filteredSegment} cardsOnly />
        </div>
      ) : null}

      {loading ? (

        <Spin />

      ) : error ? (

        <Alert type="error" title={error} />

      ) : (

        <Table

          className="app-table-bordered"

          size="middle"

          tableLayout="fixed"

          columns={columns}

          dataSource={displayedFacilities}

          rowKey="key"

          onChange={(_pagination, filters) => {
            setAccountColumnFilters(filters.account || [])
            setSolutionFitFilters(filters.fitment || [])
          }}

          pagination={{ defaultPageSize: 20, showSizeChanger: true, pageSizeOptions: [20, 50, 100] }}

          bordered

        />

      )}

      <CreateCampaignDrawer
        open={!!campaignSites}
        onClose={() => setCampaignSites(null)}
        sites={campaignSites}
        source="facilities"
      />

      <AskAutomatisorPanel

        open={portfolioAskOpen}

        onClose={() => setPortfolioAskOpen(false)}

        topic={CHAT_TOPIC.FACILITIES}

        titleSuffix="Facilities"

      />

      <AskAutomatisorPanel

        key={chatKey}

        open={!!chatRow}

        onClose={() => setChatKey(null)}

        accountId={chatRow?.accountId}

        contextScope={chatScope}

        topic={CHAT_TOPIC.FITMENT}

        topicRef={chatRow?.siteId || chatRow?.facilityKey || chatRow?.key || ''}

        siteRef={chatRow?.siteId || chatRow?.facilityKey || chatRow?.key || ''}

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

      <AskAutomatisorPanel
        key={icpAskKey}
        open={!!icpAskRow && !!filteredSegment}
        onClose={() => setIcpAskKey(null)}
        accountId={icpAskRow?.accountId}
        contextScope={
          icpAskRow && filteredSegment
            ? icpFacilityContextScope(filteredSegment.icpId, icpAskSiteId)
            : ''
        }
        topic={CHAT_TOPIC.FACILITY_ICP}
        icpId={filteredSegment?.icpId || ''}
        siteRef={icpAskSiteId}
        signalMeta={icpAskSignalMeta}
        initialQuestion={ICP_ASK_SITE_INITIAL_QUESTION}
        titleSuffix="ideal facility profile"
      />

      <Drawer

        open={!!icpFitPanelRow}

        onClose={() => setIcpFitPanelRow(null)}

        title={

          icpFitPanelRow && (

            <Breadcrumb

              items={[{ title: icpFitPanelRow.account.name }, { title: icpFitPanelRow.address }]}

            />

          )

        }

      >

        {icpFitPanelRow && (

          <AccountIcpFitPanel

            accountId={icpFitPanelRow.accountId}

            siteId={icpFitPanelRow.siteId || icpFitPanelRow.facilityKey}

            description="Evaluate fitment of Facility against each ideal facility profile"

          />

        )}

      </Drawer>

      <Drawer
        open={!!signalsPanelRow}
        onClose={() => setSignalsPanelRow(null)}
        title="Facility level buying signals"
        analyticsName="Facility level buying signals"
      >
        {signalsPanelRow && (
          <FacilityLevelSignalsPanel
            accountId={signalsPanelRow.accountId}
            siteId={signalsPanelRow.siteId || signalsPanelRow.facilityKey}
            facilityAddress={signalsPanelRow.address}
            inCohortOnly={false}
          />
        )}
      </Drawer>

    </div>

  )

}



export default FacilitiesPage


