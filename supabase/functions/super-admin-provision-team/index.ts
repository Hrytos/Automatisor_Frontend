// @ts-nocheck
import { createClient } from 'npm:@supabase/supabase-js@2'
import { isSuperAdminUserId } from '../_shared/superAdminAllowlist.ts'
import { rollbackNewTeam, seedTeamPortfolio } from '../_shared/seedTeamPortfolio.ts'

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

    let allowed = isSuperAdminUserId(caller.id)
    if (!allowed && caller.email) {
      const email = String(caller.email).trim().toLowerCase()
      const { data: abmRow } = await admin
        .from('automatisor_user')
        .select('user_id')
        .ilike('email', email)
        .order('created_at', { ascending: true })
        .limit(1)
        .maybeSingle()
      allowed = isSuperAdminUserId(abmRow?.user_id)
    }
    if (!allowed) {
      return json({ error: 'Forbidden.' }, 403)
    }

    let body: Record<string, unknown> = {}
    try {
      body = await req.json()
    } catch {
      body = {}
    }

    const companyDomain = String(body.companyDomain || body.company_domain || '').trim()
    const companyName = String(body.companyName || body.company_name || '').trim()
    const teamName = String(body.teamName || body.team_name || 'Default').trim() || 'Default'

    if (!companyDomain) {
      return json({ error: 'Company domain is required.' }, 400)
    }

    const { data: provisioned, error: rpcErr } = await callerClient.rpc('super_admin_provision_org_team', {
      p_company_domain: companyDomain,
      p_company_name: companyName || null,
      p_team_name: teamName,
    })
    if (rpcErr) {
      throw new Error(rpcErr.message || 'Failed to provision organization.')
    }

    const result = provisioned && typeof provisioned === 'object' ? provisioned : null
    if (!result?.team_id || !result?.org_id) {
      throw new Error('Provision did not return a workspace.')
    }

    let portfolioSeeded = false
    if (result.team_created) {
      try {
        await seedTeamPortfolio(admin, String(result.team_id))
        portfolioSeeded = true
      } catch (seedErr) {
        await rollbackNewTeam(admin, String(result.team_id), null).catch((rollbackErr) => {
          console.warn('[super-admin-provision-team] Rollback after seed error:', rollbackErr?.message || rollbackErr)
        })
        throw seedErr
      }
    }

    return json({
      ok: true,
      org_id: result.org_id,
      company_name: result.company_name,
      company_domain: result.company_domain,
      team_id: result.team_id,
      team_name: result.team_name,
      org_created: Boolean(result.org_created),
      team_created: Boolean(result.team_created),
      portfolio_seeded: portfolioSeeded,
    })
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to provision workspace.'
    console.error('[super-admin-provision-team]', message)
    return json({ error: message }, 500)
  }
})

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })
}
