// @ts-nocheck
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
      .select('user_id, email, first_name, full_name, access_enabled')
      .eq('user_id', userId)
      .single()
    if (targetErr || !target) return json({ error: 'User not found.' }, 404)
    if (!target.access_enabled) return json({ error: 'User is not approved yet.' }, 400)

    const requestedRedirect = String(body.redirectTo || '').trim()
    const appUrl = Deno.env.get('APP_URL') || 'https://app.automatisor.com'
    const redirectTo = withSetPasswordParam(
      requestedRedirect.startsWith('http://localhost:') ||
        requestedRedirect.startsWith('https://app.automatisor.com')
        ? requestedRedirect
        : appUrl,
    )
    const setPasswordUrl = await createSetPasswordLink(admin, target.email, redirectTo, appUrl)

    const smtpUser = Deno.env.get('SES_SMTP_USER')
    const smtpPass = Deno.env.get('SES_SMTP_PASSWORD')
    if (!smtpUser || !smtpPass) {
      throw new Error('SES_SMTP_USER and SES_SMTP_PASSWORD must be set as function secrets.')
    }

    const fromEmail = Deno.env.get('SES_FROM_EMAIL') || 'notifications@automatisor.com'
    const fromName = Deno.env.get('SES_FROM_NAME') || 'Automatisor'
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
        'Your Automatisor access is ready. Choose a password with this link, then sign in.',
        '',
        setPasswordUrl,
        '',
        '— Automatisor',
      ].join('\n'),
      html: `<p>Hi ${escapeHtml(name)},</p>
<p>Your Automatisor access is ready. Choose a password, then sign in.</p>
<p><a href="${escapeHtml(setPasswordUrl)}">Set your password</a></p>
<p>— Automatisor</p>`,
    })

    return json({ ok: true })
  } catch (err) {
    const message = errorMessage(err)
    console.error('[send-approval-email]', message)
    return json({ error: message }, 500)
  }
})

async function createSetPasswordLink(admin, email, redirectTo, appUrl) {
  const candidates = [redirectTo, withSetPasswordParam(appUrl), 'https://app.automatisor.com/?setPassword=1']
  const seen = new Set()
  let lastMessage = ''

  for (const dest of candidates) {
    if (!dest || seen.has(dest)) continue
    seen.add(dest)
    const recovery = await admin.auth.admin.generateLink({
      type: 'recovery',
      email,
      options: { redirectTo: dest },
    })
    if (recovery.data?.properties?.action_link) return recovery.data.properties.action_link
    lastMessage = authErrorMessage(recovery.error, 'generateLink recovery')
    if (!isUserNotFound(recovery.error)) {
      throw new Error(lastMessage)
    }
  }

  seen.clear()
  for (const dest of candidates) {
    if (!dest || seen.has(dest)) continue
    seen.add(dest)
    const invite = await admin.auth.admin.generateLink({
      type: 'invite',
      email,
      options: { redirectTo: dest },
    })
    if (invite.data?.properties?.action_link) return invite.data.properties.action_link
    lastMessage = authErrorMessage(invite.error, 'generateLink invite')
  }

  throw new Error(lastMessage || 'Failed to create the set-password link.')
}

function withSetPasswordParam(url) {
  try {
    const parsed = new URL(url)
    parsed.searchParams.set('setPassword', '1')
    return parsed.toString()
  } catch {
    return url
  }
}

function isUserNotFound(error) {
  const code = String(error?.code || '')
  const message = String(error?.message || '')
  return code === 'user_not_found' || /user.*not found/i.test(message)
}

function authErrorMessage(error, step) {
  if (!error) return `${step} failed`
  const status = error.status || error.statusCode || ''
  const code = error.code || ''
  const message = error.message || 'unknown error'
  return [step, status, code, message].filter(Boolean).join(': ')
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })
}

function errorMessage(err) {
  if (!err) return 'Failed to send email.'
  if (typeof err === 'string') return err
  return err.message || err.response || 'Failed to send email.'
}

function escapeHtml(value) {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}
