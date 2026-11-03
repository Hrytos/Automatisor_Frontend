// @ts-nocheck
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'

/** Join invited team when a pending row exists for this email (service role). */
export async function fulfillPendingTeamInviteForEmail(
  admin: SupabaseClient,
  email: string,
): Promise<boolean> {
  const normalized = String(email || '').trim().toLowerCase()
  if (!normalized) return false

  const { data, error } = await admin.rpc('fulfill_pending_team_invite_for_email', {
    p_email: normalized,
  })
  if (error) {
    throw new Error(error.message || 'Failed to fulfill team invite.')
  }
  return Boolean(data && typeof data === 'object' && data.team_id)
}
