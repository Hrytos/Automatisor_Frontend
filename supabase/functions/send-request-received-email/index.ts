// @ts-nocheck
import nodemailer from 'npm:nodemailer@6.10.1'
import { createClient } from 'npm:@supabase/supabase-js@2'
import { postSignupSlackNotification } from '../_shared/slackSignup.ts'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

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
      .select(
        'user_id, email, first_name, full_name, access_enabled, slack_signup_message_ts',
      )
      .ilike('email', email)
      .order('created_at', { ascending: true })
      .limit(1)
      .maybeSingle()

    if (!user || user.access_enabled) return json({ ok: true })

    const smtpUser = Deno.env.get('SES_SMTP_USER')
    const smtpPass = Deno.env.get('SES_SMTP_PASSWORD')
    if (!smtpUser || !smtpPass) {
      throw new Error('SES_SMTP_USER and SES_SMTP_PASSWORD must be set as function secrets.')
    }

    const fromEmail = Deno.env.get('SES_FROM_EMAIL') || 'notifications@automatisor.com'
    const fromName = Deno.env.get('SES_FROM_NAME') || 'Automatisor'
    const name = user.first_name || user.full_name || 'there'

    const transporter = nodemailer.createTransport({
      host: Deno.env.get('SES_SMTP_HOST') || 'email-smtp.us-east-1.amazonaws.com',
      port: Number(Deno.env.get('SES_SMTP_PORT') || 587),
      secure: false,
      auth: { user: smtpUser, pass: smtpPass },
    })

    await transporter.sendMail({
      from: `${fromName} <${fromEmail}>`,
      to: user.email,
      subject: 'We received your Automatisor request',
      text: [
        `Hi ${name},`,
        '',
        'We received your request to sign up for Automatisor.',
        'We will email you again once your account is approved so you can set your password and sign in.',
        '',
        '— Automatisor',
      ].join('\n'),
      html: `<p>Hi ${escapeHtml(name)},</p>
<p>We received your request to sign up for Automatisor.</p>
<p>We will email you again once your account is approved so you can set your password and sign in.</p>
<p>— Automatisor</p>`,
    })

    let slackWarning = ''
    try {
      await postSignupSlackNotification(admin, user.user_id)
    } catch (slackErr) {
      slackWarning = slackErr instanceof Error ? slackErr.message : 'Slack notification failed.'
      console.warn('[send-request-received-email] Slack:', slackWarning)
    }

    return json({ ok: true, slackWarning: slackWarning || undefined })
  } catch (err) {
    return json({ error: err instanceof Error ? err.message : 'Failed to send email.' }, 500)
  }
})

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })
}

function escapeHtml(value) {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}
