const PERSONAL_EMAIL_DOMAINS = new Set([
  'gmail.com',
  'googlemail.com',
  'yahoo.com',
  'yahoo.co.uk',
  'yahoo.co.in',
  'ymail.com',
  'hotmail.com',
  'hotmail.co.uk',
  'live.com',
  'msn.com',
  'outlook.com',
  'outlook.in',
  'icloud.com',
  'me.com',
  'mac.com',
  'aol.com',
  'proton.me',
  'protonmail.com',
  'pm.me',
  'gmx.com',
  'gmx.net',
  'mail.com',
  'zoho.com',
  'yandex.com',
  'yandex.ru',
  'qq.com',
  '163.com',
  '126.com',
])

export function emailDomain(email) {
  const part = String(email || '').split('@')[1] || ''
  return part.trim().toLowerCase()
}

export function isPersonalEmailDomain(domain) {
  return PERSONAL_EMAIL_DOMAINS.has(String(domain || '').trim().toLowerCase())
}

export function isWorkEmail(email) {
  const domain = emailDomain(email)
  return !!domain && !isPersonalEmailDomain(domain)
}

export function workEmailError(email) {
  const domain = emailDomain(email)
  if (!domain) return 'Enter a valid work email.'
  if (isPersonalEmailDomain(domain)) return 'Use a work email. Personal inboxes are not accepted.'
  return null
}
