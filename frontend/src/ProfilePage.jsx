import { useEffect, useState } from 'react'
import { Typography, Descriptions, Button, Spin, Alert, Space, Tag, Modal, Input, message } from 'antd'
import { LogoutOutlined, ShareAltOutlined, SwapOutlined } from '@ant-design/icons'
import { signOut } from './api/auth.js'
import { getCurrentAbmUser } from './lib/abmUser.js'
import { getTeamId } from './lib/teamId.js'
import { isSuperAdmin } from './lib/superAdmin.js'
import { getSelectedWorkspace } from './lib/workspaceContext.js'
import { apiPost } from './lib/apiClient.js'
import { getTeamPlanContext } from './plans/index.js'
import { sendTeamInviteForSuperAdmin } from './lib/teamInvite.js'

const { Title } = Typography

function trialRemainingLabel(status) {
  if (!status || status.kind !== 'active' || status.daysLeft == null) return ''
  if (status.daysLeft === 1) return '1 day remaining'
  return `${status.daysLeft} days remaining`
}

function ProfilePage({ onSwitchOrg, onOpenRequests }) {
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [profile, setProfile] = useState(null)
  const [superAdmin, setSuperAdmin] = useState(false)
  const [teamId, setTeamId] = useState('')
  const [inviteOpen, setInviteOpen] = useState(false)
  const [inviteEmail, setInviteEmail] = useState('')
  const [inviteSending, setInviteSending] = useState(false)

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        const user = await getCurrentAbmUser()
        const activeTeamId = await getTeamId()
        const workspace = getSelectedWorkspace()
        const orgId = workspace?.orgId || user.org_id
        const [{ org, team }, plan] = await Promise.all([
          apiPost('/workspace/get-profile-labels', { orgId, teamId: activeTeamId }),
          getTeamPlanContext(activeTeamId),
        ])
        if (cancelled) return
        setTeamId(activeTeamId || '')
        setSuperAdmin(isSuperAdmin(user.user_id))
        setProfile({
          name: user.full_name || [user.first_name, user.last_name].filter(Boolean).join(' ') || '—',
          email: user.email,
          company: org?.company_name || workspace?.orgName || '—',
          team: team?.name || workspace?.teamName || '—',
          planName: plan.planName || '—',
          trialRemaining: trialRemainingLabel(plan.trialStatus),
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

  const handleSendTeamInvite = async () => {
    const normalized = inviteEmail.trim().toLowerCase()
    if (!normalized || !normalized.includes('@')) {
      message.error('Enter a valid email.')
      return
    }
    if (!teamId) {
      message.error('No active team. Switch organization and pick a team first.')
      return
    }
    setInviteSending(true)
    try {
      await sendTeamInviteForSuperAdmin({ teamId, email: normalized })
      message.success(`Invite sent to ${normalized}`)
      setInviteOpen(false)
      setInviteEmail('')
    } catch (err) {
      message.error(err.message || 'Failed to send invite.')
    } finally {
      setInviteSending(false)
    }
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
          <Descriptions.Item label="Team">
            <Space size="small">
              <span>{profile.team}</span>
              {superAdmin && (
                <Button
                  type="text"
                  size="small"
                  icon={<ShareAltOutlined />}
                  aria-label="Invite team admin"
                  onClick={() => setInviteOpen(true)}
                />
              )}
            </Space>
          </Descriptions.Item>
          <Descriptions.Item label="Plan">
            <Space size={8}>
              <span>{profile.planName}</span>
              {profile.trialRemaining ? <Tag color="orange">{profile.trialRemaining}</Tag> : null}
            </Space>
          </Descriptions.Item>
          {superAdmin && (
            <Descriptions.Item label="Access">
              <Tag color="purple">Super admin</Tag>
            </Descriptions.Item>
          )}
        </Descriptions>
      )}
      <Modal
        title="Invite team admin"
        open={inviteOpen}
        onCancel={() => {
          if (!inviteSending) setInviteOpen(false)
        }}
        onOk={handleSendTeamInvite}
        okText="Send invite"
        confirmLoading={inviteSending}
        destroyOnHidden
      >
        <Typography.Paragraph type="secondary" style={{ marginBottom: 12 }}>
          They will complete signup and approval, then join <strong>{profile?.team || 'this team'}</strong> as an
          admin.
        </Typography.Paragraph>
        <Input
          type="email"
          placeholder="colleague@company.com"
          value={inviteEmail}
          onChange={(e) => setInviteEmail(e.target.value)}
          onPressEnter={handleSendTeamInvite}
        />
      </Modal>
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
