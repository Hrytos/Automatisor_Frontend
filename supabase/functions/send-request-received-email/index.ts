// @ts-nocheck
import { createClient } from 'npm:@supabase/supabase-js@2'
import { postSignupSlackNotification } from '../_shared/slackSignup.ts'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

/** Slack notify only — confirm email is sent by Supabase Auth (signUp + Confirm email ON). */
Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL')
    const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
    if (!supabaseUrl || !serviceKey) {
      throw new Error('Supabase environment is not configured on this function.')
    }

    const body = await req.json().catch(() => ({}))
    const email = String(body.email || '').trim().toLowerCase()
    if (!email) return json({ ok: true })

    const admin = createClient(supabaseUrl, serviceKey)
    const { data: user } = await admin
      .from('automatisor_user')
      .select('user_id, email, access_enabled, slack_signup_message_ts')
      .ilike('email', email)
      .order('created_at', { ascending: true })
      .limit(1)
      .maybeSingle()

    if (!user || user.access_enabled) return json({ ok: true })

    let slackWarning = ''
    try {
      await postSignupSlackNotification(admin, user.user_id)
    } catch (slackErr) {
      slackWarning = slackErr instanceof Error ? slackErr.message : 'Slack notification failed.'
      console.warn('[send-request-received-email] Slack:', slackWarning)
    }

    return json({ ok: true, slackWarning: slackWarning || undefined })
  } catch (err) {
    return json({ error: err instanceof Error ? err.message : 'Failed to notify signup.' }, 500)
  }
})

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })
}
