import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { Typography, Table, Tag, Tooltip, Space, Avatar, Button, Spin, Alert, Breadcrumb } from 'antd'

import {

  CaretRightFilled,

  LoadingOutlined,

  EyeOutlined,

  FileTextOutlined,

  ShareAltOutlined,

  StarOutlined,

  StarFilled,


  FilterOutlined,

  CheckCircleFilled,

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

import AddFacilityPanel from './AddFacilityPanel.jsx'

import { updateFacility } from './api/facilities.js'

import { listIcpSegments, computeSiteIcpFitCounts, computeSiteIcpFitPercent, segmentMatchedSiteIds } from './api/icp.js'
import { FitCell, FitCountBars, hasFitCounts, ICP_FIT_BANDS, SOLUTION_FIT_FILTERS, SOLUTION_FIT_TAG } from './FitCountBars.jsx'
import PortfolioMetricCell from './PortfolioMetricCell.jsx'
import { resolvePortfolioCellState } from './lib/portfolioCellState.js'
import { isOpenAiCreditsExhausted } from './lib/openAiRateLimit.js'

import { hasFitmentVerdict } from './services/fitment.js'
import {
  compareBandCountsAsc,
  compareSolutionFitAsc,
  DEFAULT_FIT_SORT_DIR,
  fitSortSign,
} from './lib/fitSort.js'

import {

  fetchFacilitiesDirectory,

  isAnySiteProcessing,

  runFacilityResearch,

  startDirectoryBackgroundJobs,

} from './services/facilityResearch.js'

import { getCurrentAbmUser } from './lib/abmUser.js'
import {
  getTeamPlanContext,
  isFacilityPlanQueued,
  processingGateFromPlanContext,
  refreshTeamPlanContext,
} from './plans/index.js'
import { facilityAddressToScope } from './utils/contextSerialize.js'
import { CHAT_TOPIC } from './services/askAutomatisorChat.js'
import ProcessingTimeline from './components/ProcessingTimeline.jsx'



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

      Request

    </Tag>

  )

}



function RowActions({ accountId }) {

  const [shareOpen, setShareOpen] = useState(false)

  const [notesOpen, setNotesOpen] = useState(false)

  const [starred, setStarred] = useState(false)



  return (

    <>

      <Space size={14} style={{ fontSize: 16 }}>

        <Tooltip title="Notes">

          <FileTextOutlined style={{ cursor: 'pointer' }} onClick={() => setNotesOpen(true)} />

        </Tooltip>

        <Tooltip title="Star">

          {starred ? (

            <StarFilled style={{ cursor: 'pointer', color: brandOrange }} onClick={() => setStarred(false)} />

          ) : (

            <StarOutlined style={{ cursor: 'pointer' }} onClick={() => setStarred(true)} />

          )}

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

  const [facilities, setFacilities] = useState([])

  const [loading, setLoading] = useState(true)

  const [error, setError] = useState(null)

  const [chatKey, setChatKey] = useState(null)

  const [portfolioAskOpen, setPortfolioAskOpen] = useState(false)

  const [addFacilityOpen, setAddFacilityOpen] = useState(false)


  const [researchSortDir, setResearchSortDir] = useState(null)

  const [solutionFitSortDir, setSolutionFitSortDir] = useState(DEFAULT_FIT_SORT_DIR)
  const [icpFitSortDir, setIcpFitSortDir] = useState(DEFAULT_FIT_SORT_DIR)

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
    if (
      !row?.accountId ||
      row.preAssessmentStatus === 'running' ||
      row.preAssessmentStatus === 'done' ||
      isFacilityQueued(row)
    ) {
      return
    }



    setFacilities((prev) =>

      prev.map((f) => (f.key === row.key ? { ...f, preAssessmentStatus: 'running' } : f)),

    )



    try {

      await runFacilityResearch(row.accountId, row.facilityKey)

      await refreshPlanContext()

      kickBackgroundJobs(

        facilitiesRef.current.map((f) =>

          f.key === row.key ? { ...f, preAssessmentStatus: 'running' } : f,

        ),

      )

    } catch (err) {

      console.error('[research] Facilities research failed', err)

      await refreshFacilities()

    }

  }



  const toggleSort = (setDir) => setDir((prev) => (prev === 'desc' ? 'asc' : 'desc'))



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

  displayedFacilities = [...displayedFacilities].sort((a, b) => {
    if (solutionFitSortDir) {
      const sign = fitSortSign(solutionFitSortDir)
      const fitA = hiddenByQueue(a) ? null : a.fitment
      const fitB = hiddenByQueue(b) ? null : b.fitment
      const fitCmp = sign * compareSolutionFitAsc(fitA, fitB)
      if (fitCmp !== 0) return fitCmp
    }
    if (icpFitSortDir) {
      const sign = fitSortSign(icpFitSortDir)
      const pctA = hiddenByQueue(a) ? null : icpFitFor(a)
      const pctB = hiddenByQueue(b) ? null : icpFitFor(b)
      const pctCmp = sign * ((pctB ?? -1) - (pctA ?? -1))
      if (pctCmp !== 0) return pctCmp
      const countsA = hiddenByQueue(a)
        ? {}
        : computeSiteIcpFitCounts(a.accountId, a.siteId || a.facilityKey, icpSegments)
      const countsB = hiddenByQueue(b)
        ? {}
        : computeSiteIcpFitCounts(b.accountId, b.siteId || b.facilityKey, icpSegments)
      return sign * compareBandCountsAsc(countsA, countsB, ICP_FIT_BANDS)
    }
    return 0
  })

  const accountFilterOptions = [...new Set(displayedFacilities.map((row) => row.account?.name).filter(Boolean))].sort(
    (a, b) => a.localeCompare(b),
  )



  const chatRow = facilities.find((row) => row.key === chatKey) || null

  const chatScope = chatRow

    ? chatRow.researchReady

      ? chatRow.address

      : facilityAddressToScope(chatRow.address) || 'account'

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
        const iconState =
          !planQueued && row.researchReady && row.preAssessmentStatus === 'done' ? 'ready' : 'empty'
        return (
          <Space size={8} align="center" style={{ maxWidth: '100%' }}>
            <SignalsInsightsIcon
              state={iconState}
              title="Site signals & insights"
              processingLabel="Research in progress…"
              onClick={() => setSignalsPanelRow(row)}
            />
            <Tooltip title={address}>
              <span className="ellipsis-cell">{address}</span>
            </Tooltip>
          </Space>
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

          <SortToggleIcon direction={researchSortDir} onClick={() => toggleSort(setResearchSortDir)} />

        </span>

      ),

      dataIndex: 'preAssessmentStatus',

      key: 'research',

      width: 160,

      render: (status, row) => {
        if (row.planQueued ?? isFacilityQueued(row)) {
          return <Tag style={preAssessmentTagStyle}>Queued</Tag>
        }
        return (
          <ResearchTag
            status={status}
            startedAt={row.portfolioCreatedAt}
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
          <SortToggleIcon direction={solutionFitSortDir} onClick={() => toggleSort(setSolutionFitSortDir)} />
        </span>
      ),

      dataIndex: 'fitment',

      key: 'fitment',

      width: 160,

      filters: SOLUTION_FIT_FILTERS,

      filterMultiple: true,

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
          suffix={<SortToggleIcon direction={icpFitSortDir} onClick={() => toggleSort(setIcpFitSortDir)} />}
        />
      ),

      key: 'icpFit',

      width: 180,

      align: 'center',

      onHeaderCell: () => ({ style: { textAlign: 'center' } }),

      onCell: () => ({ style: { textAlign: 'center' } }),

      render: (_, row) => {
        const planQueued = row.planQueued ?? isFacilityQueued(row)
        if (!planQueued && row.preAssessmentStatus === 'running') {
          return <Text type="secondary">—</Text>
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

      render: (_, row) => <RowActions accountId={row.accountId} />,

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

        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>

          <AskButton onClick={() => setPortfolioAskOpen(true)} />

          <Button type="primary" onClick={() => setAddFacilityOpen(true)}>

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

          pagination={{ defaultPageSize: 20, showSizeChanger: true, pageSizeOptions: [20, 50, 100] }}

          bordered

        />

      )}

      <AddFacilityPanel

        open={addFacilityOpen}

        onClose={() => setAddFacilityOpen(false)}

        onAdded={async (plan) => {

          if (plan) setPlanContext(plan)

          const rows = await refreshFacilities()

          kickBackgroundJobs(rows)

          if (!plan) await refreshPlanContext()

        }}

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

        header={

          chatRow && (

            <a

              href={chatRow.google_map_url || '#'}

              target={chatRow.google_map_url ? '_blank' : undefined}

              rel={chatRow.google_map_url ? 'noopener noreferrer' : undefined}

              onClick={chatRow.google_map_url ? undefined : (e) => e.preventDefault()}

            >

              {chatRow.address}

            </a>

          )

        }

        decision={

          chatRow && (

            <FitmentDecision

              fitment={chatRow.fitment}

              onChange={(value) => updateRow(chatRow.key, { fitment: value })}

            />

          )

        }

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


