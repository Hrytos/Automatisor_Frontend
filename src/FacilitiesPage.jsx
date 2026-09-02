import { useCallback, useEffect, useRef, useState } from 'react'

import { Typography, Table, Tag, Tooltip, Space, Avatar, Button, Spin, Alert, Progress, Breadcrumb } from 'antd'

import {

  CaretRightFilled,

  LoadingOutlined,

  EyeOutlined,

  FileTextOutlined,

  ShareAltOutlined,

  StarOutlined,

  StarFilled,

  ClusterOutlined,

  ArrowUpOutlined,

  ArrowDownOutlined,

  CheckCircleFilled,

} from '@ant-design/icons'

import { pillTagStyle, brandOrange } from './tagStyles.js'

import AskTag from './AskTag.jsx'

import AskAutomatisorPanel from './AskAutomatisorPanel.jsx'

import ShareFacilityModal from './ShareFacilityModal.jsx'

import NotesPanel from './NotesPanel.jsx'

import AccountIcpFitPanel from './AccountIcpFitPanel.jsx'

import Drawer from './AppDrawer.jsx'

import AddFacilityPanel from './AddFacilityPanel.jsx'

import { updateFacility } from './api/facilities.js'

import { listIcpSegments, computeSiteIcpFitPercent, segmentMatchedSiteIds } from './api/icp.js'

import { hasFitmentVerdict } from './services/fitment.js'

import {

  fetchFacilitiesDirectory,

  isAnySiteProcessing,

  kickDirectoryBackgroundJobsIfNeeded,

  runFacilityResearch,

  startDirectoryBackgroundJobs,

} from './services/facilityResearch.js'

import { facilityAddressToScope } from './utils/contextSerialize.js'
import { CHAT_TOPIC } from './services/askAutomatisorChat.js'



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



function fitmentRank(fitment) {

  if (fitment === 'Yes') return 0

  if (fitment === 'Maybe') return 1

  if (fitment === 'No') return 2

  return 3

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



function ResearchTag({ status, onOpenResearch, onRequest }) {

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

      <Tag style={{ ...preAssessmentTagStyle, cursor: 'default' }}>

        <LoadingOutlined spin />

        Running

      </Tag>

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



function FacilitiesPage({ onOpenFacility, filter, onClearFilter }) {

  const [facilities, setFacilities] = useState([])

  const [loading, setLoading] = useState(true)

  const [error, setError] = useState(null)

  const [chatKey, setChatKey] = useState(null)

  const [addFacilityOpen, setAddFacilityOpen] = useState(false)

  const [groupByAccount, setGroupByAccount] = useState(false)

  const [researchSortDir, setResearchSortDir] = useState(null)

  const [fitmentSortDir, setFitmentSortDir] = useState(null)

  const [icpFitSortDir, setIcpFitSortDir] = useState(null)

  const [icpSegments, setIcpSegments] = useState([])

  const [icpFitPanelRow, setIcpFitPanelRow] = useState(null)

  const facilitiesRef = useRef([])

  const icpSegmentsRef = useRef([])

  facilitiesRef.current = facilities

  icpSegmentsRef.current = icpSegments



  const refreshFacilities = useCallback(async () => {

    const rows = await fetchFacilitiesDirectory()

    setFacilities(rows)

    return rows

  }, [])



  const kickBackgroundJobs = useCallback(

    (rows) => {

      const handleComplete = () => {

        refreshFacilities()

          .then((freshRows) => {

            kickDirectoryBackgroundJobsIfNeeded(freshRows, { onComplete: handleComplete })

          })

          .catch((err) =>

            console.error('Failed to refresh facilities after background jobs', err),

          )

      }

      startDirectoryBackgroundJobs(rows ?? facilitiesRef.current, { onComplete: handleComplete })

    },

    [refreshFacilities],

  )



  useEffect(() => {

    setLoading(true)

    setError(null)

    refreshFacilities()

      .then((rows) => kickBackgroundJobs(rows))

      .catch((err) => {

        console.error('Failed to load facilities directory', err)

        setError(err.message || 'Failed to load facilities')

      })

      .finally(() => setLoading(false))

  }, [refreshFacilities, kickBackgroundJobs])



  useEffect(() => {

    listIcpSegments()

      .then(setIcpSegments)

      .catch((err) => console.error('Failed to load ICP segments', err))

  }, [])



  useEffect(() => {

    if (!icpSegments.length) return

    kickBackgroundJobs(facilitiesRef.current)

  }, [icpSegments, kickBackgroundJobs])



  useEffect(() => {

    const id = setInterval(() => {

      const hasSegments = icpSegmentsRef.current.length > 0

      if (!isAnySiteProcessing(facilitiesRef.current, { hasIcpSegments: hasSegments })) return

      refreshFacilities()

        .then((rows) => kickBackgroundJobs(rows))

        .catch((err) => console.error('Failed to refresh research status', err))

    }, 4000)

    return () => clearInterval(id)

  }, [refreshFacilities, kickBackgroundJobs])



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

    if (!row?.accountId || row.preAssessmentStatus === 'running' || row.preAssessmentStatus === 'done') return



    setFacilities((prev) =>

      prev.map((f) => (f.key === row.key ? { ...f, preAssessmentStatus: 'running' } : f)),

    )



    try {

      await runFacilityResearch(row.accountId, row.facilityKey)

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

  if (researchSortDir) {

    const sign = researchSortDir === 'asc' ? -1 : 1

    displayedFacilities = [...displayedFacilities].sort(

      (a, b) => sign * (researchRank(a.preAssessmentStatus) - researchRank(b.preAssessmentStatus)),

    )

  }

  if (fitmentSortDir) {

    const sign = fitmentSortDir === 'asc' ? -1 : 1

    displayedFacilities = [...displayedFacilities].sort(

      (a, b) => sign * (fitmentRank(a.fitment) - fitmentRank(b.fitment)),

    )

  }

  if (icpFitSortDir) {

    const sign = icpFitSortDir === 'asc' ? -1 : 1

    displayedFacilities = [...displayedFacilities].sort(

      (a, b) => sign * ((icpFitFor(b) ?? -1) - (icpFitFor(a) ?? -1)),

    )

  }

  if (groupByAccount) {

    displayedFacilities = [...displayedFacilities].sort((a, b) =>

      (a.account?.name || '').localeCompare(b.account?.name || ''),

    )

  }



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

      render: (address) => (

        <Tooltip title={address}>

          <span className="ellipsis-cell">{address}</span>

        </Tooltip>

      ),

    },

    {

      title: (

        <span>

          Account

          <ClusterOutlined

            style={{ cursor: 'pointer', marginLeft: 6, color: groupByAccount ? brandOrange : undefined }}

            onClick={() => setGroupByAccount((prev) => !prev)}

          />

        </span>

      ),

      dataIndex: 'account',

      key: 'account',

      width: 200,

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

      render: (status, row) => (

        <ResearchTag

          status={status}

          onOpenResearch={() => onOpenFacility?.(row)}

          onRequest={() => startResearch(row)}

        />

      ),

    },

    {

      title: (

        <span>

          Solution Fit

          <SortToggleIcon direction={fitmentSortDir} onClick={() => toggleSort(setFitmentSortDir)} />

        </span>

      ),

      dataIndex: 'fitment',

      key: 'fitment',

      width: 160,

      render: (fitment, row) => {

        if (row.preAssessmentStatus === 'running') return <RowSpinner />

        if (!row.researchReady) return <Text>-</Text>

        if (row.preAssessmentStatus !== 'done' || !hasFitmentVerdict(fitment)) return <Text>-</Text>

        return (

          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>

            <Text>{fitment}</Text>

            <AskTag onClick={() => setChatKey(row.key)} />

          </div>

        )

      },

    },

    {

      title: (

        <span>

          ICP Fit

          <SortToggleIcon direction={icpFitSortDir} onClick={() => toggleSort(setIcpFitSortDir)} />

        </span>

      ),

      key: 'icpFit',

      width: 180,

      render: (_, row) => {

        if (row.icpProcessing || siteIcpPending(row, icpSegments)) return <RowSpinner />

        const icpFit = icpFitFor(row)

        if (icpFit == null) return <Text>-</Text>

        return (

          <Space size={8} align="center" style={{ cursor: 'pointer' }} onClick={() => setIcpFitPanelRow(row)}>

            <Progress

              percent={icpFit}

              steps={5}

              strokeColor={brandOrange}

              showInfo={false}

              style={{ minWidth: 100 }}

            />

            <Text>{icpFit}%</Text>

          </Space>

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

      <Title level={3} style={{ marginBottom: 4 }}>

        Facilities

      </Title>

      <Text type="secondary" style={{ display: 'block', marginBottom: 24, maxWidth: 720 }}>

        Find all facilities you target at one place. You can research, evaluate solution fit for the solutions you offer

        and take actions.

      </Text>

      <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 12 }}>

        <Button type="primary" onClick={() => setAddFacilityOpen(true)}>

          + Add Facility

        </Button>

      </div>

      {filter && (

        <Space size={8} wrap style={{ marginBottom: 12 }}>

          {filter?.accountName && (

            <Tag color="blue" closable onClose={onClearFilter}>

              Account: {filter.accountName}

            </Tag>

          )}

          {filter?.segment && (

            <Tag color="blue" closable onClose={onClearFilter}>

              ICP Segment: {filter.segment}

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

        onAdded={async () => {

          const rows = await refreshFacilities()

          kickBackgroundJobs(rows)

        }}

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

            description="Evaluate fitment of Facility against each ICP segment"

          />

        )}

      </Drawer>

    </div>

  )

}



export default FacilitiesPage


