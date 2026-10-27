// @ts-nocheck
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { sendAccessEnabledEmailForUser, sendApprovalEmailForUser } from './approvalEmail.ts'
import { provisionSignupTeamForUser, userHasTeam } from './provisionSignupTeam.ts'
import { fulfillPendingTeamInviteForEmail } from './teamInviteFulfill.ts'
import { updateSignupSlackApproved, updateSignupSlackFailed } from './slackSignup.ts'

const USER_SELECT =
  'user_id, org_id, email, full_name, first_name, last_name, user_verified, access_enabled, email_verified, email_verified_at, created_at, signup_policies_ack'

export function isLegacyPasswordSignup(user: {
  email_verified?: boolean
  signup_policies_ack?: boolean
}) {
  if (user.email_verified) return false
  return !user.signup_policies_ack
}

export type ApproveSignupOptions = {
  redirectTo?: string
  approvedVia?: 'app' | 'slack'
  approvedByLabel?: string
  /** When true and user already approved, resend legacy set-password email. Default false. */
  resendEmailIfAlreadyApproved?: boolean
}

/**
 * Server-side signup approval — enables app access (access_enabled).
 * Team is normally provisioned on email confirm; legacy signups get team + set-password email here.
 */
export async function approveSignupRequestCore(
  admin: SupabaseClient,
  userId: string,
  options: ApproveSignupOptions = {},
) {
  const uid = String(userId || '').trim()
  if (!uid) throw new Error('userId is required.')

  const { data: user, error: userErr } = await admin
    .from('automatisor_user')
    .select(USER_SELECT)
    .eq('user_id', uid)
    .single()
  if (userErr) throw new Error(`Failed to load user: ${userErr.message}`)

  if (user.access_enabled) {
    if (options.resendEmailIfAlreadyApproved) {
      try {
        if (isLegacyPasswordSignup(user)) {
          await sendApprovalEmailForUser(admin, { userId: uid, redirectTo: options.redirectTo })
        } else {
          await sendAccessEnabledEmailForUser(admin, { userId: uid, redirectTo: options.redirectTo })
        }
      } catch (err) {
        return {
          user,
          alreadyApproved: true,
          emailWarning: err instanceof Error ? err.message : 'Failed to send email.',
        }
      }
    }
    await updateSignupSlackApproved(admin, uid, options.approvedByLabel)
    return { user, alreadyApproved: true }
  }

  const { data: claimed, error: claimErr } = await admin
    .from('automatisor_user')
    .update({
      access_enabled: true,
      updated_at: new Date().toISOString(),
    })
    .eq('user_id', uid)
    .eq('access_enabled', false)
    .select(USER_SELECT)
    .maybeSingle()
  if (claimErr) throw new Error(`Failed to enable access: ${claimErr.message}`)

  if (!claimed) {
    const { data: again, error: againErr } = await admin
      .from('automatisor_user')
      .select(USER_SELECT)
      .eq('user_id', uid)
      .single()
    if (againErr) throw new Error(`Failed to load user: ${againErr.message}`)
    await updateSignupSlackApproved(admin, uid, options.approvedByLabel)
    return { user: again, alreadyApproved: true }
  }

  const legacySignup = isLegacyPasswordSignup(claimed)

  try {
    if (!(await userHasTeam(admin, uid))) {
      const inviteEmail = String(claimed.email || '').trim().toLowerCase()
      if (!(await fulfillPendingTeamInviteForEmail(admin, inviteEmail))) {
        await provisionSignupTeamForUser(admin, uid)
      }
    }
  } catch (err) {
    await admin
      .from('automatisor_user')
      .update({
        access_enabled: false,
        updated_at: new Date().toISOString(),
      })
      .eq('user_id', uid)
      .eq('access_enabled', true)
    await updateSignupSlackFailed(admin, uid)
    throw new Error(err instanceof Error ? err.message : 'Failed to seed the default portfolio.')
  }

  await updateSignupSlackApproved(admin, uid, options.approvedByLabel)

  try {
    if (legacySignup) {
      await sendApprovalEmailForUser(admin, { userId: uid, redirectTo: options.redirectTo })
    } else {
      await sendAccessEnabledEmailForUser(admin, { userId: uid, redirectTo: options.redirectTo })
    }
  } catch (err) {
    return {
      user: claimed,
      alreadyApproved: false,
      emailWarning: err instanceof Error ? err.message : 'Failed to send approval email.',
    }
  }

  return { user: claimed, alreadyApproved: false }
}
