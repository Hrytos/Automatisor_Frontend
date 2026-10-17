import { Space, Tag, Typography } from 'antd'
import { primaryTagStyle } from '../tagStyles.js'

const { Text } = Typography

const STATUS_COLORS = {
  'Not started': 'default',
  'In progress': 'processing',
  'People selected': 'warning',
  'Messaging ready': 'blue',
  Complete: 'success',
  Launched: 'success',
}

export default function PersonalisationCell({ type, status }) {
  if (!type && status === 'Not started') {
    return <Text type="secondary">—</Text>
  }

  return (
    <Space orientation="vertical" size={4} style={{ alignItems: 'flex-start' }}>
      <Tag style={{ ...primaryTagStyle, margin: 0, fontWeight: 500 }}>{type || 'Account'}</Tag>
      <Tag color={STATUS_COLORS[status] || 'default'} style={{ margin: 0 }}>
        {status}
      </Tag>
    </Space>
  )
}
