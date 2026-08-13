import { useEffect, useState } from 'react'
import { Typography, Table, Tag, Spin, Alert, Space } from 'antd'
import { SelectOutlined } from '@ant-design/icons'
import AskTag from './AskTag.jsx'
import AskAutomatisorPanel from './AskAutomatisorPanel.jsx'
import { listIcpSegmentsForAccount } from './api/icp.js'

const { Text } = Typography

const fitmentColor = { High: 'green', Medium: 'gold', Low: 'red' }

function AccountIcpFitPanel({ accountId, onOpenFacilities, hideFacilities }) {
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
      render: (segment) => (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <span>{segment}</span>
          <SelectOutlined />
        </div>
      ),
    },
    {
      title: 'ICP Fitment',
      dataIndex: 'fitment',
      key: 'fitment',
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
        Evaluate fitment of Account against each ICP segment
      </Text>
      {loading ? (
        <Spin />
      ) : error ? (
        <Alert type="error" showIcon title={error} />
      ) : (
        <Table
          className="app-table-bordered"
          columns={columns}
          dataSource={rows}
          rowKey="key"
          pagination={false}
          bordered
          locale={{ emptyText: 'This account is not linked to any ICP segments yet.' }}
        />
      )}
      <AskAutomatisorPanel
        key={chatKey}
        open={!!chatRow}
        onClose={() => setChatKey(null)}
        accountId={accountId}
        contextScope="account"
        signalKey={chatRow ? `icp-fit:${chatRow.key}` : undefined}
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
            </Space>
          )
        }
      />
    </div>
  )
}

export default AccountIcpFitPanel
