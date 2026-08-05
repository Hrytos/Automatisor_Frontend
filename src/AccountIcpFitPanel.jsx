import { Typography, Table, Tag } from 'antd'
import { SelectOutlined } from '@ant-design/icons'
import AskTag from './AskTag.jsx'

const { Text } = Typography

const fitmentColor = { High: 'green', Medium: 'gold', Low: 'red' }

const icpFitRows = [
  {
    key: '1',
    segment: 'Site leaders at F500 retail with acute peak picking pressure',
    fitment: 'High',
    facilities: 3,
  },
  {
    key: '2',
    segment: 'Distribution directors at 3PLs expanding regional DC footprint',
    fitment: 'Medium',
    facilities: 2,
  },
  {
    key: '3',
    segment: 'Ops leaders at manufacturers with chronic warehouse turnover',
    fitment: 'Low',
    facilities: 1,
  },
]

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

function AccountIcpFitPanel() {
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
    </div>
  )
}

export default AccountIcpFitPanel
