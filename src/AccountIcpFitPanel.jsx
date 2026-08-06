import { useEffect, useState } from 'react'
import { Typography, Table, Tag, Spin, Alert } from 'antd'
import { SelectOutlined } from '@ant-design/icons'
import AskTag from './AskTag.jsx'
import { listIcpSegmentsForAccount } from './api/icp.js'

const { Text } = Typography

const fitmentColor = { High: 'green', Medium: 'gold', Low: 'red' }

function AccountIcpFitPanel({ accountId }) {
  const [rows, setRows] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)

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
      render: (fitment) => (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <Tag color={fitmentColor[fitment]}>{fitment}</Tag>
          <AskTag />
        </div>
      ),
    },
    { title: 'Facilities', dataIndex: 'facilities', key: 'facilities' },
  ]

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
    </div>
  )
}

export default AccountIcpFitPanel
