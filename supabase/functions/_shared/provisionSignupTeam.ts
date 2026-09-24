// @ts-nocheck
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { rollbackNewTeam, seedTeamPortfolio } from './seedTeamPortfolio.ts'

const DEFAULT_PLAN_ID = 'trial'
const TRIAL_DAYS = 14
const DEFAULT_SOLUTION = {
  solutions: [{ key: 1, description: '', goodFit: '', badFit: '' }],
}

function defaultTrialEndsAt() {
  const ends = new Date()
  ends.setUTCDate(ends.getUTCDate() + TRIAL_DAYS)
  return ends.toISOString()
}

async function createTeamForUser(admin: SupabaseClient, org: { org_id: string }) {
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

async function ensureTeamMembership(
  admin: SupabaseClient,
  user: { user_id: string },
  teamId: string,
  orgId: string,
) {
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

export async function userHasTeam(admin: SupabaseClient, userId: string) {
  const { data, error } = await admin
    .from('automatisor_team_member')
    .select('team_id')
    .eq('user_id', userId)
    .limit(1)
    .maybeSingle()
  if (error) throw new Error(`Failed to check existing team: ${error.message}`)
  return Boolean(data?.team_id)
}

/**
 * Idempotent: create Default team + seed portfolio for a signup user (same org, new team).
 * Does not change access_enabled.
 */
export async function provisionSignupTeamForUser(admin: SupabaseClient, userId: string) {
  const uid = String(userId || '').trim()
  if (!uid) throw new Error('userId is required.')

  const { data: user, error: userErr } = await admin
    .from('automatisor_user')
    .select('user_id, org_id, email, email_verified, access_enabled')
    .eq('user_id', uid)
    .single()
  if (userErr || !user) throw new Error('User not found.')

  if (await userHasTeam(admin, uid)) {
    return { user, teamProvisioned: false, alreadyHadTeam: true }
  }

  const { data: org, error: orgErr } = await admin
    .from('automatisor_org')
    .select('org_id, company_name, company_domain')
    .eq('org_id', user.org_id)
    .single()
  if (orgErr) throw new Error(`Failed to load organization: ${orgErr.message}`)

  let teamIdForRollback: string | null = null
  try {
    const created = await createTeamForUser(admin, org)
    teamIdForRollback = created.team_id
    await ensureTeamMembership(admin, user, created.team_id, org.org_id)
    await seedTeamPortfolio(admin, created.team_id)
  } catch (err) {
    if (teamIdForRollback) {
      await rollbackNewTeam(admin, teamIdForRollback, uid).catch((rollbackErr) => {
        console.warn('[provision] Rollback after seed error:', rollbackErr?.message || rollbackErr)
      })
    }
    throw new Error(err instanceof Error ? err.message : 'Failed to seed the default portfolio.')
  }

  return { user, teamProvisioned: true, alreadyHadTeam: false }
}
