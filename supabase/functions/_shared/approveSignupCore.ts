// @ts-nocheck
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { sendApprovalEmailForUser } from './approvalEmail.ts'
import { rollbackNewTeam, seedTeamPortfolio } from './seedTeamPortfolio.ts'
import { updateSignupSlackApproved, updateSignupSlackFailed } from './slackSignup.ts'

const DEFAULT_PLAN_ID = 'trial'
const TRIAL_DAYS = 14
const DEFAULT_SOLUTION = {
  solutions: [{ key: 1, description: '', goodFit: '', badFit: '' }],
}

const USER_SELECT =
  'user_id, org_id, email, full_name, first_name, last_name, user_verified, access_enabled, email_verified, email_verified_at, onboarding_complete, created_at'

function defaultTrialEndsAt() {
  const ends = new Date()
  ends.setUTCDate(ends.getUTCDate() + TRIAL_DAYS)
  return ends.toISOString()
}

async function createTeamForUser(admin: SupabaseClient, org, _user) {
  const { data, error } = await admin
    .from('automatisor_team')
    .insert({
      org_id: org.org_id,
      name: 'Default',
      solution: DEFAULT_SOLUTION,
      note: [],
      note_comments: [],
      plan_id: DEFAULT_PLAN_ID,
      plan_overrides: {},
      trial_ends_at: defaultTrialEndsAt(),
    })
    .select('team_id, name')
    .single()
  if (error) throw new Error(`Failed to create team: ${error.message}`)
  return data
}

async function ensureTeamMembership(admin: SupabaseClient, user, teamId, orgId) {
  const { data: existing, error: existingErr } = await admin
    .from('automatisor_team_member')
    .select('user_id')
    .eq('team_id', teamId)
    .eq('user_id', user.user_id)
    .maybeSingle()
  if (existingErr) throw new Error(`Failed to check team membership: ${existingErr.message}`)
  if (existing) return

  const payload = {
    team_id: teamId,
    user_id: user.user_id,
    org_id: orgId,
    role: 'admin',
  }
  let { error } = await admin.from('automatisor_team_member').insert(payload)
  if (error && /org_id/i.test(error.message)) {
    ;({ error } = await admin.from('automatisor_team_member').insert({
      team_id: teamId,
      user_id: user.user_id,
      role: 'admin',
    }))
  }
  if (error) throw new Error(`Failed to assign team: ${error.message}`)
}

async function userHasTeam(admin: SupabaseClient, userId: string) {
  const { data, error } = await admin
    .from('automatisor_team_member')
    .select('team_id')
    .eq('user_id', userId)
    .limit(1)
    .maybeSingle()
  if (error) throw new Error(`Failed to check existing team: ${error.message}`)
  return Boolean(data?.team_id)
}

export type ApproveSignupOptions = {
  redirectTo?: string
  approvedVia?: 'app' | 'slack'
  approvedByLabel?: string
  /** When true and user already approved, resend approval email. Default false. */
  resendEmailIfAlreadyApproved?: boolean
}

/**
 * Server-side signup approval — idempotent; concurrent callers only one sends email.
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
        await sendApprovalEmailForUser(admin, { userId: uid, redirectTo: options.redirectTo })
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

  // Atomic claim — only one concurrent approve proceeds past here.
  const { data: claimed, error: claimErr } = await admin
    .from('automatisor_user')
    .update({
      access_enabled: true,
      onboarding_complete: false,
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

  const { data: org, error: orgErr } = await admin
    .from('automatisor_org')
    .select('org_id, company_name, company_domain')
    .eq('org_id', claimed.org_id)
    .single()
  if (orgErr) throw new Error(`Failed to load organization: ${orgErr.message}`)

  let teamIdForRollback = null
  try {
    const hasTeam = await userHasTeam(admin, uid)
    if (!hasTeam) {
      const created = await createTeamForUser(admin, org, claimed)
      teamIdForRollback = created.team_id
      await ensureTeamMembership(admin, claimed, created.team_id, org.org_id)
      await seedTeamPortfolio(admin, created.team_id)
    }
  } catch (err) {
    if (teamIdForRollback) {
      await rollbackNewTeam(admin, teamIdForRollback, uid).catch((rollbackErr) => {
        console.warn('[approve] Rollback after seed error:', rollbackErr?.message || rollbackErr)
      })
    }
    await admin
      .from('automatisor_user')
      .update({
        access_enabled: false,
        updated_at: new Date().toISOString(),
      })
      .eq('user_id', uid)
      .eq('access_enabled', true)
    await updateSignupSlackFailed(admin, uid)
    throw new Error(err?.message || 'Failed to seed the default portfolio.')
  }

  await updateSignupSlackApproved(admin, uid, options.approvedByLabel)

  try {
    await sendApprovalEmailForUser(admin, { userId: uid, redirectTo: options.redirectTo })
  } catch (err) {
    return {
      user: claimed,
      alreadyApproved: false,
      emailWarning: err instanceof Error ? err.message : 'Failed to send approval email.',
    }
  }

  return { user: claimed, alreadyApproved: false }
}
