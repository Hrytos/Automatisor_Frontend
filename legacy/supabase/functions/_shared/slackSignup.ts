// @ts-nocheck
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'

const SIGNUP_APPROVE_ACTION_ID = 'signup_approve'

export type SignupCardStatus = 'pending' | 'approving' | 'approved' | 'failed'

export function isSlackSignupConfigured() {
  return Boolean(Deno.env.get('SLACK_BOT_TOKEN')?.trim() && Deno.env.get('SLACK_SIGNUP_CHANNEL_ID')?.trim())
}

export function signupBlocks({
  user,
  org,
  status,
  approvedBy,
}: {
  user: Record<string, unknown>
  org: Record<string, unknown> | null
  status: SignupCardStatus
  approvedBy?: string
}) {
  const name =
    user.full_name ||
    [user.first_name, user.last_name].filter(Boolean).join(' ') ||
    '—'

  const footnote = footnoteForStatus(status, user, approvedBy)

  const blocks: unknown[] = [
    {
      type: 'header',
      text: { type: 'plain_text', text: 'New Automatisor signup', emoji: true },
    },
    {
      type: 'section',
      fields: [
        { type: 'mrkdwn', text: `*Name:*\n${escapeMrkdwn(String(name))}` },
        { type: 'mrkdwn', text: `*Email:*\n${escapeMrkdwn(String(user.email || '—'))}` },
        { type: 'mrkdwn', text: `*Organization:*\n${escapeMrkdwn(String(org?.company_name || '—'))}` },
        { type: 'mrkdwn', text: `*Domain:*\n${escapeMrkdwn(String(org?.company_domain || '—'))}` },
      ],
    },
    {
      type: 'context',
      elements: [{ type: 'mrkdwn', text: footnote }],
    },
  ]

  if (status === 'pending') {
    blocks.push({
      type: 'actions',
      block_id: 'signup_actions',
      elements: [
        {
          type: 'button',
          action_id: SIGNUP_APPROVE_ACTION_ID,
          text: { type: 'plain_text', text: 'Approve', emoji: true },
          style: 'primary',
          value: String(user.user_id),
        },
      ],
    })
  }

  return blocks
}

function footnoteForStatus(status: SignupCardStatus, user: Record<string, unknown>, approvedBy?: string) {
  if (status === 'pending') {
    if (user.email_verified) {
      return '*Status:* Pending app approval · Email verified: yes'
    }
    return '*Status:* Pending · Confirm email sent'
  }
  if (status === 'approving') return '*Status:* Approving…'
  if (status === 'failed') {
    return '*Status:* Approval failed — approve from *Users* in the app'
  }
  const approved = `*Status:* App access enabled${approvedBy ? ` by ${approvedBy}` : ''}`
  if (user.email_verified) {
    return `${approved} · Email verified: yes`
  }
  return `${approved} · Email verified: no`
}

function escapeMrkdwn(value) {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

async function slackApi(method, body) {
  const token = Deno.env.get('SLACK_BOT_TOKEN')?.trim()
  if (!token) throw new Error('SLACK_BOT_TOKEN is not configured.')

  const res = await fetch(`https://slack.com/api/${method}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json; charset=utf-8',
    },
    body: JSON.stringify(body),
  })
  const data = await res.json()
  if (!data.ok) {
    throw new Error(data.error || `Slack ${method} failed`)
  }
  return data
}

async function loadUserOrg(admin: SupabaseClient, userId: string) {
  const { data: user, error: userErr } = await admin
    .from('automatisor_user')
    .select(
      'user_id, org_id, email, full_name, first_name, last_name, access_enabled, email_verified, user_verified, slack_signup_channel_id, slack_signup_message_ts',
    )
    .eq('user_id', userId)
    .single()
  if (userErr || !user) return { user: null, org: null }

  let org = null
  if (user.org_id) {
    const { data: orgRow } = await admin
      .from('automatisor_org')
      .select('org_id, company_name, company_domain')
      .eq('org_id', user.org_id)
      .maybeSingle()
    org = orgRow
  }
  return { user, org }
}

async function chatUpdateSignupCard(
  admin: SupabaseClient,
  userId: string,
  status: SignupCardStatus,
  approvedBy?: string,
  channelTs?: { channel: string; ts: string },
) {
  if (!isSlackSignupConfigured()) return { skipped: true, reason: 'slack_not_configured' }

  const { user, org } = await loadUserOrg(admin, userId)
  if (!user) return { skipped: true, reason: 'user_not_found' }

  const channel = channelTs?.channel || user.slack_signup_channel_id
  const ts = channelTs?.ts || user.slack_signup_message_ts
  if (!channel || !ts) return { skipped: true, reason: 'no_slack_message' }

  const fallback =
    status === 'approving'
      ? `Approving: ${user.email}`
      : status === 'failed'
        ? `Approval failed: ${user.email}`
        : status === 'approved'
          ? `Approved: ${user.email}`
          : `Signup: ${user.email}`

  try {
    await slackApi('chat.update', {
      channel,
      ts,
      text: fallback,
      blocks: signupBlocks({ user, org, status, approvedBy }),
    })
    return { ok: true }
  } catch (err) {
    console.warn('[slack] chat.update failed:', err instanceof Error ? err.message : err)
    return { skipped: true, reason: 'update_failed' }
  }
}

/** Post signup card and persist channel + ts on automatisor_user. Skips if ts already stored. */
export async function postSignupSlackNotification(admin: SupabaseClient, userId: string) {
  if (!isSlackSignupConfigured()) return { skipped: true, reason: 'slack_not_configured' }

  const { user, org } = await loadUserOrg(admin, userId)
  if (!user) throw new Error('User not found for Slack notification.')
  if (user.access_enabled) return { skipped: true, reason: 'already_approved' }
  if (user.slack_signup_message_ts) return { skipped: true, reason: 'already_posted' }

  const channel = Deno.env.get('SLACK_SIGNUP_CHANNEL_ID')!.trim()
  const post = await slackApi('chat.postMessage', {
    channel,
    text: `New signup: ${user.email}`,
    blocks: signupBlocks({ user, org, status: 'pending' }),
  })

  const { error: updateErr } = await admin
    .from('automatisor_user')
    .update({
      slack_signup_channel_id: post.channel,
      slack_signup_message_ts: post.ts,
      updated_at: new Date().toISOString(),
    })
    .eq('user_id', userId)
  if (updateErr) {
    console.warn('[slack] Failed to save message ts:', updateErr.message)
  }

  return { ok: true, channel: post.channel, ts: post.ts }
}

export async function updateSignupSlackApproving(
  admin: SupabaseClient,
  userId: string,
  channelTs?: { channel: string; ts: string },
) {
  return chatUpdateSignupCard(admin, userId, 'approving', undefined, channelTs)
}

export async function updateSignupSlackFailed(admin: SupabaseClient, userId: string) {
  return chatUpdateSignupCard(admin, userId, 'failed')
}

/** Update the stored signup card to approved (no new message). */
export async function updateSignupSlackApproved(
  admin: SupabaseClient,
  userId: string,
  approvedBy?: string,
) {
  return chatUpdateSignupCard(admin, userId, 'approved', approvedBy)
}

/** Refresh card from DB (e.g. after email_verified). */
export async function refreshSignupSlackCard(admin: SupabaseClient, userId: string) {
  const { user } = await loadUserOrg(admin, userId)
  if (!user?.access_enabled) return { skipped: true, reason: 'not_approved' }
  return chatUpdateSignupCard(admin, userId, 'approved')
}

export async function loadSignupCardContext(admin: SupabaseClient, userId: string) {
  return loadUserOrg(admin, userId)
}

export { SIGNUP_APPROVE_ACTION_ID }
