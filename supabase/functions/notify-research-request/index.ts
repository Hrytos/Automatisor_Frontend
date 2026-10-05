// @ts-nocheck
import { createClient } from 'npm:@supabase/supabase-js@2'
import { postResearchSlack } from '../_shared/researchSlack.ts'
import { syncResearchAsana } from '../_shared/researchAsana.ts'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

const SUPER_ADMIN_USER_IDS = new Set([
  'dcc21c7d-904c-4785-8cee-df67e9c289d8',
  '28228e5a-d897-4621-9dc7-68cba1dc685b',
  'e42c0ffd-44a1-4404-a37e-2ecd340af7ae',
])

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })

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
    if (callerErr || !caller) return json({ error: 'Not signed in.' }, 401)

    const admin = createClient(supabaseUrl, serviceKey)
    const { data: callerRow, error: callerRowErr } = await admin
      .from('automatisor_user')
      .select('user_id, email, full_name, first_name, last_name')
      .ilike('email', caller.email || '')
      .limit(1)
      .maybeSingle()
    if (callerRowErr || !callerRow) return json({ error: 'Automatisor user not found.' }, 404)

    const body = await req.json().catch(() => ({}))
    const teamId = String(body.teamId || '').trim()
    const accountId = String(body.accountId || '').trim()
    const siteId = String(body.siteId || '').trim() || null
    if (!teamId || !accountId) return json({ error: 'teamId and accountId are required.' }, 400)

    const allowed = await callerCanNotify(admin, callerRow.user_id, teamId)
    if (!allowed) return json({ error: 'Not allowed to notify for this team.' }, 403)

    const requesterName =
      callerRow.full_name ||
      [callerRow.first_name, callerRow.last_name].filter(Boolean).join(' ') ||
      callerRow.email
    const requester = callerRow.email ? `${requesterName} (${callerRow.email})` : requesterName

    const input = { teamId, accountId, siteId, requester }
    let asana = { skipped: true, reason: 'asana_failed' }
    try {
      asana = await syncResearchAsana(admin, input)
    } catch (err) {
      const message = err instanceof Error ? err.message : 'asana_failed'
      console.warn('[research-asana]', message)
      asana = { skipped: true, reason: message }
    }

    const slack = await postResearchSlack(admin, {
      ...input,
      asanaUrl: asana.url || null,
    })
    return json({ ok: true, slack, asana })
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to notify research request.'
    console.error('[notify-research-request]', message)
    return json({ error: message }, 500)
  }
})

async function callerCanNotify(admin, userId, teamId) {
  if (SUPER_ADMIN_USER_IDS.has(String(userId))) return true
  const { data, error } = await admin
    .from('automatisor_team_member')
    .select('team_id')
    .eq('user_id', userId)
    .eq('team_id', teamId)
    .maybeSingle()
  if (error) throw new Error(error.message)
  return Boolean(data?.team_id)
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })
}
