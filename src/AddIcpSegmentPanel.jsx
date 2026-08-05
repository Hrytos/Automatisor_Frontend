import { useState } from 'react'
import { Input, Typography, Table, Tag, Avatar, Space, Button, Tooltip } from 'antd'
import { CloseOutlined } from '@ant-design/icons'
import Drawer from './AppDrawer.jsx'
import AskButton from './AskButton.jsx'
import AskTag from './AskTag.jsx'

const { Text } = Typography

const fitmentColor = { High: 'green', Medium: 'gold', Low: 'red' }

const defaultMatchingResults = [
  {
    key: '1',
    fitment: 'High',
    facility: '7551 W Morris St, Indianapolis, IN 46231',
    account: { name: 'Target', logo: 'https://logo.clearbit.com/target.com' },
    peopleActive: 12,
    peopleTotal: 87,
  },
  {
    key: '2',
    fitment: 'Medium',
    facility: '1100 Valley Rd, Oconomowoc, WI 53066',
    account: { name: 'Target', logo: 'https://logo.clearbit.com/target.com' },
    peopleActive: 6,
    peopleTotal: 54,
  },
  {
    key: '3',
    fitment: 'Low',
    facility: '2859 Rohr Rd, Groveport, OH 43125',
    account: { name: 'G&B Fulfillment', logo: null },
    peopleActive: 3,
    peopleTotal: 41,
  },
]

function AddIcpSegmentPanel({ open, onClose }) {
  const [segmentName, setSegmentName] = useState('')
  const [criteria, setCriteria] = useState('')
  const [showResults, setShowResults] = useState(false)
  const [matchingResults, setMatchingResults] = useState(defaultMatchingResults)

  const removeResult = (key) => setMatchingResults((prev) => prev.filter((row) => row.key !== key))

  const resultColumns = [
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
    { title: 'Facility', dataIndex: 'facility', key: 'facility' },
    {
      title: 'Account',
      dataIndex: 'account',
      key: 'account',
      render: (account) => (
        <Space size={8} align="center">
          {account.logo ? (
            <Avatar src={account.logo} shape="square" size={24} />
          ) : (
            <Avatar shape="square" size={24}>
              {account.name.charAt(0)}
            </Avatar>
          )}
          <span>{account.name}</span>
        </Space>
      ),
    },
    {
      title: 'People',
      key: 'people',
      render: (_, row) => `${row.peopleActive} of ${row.peopleTotal}`,
    },
    {
      title: '',
      key: 'actions',
      width: 48,
      render: (_, row) => (
        <Tooltip title="Remove">
          <CloseOutlined style={{ cursor: 'pointer' }} onClick={() => removeResult(row.key)} />
        </Tooltip>
      ),
    },
  ]

  return (
    <Drawer title="Create new Segment" open={open} onClose={onClose}>
      <div style={{ marginBottom: 24 }}>
        <Text strong style={{ display: 'block', marginBottom: 8 }}>
          Segment Name
        </Text>
        <Input
          className="segment-name-input"
          value={segmentName}
          onChange={(e) => setSegmentName(e.target.value)}
          placeholder="Site leaders at F500 retail with acute peak picking pressure"
        />
      </div>

      <div>
        <Text strong style={{ display: 'block', marginBottom: 8 }}>
          Describe ICP criteria
        </Text>
        <div className="ask-automatisor-input-box">
          <textarea
            className="ask-automatisor-textarea"
            placeholder="Identify facilities at fortune 500 retail companies in the US with more than 40% peak pressure in picking operations over the last 3 years"
            value={criteria}
            onChange={(e) => setCriteria(e.target.value)}
            style={{ minHeight: 100 }}
          />
          <div className="ask-automatisor-input-footer">
            <div style={{ marginLeft: 'auto' }}>
              <AskButton onClick={() => setShowResults(true)} />
            </div>
          </div>
        </div>
      </div>

      {showResults && (
        <div style={{ marginTop: 24 }}>
          <Text type="secondary" style={{ display: 'block', marginBottom: 12 }}>
            Here are the accounts and facilities that match your criteria
          </Text>
          <Table
            className="app-table-bordered"
            columns={resultColumns}
            dataSource={matchingResults}
            rowKey="key"
            pagination={false}
            bordered
          />
          <Button type="primary" style={{ marginTop: 16 }}>
            Create Segment
          </Button>
        </div>
      )}
    </Drawer>
  )
}

export default AddIcpSegmentPanel
