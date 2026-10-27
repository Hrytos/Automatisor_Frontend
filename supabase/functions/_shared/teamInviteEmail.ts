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
}: {
  toEmail: string
  signupUrl: string
  teamName: string
  orgName: string
}) {
  const fromEmail = Deno.env.get('SES_FROM_EMAIL') || 'notifications@automatisor.com'
  const fromName = Deno.env.get('SES_FROM_NAME') || 'Automatisor'
  const teamLabel = teamName || 'your team'
  const orgLabel = orgName || 'your organization'

  const html = `
    <p>You have been invited to join <strong>${escapeHtml(orgLabel)}</strong> on Automatisor as an admin for team <strong>${escapeHtml(teamLabel)}</strong>.</p>
    <p><a href="${escapeHtml(signupUrl)}">Complete signup</a> using this email address. The link expires in 14 days.</p>
    <p>If you did not expect this invite, you can ignore this email.</p>
  `.trim()

  const text = `You have been invited to join ${orgLabel} on Automatisor (team: ${teamLabel}). Complete signup: ${signupUrl}`

  await createSesTransporter().sendMail({
    from: `"${fromName}" <${fromEmail}>`,
    to: toEmail,
    subject: `You're invited to ${teamLabel} on Automatisor`,
    text,
    html,
  })
}
