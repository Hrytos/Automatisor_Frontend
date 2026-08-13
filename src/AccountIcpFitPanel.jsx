import { useState } from 'react'
import { Typography, Table, Tag, Space } from 'antd'
import AskTag from './AskTag.jsx'
import AskAutomatisorPanel from './AskAutomatisorPanel.jsx'

const { Text } = Typography

const fitmentColor = { High: 'green', Medium: 'gold', Low: 'red' }

export const icpFitRows = [
  {
    key: '1',
    segment: 'Site leaders at F500 retail with acute peak picking pressure',
    fitment: 'High',
    facilities: 3,
    criteria:
      'Identify fortune 500 retail companies in the US with more than 40% peak pressure in picking operations over the last 3 years',
  },
  {
    key: '2',
    segment: 'Distribution directors at 3PLs expanding regional DC footprint',
    fitment: 'Medium',
    facilities: 2,
    criteria:
      'Identify 3PL companies in the US that have opened or announced new regional distribution centers within the last 2 years',
  },
  {
    key: '3',
    segment: 'Ops leaders at manufacturers with chronic warehouse turnover',
    fitment: 'Low',
    facilities: 1,
    criteria:
      'Identify manufacturing companies in the US with warehouse staff turnover above 30% annually over the last year',
  },
]

function AccountIcpFitPanel({ onOpenFacilities, hideFacilities }) {
  const [chatKey, setChatKey] = useState(null)
  const chatRow = icpFitRows.find((row) => row.key === chatKey) || null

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
      <Table
        className="app-table-bordered"
        columns={columns}
        dataSource={icpFitRows}
        rowKey="key"
        pagination={false}
        bordered
      />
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
    </div>
  )
}

export default AccountIcpFitPanel
