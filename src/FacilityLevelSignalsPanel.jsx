import { useEffect, useMemo, useState } from 'react'
import { Table, Tag, Typography, Select, Space, Tabs, Tooltip, Button, Alert } from 'antd'
import {
  ReloadOutlined,
  EditOutlined,
  LikeOutlined,
  DislikeOutlined,
  UpOutlined,
  DownOutlined,
} from '@ant-design/icons'
import AskAutomatisorPanel from './AskAutomatisorPanel.jsx'
import AskTag from './AskTag.jsx'
import { accentTintBorder, borderGray } from './tagStyles.js'
import { listFacilityLevelSignals, listFacilityLevelInsights } from './api/signals.js'
import { addressesMatch } from './utils/addresses.js'
import { facilityAddressToScope } from './utils/contextSerialize.js'
import { CHAT_TOPIC } from './services/askAutomatisorChat.js'
import AppSpin from './AppSpin.jsx'

const { Text } = Typography

const confidenceOrder = { High: 0, Medium: 1 }
const confidenceColor = { High: 'green', Medium: 'gold' }
const riskColor = { High: 'red', Medium: 'gold', Low: 'green' }

const facilityTitleStyle = {
  display: 'block',
  marginBottom: 8,
  fontSize: 16,
  fontWeight: 600,
  borderBottom: `1px solid ${borderGray}`,
  paddingBottom: 6,
}

const insightColumns = [
  { title: 'Supporting signal', dataIndex: 'signal', key: 'signal', width: '18%' },
  { title: 'Insight', dataIndex: 'field', key: 'field', width: '16%' },
  { title: 'Value', dataIndex: 'value', key: 'value', width: '18%' },
  { title: 'Description', dataIndex: 'description', key: 'description', width: '36%' },
  {
    title: 'Confidence',
    dataIndex: 'confidence',
    key: 'confidence',
    width: '12%',
    render: (confidence) => <Tag color={confidenceColor[confidence]}>{confidence}</Tag>,
  },
]

const compactCell = { padding: '6px 8px' }

const signalDecisionColumns = [
  {
    dataIndex: 'label',
    key: 'label',
    width: '1%',
    onCell: () => ({ style: compactCell }),
    render: (label) => (
      <Text type="secondary" style={{ fontSize: 12, whiteSpace: 'nowrap' }}>
        {label}
      </Text>
    ),
  },
  {
    dataIndex: 'value',
    key: 'value',
    onCell: () => ({ style: compactCell }),
  },
]

function SignalDecision({ row }) {
  const [expanded, setExpanded] = useState(true)

  const rows = [
    { key: 'signal', label: 'Signal', value: <Text>{row.signal}</Text> },
    { key: 'description', label: 'Description', value: row.description },
    { key: 'cost', label: 'Cost of not automating', value: row.costOfNotAutomating },
    { key: 'risk', label: 'Risk', value: <Tag color={riskColor[row.risk]}>{row.risk}</Tag> },
    {
      key: 'confidence',
      label: 'Confidence',
      value: <Tag color={confidenceColor[row.confidence]}>{row.confidence}</Tag>,
    },
  ]

  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <Text strong style={{ fontSize: 16 }}>
          {expanded ? 'Signal' : `Signal: ${row.signal}`}
        </Text>
        <Tooltip title={expanded ? 'Minimize' : 'Expand'}>
          <Button
            type="text"
            size="small"
            icon={expanded ? <UpOutlined /> : <DownOutlined />}
            onClick={() => setExpanded((prev) => !prev)}
          />
        </Tooltip>
      </div>
      {expanded && (
        <>
          <Table
            showHeader={false}
            columns={signalDecisionColumns}
            dataSource={rows}
            pagination={false}
            size="small"
            style={{ marginTop: 8 }}
          />
          <div style={{ marginTop: 8 }}>
            <Space size={8} style={{ fontSize: 12 }}>
              <Tooltip title="Regenerate">
                <ReloadOutlined />
              </Tooltip>
              <Tooltip title="Edit">
                <EditOutlined />
              </Tooltip>
              <Tooltip title="Helpful">
                <LikeOutlined />
              </Tooltip>
              <Tooltip title="Not helpful">
                <DislikeOutlined />
              </Tooltip>
            </Space>
          </div>
        </>
      )}
    </div>
  )
}



function facilityMatchesRow(selectedFacility, row) {
  if (!selectedFacility || selectedFacility === 'All') return true
  return row.facility === selectedFacility || addressesMatch(row.facility, selectedFacility)
}

function FacilityLevelSignalsPanel({
  accountId,
  projectId,
  facilityAddress = null,
  siteId = null,
  inCohortOnly = true,
}) {
  const [insightRows, setInsightRows] = useState([])
  const [signalGroups, setSignalGroups] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [selectedFacility, setSelectedFacility] = useState(facilityAddress || 'All')
  const [chatKey, setChatKey] = useState(null)

  useEffect(() => {
    setSelectedFacility(facilityAddress || 'All')
  }, [facilityAddress, accountId])

  useEffect(() => {
    setLoading(true)
    Promise.all([
      listFacilityLevelSignals(accountId, { projectId, inCohortOnly, siteId, facilityAddress }),
      listFacilityLevelInsights(accountId, { projectId, inCohortOnly, siteId, facilityAddress }),
    ])
      .then(([signalGroupsData, insights]) => {
        setSignalGroups(signalGroupsData)
        setInsightRows(insights)
      })
      .catch((err) => setError(err.message))
      .finally(() => setLoading(false))
  }, [accountId, projectId, inCohortOnly, siteId, facilityAddress])

  const facilityOptions = useMemo(() => {
    const fromInsights = []
    insightRows.forEach((row) => {
      if (row.facility && !fromInsights.includes(row.facility)) fromInsights.push(row.facility)
    })
    const fromSignals = signalGroups.map((g) => g.facility)
    const merged = [...fromInsights]
    fromSignals.forEach((f) => {
      if (!merged.includes(f)) merged.push(f)
    })
    return merged
  }, [insightRows, signalGroups])

  const insightGroups = useMemo(() => {
    const filtered =
      selectedFacility === 'All'
        ? insightRows
        : insightRows.filter((row) => facilityMatchesRow(selectedFacility, row))
    const order = facilityOptions.filter((facility) =>
      filtered.some((row) => facilityMatchesRow(facility, row)),
    )
    return order.map((facility) => ({
      facility,
      rows: filtered
        .filter((row) => facilityMatchesRow(facility, row))
        .sort((a, b) => confidenceOrder[a.confidence] - confidenceOrder[b.confidence]),
    }))
  }, [insightRows, selectedFacility, facilityOptions])

  const filteredSignalGroups = useMemo(() => {
    if (selectedFacility === 'All') return signalGroups
    return signalGroups.filter((group) => facilityMatchesRow(selectedFacility, group))
  }, [signalGroups, selectedFacility])

  const chatRow = filteredSignalGroups.flatMap((group) => group.rows).find((row) => row.key === chatKey) || null

  const signalColumns = [
    {
      title: 'Signal',
      dataIndex: 'signal',
      key: 'signal',
      render: (signal, row) => (
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 4 }}>
          <span>{signal}</span>
          <AskTag onClick={() => setChatKey(row.key)} />
        </div>
      ),
    },
    { title: 'Description', dataIndex: 'description', key: 'description' },
    {
      title: 'Risk',
      dataIndex: 'risk',
      key: 'risk',
      render: (risk) => <Tag color={riskColor[risk]}>{risk}</Tag>,
    },
    { title: 'Cost of not automating', dataIndex: 'costOfNotAutomating', key: 'costOfNotAutomating' },
    {
      title: 'Confidence',
      dataIndex: 'confidence',
      key: 'confidence',
      render: (confidence) => <Tag color={confidenceColor[confidence]}>{confidence}</Tag>,
    },
  ]

  if (loading) return <AppSpin />
  if (error) return <Alert type="error" title={error} />

  if (!facilityOptions.length && !signalGroups.length) {
    return (
      <Alert
        type="info"
        showIcon
        title="No facility-level signals for campaign sites"
        description="Add facilities to the campaign (after pre-assessment) to see their buying signals here."
      />
    )
  }

  const insightsMissing =
    signalGroups.some((g) => g.rows?.length) &&
    !insightGroups.some((g) => g.rows?.length)

  const items = [
    {
      key: 'signals',
      label: 'Signals',
      children: (
        <Space orientation="vertical" size={16} style={{ width: '100%' }}>
          {filteredSignalGroups.map((group) => (
            <div
              key={group.facility}
              style={{ border: `1px solid ${accentTintBorder}`, borderRadius: 8, padding: 12 }}
            >
              <a href="#" style={facilityTitleStyle} onClick={(e) => e.preventDefault()}>
                {group.facility}
              </a>
              <Table columns={signalColumns} dataSource={group.rows} rowKey="key" pagination={false} size="small" />
            </div>
          ))}
        </Space>
      ),
    },
    {
      key: 'insights',
      label: 'Insights',
      children: (
        <Space orientation="vertical" size={16} style={{ width: '100%' }}>
          {insightGroups.map((group) => (
            <div
              key={group.facility}
              style={{ border: `1px solid ${accentTintBorder}`, borderRadius: 8, padding: 12 }}
            >
              <a href="#" style={facilityTitleStyle} onClick={(e) => e.preventDefault()}>
                {group.facility}
              </a>
              <Table
                columns={insightColumns}
                dataSource={group.rows}
                rowKey="key"
                pagination={false}
                size="small"
                tableLayout="fixed"
              />
            </div>
          ))}
        </Space>
      ),
    },
  ]

  const showFacilityPicker = !facilityAddress && facilityOptions.length > 1

  return (
    <Space orientation="vertical" size={16} style={{ width: '100%' }}>
      {showFacilityPicker ? (
        <Space align="center">
          <Text strong>Facility</Text>
          <Select
            value={selectedFacility}
            onChange={setSelectedFacility}
            style={{ minWidth: 420 }}
            options={[
              { value: 'All', label: 'All' },
              ...facilityOptions.map((facility) => ({ value: facility, label: facility })),
            ]}
          />
        </Space>
      ) : facilityAddress ? (
        <Text strong style={{ fontSize: 15 }}>
          {facilityAddress}
        </Text>
      ) : null}
      {insightsMissing ? (
        <Alert
          type="warning"
          showIcon
          title="Insights are out of date or missing"
          description="Signals are shown from research, but grounded insight rows were not saved as a pair. Re-run signal extraction (e.g. npm run regenerate:signals) after My Solution is complete."
        />
      ) : null}
      <Tabs items={items} />
      <AskAutomatisorPanel
        key={chatKey}
        open={!!chatRow}
        onClose={() => setChatKey(null)}
        accountId={accountId}
        contextScope={
          chatRow
            ? facilityAddressToScope(chatRow.facility) || chatRow.siteId || chatRow.facility || 'account'
            : undefined
        }
        topic={CHAT_TOPIC.FACILITY_SIGNALS}
        siteRef={chatRow?.siteId || ''}
        signal={chatRow?.signal || ''}
        signalMeta={chatRow ? { signal: chatRow.signal, description: chatRow.description } : undefined}
        initialQuestion="explain this signal with evidence"
        decision={chatRow && <SignalDecision row={chatRow} />}
      />
    </Space>
  )
}

export default FacilityLevelSignalsPanel
