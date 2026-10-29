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

async function sendMail({ toEmail, ccEmail, subject, html, text }) {
  const fromEmail = Deno.env.get('SES_FROM_EMAIL') || 'notifications@automatisor.com'
  const fromName = Deno.env.get('SES_FROM_NAME') || 'Automatisor'
  await createSesTransporter().sendMail({
    from: `"${fromName}" <${fromEmail}>`,
    to: toEmail,
    // The sender gets a copy, and "reply all" reaches them.
    ...(ccEmail && ccEmail.toLowerCase() !== String(toEmail).toLowerCase() ? { cc: ccEmail } : {}),
    subject,
    text,
    html,
  })
}

/** "dana smith" -> "Dana". An email address or empty name returns ''. */
export function firstNameOf(fullName) {
  const name = String(fullName || '').trim()
  if (!name || name.includes('@')) return ''
  const first = name.split(/\s+/)[0]
  return first.charAt(0).toUpperCase() + first.slice(1)
}

function clean(value, max) {
  return String(value || '').replace(/\s+/g, ' ').trim().slice(0, max)
}

/**
 * One plain email for both cases: a teammate who can open the chat, and someone invited
 * to join the team (`invited`). Only the link text target and one sentence differ.
 * The sender is copied on every email (`ccEmail`).
 */
export async function sendChatShareEmail({
  toEmail,
  ccEmail = '',
  actorName,
  companyName,
  chatTitle,
  message,
  detail,
  url,
  invited = false,
  teamName = '',
}) {
  const first = firstNameOf(actorName) || 'A teammate'
  const company = clean(companyName, 120)
  const title = clean(chatTitle, 160) || 'Ask chat'
  const note = String(message || '').trim().slice(0, 500)
  const detailLabel = clean(detail?.label, 40)
  const detailValue = clean(detail?.value, 300)
  const hasDetail = !!(detailLabel && detailValue)
  const linkText = 'Click here to read'
  const signoff = company ? `${first}, ${company}` : first
  const team = clean(teamName, 120)
  const joinLine = invited && team ? `You are invited to join ${team} to see it.` : ''
  const appUrl = (Deno.env.get('APP_URL') || 'https://app.automatisor.com').replace(/\/$/, '')
  const logoUrl = Deno.env.get('EMAIL_LOGO_URL') || `${appUrl}/automatisor-logo.png`

  const p = (inner, style = '') => `<p style="margin:0 0 12px;${style}">${inner}</p>`
  const row = (label, value) => p(`<strong>${escapeHtml(label)}:</strong> ${escapeHtml(value)}`, 'margin-bottom:4px;')

  const html = `
<div>
  ${note ? p(escapeHtml(note).replace(/\n/g, '<br>'), 'margin-bottom:16px;') : ''}
  ${p(`<strong>${escapeHtml(first)}</strong> shared with you:`, 'margin-bottom:6px;')}
  ${hasDetail ? row(detailLabel, detailValue) : ''}
  ${row('Topic', title)}
  ${joinLine ? p(escapeHtml(joinLine), 'margin-top:12px;') : ''}
  <p style="margin:18px 0 6px;">
    <a href="${escapeHtml(url)}" style="background:#F25C19;color:#ffffff;text-decoration:none;font-weight:bold;font-size:14px;padding:10px 20px;border-radius:6px;display:inline-block;">${linkText}</a>
  </p>
  ${p(escapeHtml(signoff), 'margin-top:16px;')}
  <p style="margin:20px 0 4px;font-size:12px;color:#777;">Shared on Automatisor, an Agentic Facility Acquisition Channel for Material Handling Solution Providers</p>
  <p style="margin:0 0 10px;font-size:12px;color:#777;">Visit <a href="https://automatisor.com" style="color:#777;">Automatisor.com</a> to learn more</p>
  <img src="${escapeHtml(logoUrl)}" alt="Automatisor" height="32" style="height:32px;width:auto;border:0;display:block;" />
</div>`.trim()

  const text = [
    note,
    note ? '' : null,
    `${first} shared with you:`,
    hasDetail ? `${detailLabel}: ${detailValue}` : null,
    `Topic: ${title}`,
    joinLine ? '' : null,
    joinLine || null,
    '',
    `${linkText}: ${url}`,
    '',
    signoff,
    '',
    'Shared on Automatisor, an Agentic Facility Acquisition Channel for Material Handling Solution Providers',
    'Visit Automatisor.com to learn more',
  ]
    .filter((line) => line !== null)
    .join('\n')

  await sendMail({
    toEmail,
    ccEmail,
    subject: `${first} on Automatisor shared something you should look at`,
    html,
    text,
  })
}
