import nodemailer from 'npm:nodemailer@6.10.1'
import { createClient } from 'npm:@supabase/supabase-js@2'

const SUPER_ADMIN_USER_IDS = new Set([
  'dcc21c7d-904c-4785-8cee-df67e9c289d8',
  '28228e5a-d897-4621-9dc7-68cba1dc685b',
  'e42c0ffd-44a1-4404-a37e-2ecd340af7ae',
])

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
    if (callerRowErr || !callerRow || !SUPER_ADMIN_USER_IDS.has(callerRow.user_id)) {
      return json({ error: 'Not allowed to send approval email.' }, 403)
    }

    const body = await req.json().catch(() => ({}))
    const userId = String(body.userId || '').trim()
    if (!userId) return json({ error: 'userId is required.' }, 400)

    const { data: target, error: targetErr } = await admin
      .from('automatisor_user')
      .select('email, first_name, full_name, access_enabled, email_verified')
      .eq('user_id', userId)
      .single()
    if (targetErr || !target) return json({ error: 'User not found.' }, 404)
    if (!target.access_enabled) return json({ error: 'User is not approved yet.' }, 400)
    if (!target.email_verified) return json({ error: 'User has not confirmed email yet.' }, 400)

    const smtpUser = Deno.env.get('SES_SMTP_USER')
    const smtpPass = Deno.env.get('SES_SMTP_PASSWORD')
    if (!smtpUser || !smtpPass) {
      throw new Error('SES_SMTP_USER and SES_SMTP_PASSWORD must be set as function secrets.')
    }

    const fromEmail = Deno.env.get('SES_FROM_EMAIL') || 'notifications@automatisor.com'
    const fromName = Deno.env.get('SES_FROM_NAME') || 'Automatisor'
    const appUrl = Deno.env.get('APP_URL') || 'https://app.automatisor.com'
    const name = target.first_name || target.full_name || 'there'

    const transporter = nodemailer.createTransport({
      host: Deno.env.get('SES_SMTP_HOST') || 'email-smtp.us-east-1.amazonaws.com',
      port: Number(Deno.env.get('SES_SMTP_PORT') || 587),
      secure: false,
      auth: { user: smtpUser, pass: smtpPass },
    })

    await transporter.sendMail({
      from: `${fromName} <${fromEmail}>`,
      to: target.email,
      subject: 'Your Automatisor access is ready',
      text: [
        `Hi ${name},`,
        '',
        'Your Automatisor access is ready. Sign in with the password you created.',
        '',
        appUrl,
        '',
        '— Automatisor',
      ].join('\n'),
      html: `<p>Hi ${escapeHtml(name)},</p>
<p>Your Automatisor access is ready. Sign in with the password you created.</p>
<p><a href="${appUrl}">Sign in</a></p>
<p>— Automatisor</p>`,
    })

    return json({ ok: true })
  } catch (err) {
    return json({ error: err instanceof Error ? err.message : 'Failed to send email.' }, 500)
  }
})

function json(body: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })
}

function escapeHtml(value: string) {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}
