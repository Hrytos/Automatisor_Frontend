import { useEffect, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { Typography, Descriptions, Button, Spin, Alert, Space, Tag, Modal, Input, message } from 'antd'
import { EditOutlined, LogoutOutlined, ShareAltOutlined, SwapOutlined } from '@ant-design/icons'
import { signOut } from './api/auth.js'
import { getCurrentAbmUser, updateCurrentUserLocation } from './lib/abmUser.js'
import { userLocationError } from './lib/userLocation.js'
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
  const [city, setCity] = useState('')
  const [zipCode, setZipCode] = useState('')
  const [locationDraft, setLocationDraft] = useState({ city: '', zipCode: '' })
  const [locationOpen, setLocationOpen] = useState(false)
  const [locationSaving, setLocationSaving] = useState(false)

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
        setCity(user.city || '')
        setZipCode(user.zip_code || '')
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

  const openLocationEdit = () => {
    setLocationDraft({ city, zipCode })
    setLocationOpen(true)
  }

  // ?edit=location (the Market Watch "change your focus area" link) opens the City and ZIP editor.
  const { pathname, search } = useLocation()
  const navigate = useNavigate()
  useEffect(() => {
    if (loading || new URLSearchParams(search).get('edit') !== 'location') return
    setLocationDraft({ city, zipCode })
    setLocationOpen(true)
    navigate(pathname, { replace: true })
  }, [loading, search, pathname, navigate, city, zipCode])

  const handleSaveLocation = async () => {
    const locationError = userLocationError(locationDraft.city, locationDraft.zipCode)
    if (locationError) {
      message.error(locationError)
      return
    }
    setLocationSaving(true)
    try {
      const user = await updateCurrentUserLocation({
        city: locationDraft.city,
        zipCode: locationDraft.zipCode,
      })
      setCity(user?.city || locationDraft.city.trim())
      setZipCode(user?.zip_code || locationDraft.zipCode.trim())
      setLocationOpen(false)
      message.success('City and ZIP saved.')
    } catch (err) {
      message.error(err.message || 'Failed to save city and ZIP.')
    } finally {
      setLocationSaving(false)
    }
  }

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
          <Descriptions.Item label="Location">
            <Space size="small">
              <span>{[city, zipCode].filter(Boolean).join(', ') || '—'}</span>
              <Button
                type="text"
                size="small"
                icon={<EditOutlined />}
                aria-label="Edit city and ZIP code"
                onClick={openLocationEdit}
              />
            </Space>
          </Descriptions.Item>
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
        title="City and ZIP code"
        open={locationOpen}
        onCancel={() => {
          if (!locationSaving) setLocationOpen(false)
        }}
        onOk={handleSaveLocation}
        okText="Save"
        confirmLoading={locationSaving}
        destroyOnHidden
      >
        <Space direction="vertical" size="middle" style={{ width: '100%' }}>
          <Input
            placeholder="City"
            value={locationDraft.city}
            onChange={(e) => setLocationDraft((draft) => ({ ...draft, city: e.target.value }))}
          />
          <Input
            placeholder="ZIP code"
            autoComplete="postal-code"
            value={locationDraft.zipCode}
            onChange={(e) => setLocationDraft((draft) => ({ ...draft, zipCode: e.target.value }))}
            onPressEnter={handleSaveLocation}
          />
        </Space>
      </Modal>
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
