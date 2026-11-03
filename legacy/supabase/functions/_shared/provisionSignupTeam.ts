// @ts-nocheck
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { rollbackNewTeam, seedTeamPortfolio } from './seedTeamPortfolio.ts'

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

async function claimSignupTeam(admin: SupabaseClient, user: { user_id: string; org_id: string }) {
  const { data, error } = await admin.rpc('claim_signup_team', {
    p_user_id: user.user_id,
    p_org_id: user.org_id,
  })
  if (error) {
    throw new Error(
      `Failed to claim signup team: ${error.message}. Run scripts/migrate_signup_team_claim.sql in Supabase.`,
    )
  }
  const claim = data && typeof data === 'object' ? data : null
  if (!claim?.team_id) throw new Error('Signup team claim did not return a team.')
  return {
    teamId: String(claim.team_id),
    created: Boolean(claim.created),
  }
}

async function provisionTeamBody(
  admin: SupabaseClient,
  user: { user_id: string; org_id: string },
  uid: string,
) {
  const claim = await claimSignupTeam(admin, user)
  if (!claim.created) {
    return { teamProvisioned: false, alreadyHadTeam: true as const }
  }

  try {
    await seedTeamPortfolio(admin, claim.teamId)
  } catch (err) {
    await rollbackNewTeam(admin, claim.teamId, uid).catch((rollbackErr) => {
      console.warn('[provision] Rollback after seed error:', rollbackErr?.message || rollbackErr)
    })
    throw new Error(err instanceof Error ? err.message : 'Failed to seed the default portfolio.')
  }

  return { teamProvisioned: true, alreadyHadTeam: false as const }
}

/**
 * Idempotent: one Default team per user. A second overlapping call returns the team
 * claim_signup_team already created. Does not change access_enabled.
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
  if (!user.org_id) throw new Error('User has no organization.')

  if (await userHasTeam(admin, uid)) {
    return { user, teamProvisioned: false, alreadyHadTeam: true }
  }

  const result = await provisionTeamBody(admin, user, uid)
  return { user, ...result }
}
