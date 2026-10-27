// @ts-nocheck
import { createClient } from 'npm:@supabase/supabase-js@2'
import { provisionSignupTeamForUser } from '../_shared/provisionSignupTeam.ts'
import { fulfillPendingTeamInviteForEmail } from '../_shared/teamInviteFulfill.ts'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }

  try {
    const authHeader = req.headers.get('Authorization') || ''
    const supabaseUrl = Deno.env.get('SUPABASE_URL')
    const anonKey = Deno.env.get('SUPABASE_ANON_KEY')
    const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
    if (!supabaseUrl || !anonKey || !serviceKey) {
      throw new Error('Supabase environment is not configured on this function.')
    }

    const callerClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: authHeader } },
    })
    const {
      data: { user: caller },
      error: callerErr,
    } = await callerClient.auth.getUser()
    if (callerErr || !caller?.email) {
      return json({ error: 'Not signed in.' }, 401)
    }

    const admin = createClient(supabaseUrl, serviceKey)
    const email = String(caller.email).trim().toLowerCase()

    const { data: row, error: rowErr } = await admin
      .from('automatisor_user')
      .select('user_id, email_verified')
      .ilike('email', email)
      .order('created_at', { ascending: true })
      .limit(1)
      .maybeSingle()
    if (rowErr || !row) {
      return json({ error: 'No Automatisor account for this login.' }, 404)
    }
    if (!row.email_verified) {
      return json({ error: 'Confirm your email before workspace setup.' }, 403)
    }

    const body = await req.json().catch(() => ({}))
    const inviteToken = String(body.inviteToken || body.invite_token || '').trim()
    if (inviteToken) {
      const { error: redeemErr } = await admin.rpc('redeem_team_invite', {
        p_token: inviteToken,
        p_email: email,
      })
      if (redeemErr) {
        throw new Error(redeemErr.message || 'Failed to join invited team.')
      }
      return json({
        ok: true,
        teamProvisioned: false,
        alreadyHadTeam: false,
        teamInviteRedeemed: true,
      })
    }

    if (await fulfillPendingTeamInviteForEmail(admin, email)) {
      return json({
        ok: true,
        teamProvisioned: false,
        alreadyHadTeam: false,
        teamInviteRedeemed: true,
      })
    }

    const result = await provisionSignupTeamForUser(admin, row.user_id)
    return json({
      ok: true,
      teamProvisioned: result.teamProvisioned,
      alreadyHadTeam: result.alreadyHadTeam,
    })
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to provision team.'
    console.error('[provision-signup-team]', message)
    return json({ error: message }, 500)
  }
})

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })
}
