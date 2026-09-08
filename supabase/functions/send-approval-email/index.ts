// @ts-nocheck
import { createClient } from 'npm:@supabase/supabase-js@2'
import { sendSesMail } from '../_shared/smtp.ts'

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
    const redirectTo =
      requestedRedirect.startsWith('http://localhost:') ||
      requestedRedirect.startsWith('https://app.automatisor.com')
        ? requestedRedirect
        : appUrl

    try {
      await ensureAuthUser(admin, target.user_id, target.email)
    } catch (createErr) {
      const invited = await admin.auth.admin.inviteUserByEmail(target.email, {
        redirectTo,
      })
      if (invited.error) {
        throw new Error(
          `Could not create login: ${errorMessage(createErr)}; invite: ${invited.error.message}`,
        )
      }
      return json({ ok: true, via: 'invite' })
    }

    const name = target.first_name || target.full_name || 'there'
    const errors = []

    try {
      const setPasswordUrl = await createSetPasswordLink(admin, target.email, redirectTo, appUrl)
      await sendSesMail({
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
      return json({ ok: true, via: 'ses-smtp' })
    } catch (err) {
      errors.push(`ses-smtp: ${errorMessage(err)}`)
    }

    try {
      await sendAuthRecovery(supabaseUrl, serviceKey, target.email, redirectTo)
      return json({ ok: true, via: 'auth-recovery', warning: errors.join(' | ') })
    } catch (err) {
      errors.push(`auth-recovery: ${errorMessage(err)}`)
    }

    throw new Error(errors.join(' | '))
  } catch (err) {
    const message = errorMessage(err)
    console.error('[send-approval-email]', message)
    return json({ error: message }, 500)
  }
})

async function ensureAuthUser(admin, userId, email) {
  try {
    const { data } = await admin.auth.admin.getUserById(userId)
    if (data?.user) return data.user
  } catch {
    // not in Auth under this id
  }

  const existing = await findUserByEmail(admin, email)
  if (existing) return existing

  const password = `${crypto.randomUUID()}${crypto.randomUUID()}Aa1!`
  const attempts = [
    { id: userId, email, password, email_confirm: true },
    { email, password, email_confirm: true },
  ]
  let last = ''
  for (const payload of attempts) {
    const { data, error } = await admin.auth.admin.createUser(payload)
    if (data?.user) return data.user
    last = error?.message || last
    console.error('[ensureAuthUser] createUser', last)
    if (/already been registered|already registered|already exists|email.*exists/i.test(last)) {
      return (await findUserByEmail(admin, email)) || { email }
    }
  }
  throw new Error(`Could not create login: ${last || 'unknown error'}`)
}

async function findUserByEmail(admin, email) {
  const wanted = String(email || '').toLowerCase()
  for (let page = 1; page <= 10; page += 1) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 200 })
    if (error) {
      console.error('[findUserByEmail]', error.message)
      return null
    }
    const found = (data?.users || []).find((user) => (user.email || '').toLowerCase() === wanted)
    if (found) return found
    if ((data?.users || []).length < 200) break
  }
  return null
}

async function sendAuthRecovery(supabaseUrl, serviceKey, email, redirectTo) {
  const url = new URL(`${supabaseUrl}/auth/v1/recover`)
  if (redirectTo) url.searchParams.set('redirect_to', redirectTo)
  const res = await fetch(url.toString(), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${serviceKey}`,
      apikey: serviceKey,
      ...(redirectTo ? { 'Redirect-To': redirectTo } : {}),
    },
    body: JSON.stringify({ email }),
  })
  const text = await res.text()
  if (!res.ok) {
    throw new Error(`${res.status} ${text.slice(0, 240)}`)
  }
}

async function createSetPasswordLink(admin, email, redirectTo, appUrl) {
  const candidates = [redirectTo, appUrl, 'https://app.automatisor.com'].filter(Boolean)
  const seen = new Set()
  let lastMessage = ''

  for (const dest of candidates) {
    if (seen.has(dest)) continue
    seen.add(dest)
    const { data, error } = await admin.auth.admin.generateLink({
      type: 'recovery',
      email,
      options: { redirectTo: dest },
    })
    if (data?.properties?.action_link) return data.properties.action_link
    lastMessage = error?.message || lastMessage
  }

  const { data, error } = await admin.auth.admin.generateLink({
    type: 'recovery',
    email,
  })
  if (data?.properties?.action_link) return data.properties.action_link
  throw new Error(error?.message || lastMessage || 'Failed to create the set-password link.')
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
