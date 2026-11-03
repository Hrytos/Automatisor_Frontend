import { Typography, Space, Table, Tag, Spin } from 'antd'
import { EngagementLevelSquare } from './engagementLevels.jsx'

const { Title, Text } = Typography

const LEGEND = [
  { level: 'high', label: 'High', color: '#52c41a' },
  { level: 'medium', label: 'Medium', color: '#faad14' },
  { level: 'low', label: 'Low', color: '#f5222d' },
]

function StepCell({ levels }) {
  if (!levels) return null
  return (
    <Space size={4}>
      {['high', 'medium', 'low'].map((level) =>
        levels[level] ? <EngagementLevelSquare key={level} level={level} count={levels[level]} /> : null,
      )}
    </Space>
  )
}

function EngagementPanel({ heatmap }) {
  if (heatmap === undefined) return <Spin />
  if (!heatmap) return <Text>-</Text>

  const data = typeof heatmap === 'string' ? JSON.parse(heatmap) : heatmap

  const dataSource = data.sections.flatMap((section) => [
    { key: `section-${section.name}`, type: 'section', role: section.name },
    ...section.rows.map((row) => ({ key: row.role, type: 'row', ...row })),
  ])

  const columnCount = data.steps.length + 3
  const sectionOnCell = (record) => (record.type === 'section' ? { colSpan: 0 } : {})

  const columns = [
    {
      title: '',
      dataIndex: 'role',
      key: 'role',
      render: (role, record) => (record.type === 'section' ? <Text strong>{role}</Text> : role),
      onCell: (record) => (record.type === 'section' ? { colSpan: columnCount } : {}),
    },
    {
      title: 'People Targeted',
      dataIndex: 'peopleTargeted',
      key: 'peopleTargeted',
      onCell: sectionOnCell,
    },
    ...data.steps.map((step, i) => ({
      title: step,
      key: `step-${i}`,
      onCell: sectionOnCell,
      render: (_, record) => <StepCell levels={record.steps?.[i]} />,
    })),
    {
      title: 'Campaign goal met',
      dataIndex: 'goalMet',
      key: 'goalMet',
      onCell: sectionOnCell,
    },
  ]

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
        <Title level={4} style={{ margin: 0 }}>
          Heatmap
        </Title>
        <Space size={0}>
          {LEGEND.map((item) => (
            <Tag
              key={item.level}
              color={item.color}
              variant="solid"
              style={{ fontWeight: 'bold', fontSize: 13, margin: 0 }}
            >
              {item.label}
            </Tag>
          ))}
        </Space>
      </div>

      <Table columns={columns} dataSource={dataSource} rowKey="key" pagination={false} size="small" />
    </div>
  )
}

export default EngagementPanel
