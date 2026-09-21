// @ts-nocheck
import nodemailer from 'npm:nodemailer@6.10.1'
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'

export async function sendApprovalEmailForUser(
  admin: SupabaseClient,
  { userId, redirectTo }: { userId: string; redirectTo?: string },
) {
  const { data: target, error: targetErr } = await admin
    .from('automatisor_user')
    .select('user_id, email, first_name, full_name, access_enabled')
    .eq('user_id', userId)
    .single()
  if (targetErr || !target) throw new Error('User not found.')
  if (!target.access_enabled) throw new Error('User is not approved yet.')

  const appUrl = Deno.env.get('APP_URL') || 'https://app.automatisor.com'
  const requestedRedirect = String(redirectTo || '').trim()
  const resolvedRedirect = withSetPasswordParam(
    requestedRedirect.startsWith('http://localhost:') ||
      requestedRedirect.startsWith('https://app.automatisor.com')
      ? requestedRedirect
      : appUrl,
  )
  const setPasswordUrl = await createSetPasswordLink(admin, target.email, resolvedRedirect, appUrl)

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
}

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

function escapeHtml(value) {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}
