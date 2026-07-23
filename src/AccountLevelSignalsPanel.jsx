import { useEffect, useState } from 'react'
import { Table, Tag, Spin, Alert } from 'antd'
import { listAccountLevelSignals } from './api/signals.js'

const confidenceOrder = { High: 0, Medium: 1 }
const confidenceColor = { High: 'green', Medium: 'gold' }

const columns = [
  { title: 'Signal', dataIndex: 'signal', key: 'signal' },
  { title: 'Value', dataIndex: 'value', key: 'value' },
  { title: 'Description', dataIndex: 'description', key: 'description' },
  {
    title: 'Confidence',
    dataIndex: 'confidence',
    key: 'confidence',
    render: (confidence) => <Tag color={confidenceColor[confidence]}>{confidence}</Tag>,
  },
]

function AccountLevelSignalsPanel({ accountId }) {
  const [signals, setSignals] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)

  useEffect(() => {
    listAccountLevelSignals(accountId)
      .then((data) => setSignals([...data].sort((a, b) => confidenceOrder[a.confidence] - confidenceOrder[b.confidence])))
      .catch((err) => setError(err.message))
      .finally(() => setLoading(false))
  }, [accountId])

  if (loading) return <Spin />
  if (error) return <Alert type="error" message={error} />

  return <Table columns={columns} dataSource={signals} rowKey="key" pagination={false} size="small" />
}

export default AccountLevelSignalsPanel
