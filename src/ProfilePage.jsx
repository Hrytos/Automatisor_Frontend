import { Typography, Descriptions, Button } from 'antd'
import { LogoutOutlined } from '@ant-design/icons'
import { signOut } from './api/auth.js'

const { Title } = Typography

const profile = {
  name: 'Krishna R',
  email: 'krishna@automatisor.com',
  company: 'Automatisor',
  team: 'Sales',
}

function ProfilePage() {
  const handleLogout = () => {
    signOut().catch((err) => console.error('Failed to log out', err))
  }

  return (
    <div>
      <Title level={1} style={{ marginBottom: 24 }}>
        Profile
      </Title>
      <Descriptions column={1} size="middle" bordered style={{ maxWidth: 480 }} styles={{ label: { width: 160 } }}>
        <Descriptions.Item label="Name">{profile.name}</Descriptions.Item>
        <Descriptions.Item label="Email">{profile.email}</Descriptions.Item>
        <Descriptions.Item label="Company">{profile.company}</Descriptions.Item>
        <Descriptions.Item label="Team">{profile.team}</Descriptions.Item>
      </Descriptions>
      <Button danger icon={<LogoutOutlined />} onClick={handleLogout} style={{ marginTop: 24 }}>
        Log out
      </Button>
    </div>
  )
}

export default ProfilePage
