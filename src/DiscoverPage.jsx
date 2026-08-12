import { useCallback, useEffect, useState } from 'react'
import { Typography, Card, Table, Tag, Tooltip, Space, Button, Spin, Alert, message } from 'antd'
import { FolderAddFilled, StarOutlined, StarFilled, UserAddOutlined, SelectOutlined } from '@ant-design/icons'
import { brandOrange } from './tagStyles.js'
import AddIcpSegmentPanel from './AddIcpSegmentPanel.jsx'
import { listIcpSegments } from './services/icpSegments.js'

const { Title, Text } = Typography

const fitmentColor = { High: 'green', Medium: 'gold', Low: 'red' }

function SegmentActions() {
  const [starred, setStarred] = useState(false)
  const [following, setFollowing] = useState(false)

  return (
    <Space size={14} style={{ fontSize: 16 }}>
      <Tooltip title="Create Cohort">
        <FolderAddFilled style={{ cursor: 'pointer' }} />
      </Tooltip>
      <Tooltip title="Star">
        {starred ? (
          <StarFilled style={{ cursor: 'pointer', color: brandOrange }} onClick={() => setStarred(false)} />
        ) : (
          <StarOutlined style={{ cursor: 'pointer' }} onClick={() => setStarred(true)} />
        )}
      </Tooltip>
      <Tooltip title="Follow">
        <UserAddOutlined
          style={{ cursor: 'pointer', color: following ? brandOrange : undefined }}
          onClick={() => setFollowing((prev) => !prev)}
        />
      </Tooltip>
    </Space>
  )
}

function DiscoverPage() {
  const [segments, setSegments] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [addSegmentOpen, setAddSegmentOpen] = useState(false)

  const loadSegments = useCallback(async () => {
    const rows = await listIcpSegments()
    setSegments(rows)
  }, [])

  useEffect(() => {
    setLoading(true)
    setError(null)
    loadSegments()
      .catch((err) => {
        console.error('Failed to load ICP segments', err)
        setError(err.message || 'Failed to load ICP segments')
      })
      .finally(() => setLoading(false))
  }, [loadSegments])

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
      render: (fitment) => <Tag color={fitmentColor[fitment]}>{fitment}</Tag>,
    },
    { title: 'Accounts', dataIndex: 'accounts', key: 'accounts' },
    {
      title: 'Facilities',
      key: 'facilities',
      render: (_, row) => `${row.facilitiesActive} of ${row.facilitiesTotal}`,
    },
    {
      title: 'People',
      key: 'people',
      render: (_, row) => `${row.peopleActive} of ${row.peopleTotal}`,
    },
    {
      title: 'Actions',
      key: 'actions',
      render: () => <SegmentActions />,
    },
  ]

  return (
    <div>
      <Title level={3} style={{ marginBottom: 4 }}>
        Discover ICP-fit segments
      </Title>
      <Text type="secondary" style={{ display: 'block', marginBottom: 24, maxWidth: 720 }}>
        Find Accounts and Facilities that fit ICP specifications. Create, track & work on ICP segments to prospect
        them.
      </Text>
      <Card
        title={
          <Title level={3} style={{ margin: 0 }}>
            ICP Segments
          </Title>
        }
        extra={
          <Button type="primary" onClick={() => setAddSegmentOpen(true)}>
            + New Segment
          </Button>
        }
      >
        {loading ? (
          <Spin />
        ) : error ? (
          <Alert type="error" showIcon title={error} />
        ) : (
          <Table
            className="app-table-bordered"
            columns={columns}
            dataSource={segments}
            rowKey="key"
            pagination={false}
            bordered
            locale={{ emptyText: 'No ICP segments yet. Create one to get started.' }}
          />
        )}
      </Card>
      <AddIcpSegmentPanel
        open={addSegmentOpen}
        onClose={() => setAddSegmentOpen(false)}
        onCreated={async () => {
          try {
            await loadSegments()
            message.success('ICP segment created')
          } catch (err) {
            console.error('Failed to refresh ICP segments', err)
          }
        }}
      />
    </div>
  )
}

export default DiscoverPage
