import { Space, Typography } from 'antd'
import { UsergroupAddOutlined } from '@ant-design/icons'

const { Text } = Typography

export default function PeopleCountCell({ children, onClick }) {
  const content = (
    <Space size={6} align="center">
      <UsergroupAddOutlined />
      <Text>{children}</Text>
    </Space>
  )

  if (onClick) {
    return (
      <span style={{ cursor: 'pointer' }} onClick={onClick}>
        {content}
      </span>
    )
  }

  return content
}
