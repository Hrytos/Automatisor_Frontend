import { useCallback, useEffect, useRef, useState } from 'react'
import { Table, Tag, Button, Switch, Input, Tooltip, Typography, Spin, Alert } from 'antd'
import {
  LoadingOutlined,
  CaretRightFilled,
  EyeOutlined,
  CheckCircleFilled,
  ArrowUpOutlined,
  ArrowDownOutlined,
} from '@ant-design/icons'
import { pillTagStyle, brandOrange } from './tagStyles.js'
import AskTag from './AskTag.jsx'
import AskAutomatisorPanel from './AskAutomatisorPanel.jsx'
import { listFacilities, updateFacility } from './api/facilities.js'
import { listFacilityLevelSignalRows, facilityHasSiteSignals } from './api/signals.js'
import { facilityAddressToScope } from './utils/contextSerialize.js'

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
        <Text>Is this facility a good fit for my solution?</Text>
        <Button type="primary" icon={<CheckCircleFilled />} onClick={toggleFitment}>
          {current}
        </Button>
      </div>
    </>
  )
}

/**
 * Research state lives on each facility as preAssessmentStatus in Supabase:
 *   '' | 'running' | 'done'  →  Request → Running → View
 *
 * Presence of facility_level_signals for that address promotes the facility to done.
 * Seeded / manual done is also respected.
 */
function FacilitiesPanel({ accountId, onCohortChange }) {
  const [rows, setRows] = useState([])
  const [signalRows, setSignalRows] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [chatKey, setChatKey] = useState(null)
  const [researchSortDir, setResearchSortDir] = useState(null)
  const [fitmentSortDir, setFitmentSortDir] = useState(null)
  const rowsRef = useRef([])
  rowsRef.current = rows

  const toggleSort = (setDir, resetOtherDir) => {
    resetOtherDir(null)
    setDir((prev) => (prev === 'desc' ? 'asc' : 'desc'))
  }

  const persistFacility = useCallback(
    async (key, patch) => {
      await updateFacility(accountId, key, patch)
    },
    [accountId],
  )

  const syncDoneFromSignals = useCallback(
    async (facilities, signals) => {
      const promotions = facilities.filter(
        (f) =>
          f.preAssessmentStatus !== 'done' && facilityHasSiteSignals(f.address, signals),
      )
      if (!promotions.length) return facilities

      await Promise.all(
        promotions.map((f) => persistFacility(f.key, { preAssessmentStatus: 'done' })),
      )
      return facilities.map((f) =>
        promotions.some((p) => p.key === f.key)
          ? { ...f, preAssessmentStatus: 'done' }
          : f,
      )
    },
    [persistFacility],
  )

  const loadFacilities = useCallback(async () => {
    const [facilities, signals] = await Promise.all([
      listFacilities(accountId),
      listFacilityLevelSignalRows(accountId),
    ])
    const normalized = facilities.map((row) => ({
      ...row,
      fitment: row.fitment || 'Maybe',
      preAssessmentStatus: row.preAssessmentStatus || '',
    }))
    setSignalRows(signals)
    const synced = await syncDoneFromSignals(normalized, signals)
    setRows(synced)
  }, [accountId, syncDoneFromSignals])

  useEffect(() => {
    setLoading(true)
    setError(null)
    loadFacilities()
      .catch((err) => setError(err.message))
      .finally(() => setLoading(false))
  }, [loadFacilities])

  // Poll while any facility is Running; promote to View when site signals appear.
  useEffect(() => {
    const id = setInterval(async () => {
      if (!rowsRef.current.some((r) => r.preAssessmentStatus === 'running')) return
      try {
        const signals = await listFacilityLevelSignalRows(accountId)
        setSignalRows(signals)
        const synced = await syncDoneFromSignals(rowsRef.current, signals)
        setRows(synced)
      } catch (err) {
        console.error('Failed to refresh research status', err)
      }
    }, 4000)

    return () => clearInterval(id)
  }, [accountId, syncDoneFromSignals])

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
    await updateRow(row.key, { preAssessmentStatus: 'running' })
    if (facilityHasSiteSignals(row.address, signalRows)) {
      await updateRow(row.key, { preAssessmentStatus: 'done' })
    }
  }

  const chatRow = rows.find((row) => row.key === chatKey) || null
  const chatScope = chatRow ? facilityAddressToScope(chatRow.address) || 'account' : undefined

  let displayedRows = rows
  if (researchSortDir) {
    const sign = researchSortDir === 'asc' ? -1 : 1
    displayedRows = [...displayedRows].sort(
      (a, b) => sign * (researchRank(a.preAssessmentStatus) - researchRank(b.preAssessmentStatus)),
    )
  }
  if (fitmentSortDir) {
    const sign = fitmentSortDir === 'asc' ? -1 : 1
    displayedRows = [...displayedRows].sort((a, b) => sign * (fitmentRank(a.fitment) - fitmentRank(b.fitment)))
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
            onClick={() => toggleSort(setResearchSortDir, setFitmentSortDir)}
          />
        </span>
      ),
      dataIndex: 'preAssessmentStatus',
      key: 'preAssessment',
      render: (status, row) => {
        if (status === 'done') {
          return (
            <Tooltip>
              <Tag style={preAssessmentTagStyle}>
                <EyeOutlined />
                View
              </Tag>
            </Tooltip>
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
          <Tag style={preAssessmentTagStyle} onClick={() => startResearch(row)}>
            <CaretRightFilled />
            Request
          </Tag>
        )
      },
    },
    {
      title: (
        <span>
          Fitment
          <SortToggleIcon
            direction={fitmentSortDir}
            onClick={() => toggleSort(setFitmentSortDir, setResearchSortDir)}
          />
        </span>
      ),
      dataIndex: 'fitment',
      key: 'fitment',
      width: 150,
      render: (fitment, row) => {
        if (row.preAssessmentStatus !== 'done') return null
        return (
          <span
            style={{
              display: 'inline-grid',
              gridTemplateColumns: '52px auto',
              alignItems: 'center',
              columnGap: 8,
            }}
          >
            <Text style={{ textAlign: 'left' }}>{fitment || 'Maybe'}</Text>
            <AskTag onClick={() => setChatKey(row.key)} />
          </span>
        )
      },
    },
    {
      title: 'Add to Cohort ?',
      dataIndex: 'inCohort',
      key: 'cohort',
      align: 'center',
      render: (inCohort, row) => {
        const canAdd = row.preAssessmentStatus === 'done'
        if (!canAdd && !inCohort) {
          return (
            <Tooltip title="Complete pre-assessment before adding to cohort">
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

  if (loading) return <Spin />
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
        signalKey="fitment"
        signalMeta={
          chatRow
            ? {
                signal: 'Facility fitment assessment',
                description: chatRow.address,
                fitmentVerdict: chatRow.fitment || 'Maybe',
              }
            : undefined
        }
        initialQuestion="Is this facility a good fit for my solution?"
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
    </>
  )
}

export default FacilitiesPanel
