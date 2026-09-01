import { useCallback, useEffect, useState } from 'react'
import { Typography, Table, Tag, Tooltip, Space, Button, Spin, Alert, Modal, Input, message } from 'antd'
import {
  FolderAddFilled,
  FolderOpenOutlined,
  StarOutlined,
  StarFilled,
  EditOutlined,
  LeftSquareOutlined,
  PlusOutlined,
} from '@ant-design/icons'
import { brandOrange } from './tagStyles.js'
import AddIcpSegmentPanel from './AddIcpSegmentPanel.jsx'
import AskTag from './AskTag.jsx'
import AskAutomatisorPanel from './AskAutomatisorPanel.jsx'
import PeopleCountCell from './PeopleCountCell.jsx'
import { icpSegmentContextScope } from './api/icpAskContext.js'
import { useIcpDraftSession } from './lib/icpDraftSession.js'
import { CHAT_TOPIC, ICP_ASK_INITIAL_QUESTION } from './services/askAutomatisorChat.js'
import { listIcpSegments } from './services/icpSegments.js'
import { accountIdsFromIcpMatches, filterIcpMatchesByFitment } from './api/icp.js'
import { createProject, listIcpLinkedProjectIds } from './api/projects.js'
import SyncedCohortModal from './SyncedCohortModal.jsx'
import { resizableTableComponents, useResizableColumns } from './lib/resizableColumns.jsx'
import { capture } from './lib/analytics.js'

const { Title, Text } = Typography

const fitmentColor = { High: 'green', Medium: 'gold', Low: 'red' }

function SegmentActions({ onEdit, projectId, onCreateCohort, onOpenCohort }) {
  const [starred, setStarred] = useState(false)

  return (
    <Space size={14} style={{ fontSize: 16 }}>
      {projectId ? (
        <Tooltip title="Open Cohort">
          <FolderOpenOutlined style={{ cursor: 'pointer' }} onClick={() => onOpenCohort?.(projectId)} />
        </Tooltip>
      ) : (
        <Tooltip title="Create Synced Cohort">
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
      <Tooltip title="Edit">
        <EditOutlined style={{ cursor: 'pointer' }} onClick={onEdit} />
      </Tooltip>
    </Space>
  )
}

function DiscoverPage({
  onOpenAccountsForSegment,
  onOpenFacilitiesForSegment,
  onOpenPeopleForSegment,
  onOpenCohort,
}) {
  const [segments, setSegments] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [activeTab, setActiveTab] = useState('create')
  const [createPhase, setCreatePhase] = useState('input')
  const [chatKey, setChatKey] = useState(null)
  const [editKey, setEditKey] = useState(null)
  const [editName, setEditName] = useState('')
  const [icpProjects, setIcpProjects] = useState({})
  const [syncSegment, setSyncSegment] = useState(null)
  const [creatingCohort, setCreatingCohort] = useState(false)
  const icpDraft = useIcpDraftSession()
  const isExpandedPhase = ['researching', 'clarifying', 'conflict', 'progress', 'results'].includes(createPhase)
  const chatRow = segments.find((row) => row.key === chatKey) || null
  const icpAnchorAccountId = chatRow?.matches?.[0]?.account_id || null

  const openEdit = (row) => {
    setEditKey(row.key)
    setEditName(row.segment)
  }

  const closeEdit = () => setEditKey(null)

  const handleSaveEdit = () => {
    setSegments((prev) => prev.map((row) => (row.key === editKey ? { ...row, segment: editName } : row)))
    closeEdit()
  }

  const loadSegments = useCallback(async () => {
    const rows = await listIcpSegments()
    setSegments(rows)
    try {
      setIcpProjects(await listIcpLinkedProjectIds())
    } catch (err) {
      console.warn('[discover] ICP cohort lookup failed:', err.message)
      setIcpProjects({})
    }
  }, [])

  const handleCreateSyncedCohort = async (fitments) => {
    if (!syncSegment) return
    const scoped = filterIcpMatchesByFitment(syncSegment.matches, fitments)
    const accountIds = accountIdsFromIcpMatches(scoped)
    if (!accountIds.length) {
      message.error('No accounts in the selected fitment levels.')
      return
    }
    setCreatingCohort(true)
    try {
      const row = await createProject({
        name: syncSegment.segment,
        accountIds,
        icpId: syncSegment.icpId,
        icpFitments: fitments,
        sites: scoped.map((match) => ({
          accountId: match.account_id,
          siteId: match.site_id,
        })),
      })
      setIcpProjects((prev) => ({ ...prev, [syncSegment.icpId]: row.id }))
      setSyncSegment(null)
      capture('cohort created', {
        source: 'icp',
        icp_id: syncSegment.icpId,
        account_count: accountIds.length,
        fitments,
      })
      message.success(`Created cohort "${row.name}"`)
      onOpenCohort?.(row.id)
    } catch (err) {
      console.error('Failed to create synced cohort', err)
      message.error(err.message || 'Failed to create cohort')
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
        setError(err.message || 'Failed to load ICP segments')
      })
      .finally(() => setLoading(false))
  }, [loadSegments])

  useEffect(() => {
    if (icpDraft.phase && icpDraft.phase !== 'input') setCreatePhase(icpDraft.phase)
  }, [icpDraft.phase])

  const columns = [
    {
      title: 'Segment',
      dataIndex: 'segment',
      key: 'segment',
      width: 320,
      render: (segment) => <span className="wrap-cell">{segment}</span>,
    },
    {
      title: 'ICP Fitment',
      dataIndex: 'fitment',
      key: 'fitment',
      width: 160,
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
      title: 'People',
      key: 'people',
      width: 110,
      render: (_, row) => (
        <PeopleCountCell onClick={() => onOpenPeopleForSegment?.(row.segment)}>
          {row.peopleActive} of {row.peopleTotal}
        </PeopleCountCell>
      ),
    },
    {
      title: 'Actions',
      key: 'actions',
      width: 110,
      render: (_, row) => (
        <SegmentActions
          onEdit={() => openEdit(row)}
          projectId={icpProjects[row.icpId]}
          onCreateCohort={() => setSyncSegment(row)}
          onOpenCohort={onOpenCohort}
        />
      ),
    },
  ]

  const resizableColumns = useResizableColumns(columns)

  return (
    <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, position: 'relative' }}>
      {activeTab === 'create' ? (
        createPhase === 'input' && (
          <div style={{ position: 'absolute', top: 24, right: 0, zIndex: 1 }}>
            <a
              onClick={() => setActiveTab('segments')}
              style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}
            >
              <LeftSquareOutlined style={{ fontSize: 20 }} />
              <span>My ICP Segments</span>
            </a>
          </div>
        )
      ) : (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            marginTop: 24,
            marginBottom: 4,
          }}
        >
          <Title level={3} style={{ margin: 0 }}>
            My ICP Segments
          </Title>
          <Button type="primary" icon={<PlusOutlined />} onClick={() => setActiveTab('create')}>
            {icpDraft.matching ? 'Matching in progress…' : 'Create new ICP Segment'}
          </Button>
        </div>
      )}
      {activeTab === 'create' ? (
        <div
          className={isExpandedPhase ? undefined : 'ask-automatisor-page'}
          style={isExpandedPhase ? undefined : { alignItems: 'flex-start', paddingTop: 180 }}
        >
          <div className={isExpandedPhase ? undefined : 'ask-automatisor-content'}>
            <Title level={1} style={{ marginBottom: 16 }}>
              Discover ICP Segments
            </Title>
            <Text
              style={{
                display: 'block',
                marginBottom: 32,
                maxWidth: isExpandedPhase ? 720 : undefined,
                color: 'rgba(0,0,0,0.65)',
              }}
            >
              Find Accounts and Facilities that fit ICP specifications. Create, track & work on ICP segments to
              prospect them.
            </Text>
            <AddIcpSegmentPanel
              onPhaseChange={setCreatePhase}
              onCreated={async () => {
                try {
                  await loadSegments()
                  message.success('ICP segment created')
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
            Find Accounts and Facilities that fit ICP specifications. Create, track & work on ICP segments to
            prospect them.
          </Text>
          {icpDraft.matching ? (
            <Alert
              type="info"
              showIcon
              title="ICP matching in progress"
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
              dataSource={segments}
              rowKey="key"
              pagination={false}
              bordered
              locale={{ emptyText: 'No ICP segments yet. Create one to get started.' }}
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
        titleSuffix="ICP segment"
        decision={
          chatRow && (
            <Space orientation="vertical" size={12} style={{ width: '100%' }}>
              <div>
                <Text strong style={{ display: 'block', marginBottom: 4 }}>
                  Segment
                </Text>
                <Text>{chatRow.segment}</Text>
              </div>
              <div>
                <Text strong style={{ display: 'block', marginBottom: 4 }}>
                  ICP Criteria
                </Text>
                <Text>{chatRow.criteria}</Text>
              </div>
              <div>
                <Text strong style={{ display: 'block', marginBottom: 4 }}>
                  Facilities in segment
                </Text>
                <Text>
                  {chatRow.facilitiesActive} matched · rollup fitment {chatRow.fitment}
                </Text>
              </div>
            </Space>
          )
        }
      />
      <Modal
        title="Edit Segment name"
        open={!!editKey}
        onCancel={closeEdit}
        footer={[
          <Button key="discard" onClick={closeEdit}>
            Discard
          </Button>,
          <Button key="save" type="primary" onClick={handleSaveEdit}>
            Save
          </Button>,
        ]}
      >
        <Input value={editName} onChange={(e) => setEditName(e.target.value)} />
      </Modal>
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
