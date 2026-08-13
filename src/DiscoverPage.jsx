<<<<<<< HEAD
import { useState } from 'react'
import { Typography, Card, Table, Tag, Tooltip, Space, Button, Modal, Input } from 'antd'
import { FolderAddFilled, StarOutlined, StarFilled, EditOutlined } from '@ant-design/icons'
import { icpSegments } from './icpSegments.js'
import { brandOrange } from './tagStyles.js'
import AddIcpSegmentPanel from './AddIcpSegmentPanel.jsx'
import AskTag from './AskTag.jsx'
import AskAutomatisorPanel from './AskAutomatisorPanel.jsx'
=======
import { useCallback, useEffect, useState } from 'react'
import { Typography, Card, Table, Tag, Tooltip, Space, Button, Spin, Alert, message } from 'antd'
import { FolderAddFilled, StarOutlined, StarFilled, UserAddOutlined, SelectOutlined } from '@ant-design/icons'
import { brandOrange } from './tagStyles.js'
import AddIcpSegmentPanel from './AddIcpSegmentPanel.jsx'
import { listIcpSegments } from './services/icpSegments.js'
>>>>>>> 8293ed388aea797d244d886f418ee6f81874c890

const { Title, Text } = Typography

const fitmentColor = { High: 'green', Medium: 'gold', Low: 'red' }

function SegmentActions({ onEdit }) {
  const [starred, setStarred] = useState(false)

  return (
    <Space size={14} style={{ fontSize: 16 }}>
      <Tooltip title="Create Synced Cohort">
        <FolderAddFilled style={{ cursor: 'pointer' }} />
      </Tooltip>
      <Tooltip title="Star">
        {starred ? (
          <StarFilled style={{ cursor: 'pointer', color: brandOrange }} onClick={() => setStarred(false)} />
        ) : (
          <StarOutlined style={{ cursor: 'pointer' }} onClick={() => setStarred(true)} />
        )}
      </Tooltip>
      <Tooltip title="Edit">
        <EditOutlined style={{ cursor: 'pointer' }} onClick={onEdit} />
      </Tooltip>
    </Space>
  )
}

<<<<<<< HEAD
function DiscoverPage({ onOpenAccountsForSegment, onOpenFacilitiesForSegment, onOpenPeopleForSegment }) {
  const [segmentList, setSegmentList] = useState(icpSegments)
=======
function DiscoverPage() {
  const [segments, setSegments] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
>>>>>>> 8293ed388aea797d244d886f418ee6f81874c890
  const [addSegmentOpen, setAddSegmentOpen] = useState(false)
  const [chatKey, setChatKey] = useState(null)
  const [editKey, setEditKey] = useState(null)
  const [editName, setEditName] = useState('')
  const chatRow = segmentList.find((row) => row.key === chatKey) || null

  const openEdit = (row) => {
    setEditKey(row.key)
    setEditName(row.segment)
  }

  const closeEdit = () => setEditKey(null)

  const handleSaveEdit = () => {
    setSegmentList((prev) => prev.map((row) => (row.key === editKey ? { ...row, segment: editName } : row)))
    closeEdit()
  }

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
    {
      title: 'Accounts',
      dataIndex: 'accounts',
      key: 'accounts',
      render: (accounts, row) => (
        <span style={{ cursor: 'pointer' }} onClick={() => onOpenAccountsForSegment?.(row.segment)}>
          {accounts}
        </span>
      ),
    },
    {
      title: 'Facilities',
      key: 'facilities',
      render: (_, row) => (
        <span style={{ cursor: 'pointer' }} onClick={() => onOpenFacilitiesForSegment?.(row.segment)}>
          {row.facilitiesActive} of {row.facilitiesTotal}
        </span>
      ),
    },
    {
      title: 'People',
      key: 'people',
      render: (_, row) => (
        <span style={{ cursor: 'pointer' }} onClick={() => onOpenPeopleForSegment?.(row.segment)}>
          {row.peopleActive} of {row.peopleTotal}
        </span>
      ),
    },
    {
      title: 'Actions',
      key: 'actions',
      render: (_, row) => <SegmentActions onEdit={() => openEdit(row)} />,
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
<<<<<<< HEAD
        <Table
          className="app-table-bordered"
          columns={columns}
          dataSource={segmentList}
          rowKey="key"
          pagination={false}
          bordered
        />
      </Card>
      <AddIcpSegmentPanel open={addSegmentOpen} onClose={() => setAddSegmentOpen(false)} />
      <AskAutomatisorPanel
        key={chatKey}
        open={!!chatRow}
        onClose={() => setChatKey(null)}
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
      <Modal
        title="Edit Segment name"
        open={!!editKey}
        onCancel={closeEdit}
        footer={[
          <Button key="discard" onClick={closeEdit}>
            Discard
          </Button>,
          <Button key="save" type="primary" onClick={handleSaveEdit}>
            Save
          </Button>,
        ]}
      >
        <Input value={editName} onChange={(e) => setEditName(e.target.value)} />
      </Modal>
=======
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
>>>>>>> 8293ed388aea797d244d886f418ee6f81874c890
    </div>
  )
}

export default DiscoverPage
