import { useEffect, useState } from 'react'
import { Typography, Descriptions, Button, Spin, Alert, Space, Tag } from 'antd'
import { LogoutOutlined, SwapOutlined } from '@ant-design/icons'
import { signOut } from './api/auth.js'
import { getCurrentAbmUser } from './lib/abmUser.js'
import { getTeamId } from './lib/teamId.js'
import { isSuperAdmin } from './lib/superAdmin.js'
import { getSelectedWorkspace } from './lib/workspaceContext.js'
import { supabase } from './lib/supabaseClient.js'
import { getTeamPlanContext } from './plans/index.js'

const { Title } = Typography

function ProfilePage({ onSwitchOrg, onOpenRequests }) {
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [profile, setProfile] = useState(null)
  const [superAdmin, setSuperAdmin] = useState(false)

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        const user = await getCurrentAbmUser()
        const teamId = await getTeamId()
        const workspace = getSelectedWorkspace()
        const orgId = workspace?.orgId || user.org_id
        const [{ data: org }, { data: team }, plan] = await Promise.all([
          supabase.from('automatisor_org').select('company_name, company_domain').eq('org_id', orgId).maybeSingle(),
          supabase.from('automatisor_team').select('name').eq('team_id', teamId).maybeSingle(),
          getTeamPlanContext(teamId),
        ])
        if (cancelled) return
        setSuperAdmin(isSuperAdmin(user.user_id))
        setProfile({
          name: user.full_name || [user.first_name, user.last_name].filter(Boolean).join(' ') || '—',
          email: user.email,
          company: org?.company_name || workspace?.orgName || '—',
          team: team?.name || workspace?.teamName || '—',
          planName: plan.planName || '—',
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
          <Descriptions.Item label="Plan">{profile.planName}</Descriptions.Item>
          {superAdmin && (
            <Descriptions.Item label="Access">
              <Tag color="purple">Super admin</Tag>
            </Descriptions.Item>
          )}
        </Descriptions>
      )}
      <Space style={{ marginTop: 24 }}>
        {superAdmin && (
          <>
            <Button onClick={onOpenRequests}>Users</Button>
            <Button icon={<SwapOutlined />} onClick={onSwitchOrg}>
              Switch organization
            </Button>
          </>
        )}
        <Button danger icon={<LogoutOutlined />} onClick={handleLogout}>
          Log out
        </Button>
      </Space>
    </div>
  )
}

export default ProfilePage
