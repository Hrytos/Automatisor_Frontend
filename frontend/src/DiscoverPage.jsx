import { useCallback, useEffect, useMemo, useState } from 'react'
import { Typography, Table, Tag, Tooltip, Space, Button, Spin, Alert, message, Modal, Input } from 'antd'
import {
  FolderAddFilled,
  FolderOpenOutlined,
  StarOutlined,
  StarFilled,
  LeftSquareOutlined,
  PlusOutlined,
  InboxOutlined,
  EditOutlined,
} from '@ant-design/icons'
import { brandOrange } from './tagStyles.js'
import AddIcpSegmentPanel from './AddIcpSegmentPanel.jsx'
import AskTag from './AskTag.jsx'
import AskAutomatisorPanel from './AskAutomatisorPanel.jsx'
import { icpSegmentContextScope } from './api/icpAskContext.js'
import { useIcpDraftSession } from './lib/icpDraftSession.js'
import { CHAT_TOPIC, ICP_ASK_INITIAL_QUESTION } from './services/askAutomatisorChat.js'
import { listIcpSegments } from './services/icpSegments.js'
import { archiveIcpSegment, updateIcpSegmentName } from './api/icp.js'
import IfpSegmentCriteriaExpand from './components/IfpSegmentCriteriaExpand.jsx'
import { getTeamPlanContext } from './plans/resolveTeamPlan.js'
import {
  countUserIdealFacilityProfiles,
  idealFacilityProfileCreatedNotice,
  idealFacilityProfileLimit,
} from './plans/idealFacilityProfileCount.js'
import {
  accountIdsFromIcpMatches,
  countTeamSitesByAccount,
  filterIcpMatchesByFitment,
  icpFitmentCounts,
  segmentIcpId,
  withLiveFacilitiesTotals,
} from './api/icp.js'
import { FitCell, FitCountBars, ICP_FIT_BANDS } from './FitCountBars.jsx'
import { createSyncedCampaignsFromIfp, listIcpLinkedProjectIds } from './api/projects.js'
import SyncedCohortModal from './SyncedCohortModal.jsx'
import { capture } from './lib/analytics.js'
import { subscribePortfolioChanged } from './lib/portfolioEvents.js'
import { icpFitmentColumnSorter } from './lib/fitSort.js'
import {
  readRecentIcpOrder,
  removeRecentIcp,
  sortRowsByRecentIcp,
  touchRecentIcp,
} from './lib/recentIcpSegment.js'
import { getTeamId } from './lib/teamId.js'

const { Title, Text } = Typography

const fitmentColor = { High: 'green', Medium: 'gold', Low: 'red' }
const { defaultSortOrder: _ifpDefaultSort, ...ifpFitmentTableSorter } = icpFitmentColumnSorter

function SegmentActions({ projectId, onCreateCohort, onOpenCohort, onArchive, onRename }) {
  const [starred, setStarred] = useState(false)
  const [archiving, setArchiving] = useState(false)

  const handleArchive = () => {
    if (archiving) return
    Modal.confirm({
      title: 'Archive this ideal facility profile?',
      content: 'It leaves this list and stays saved. Campaigns already created from it are not archived.',
      okText: 'Archive',
      okButtonProps: { danger: true },
      onOk: async () => {
        setArchiving(true)
        try {
          await onArchive?.()
        } catch (err) {
          message.error(err.message || 'Failed to archive ideal facility profile')
          throw err
        } finally {
          setArchiving(false)
        }
      },
    })
  }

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
      <Tooltip title="Rename profile">
        <EditOutlined style={{ cursor: 'pointer' }} onClick={onRename} />
      </Tooltip>
      <Tooltip title="Archive">
        <InboxOutlined
          style={{ cursor: archiving ? 'default' : 'pointer', opacity: archiving ? 0.5 : 1 }}
          onClick={handleArchive}
        />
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

function DiscoverPage({
  initialActiveTab = 'segments',
  onOpenAccountsForSegment,
  onOpenFacilitiesForSegment,
  onOpenCohort,
}) {
  const [segments, setSegments] = useState([])
  const [ifpCap, setIfpCap] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [activeTab, setActiveTab] = useState(initialActiveTab)
  useEffect(() => {
    setActiveTab(initialActiveTab)
  }, [initialActiveTab])
  const [createPhase, setCreatePhase] = useState('input')
  const [chatKey, setChatKey] = useState(null)
  const [icpProjects, setIcpProjects] = useState({})
  const [syncSegment, setSyncSegment] = useState(null)
  const [creatingCohort, setCreatingCohort] = useState(false)
  const [recentIcpOrder, setRecentIcpOrder] = useState([])
  const [renameRow, setRenameRow] = useState(null)
  const [renameDraft, setRenameDraft] = useState('')
  const [renameSaving, setRenameSaving] = useState(false)
  const icpDraft = useIcpDraftSession()
  const isExpandedPhase = ['researching', 'clarifying', 'conflict', 'progress', 'results'].includes(createPhase)
  const sortedSegments = useMemo(
    () => sortRowsByRecentIcp(segments, recentIcpOrder),
    [segments, recentIcpOrder],
  )

  const bumpRecentIcp = useCallback(async (icpId) => {
    const id = String(icpId || '').trim()
    if (!id) return
    const teamId = await getTeamId()
    setRecentIcpOrder(touchRecentIcp(teamId, id))
  }, [])

  const patchSegmentRow = useCallback((updated) => {
    const id = segmentIcpId(updated)
    if (!id) return
    setSegments((prev) => prev.map((row) => (segmentIcpId(row) === id ? { ...row, ...updated } : row)))
  }, [])

  const openRenameModal = useCallback((row) => {
    setRenameRow(row)
    setRenameDraft(String(row?.segment || '').trim())
  }, [])

  const submitRename = async () => {
    if (!renameRow || renameSaving) return
    const name = renameDraft.trim()
    if (!name) {
      message.warning('Enter a profile name')
      return
    }
    const icpId = segmentIcpId(renameRow)
    setRenameSaving(true)
    try {
      const updated = await updateIcpSegmentName(icpId, name)
      patchSegmentRow(updated)
      message.success('Profile renamed')
      setRenameRow(null)
    } catch (err) {
      message.error(err.message || 'Failed to rename profile')
    } finally {
      setRenameSaving(false)
    }
  }
  const chatRow = sortedSegments.find((row) => row.key === chatKey) || null
  const icpAnchorAccountId = chatRow?.matches?.[0]?.account_id || null

  const loadSegments = useCallback(async () => {
    const [storedRows, plan, siteCounts] = await Promise.all([
      listIcpSegments(),
      getTeamPlanContext().catch((err) => {
        console.warn('[qualify] plan lookup failed:', err.message)
        return null
      }),
      countTeamSitesByAccount().catch((err) => {
        console.warn('[qualify] live facility counts failed, using stored totals:', err.message)
        return null
      }),
    ])
    const rows = withLiveFacilitiesTotals(storedRows, siteCounts)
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
    return { cap, rows }
  }, [])

  useEffect(() => {
    let cancelled = false
    getTeamId()
      .then((teamId) => {
        if (!cancelled) setRecentIcpOrder(readRecentIcpOrder(teamId))
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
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
    return subscribePortfolioChanged(() => {
      loadSegments().catch((err) =>
        console.error('Failed to refresh ideal facility profiles after portfolio change', err),
      )
    })
  }, [loadSegments])

  useEffect(() => {
    if (icpDraft.phase && icpDraft.phase !== 'input') setCreatePhase(icpDraft.phase)
  }, [icpDraft.phase])

  const columns = [
    {
      title: (
        <span>
          Ideal Facility Profile{' '}
          <Text type="secondary" style={{ fontWeight: 400 }}>
            ({sortedSegments.length})
          </Text>
        </span>
      ),
      dataIndex: 'segment',
      key: 'segment',
      ellipsis: true,
      render: (segment) => (
        <Tooltip title={segment} placement="topLeft">
          <span className="ellipsis-cell">{segment}</span>
        </Tooltip>
      ),
    },
    {
      title: 'Fitment',
      dataIndex: 'fitment',
      key: 'fitment',
      width: 168,
      align: 'center',
      ...ifpFitmentTableSorter,
      onHeaderCell: () => ({ style: { textAlign: 'center' } }),
      onCell: () => ({ style: { textAlign: 'center' } }),
      render: (fitment, row) => (
        <div
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 10,
            maxWidth: '100%',
          }}
        >
          <Tag color={fitmentColor[fitment]} style={{ marginInlineEnd: 0 }}>
            {fitment}
          </Tag>
          <AskTag
            onClick={async () => {
              void bumpRecentIcp(segmentIcpId(row))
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
      width: 96,
      align: 'center',
      onHeaderCell: () => ({ style: { textAlign: 'center' } }),
      onCell: () => ({ style: { textAlign: 'center' } }),
      render: (accounts, row) => (
        <span
          style={{ cursor: 'pointer' }}
          onClick={() => {
            void bumpRecentIcp(segmentIcpId(row))
            onOpenAccountsForSegment?.(row.segment)
          }}
        >
          {accounts}
        </span>
      ),
    },
    {
      title: 'Facilities',
      key: 'facilities',
      width: 132,
      align: 'center',
      onHeaderCell: () => ({ style: { textAlign: 'center' } }),
      onCell: () => ({ style: { textAlign: 'center' } }),
      render: (_, row) => {
        const counts = icpFitmentCounts(row.matches)
        return (
          <FitCell
            onClick={() => {
              void bumpRecentIcp(segmentIcpId(row))
              onOpenFacilitiesForSegment?.(row.segment)
            }}
          >
            <FitCountBars counts={counts} bands={ICP_FIT_BANDS} />
          </FitCell>
        )
      },
    },
    {
      title: 'Actions',
      key: 'actions',
      width: 168,
      align: 'center',
      onHeaderCell: () => ({ style: { textAlign: 'center' } }),
      onCell: () => ({ style: { textAlign: 'center' } }),
      render: (_, row) => (
        <div style={{ display: 'flex', justifyContent: 'center' }}>
          <SegmentActions
            projectId={icpProjects[segmentIcpId(row)]}
            onRename={() => openRenameModal(row)}
          onCreateCohort={() => {
            void bumpRecentIcp(segmentIcpId(row))
            setSyncSegment(row)
          }}
          onOpenCohort={(projectId) => {
            void bumpRecentIcp(segmentIcpId(row))
            onOpenCohort?.(projectId)
          }}
          onArchive={async () => {
            const icpId = segmentIcpId(row)
            await archiveIcpSegment(icpId)
            message.success(`Archived “${row.segment}”`)
            setSegments((prev) => prev.filter((item) => segmentIcpId(item) !== icpId))
            const teamId = await getTeamId()
            setRecentIcpOrder(removeRecentIcp(teamId, icpId))
          }}
          />
        </div>
      ),
    },
  ]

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
                  const { cap, rows } = await loadSegments()
                  const newestId = rows?.[0] ? segmentIcpId(rows[0]) : ''
                  if (newestId) void bumpRecentIcp(newestId)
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
              className="app-table-bordered ifp-segments-table"
              size="middle"
              tableLayout="fixed"
              columns={columns}
              dataSource={sortedSegments}
              rowKey="key"
              pagination={{ defaultPageSize: 20, showSizeChanger: true, pageSizeOptions: [10, 20, 50] }}
              bordered
              locale={{ emptyText: 'No ideal facility profiles yet. Create one to get started.' }}
              expandable={{
                expandedRowRender: (record) => (
                  <IfpSegmentCriteriaExpand row={record} onDisplaySaved={patchSegmentRow} />
                ),
                rowExpandable: (record) => Boolean(String(record.criteria || '').trim()),
              }}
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
      />
      <SyncedCohortModal
        open={!!syncSegment}
        segment={syncSegment}
        creating={creatingCohort}
        onCancel={() => setSyncSegment(null)}
        onCreate={handleCreateSyncedCohort}
      />
      <Modal
        title="Rename ideal facility profile"
        open={!!renameRow}
        onCancel={() => !renameSaving && setRenameRow(null)}
        footer={[
          <Button key="cancel" disabled={renameSaving} onClick={() => setRenameRow(null)}>
            Cancel
          </Button>,
          <Button key="save" type="primary" loading={renameSaving} onClick={() => void submitRename()}>
            Save
          </Button>,
        ]}
        destroyOnClose
      >
        <Text type="secondary" style={{ display: 'block', marginBottom: 12 }}>
          Criteria and matches stay the same — only this label changes.
        </Text>
        <Input
          value={renameDraft}
          onChange={(e) => setRenameDraft(e.target.value)}
          maxLength={120}
          placeholder="Profile name"
          onPressEnter={() => void submitRename()}
          autoFocus
        />
      </Modal>
    </div>
  )
}

export default DiscoverPage
