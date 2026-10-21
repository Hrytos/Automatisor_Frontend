import { useEffect, useState } from 'react'
import { Table, Tag, Tabs, Tooltip, Space, Typography, Button, Alert } from 'antd'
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
import { listAccountLevelSignals, listAccountLevelInsights } from './api/signals.js'
import { CHAT_TOPIC } from './services/askAutomatisorChat.js'
import AppSpin from './AppSpin.jsx'

const { Text } = Typography

const confidenceOrder = { High: 0, Medium: 1 }
const confidenceColor = { High: 'green', Medium: 'gold' }
const riskColor = { High: 'red', Medium: 'gold', Low: 'green' }

const insightColumns = [
  { title: 'Supporting signal', dataIndex: 'signal', key: 'signal', width: '22%' },
  { title: 'Insight', dataIndex: 'field', key: 'field', width: '18%' },
  { title: 'Value', dataIndex: 'value', key: 'value', width: '18%' },
  { title: 'Description', dataIndex: 'description', key: 'description' },
  {
    title: 'Confidence',
    dataIndex: 'confidence',
    key: 'confidence',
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

function AccountLevelSignalsPanel({ accountId }) {
  const [insights, setInsights] = useState([])
  const [signalRows, setSignalRows] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [chatKey, setChatKey] = useState(null)

  useEffect(() => {
    setLoading(true)
    Promise.all([listAccountLevelSignals(accountId), listAccountLevelInsights(accountId)])
      .then(([signalData, insightData]) => {
        setSignalRows(signalData)
        setInsights(
          [...insightData].sort((a, b) => confidenceOrder[a.confidence] - confidenceOrder[b.confidence]),
        )
      })
      .catch((err) => setError(err.message))
      .finally(() => setLoading(false))
  }, [accountId])

  const chatRow = signalRows.find((row) => row.key === chatKey) || null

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

  const insightsMissing = signalRows.length > 0 && insights.length === 0

  const items = [
    {
      key: 'signals',
      label: 'Signals',
      children: (
        <Table columns={signalColumns} dataSource={signalRows} rowKey="key" pagination={false} size="small" />
      ),
    },
    {
      key: 'insights',
      label: 'Insights',
      children: (
        <Table columns={insightColumns} dataSource={insights} rowKey="key" pagination={false} size="small" />
      ),
    },
  ]

  return (
    <>
      {insightsMissing ? (
        <Alert
          type="warning"
          showIcon
          title="Insights are out of date or missing"
          description="Account signals exist without matching insight rows. Re-run signal extraction after My Solution is complete."
          style={{ marginBottom: 12 }}
        />
      ) : null}
      <Tabs items={items} />
      <AskAutomatisorPanel
        key={chatKey}
        open={!!chatRow}
        onClose={() => setChatKey(null)}
        accountId={accountId}
        contextScope="account"
        topic={CHAT_TOPIC.ACCOUNT_SIGNALS}
        signal={chatRow?.signal || ''}
        signalMeta={chatRow ? { signal: chatRow.signal, description: chatRow.description } : undefined}
        initialQuestion="explain this signal with evidence"
        decision={chatRow && <SignalDecision row={chatRow} />}
      />
    </>
  )
}

export default AccountLevelSignalsPanel
