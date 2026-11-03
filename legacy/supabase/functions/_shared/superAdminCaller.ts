// @ts-nocheck
import type { SupabaseClient, User } from 'npm:@supabase/supabase-js@2'
import { isSuperAdminUserId } from './superAdminAllowlist.ts'

/** Resolve Automatisor user_id when JWT auth.uid() may differ from automatisor_user.user_id. */
export async function resolveSuperAdminAbmUserId(
  admin: SupabaseClient,
  caller: User,
): Promise<string | null> {
  if (isSuperAdminUserId(caller.id)) return caller.id

  const email = String(caller.email || '').trim().toLowerCase()
  if (!email) return null

  const { data: abmRow } = await admin
    .from('automatisor_user')
    .select('user_id')
    .ilike('email', email)
    .order('created_at', { ascending: true })
    .limit(1)
    .maybeSingle()

  return isSuperAdminUserId(abmRow?.user_id) ? String(abmRow.user_id) : null
}

export async function assertSuperAdmin(
  admin: SupabaseClient,
  caller: User,
): Promise<string> {
  const userId = await resolveSuperAdminAbmUserId(admin, caller)
  if (!userId) throw new ForbiddenError()
  return userId
}

export class ForbiddenError extends Error {
  constructor() {
    super('Forbidden.')
    this.name = 'ForbiddenError'
  }
}
