import { useCallback, useEffect, useMemo, useState } from 'react'
import { Typography, Table, Tag, Tooltip, Space, Button, Spin, Alert, message } from 'antd'
import {
  FolderAddFilled,
  FolderOpenOutlined,
  StarOutlined,
  StarFilled,
  LeftSquareOutlined,
  PlusOutlined,
} from '@ant-design/icons'
import { brandOrange } from './tagStyles.js'
import AddIcpSegmentPanel from './AddIcpSegmentPanel.jsx'
import AskTag from './AskTag.jsx'
import AskAutomatisorPanel from './AskAutomatisorPanel.jsx'
import { icpSegmentContextScope } from './api/icpAskContext.js'
import { useIcpDraftSession } from './lib/icpDraftSession.js'
import { CHAT_TOPIC, ICP_ASK_INITIAL_QUESTION } from './services/askAutomatisorChat.js'
import { listIcpSegments } from './services/icpSegments.js'
import { getTeamPlanContext } from './plans/resolveTeamPlan.js'
import {
  countUserIdealFacilityProfiles,
  idealFacilityProfileCreatedNotice,
  idealFacilityProfileLimit,
} from './plans/idealFacilityProfileCount.js'
import { accountIdsFromIcpMatches, filterIcpMatchesByFitment, segmentIcpId } from './api/icp.js'
import { createSyncedCampaignsFromIfp, listIcpLinkedProjectIds } from './api/projects.js'
import SyncedCohortModal from './SyncedCohortModal.jsx'
import { resizableTableComponents, useResizableColumns } from './lib/resizableColumns.jsx'
import { capture } from './lib/analytics.js'
import { icpFitmentColumnSorter, sortRowsByIcpFitmentDesc } from './lib/fitSort.js'

const { Title, Text } = Typography

const fitmentColor = { High: 'green', Medium: 'gold', Low: 'red' }

function SegmentActions({ projectId, onCreateCohort, onOpenCohort }) {
  const [starred, setStarred] = useState(false)

  return (
    <Space size={14} style={{ fontSize: 16 }}>
      {projectId ? (
        <Tooltip title="Open Campaign">
          <FolderOpenOutlined style={{ cursor: 'pointer' }} onClick={() => onOpenCohort?.(projectId)} />
        </Tooltip>
      ) : (
        <Tooltip title="Create Synced Campaign">
          <FolderAddFilled style={{ cursor: 'pointer' }} onClick={onCreateCohort} />
        </Tooltip>
      )}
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

function DiscoverPage({
  initialActiveTab = 'create',
  onOpenAccountsForSegment,
  onOpenFacilitiesForSegment,
  onOpenCohort,
}) {
  const [segments, setSegments] = useState([])
  const [ifpCap, setIfpCap] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [activeTab, setActiveTab] = useState(initialActiveTab)
  const [createPhase, setCreatePhase] = useState('input')
  const [chatKey, setChatKey] = useState(null)
  const [icpProjects, setIcpProjects] = useState({})
  const [syncSegment, setSyncSegment] = useState(null)
  const [creatingCohort, setCreatingCohort] = useState(false)
  const icpDraft = useIcpDraftSession()
  const isExpandedPhase = ['researching', 'clarifying', 'conflict', 'progress', 'results'].includes(createPhase)
  const sortedSegments = useMemo(() => sortRowsByIcpFitmentDesc(segments), [segments])
  const chatRow = sortedSegments.find((row) => row.key === chatKey) || null
  const icpAnchorAccountId = chatRow?.matches?.[0]?.account_id || null

  const loadSegments = useCallback(async () => {
    const [rows, plan] = await Promise.all([
      listIcpSegments(),
      getTeamPlanContext().catch((err) => {
        console.warn('[qualify] plan lookup failed:', err.message)
        return null
      }),
    ])
    setSegments(rows)
    const limit = idealFacilityProfileLimit(plan)
    const used = countUserIdealFacilityProfiles(rows)
    const cap =
      limit == null
        ? null
        : {
            used,
            limit,
            atLimit: used >= limit,
          }
    setIfpCap(cap)
    try {
      setIcpProjects(await listIcpLinkedProjectIds())
    } catch (err) {
      console.warn('[qualify] ICP cohort lookup failed:', err.message)
      setIcpProjects({})
    }
    return cap
  }, [])

  const handleCreateSyncedCohort = async ({ fitments, name: campaignName }) => {
    if (!syncSegment) return
    const linkedIcpId = segmentIcpId(syncSegment)
    if (!linkedIcpId) {
      message.error('This ideal facility profile is missing an id — refresh the page and try again.')
      return
    }
    const scoped = filterIcpMatchesByFitment(syncSegment.matches, fitments)
    const accountIds = accountIdsFromIcpMatches(scoped)
    if (!accountIds.length) {
      message.error('No accounts in the selected fitment levels.')
      return
    }
    setCreatingCohort(true)
    try {
      const baseName = String(campaignName || syncSegment.segment || '').trim()
      if (!baseName) {
        message.error('Campaign name is required.')
        return
      }
      const { projects, primaryId } = await createSyncedCampaignsFromIfp({
        segmentName: baseName,
        icpId: linkedIcpId,
        icpFitments: fitments,
        scopedMatches: scoped,
      })
      if (primaryId) {
        setIcpProjects((prev) => ({ ...prev, [linkedIcpId]: primaryId }))
      }
      setSyncSegment(null)
      capture('cohort created', {
        source: 'icp',
        icp_id: linkedIcpId,
        account_count: accountIds.length,
        campaign_count: projects.length,
        fitments,
      })
      if (projects.length === 1) {
        message.success(`Created campaign "${projects[0].name}"`)
      } else {
        message.success(`Created ${projects.length} campaigns (one per account)`)
      }
      if (primaryId) onOpenCohort?.(primaryId)
    } catch (err) {
      console.error('Failed to create synced cohort', err)
      message.error(err.message || 'Failed to create campaign')
    } finally {
      setCreatingCohort(false)
    }
  }

  useEffect(() => {
    setLoading(true)
    setError(null)
    loadSegments()
      .catch((err) => {
        console.error('Failed to load ICP segments', err)
        setError(err.message || 'Failed to load ideal facility profiles')
      })
      .finally(() => setLoading(false))
  }, [loadSegments])

  useEffect(() => {
    if (icpDraft.phase && icpDraft.phase !== 'input') setCreatePhase(icpDraft.phase)
  }, [icpDraft.phase])

  const columns = [
    {
      title: 'Ideal Facility Profile',
      dataIndex: 'segment',
      key: 'segment',
      width: 320,
      render: (segment) => <span className="wrap-cell">{segment}</span>,
    },
    {
      title: 'Fitment',
      dataIndex: 'fitment',
      key: 'fitment',
      width: 160,
      ...icpFitmentColumnSorter,
      render: (fitment, row) => (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <Tag color={fitmentColor[fitment]}>{fitment}</Tag>
          <AskTag
            onClick={async () => {
              try {
                await loadSegments()
              } catch (err) {
                console.error('Failed to refresh ICP segment before Ask', err)
              }
              setChatKey(row.key)
            }}
          />
        </div>
      ),
    },
    {
      title: 'Accounts',
      dataIndex: 'accounts',
      key: 'accounts',
      width: 100,
      render: (accounts, row) => (
        <span style={{ cursor: 'pointer' }} onClick={() => onOpenAccountsForSegment?.(row.segment)}>
          {accounts}
        </span>
      ),
    },
    {
      title: 'Facilities',
      key: 'facilities',
      width: 110,
      render: (_, row) => (
        <span style={{ cursor: 'pointer' }} onClick={() => onOpenFacilitiesForSegment?.(row.segment)}>
          {row.facilitiesActive} of {row.facilitiesTotal}
        </span>
      ),
    },
    {
      title: 'Actions',
      key: 'actions',
      width: 110,
      render: (_, row) => (
        <SegmentActions
          projectId={icpProjects[segmentIcpId(row)]}
          onCreateCohort={() => setSyncSegment(row)}
          onOpenCohort={onOpenCohort}
        />
      ),
    },
  ]

  const resizableColumns = useResizableColumns(columns)

  return (
    <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, overflow: 'auto' }}>
      {activeTab === 'create' && createPhase === 'input' ? (
        <div style={{ display: 'flex', justifyContent: 'flex-end', flexShrink: 0 }}>
          <a
            onClick={() => setActiveTab('segments')}
            style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}
          >
            <LeftSquareOutlined style={{ fontSize: 20 }} />
            <span>Ideal Facility Profile</span>
          </a>
        </div>
      ) : activeTab === 'segments' ? (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            marginTop: 24,
            marginBottom: 4,
            flexShrink: 0,
          }}
        >
          <Title level={3} style={{ margin: 0 }}>
            Ideal Facility Profile
          </Title>
          <Button
            type="primary"
            icon={<PlusOutlined />}
            disabled={Boolean(ifpCap?.atLimit) && !icpDraft.matching}
            onClick={() => {
              if (ifpCap?.atLimit && !icpDraft.matching) return
              setActiveTab('create')
            }}
          >
            {icpDraft.matching ? 'Matching in progress…' : 'Create new profile'}
          </Button>
        </div>
      ) : null}
      {activeTab === 'create' ? (
        <div
          className={isExpandedPhase ? undefined : 'ask-automatisor-page'}
          style={isExpandedPhase ? { flex: 1, minHeight: 0 } : undefined}
        >
          <div className={isExpandedPhase ? undefined : 'ask-automatisor-content'}>
            <Title level={1} style={{ marginBottom: 16 }}>
              Qualify Ideal Facility Profiles
            </Title>
            <Text
              style={{
                display: 'block',
                marginBottom: 32,
                maxWidth: isExpandedPhase ? 720 : undefined,
                color: 'rgba(0,0,0,0.65)',
              }}
            >
              Qualify accounts and facilities. Create, track & work on ideal facility profile to prospect your target
              account.
            </Text>
            <AddIcpSegmentPanel
              createBlocked={Boolean(ifpCap?.atLimit) && !icpDraft.matching}
              onPhaseChange={setCreatePhase}
              onCreated={async () => {
                try {
                  const cap = await loadSegments()
                  const remaining = cap ? Math.max(0, cap.limit - cap.used) : null
                  message.success(
                    remaining == null
                      ? 'Ideal facility profile created'
                      : idealFacilityProfileCreatedNotice(remaining),
                    5,
                  )
                  setActiveTab('segments')
                } catch (err) {
                  console.error('Failed to refresh ICP segments', err)
                }
              }}
            />
          </div>
        </div>
      ) : (
        <>
          <Text style={{ display: 'block', marginBottom: 24, maxWidth: 720, color: 'rgba(0,0,0,0.65)' }}>
            Qualify accounts and facilities. Create, track & work on ideal facility profile to prospect your target
            account.
          </Text>
          {icpDraft.matching ? (
            <Alert
              type="info"
              showIcon
              title="Profile matching in progress"
              description="Scoring continues in the background. Open Create to watch progress."
              action={
                <Button size="small" type="primary" onClick={() => setActiveTab('create')}>
                  View progress
                </Button>
              }
              style={{ marginBottom: 16 }}
            />
          ) : null}
          {loading ? (
            <Spin />
          ) : error ? (
            <Alert type="error" showIcon title={error} />
          ) : (
            <Table
              className="app-table-bordered"
              size="middle"
              tableLayout="fixed"
              components={resizableTableComponents}
              columns={resizableColumns}
              dataSource={sortedSegments}
              rowKey="key"
              pagination={false}
              bordered
              locale={{ emptyText: 'No ideal facility profiles yet. Create one to get started.' }}
            />
          )}
        </>
      )}
      <AskAutomatisorPanel
        key={chatKey}
        open={!!chatRow}
        onClose={() => setChatKey(null)}
        accountId={icpAnchorAccountId}
        contextScope={chatRow ? icpSegmentContextScope(chatRow.icpId) : ''}
        topic={CHAT_TOPIC.ICP}
        icpId={chatRow?.icpId || ''}
        signalMeta={
          chatRow
            ? {
                icpCriteria: chatRow.criteria,
                segmentName: chatRow.segment,
                segmentFitment: chatRow.fitment,
                matches: chatRow.matches,
              }
            : undefined
        }
        initialQuestion={ICP_ASK_INITIAL_QUESTION}
        titleSuffix="ideal facility profile"
        decision={
          chatRow && (
            <Space orientation="vertical" size={12} style={{ width: '100%' }}>
              <div>
                <Text strong style={{ display: 'block', marginBottom: 4 }}>
                  Ideal facility profile
                </Text>
                <Text>{chatRow.criteria || chatRow.segment}</Text>
              </div>
              <div>
                <Text strong style={{ display: 'block', marginBottom: 4 }}>
                  Facilities in profile
                </Text>
                <Text>
                  {chatRow.facilitiesActive} matched · rollup fitment {chatRow.fitment}
                </Text>
              </div>
            </Space>
          )
        }
      />
      <SyncedCohortModal
        open={!!syncSegment}
        segment={syncSegment}
        creating={creatingCohort}
        onCancel={() => setSyncSegment(null)}
        onCreate={handleCreateSyncedCohort}
      />
    </div>
  )
}

export default DiscoverPage
