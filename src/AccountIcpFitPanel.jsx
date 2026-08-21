import { useEffect, useState } from 'react'
import { Typography, Table, Tag, Spin, Alert, Space, Tooltip } from 'antd'
import AskTag from './AskTag.jsx'
import AskAutomatisorPanel from './AskAutomatisorPanel.jsx'
import { icpAccountContextScope, icpAccountTopicRef } from './api/icpAskContext.js'
import { listIcpSegmentsForAccount } from './api/icp.js'
import { CHAT_TOPIC, ICP_ASK_INITIAL_QUESTION } from './services/askAutomatisorChat.js'

const { Text } = Typography

const fitmentColor = { High: 'green', Medium: 'gold', Low: 'red' }

function AccountIcpFitPanel({
  accountId,
  onOpenFacilities,
  hideFacilities,
  description = 'Evaluate fitment of Account against each ICP segment',
}) {
  const [rows, setRows] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [chatKey, setChatKey] = useState(null)
  const chatRow = rows.find((row) => row.key === chatKey) || null

  useEffect(() => {
    let cancelled = false
    if (!accountId) {
      setRows([])
      setLoading(false)
      setError(null)
      return undefined
    }

    setLoading(true)
    setError(null)
    listIcpSegmentsForAccount(accountId)
      .then((data) => {
        if (!cancelled) setRows(data)
      })
      .catch((err) => {
        if (cancelled) return
        console.error('Failed to load account ICP fit', err)
        setError(err.message || 'Failed to load ICP fit')
        setRows([])
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })

    return () => {
      cancelled = true
    }
  }, [accountId])

  const columns = [
    {
      title: 'Segment',
      dataIndex: 'segment',
      key: 'segment',
      width: 320,
      render: (segment) => (
        <Tooltip title={segment}>
          <span className="ellipsis-cell">{segment}</span>
        </Tooltip>
      ),
    },
    {
      title: 'ICP Fitment',
      dataIndex: 'fitment',
      key: 'fitment',
      width: 160,
      render: (fitment, row) => (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <Tag color={fitmentColor[fitment]}>{fitment}</Tag>
          <AskTag onClick={() => setChatKey(row.key)} />
        </div>
      ),
    },
    !hideFacilities && {
      title: 'Facilities',
      dataIndex: 'facilities',
      key: 'facilities',
      width: 110,
      render: (facilities, row) => (
        <span style={{ cursor: 'pointer' }} onClick={() => onOpenFacilities?.(row.segment)}>
          {facilities}
        </span>
      ),
    },
  ].filter(Boolean)

  return (
    <div>
      <Text type="secondary" style={{ display: 'block', marginBottom: 20 }}>
        {description}
      </Text>
      {loading ? (
        <Spin />
      ) : error ? (
        <Alert type="error" showIcon title={error} />
      ) : (
        <Table
          className="app-table-bordered"
          size="middle"
          tableLayout="fixed"
          columns={columns}
          dataSource={rows}
          rowKey="key"
          pagination={false}
          bordered
          scroll={{ y: 360 }}
          locale={{ emptyText: 'This account is not linked to any ICP segments yet.' }}
        />
      )}
      <AskAutomatisorPanel
        key={chatKey}
        open={!!chatRow}
        onClose={() => setChatKey(null)}
        accountId={accountId}
        contextScope={chatRow ? icpAccountContextScope(chatRow.icpId, accountId) : ''}
        topic={CHAT_TOPIC.ICP}
        topicRef={chatRow ? icpAccountTopicRef(chatRow.icpId, accountId) : ''}
        signalMeta={
          chatRow
            ? {
                icpCriteria: chatRow.criteria,
                segmentName: chatRow.segment,
                segmentFitment: chatRow.fitment,
                matches: chatRow.matches,
                accountIdFilter: accountId,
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
                  Facilities for this account
                </Text>
                <Text>{chatRow.facilities} matched · account fitment {chatRow.fitment}</Text>
              </div>
            </Space>
          )
        }
      />
    </div>
  )
}

export default AccountIcpFitPanel
