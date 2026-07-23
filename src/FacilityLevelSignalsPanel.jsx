import { useEffect, useMemo, useState } from 'react'
import { Table, Tag, Typography, Select, Space, Spin, Alert } from 'antd'
import { listFacilityLevelSignals } from './api/signals.js'

const { Text } = Typography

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

function FacilityLevelSignalsPanel({ accountId }) {
  const [signals, setSignals] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [selectedFacility, setSelectedFacility] = useState('All')

  useEffect(() => {
    listFacilityLevelSignals(accountId)
      .then(setSignals)
      .catch((err) => setError(err.message))
      .finally(() => setLoading(false))
  }, [accountId])

  const facilityOptions = useMemo(() => {
    const seen = []
    signals.forEach((row) => {
      if (!seen.includes(row.facility)) seen.push(row.facility)
    })
    return seen
  }, [signals])

  const groups = useMemo(() => {
    const filtered =
      selectedFacility === 'All' ? signals : signals.filter((row) => row.facility === selectedFacility)
    const order = facilityOptions.filter((facility) => filtered.some((row) => row.facility === facility))
    return order.map((facility) => ({
      facility,
      rows: filtered
        .filter((row) => row.facility === facility)
        .sort((a, b) => confidenceOrder[a.confidence] - confidenceOrder[b.confidence]),
    }))
  }, [signals, selectedFacility, facilityOptions])

  if (loading) return <Spin />
  if (error) return <Alert type="error" message={error} />

  if (!groups.length) {
    return (
      <Alert
        type="info"
        showIcon
        message="No facility-level signals for cohort sites"
        description="Add facilities to the cohort (after pre-assessment) to see their buying signals here."
      />
    )
  }

  return (
    <Space orientation="vertical" size={16} style={{ width: '100%' }}>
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
      {groups.map((group) => (
        <div key={group.facility}>
          <a href="#" style={{ display: 'block', marginBottom: 8 }} onClick={(e) => e.preventDefault()}>
            {group.facility}
          </a>
          <Table columns={columns} dataSource={group.rows} rowKey="key" pagination={false} size="small" />
        </div>
      ))}
    </Space>
  )
}

export default FacilityLevelSignalsPanel
