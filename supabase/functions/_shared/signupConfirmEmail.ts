// @ts-nocheck
import nodemailer from 'npm:nodemailer@6.10.1'
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { createSignupConfirmLink, escapeHtml, withSetPasswordParam } from './authLinkEmail.ts'

export async function sendSignupConfirmEmailForUser(
  admin: SupabaseClient,
  {
    email,
    redirectTo,
  }: {
    email: string
    redirectTo?: string
  },
) {
  const normalized = String(email || '').trim().toLowerCase()
  if (!normalized) throw new Error('Email is required.')

  const { data: target, error: targetErr } = await admin
    .from('automatisor_user')
    .select('user_id, email, first_name, full_name, access_enabled, email_verified')
    .ilike('email', normalized)
    .order('created_at', { ascending: true })
    .limit(1)
    .maybeSingle()
  if (targetErr || !target) throw new Error('User not found.')
  if (target.access_enabled) {
    return { skipped: true, reason: 'already_approved', userId: target.user_id }
  }
  if (target.email_verified) {
    return { skipped: true, reason: 'already_confirmed', userId: target.user_id }
  }

  const appUrl = Deno.env.get('APP_URL') || 'https://app.automatisor.com'
  const requestedRedirect = String(redirectTo || '').trim()
  const resolvedRedirect = withSetPasswordParam(
    requestedRedirect.startsWith('http://localhost:') ||
      requestedRedirect.startsWith('https://app.automatisor.com')
      ? requestedRedirect
      : appUrl,
  )
  const confirmUrl = await createSignupConfirmLink(admin, target.email, resolvedRedirect, appUrl)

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
    subject: 'Confirm your email for Automatisor',
    text: [
      `Hi ${name},`,
      '',
      'Thanks for signing up for Automatisor. Confirm your email and choose a password with this link:',
      '',
      confirmUrl,
      '',
      'After that you can complete setup while your account is reviewed for full access.',
      '',
      '— Automatisor',
    ].join('\n'),
    html: `<p>Hi ${escapeHtml(name)},</p>
<p>Thanks for signing up for Automatisor. Confirm your email and choose a password:</p>
<p><a href="${escapeHtml(confirmUrl)}">Confirm email and set password</a></p>
<p>After that you can complete setup while your account is reviewed for full access.</p>
<p>— Automatisor</p>`,
  })

  return { skipped: false, userId: target.user_id }
}
