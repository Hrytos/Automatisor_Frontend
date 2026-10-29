import { useEffect, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { Alert, Modal, Typography } from 'antd'
import { SwapOutlined } from '@ant-design/icons'
import { provisionSignupTeam } from './api/signup.js'
import { signOut } from './api/auth.js'
import { PATH } from './appRoutes.js'
import { clearTeamInviteToken, previewTeamInvite } from './lib/teamInvite.js'
import { clearTeamIdCache } from './lib/teamId.js'
import { clearTeamPlanContextCache } from './plans/resolveTeamPlan.js'
import { clearProcessingEligibilityCache } from './plans/processingEligibility.js'
import { brandNavy } from './tagStyles.js'

const { Text, Paragraph } = Typography

/**
 * A signed-in user opened a team invite link (?invite=). They already have an account, so there is
 * no signup: confirm, then move them to the invited team.
 */
function TeamInviteSwitchModal({ sessionEmail }) {
  const location = useLocation()
  const navigate = useNavigate()
  const token = new URLSearchParams(location.search).get('invite')?.trim() || ''
  const [preview, setPreview] = useState(null)
  const [state, setState] = useState('idle') // idle | loading | ready | invalid
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!token) {
      setState('idle')
      return undefined
    }
    let cancelled = false
    setState('loading')
    setError('')
    previewTeamInvite(token)
      .then((row) => {
        if (cancelled) return
        if (!row || row.expired) {
          setState('invalid')
          return
        }
        setPreview(row)
        setState('ready')
      })
      .catch(() => {
        if (!cancelled) setState('invalid')
      })
    return () => {
      cancelled = true
    }
  }, [token])

  if (!token || state === 'idle' || state === 'loading') return null

  const close = () => {
    if (busy) return
    clearTeamInviteToken()
    const params = new URLSearchParams(location.search)
    params.delete('invite')
    const search = params.toString()
    navigate({ pathname: location.pathname, search: search ? `?${search}` : '' }, { replace: true })
  }

  if (state === 'invalid') {
    return (
      <Modal open title="Invite not available" onCancel={close} onOk={close} cancelButtonProps={{ style: { display: 'none' } }} okText="Close">
        <Paragraph style={{ marginBottom: 0 }}>This invite link is invalid or has expired. Ask your admin to send a new one.</Paragraph>
      </Modal>
    )
  }

  const invitedEmail = String(preview?.email || '').trim().toLowerCase()
  const currentEmail = String(sessionEmail || '').trim().toLowerCase()
  const teamLabel = preview?.team_name || 'the invited team'
  const orgLabel = preview?.org_name || 'its organization'

  if (invitedEmail && currentEmail && invitedEmail !== currentEmail) {
    const handleSignOut = async () => {
      setBusy(true)
      try {
        await signOut()
      } catch (err) {
        console.error('Failed to sign out', err)
      }
      window.location.assign(`/signup?invite=${encodeURIComponent(token)}`)
    }
    return (
      <Modal
        open
        title="This invite is for another account"
        onCancel={close}
        onOk={handleSignOut}
        okText="Sign out and continue"
        confirmLoading={busy}
      >
        <Paragraph>
          This invite was sent to <Text strong>{invitedEmail}</Text>, but you are signed in as{' '}
          <Text strong>{currentEmail}</Text>.
        </Paragraph>
        <Paragraph style={{ marginBottom: 0 }}>Sign out to continue with the invited account.</Paragraph>
      </Modal>
    )
  }

  const handleSwitch = async () => {
    setBusy(true)
    setError('')
    try {
      await provisionSignupTeam({ inviteToken: token })
      clearTeamInviteToken()
      clearTeamIdCache()
      clearTeamPlanContextCache()
      clearProcessingEligibilityCache()
      // Many caches are keyed by team. A full reload is the reliable way to reset them all.
      window.location.assign(PATH.qualify)
    } catch (err) {
      setError(err.message || 'Could not switch teams.')
      setBusy(false)
    }
  }

  return (
    <Modal
      open
      title={
        <span style={{ color: brandNavy }}>
          <SwapOutlined style={{ marginRight: 8 }} />
          Switch to {teamLabel}?
        </span>
      }
      onCancel={close}
      onOk={handleSwitch}
      okText="Switch team"
      confirmLoading={busy}
      maskClosable={!busy}
    >
      <Paragraph>
        You have been invited to <Text strong>{teamLabel}</Text> at <Text strong>{orgLabel}</Text>. You already have an
        account, so there is nothing to sign up for.
      </Paragraph>
      <Paragraph style={{ marginBottom: 0 }}>
        Switching moves you to that team. You will leave your current team, and its chats, facilities and campaigns will
        no longer be visible to you.
      </Paragraph>
      {error ? <Alert type="error" showIcon title={error} style={{ marginTop: 12 }} /> : null}
    </Modal>
  )
}

export default TeamInviteSwitchModal
