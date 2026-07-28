import { useState, useEffect, useCallback, useRef } from 'react'
import { Table, Tag, Avatar, Button, Progress, Space, Tooltip, Drawer, Typography, Alert, Card } from 'antd'
import {
  FileTextOutlined,
  EditOutlined,
  PauseCircleOutlined,
  PlayCircleOutlined,
  InboxOutlined,
  LoadingOutlined,
} from '@ant-design/icons'
import { primaryTagStyle, avatarMaxStyle, circleTagStyle } from './tagStyles.js'
import { listAccounts, setAccountPaused, setActiveState, clearAllMessagingAndSequences } from './api/accounts.js'
import { clearFacilityCohort } from './api/facilities.js'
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
  canShowCampaignCreate,
  isCreatingCampaign,
  canShowCampaignLaunch,
  canShowCampaignProgress,
  isDiscoveringFacilities,
  isDiscoveringAccountSignals,
  isDiscoveringFacilitySignals,
  isDiscoveringPeople,
  defaultCampaignPanelState,
} from './workflow.js'

const { Title, Text } = Typography

function EmptyCell() {
  return <span>-</span>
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

function SignalTags({ tags }) {
  if (!tags?.length) return <EmptyCell />
  const visible = tags.slice(0, 2)
  const overflow = tags.length - visible.length
  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'flex-start',
        gap: 4,
        width: '100%',
        maxWidth: '100%',
        minWidth: 0,
        overflow: 'hidden',
      }}
    >
      {visible.map((tag, i) => (
        <Tooltip key={`${i}-${tag}`} title={tag}>
          <span className="signal-pill" style={{ cursor: 'default' }}>
            {tag}
          </span>
        </Tooltip>
      ))}
      {overflow > 0 && <Tag style={circleTagStyle}>+{overflow}</Tag>}
    </div>
  )
}

function AccountsTable({ refreshToken }) {
  const [accounts, setAccounts] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [panel, setPanel] = useState(null)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [stages, setStages] = useState({})
  // Persists Edit funnel (goals → messaging → campaign) across drawer close
  const [campaignPanels, setCampaignPanels] = useState({})
  const timersRef = useRef({})
  const stagesRef = useRef(stages)
  stagesRef.current = stages

  const getStage = (accountId) => stages[accountId] || STAGE.NEW_ACCOUNT

  const setStage = useCallback((accountId, stage) => {
    setStages((prev) => ({ ...prev, [accountId]: stage }))
  }, [])

  const updateCampaignPanel = useCallback((accountId, patch) => {
    setCampaignPanels((prev) => ({
      ...prev,
      [accountId]: {
        ...defaultCampaignPanelState(),
        ...prev[accountId],
        ...patch,
      },
    }))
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

  const fetchAccounts = useCallback(async () => {
    setLoading(true)
    try {
      const rows = await listAccounts()
      setAccounts(rows)
      setError(null)
    } catch (err) {
      setError(err.message)
    } finally {
      setLoading(false)
    }
  }, [])

  // Wipe messaging + sequences once on first mount (page refresh), not when adding accounts
  useEffect(() => {
    let cancelled = false
    ;(async () => {
      setLoading(true)
      try {
        await clearAllMessagingAndSequences()
        if (cancelled) return
        setCampaignPanels({})
        const rows = await listAccounts()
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
  }, [])

  useEffect(() => {
    if (refreshToken === 0) return
    fetchAccounts()
  }, [fetchAccounts, refreshToken])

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

  const openCampaignBuilder = (record) => {
    if (!canOpenCampaignBuilder(getStage(record.id))) return
    openPanel('Edit', record)
  }

  const handleCampaignWorkflowChange = useCallback(
    (accountId, stage) => {
      setStage(accountId, stage)
    },
    [setStage],
  )

  const handleLaunchFromTable = async (record) => {
    const accountId = record.id
    if (!canShowCampaignLaunch(getStage(accountId))) return
    try {
      await setActiveState(accountId, STAGE.CAMPAIGN_IN_PROGRESS)
      setStage(accountId, STAGE.CAMPAIGN_IN_PROGRESS)
    } catch (err) {
      console.error('Failed to launch campaign', err)
    }
  }

  const startDiscoverFacilities = (record) => {
    const accountId = record.id
    if (getStage(accountId) !== STAGE.NEW_ACCOUNT) return

    clearAccountTimers(accountId)
    setStage(accountId, STAGE.DISCOVERING_FACILITIES)

    schedule(accountId, async () => {
      try {
        await clearFacilityCohort(accountId)
        try {
          await runFitmentForAccount(accountId)
        } catch (fitmentErr) {
          console.error('[fitment] Fitment classification failed (facilities will still surface):', fitmentErr)
        }
        const updated = await listAccounts()
        setAccounts(updated)
        setStage(accountId, STAGE.FACILITIES_READY)
      } catch (err) {
        console.error('Failed to discover facilities', err)
        setStage(accountId, STAGE.NEW_ACCOUNT)
      }
    }, DISCOVER_FACILITIES_DELAY_MS)
  }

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
      try {
        const updated = await listAccounts()
        setAccounts(updated)
      } catch (err) {
        console.error('Failed to refresh accounts after cohort change', err)
      }
      if (previouslySelected === 0 && nowSelected > 0) {
        startPostSelectionDiscovery(accountId)
      }
    },
    [startPostSelectionDiscovery],
  )

  const clickableCell = (title, isClickable, cellStyle = {}) => (record) => {
    if (!isClickable(record)) return { style: cellStyle }
    return {
      onClick: () => openPanel(title, record),
      style: { cursor: 'pointer', ...cellStyle },
    }
  }

  const signalCellStyle = { overflow: 'hidden', maxWidth: 0 }

  const buttonTextStyle = {
    maxWidth: '100%',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  }

  const columns = [
    {
      title: 'Accounts',
      dataIndex: 'name',
      key: 'accounts',
      width: 160,
      render: (name, record) => (
        <Space>
          {record.logo && <Avatar src={record.logo} shape="square" alt={name} />}
          <span>{name}</span>
        </Space>
      ),
    },
    {
      title: 'Facilities',
      key: 'facilities',
      width: 160,
      onCell: (record) => {
        const stage = getStage(record.id)
        if (canShowFacilities(stage)) {
          return {
            onClick: () => openPanel('Facilities', record),
            style: { cursor: 'pointer' },
          }
        }
        return {}
      },
      render: (_, record) => {
        const stage = getStage(record.id)
        if (isDiscoveringFacilities(stage)) {
          return <LoadingTag label="Discovering Facilities" />
        }
        if (stage === STAGE.NEW_ACCOUNT) {
          return (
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
        }
        if (!canShowFacilities(stage)) return <EmptyCell />
        if (!record.facilities) return <EmptyCell />
        return <span>{record.facilities}</span>
      },
    },
    {
      title: 'Account signals',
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
        if (isDiscoveringAccountSignals(stage)) {
          return <LoadingTag label="Loading" />
        }
        if (!canShowAccountSignals(stage)) return <EmptyCell />
        return <SignalTags tags={record.accountLevelBuyingSignals} />
      },
    },
    {
      title: 'Facility signals',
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
        if (isDiscoveringFacilitySignals(stage)) {
          return <LoadingTag label="Loading" />
        }
        if (!canShowFacilitySignals(stage)) return <EmptyCell />
        return <SignalTags tags={record.facilityLevelBuyingSignals} />
      },
    },
    {
      title: 'People',
      key: 'people',
      width: 140,
      onCell: (record) => {
        const stage = getStage(record.id)
        if (canShowPeople(stage) && record.people?.length > 0) {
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
          return <LoadingTag label="Loading" />
        }
        if (!canShowPeople(stage)) return <EmptyCell />
        if (!record.people?.length) return <EmptyCell />
        return (
          <Avatar.Group max={{ count: 2, style: avatarMaxStyle }}>
            {record.people.map((person, i) => (
              <Avatar
                key={i}
                style={{ backgroundColor: person.background || '#fa8c16', color: person.color || '#fff' }}
              >
                {person.label}
              </Avatar>
            ))}
          </Avatar.Group>
        )
      },
    },
    {
      title: 'Campaign',
      key: 'campaign',
      width: 140,
      onCell: (record) => {
        const stage = getStage(record.id)
        if (canShowCampaignProgress(stage) && (record.engagement != null || record.engagement_heatmap != null)) {
          return {
            onClick: () => openPanel('Campaign', record),
            style: { cursor: 'pointer' },
          }
        }
        return {}
      },
      render: (_, record) => {
        const stage = getStage(record.id)
        if (isCreatingCampaign(stage)) {
          return (
            <Button size="small" loading style={{ maxWidth: '100%' }}>
              <span style={buttonTextStyle}>Creating</span>
            </Button>
          )
        }
        if (canShowCampaignCreate(stage)) {
          return (
            <Button
              size="small"
              style={{ maxWidth: '100%' }}
              onClick={(e) => {
                e.stopPropagation()
                openCampaignBuilder(record)
              }}
            >
              <span style={buttonTextStyle}>Create</span>
            </Button>
          )
        }
        if (canShowCampaignLaunch(stage)) {
          return (
            <Button
              size="small"
              style={{ maxWidth: '100%' }}
              onClick={(e) => {
                e.stopPropagation()
                handleLaunchFromTable(record)
              }}
            >
              <span style={buttonTextStyle}>Launch</span>
            </Button>
          )
        }
        if (canShowCampaignProgress(stage)) {
          if (!record.engagement) return <EmptyCell />
          return <EngagementProgress engagement={record.engagement} />
        }
        return <EmptyCell />
      },
    },
    {
      title: 'Actions',
      key: 'actions',
      width: 130,
      render: (_, record) => (
        <Space size="middle" style={{ fontSize: 16 }}>
          {record.paused ? (
            <Tooltip title="Resume">
              <PlayCircleOutlined
                style={{ cursor: 'pointer' }}
                onClick={async () => {
                  await setAccountPaused(record.id, false)
                  setAccounts((prev) => prev.map((a) => (a.id === record.id ? { ...a, paused: false } : a)))
                }}
              />
            </Tooltip>
          ) : (
            <Tooltip title="Pause">
              <PauseCircleOutlined
                style={{ cursor: 'pointer' }}
                onClick={async () => {
                  await setAccountPaused(record.id, true)
                  setAccounts((prev) => prev.map((a) => (a.id === record.id ? { ...a, paused: true } : a)))
                }}
              />
            </Tooltip>
          )}
          <Tooltip title="Notes">
            <FileTextOutlined style={{ cursor: 'pointer' }} onClick={() => openPanel('Notes', record)} />
          </Tooltip>
          <Tooltip title="Edit">
            <EditOutlined
              style={{
                cursor: canOpenCampaignBuilder(getStage(record.id)) ? 'pointer' : 'not-allowed',
                opacity: canOpenCampaignBuilder(getStage(record.id)) ? 1 : 0.35,
              }}
              onClick={() => openCampaignBuilder(record)}
            />
          </Tooltip>
          <Tooltip title="Archive">
            <InboxOutlined style={{ cursor: 'pointer' }} />
          </Tooltip>
        </Space>
      ),
    },
  ]

  if (error) {
    return <Alert type="error" title="Failed to load accounts" description={error} />
  }

  return (
    <>
      <Card
        className="accounts-table"
        styles={{ body: { padding: 12 } }}
        style={{
          width: '100%',
          borderRadius: 12,
          border: 'none',
        }}
      >
        <Table
          columns={columns}
          dataSource={accounts}
          rowKey="id"
          tableLayout="fixed"
          loading={loading}
          size="middle"
          pagination={{ pageSize: 10, showSizeChanger: false }}
        />
      </Card>
      <Drawer
        styles={{ wrapper: { width: '75%' } }}
        open={drawerOpen}
        onClose={closePanel}
        destroyOnClose={false}
        title={panel?.title}
      >
        {panel && (
          <Space orientation="vertical" size={16} style={{ width: '100%' }}>
            {panel.title === 'Facilities' ? (
              <FacilitiesPanel accountId={panel.record.id} onCohortChange={handleCohortChange} />
            ) : panel.title === 'Account level buying signals' ? (
              <AccountLevelSignalsPanel accountId={panel.record.id} />
            ) : panel.title === 'Facility level buying signals' ? (
              <FacilityLevelSignalsPanel accountId={panel.record.id} />
            ) : panel.title === 'People' ? (
              <PeoplePanel accountId={panel.record.id} />
            ) : panel.title === 'Campaign' ? (
              <EngagementPanel heatmap={panel.record.engagement_heatmap} />
            ) : panel.title === 'Notes' ? (
              <NotesPanel accountId={panel.record.id} />
            ) : panel.title === 'Edit' ? (
              <EditPanel
                key={panel.record.id}
                record={panel.record}
                tableStage={getStage(panel.record.id)}
                panelState={campaignPanels[panel.record.id]}
                onPanelStateChange={updateCampaignPanel}
                onWorkflowChange={handleCampaignWorkflowChange}
              />
            ) : (
              <Title level={5} style={{ margin: 0 }}>
                {panel.record.name}
              </Title>
            )}
          </Space>
        )}
      </Drawer>
    </>
  )
}

export default AccountsTable
