// @ts-nocheck
import { createClient } from 'npm:@supabase/supabase-js@2'
import { assertSuperAdmin, ForbiddenError } from '../_shared/superAdminCaller.ts'
import { sendTeamInviteEmail } from '../_shared/teamInviteEmail.ts'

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

    const admin = createClient(supabaseUrl, serviceKey)
    const callerClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: authHeader } },
    })
    const {
      data: { user: caller },
      error: callerErr,
    } = await callerClient.auth.getUser()
    if (callerErr || !caller?.id) {
      return json({ error: 'Not signed in.' }, 401)
    }

    await assertSuperAdmin(admin, caller)

    const body = await req.json().catch(() => ({}))
    const teamId = String(body.teamId || body.team_id || '').trim()
    const email = String(body.email || '').trim().toLowerCase()
    if (!teamId || !email) {
      return json({ error: 'teamId and email are required.' }, 400)
    }

    const { data: upserted, error: rpcErr } = await callerClient.rpc('super_admin_upsert_team_invite', {
      p_team_id: teamId,
      p_email: email,
    })
    if (rpcErr) throw new Error(rpcErr.message || 'Failed to create invite.')

    const token = upserted && typeof upserted === 'object' ? String(upserted.token || '') : ''
    if (!token) throw new Error('Invite token was not returned.')

    const { data: team } = await admin
      .from('automatisor_team')
      .select('name, org_id')
      .eq('team_id', teamId)
      .maybeSingle()

    let orgName = ''
    if (team?.org_id) {
      const { data: org } = await admin
        .from('automatisor_org')
        .select('company_name')
        .eq('org_id', team.org_id)
        .maybeSingle()
      orgName = String(org?.company_name || '')
    }

    const appUrl = (Deno.env.get('APP_URL') || 'https://app.automatisor.com').replace(/\/$/, '')
    const signupUrl = `${appUrl}/signup?invite=${encodeURIComponent(token)}`

    const { data: existingRow } = await admin
      .from('automatisor_user')
      .select('user_id')
      .ilike('email', email)
      .limit(1)
      .maybeSingle()

    try {
      await sendTeamInviteEmail({
        toEmail: email,
        signupUrl,
        teamName: String(team?.name || ''),
        orgName,
        existingUser: Boolean(existingRow?.user_id),
      })
    } catch (mailErr) {
      const mailMessage = mailErr instanceof Error ? mailErr.message : 'Email send failed.'
      throw new Error(
        `${mailMessage} Set SES_SMTP_USER and SES_SMTP_PASSWORD on this edge function (same as approval email).`,
      )
    }

    return json({ ok: true, email, team_id: teamId })
  } catch (err) {
    if (err instanceof ForbiddenError) {
      return json({ error: err.message }, 403)
    }
    const message = err instanceof Error ? err.message : 'Failed to send team invite.'
    console.error('[super-admin-team-invite]', message)
    return json({ error: message }, 500)
  }
})

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })
}
