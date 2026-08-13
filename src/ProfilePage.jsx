import { useEffect, useState } from 'react'
import { Typography, Descriptions, Button, Spin, Alert } from 'antd'
import { LogoutOutlined } from '@ant-design/icons'
import { signOut } from './api/auth.js'
import { getCurrentAbmUser } from './lib/abmUser.js'
import { getTeamId } from './lib/teamId.js'
import { supabase } from './lib/supabaseClient.js'

const { Title } = Typography

function ProfilePage() {
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [profile, setProfile] = useState(null)

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        const user = await getCurrentAbmUser()
        const teamId = await getTeamId()
        const [{ data: org }, { data: team }] = await Promise.all([
          supabase.from('automatisor_org').select('company_name, company_domain').eq('org_id', user.org_id).maybeSingle(),
          supabase.from('automatisor_team').select('name').eq('team_id', teamId).maybeSingle(),
        ])
        if (cancelled) return
        setProfile({
          name: user.full_name || [user.first_name, user.last_name].filter(Boolean).join(' ') || '—',
          email: user.email,
          company: org?.company_name || '—',
          team: team?.name || '—',
        })
      } catch (err) {
        if (!cancelled) setError(err.message || 'Failed to load profile')
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [])

  const handleLogout = () => {
    signOut().catch((err) => console.error('Failed to log out', err))
  }

  if (loading) {
    return (
      <div style={{ display: 'flex', justifyContent: 'center', padding: 48 }}>
        <Spin />
      </div>
    )
  }

  return (
    <div>
      <Title level={1} style={{ marginBottom: 24 }}>
        Profile
      </Title>
      {error && <Alert type="error" showIcon title={error} style={{ marginBottom: 16 }} />}
      {profile && (
        <Descriptions column={1} size="middle" bordered style={{ maxWidth: 480 }} styles={{ label: { width: 160 } }}>
          <Descriptions.Item label="Name">{profile.name}</Descriptions.Item>
          <Descriptions.Item label="Email">{profile.email}</Descriptions.Item>
          <Descriptions.Item label="Company">{profile.company}</Descriptions.Item>
          <Descriptions.Item label="Team">{profile.team}</Descriptions.Item>
        </Descriptions>
      )}
      <Button danger icon={<LogoutOutlined />} onClick={handleLogout} style={{ marginTop: 24 }}>
        Log out
      </Button>
    </div>
  )
}

export default ProfilePage
