// @ts-nocheck
import { createClient } from 'npm:@supabase/supabase-js@2'
import { sendChatShareEmail } from '../_shared/chatShareEmail.ts'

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
    if (callerErr || !caller?.id) {
      return json({ error: 'Not signed in.' }, 401)
    }

    const body = await req.json().catch(() => ({}))
    const sessionId = String(body.sessionId || body.session_id || '').trim()
    const emails = Array.isArray(body.emails) ? body.emails.map((value) => String(value || '')) : []
    if (!sessionId || !emails.length) {
      return json({ error: 'sessionId and emails are required.' }, 400)
    }

    const askContext =
      body.askContext && typeof body.askContext === 'object' && !Array.isArray(body.askContext)
        ? body.askContext
        : null

    const { data: prepared, error: prepareErr } = await callerClient.rpc('prepare_chat_shares', {
      p_session_id: sessionId,
      p_emails: emails,
      p_ask_context: askContext,
    })
    if (prepareErr) {
      return json({ error: prepareErr.message || 'Could not share this chat.' }, 400)
    }

    const admin = createClient(supabaseUrl, serviceKey)
    const appUrl = (Deno.env.get('APP_URL') || 'https://app.automatisor.com').replace(/\/$/, '')
    const chatTitle = String(prepared?.chat_title || 'Ask chat')
    const actorName = String(prepared?.actor_name || 'A teammate')
    const actorUserId = prepared?.actor_user_id || null
    const teamId = prepared?.team_id || null
    const teamName = String(prepared?.team_name || 'your team')
    const openPath = `/qualify?chat=${sessionId}`
    const openUrl = `${appUrl}${openPath}`
    const message = String(body.message || '').trim().slice(0, 1000)
    const detail =
      body.detail && typeof body.detail === 'object'
        ? { label: String(body.detail.label || ''), value: String(body.detail.value || '') }
        : null

    let companyName = ''
    if (teamId) {
      const { data: teamRow } = await admin
        .from('automatisor_team')
        .select('org_id')
        .eq('team_id', teamId)
        .maybeSingle()
      if (teamRow?.org_id) {
        const { data: orgRow } = await admin
          .from('automatisor_org')
          .select('company_name')
          .eq('org_id', teamRow.org_id)
          .maybeSingle()
        companyName = String(orgRow?.company_name || '')
      }
    }

    const results = []
    for (const row of prepared?.results || []) {
      const email = String(row?.email || '')
      const status = String(row?.status || '')
      if (status === 'granted' && row.user_id && teamId) {
        const { error: noteErr } = await admin.rpc('create_notification', {
          p_recipient_user_id: row.user_id,
          p_team_id: teamId,
          p_actor_user_id: actorUserId,
          p_kind: 'chat.shared',
          p_title: 'You were invited to a chat',
          p_body: `${actorName} invited you to “${chatTitle}”`,
          p_href: openPath,
          p_payload: { session_id: sessionId },
        })
        let emailError = ''
        try {
          await sendChatShareEmail({
            toEmail: email,
            ccEmail: caller.email || '',
            actorName,
            companyName,
            chatTitle,
            message,
            detail,
            url: openUrl,
          })
        } catch (err) {
          emailError = err instanceof Error ? err.message : 'Email send failed.'
        }
        results.push({
          email,
          status: emailError ? 'granted_email_failed' : 'granted',
          emailError,
          notificationError: noteErr?.message || '',
        })
        continue
      }

      if (status === 'invited' && row.token) {
        const signupUrl = `${appUrl}/signup?invite=${encodeURIComponent(row.token)}`
        try {
          await sendChatShareEmail({
            toEmail: email,
            ccEmail: caller.email || '',
            actorName,
            companyName,
            chatTitle,
            message,
            detail,
            url: signupUrl,
            invited: true,
            teamName,
          })
          results.push({ email, status: 'invited' })
        } catch (err) {
          results.push({
            email,
            status: 'invited_email_failed',
            emailError: err instanceof Error ? err.message : 'Email send failed.',
          })
        }
        continue
      }

      results.push({ email, status })
    }

    return json({ ok: true, results })
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to share chat.'
    console.error('[share-ask-chat]', message)
    return json({ error: message }, 500)
  }
})

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })
}
