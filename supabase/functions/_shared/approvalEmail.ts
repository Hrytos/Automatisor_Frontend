// @ts-nocheck
import nodemailer from 'npm:nodemailer@6.10.1'
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { createSetPasswordLink, escapeHtml, withSetPasswordParam } from './authLinkEmail.ts'

function createSesTransporter() {
  const smtpUser = Deno.env.get('SES_SMTP_USER')
  const smtpPass = Deno.env.get('SES_SMTP_PASSWORD')
  if (!smtpUser || !smtpPass) {
    throw new Error('SES_SMTP_USER and SES_SMTP_PASSWORD must be set as function secrets.')
  }
  return nodemailer.createTransport({
    host: Deno.env.get('SES_SMTP_HOST') || 'email-smtp.us-east-1.amazonaws.com',
    port: Number(Deno.env.get('SES_SMTP_PORT') || 587),
    secure: false,
    auth: { user: smtpUser, pass: smtpPass },
  })
}

function resolveAppLoginUrl(redirectTo?: string) {
  const appUrl = Deno.env.get('APP_URL') || 'https://app.automatisor.com'
  const requestedRedirect = String(redirectTo || '').trim()
  if (
    requestedRedirect.startsWith('http://localhost:') ||
    requestedRedirect.startsWith('https://app.automatisor.com')
  ) {
    try {
      const url = new URL(requestedRedirect)
      url.searchParams.delete('setPassword')
      return url.toString()
    } catch {
      return appUrl
    }
  }
  return appUrl
}

/** Self-serve signup (password at signup) — link to app sign-in, not set-password. */
export async function sendAccessEnabledEmailForUser(
  admin: SupabaseClient,
  { userId, redirectTo }: { userId: string; redirectTo?: string },
) {
  const { data: target, error: targetErr } = await admin
    .from('automatisor_user')
    .select('user_id, email, first_name, full_name, access_enabled, email_verified, signup_policies_ack')
    .eq('user_id', userId)
    .single()
  if (targetErr || !target) throw new Error('User not found.')
  if (!target.access_enabled) throw new Error('User is not approved yet.')
  const selfServe = Boolean(target.signup_policies_ack) || Boolean(target.email_verified)
  if (!selfServe) {
    throw new Error('Use the set-password approval email for legacy signups without a password.')
  }

  const loginUrl = resolveAppLoginUrl(redirectTo)
  const fromEmail = Deno.env.get('SES_FROM_EMAIL') || 'notifications@automatisor.com'
  const fromName = Deno.env.get('SES_FROM_NAME') || 'Automatisor'
  const name = target.first_name || target.full_name || 'there'
  const transporter = createSesTransporter()
  const confirmHint = target.email_verified
    ? ''
    : ' If you have not confirmed your email yet, use the confirmation link from your inbox first, then sign in.'

  await transporter.sendMail({
    from: `${fromName} <${fromEmail}>`,
    to: target.email,
    subject: 'Your Automatisor access is ready',
    text: [
      `Hi ${name},`,
      '',
      `Your Automatisor account has been approved. Sign in with the email and password you used when you signed up:${confirmHint}`,
      '',
      loginUrl,
      '',
      '— Automatisor',
    ].join('\n'),
    html: `<p>Hi ${escapeHtml(name)},</p>
<p>Your Automatisor account has been approved. Sign in with the email and password you used when you signed up.${escapeHtml(confirmHint)}</p>
<p><a href="${escapeHtml(loginUrl)}">Open Automatisor</a></p>
<p>— Automatisor</p>`,
  })
}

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

  const fromEmail = Deno.env.get('SES_FROM_EMAIL') || 'notifications@automatisor.com'
  const fromName = Deno.env.get('SES_FROM_NAME') || 'Automatisor'
  const name = target.first_name || target.full_name || 'there'
  const transporter = createSesTransporter()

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
