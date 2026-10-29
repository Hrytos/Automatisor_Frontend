// @ts-nocheck
import nodemailer from 'npm:nodemailer@6.10.1'
import { escapeHtml } from './authLinkEmail.ts'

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

export async function sendTeamInviteEmail({
  toEmail,
  signupUrl,
  teamName,
  orgName,
  existingUser = false,
}: {
  toEmail: string
  signupUrl: string
  teamName: string
  orgName: string
  /** Already has an account: the link signs them in and switches team, no signup. */
  existingUser?: boolean
}) {
  const fromEmail = Deno.env.get('SES_FROM_EMAIL') || 'notifications@automatisor.com'
  const fromName = Deno.env.get('SES_FROM_NAME') || 'Automatisor'
  const teamLabel = teamName || 'your team'
  const orgLabel = orgName || 'your organization'

  const html = existingUser
    ? `
    <p>You have been added to <strong>${escapeHtml(orgLabel)}</strong> on Automatisor as an admin for team <strong>${escapeHtml(teamLabel)}</strong>.</p>
    <p><a href="${escapeHtml(signupUrl)}">Sign in to switch to this team</a>. You already have an account, so there is no signup. The link expires in 14 days.</p>
    <p>If you did not expect this invite, you can ignore this email.</p>
  `.trim()
    : `
    <p>You have been invited to join <strong>${escapeHtml(orgLabel)}</strong> on Automatisor as an admin for team <strong>${escapeHtml(teamLabel)}</strong>.</p>
    <p><a href="${escapeHtml(signupUrl)}">Complete signup</a> using this email address. The link expires in 14 days.</p>
    <p>If you did not expect this invite, you can ignore this email.</p>
  `.trim()

  const text = existingUser
    ? `You have been added to ${orgLabel} on Automatisor (team: ${teamLabel}). Sign in to switch to this team: ${signupUrl}`
    : `You have been invited to join ${orgLabel} on Automatisor (team: ${teamLabel}). Complete signup: ${signupUrl}`

  await createSesTransporter().sendMail({
    from: `"${fromName}" <${fromEmail}>`,
    to: toEmail,
    subject: `You're invited to ${teamLabel} on Automatisor`,
    text,
    html,
  })
}
