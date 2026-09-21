// @ts-nocheck
import { createClient } from 'npm:@supabase/supabase-js@2'
import { sendApprovalEmailForUser } from '../_shared/approvalEmail.ts'
import { isSuperAdminUserId } from '../_shared/superAdmin.ts'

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
    if (callerErr || !caller) {
      return json({ error: 'Not signed in.' }, 401)
    }

    const admin = createClient(supabaseUrl, serviceKey)
    const { data: callerRow, error: callerRowErr } = await admin
      .from('automatisor_user')
      .select('user_id, email')
      .ilike('email', caller.email || '')
      .limit(1)
      .maybeSingle()
    if (callerRowErr || !callerRow || !isSuperAdminUserId(callerRow.user_id)) {
      return json({ error: 'Not allowed to send approval email.' }, 403)
    }

    const body = await req.json().catch(() => ({}))
    const userId = String(body.userId || '').trim()
    if (!userId) return json({ error: 'userId is required.' }, 400)

    const requestedRedirect = String(body.redirectTo || '').trim()
    await sendApprovalEmailForUser(admin, {
      userId,
      redirectTo: requestedRedirect || undefined,
    })

    return json({ ok: true })
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to send email.'
    console.error('[send-approval-email]', message)
    return json({ error: message }, 500)
  }
})

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })
}
