import { Space, Typography } from 'antd'
import { UsergroupAddOutlined } from '@ant-design/icons'

const { Text } = Typography

export default function PeopleCountCell({ children, onClick, icon: Icon = UsergroupAddOutlined }) {
  const content = (
    <Space size={6} align="center">
      <Icon />
      <Text>{children}</Text>
    </Space>
  )

  if (onClick) {
    return (
      <button
        type="button"
        onClick={onClick}
        style={{
          cursor: 'pointer',
          border: 'none',
          background: 'none',
          padding: 0,
          font: 'inherit',
        }}
      >
        {content}
      </button>
    )
  }

  return content
}
