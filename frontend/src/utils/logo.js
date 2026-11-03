import { normalizeDomain } from './domain.js'

/**
 * Build a logo URL from a company domain.
 * Clearbit's free CDN is largely dead — prefer Google's favicon service
 * (works for most domains; quality varies). Optional logo.dev if a token is set.
 */
export function logoUrlForDomain(rawDomain) {
  const domain = normalizeDomain(rawDomain)
  if (!domain) return null

  const logoDevToken = String(import.meta.env.VITE_LOGO_DEV_TOKEN || '').trim()
  if (logoDevToken) {
    return `https://img.logo.dev/${encodeURIComponent(domain)}?token=${encodeURIComponent(logoDevToken)}&size=128&format=png`
  }

  return `https://www.google.com/s2/favicons?domain=${encodeURIComponent(domain)}&sz=128`
}

/** Legacy Clearbit URL — kept only so we can detect/replace stale stored logos. */
export function isClearbitLogoUrl(url) {
  return typeof url === 'string' && url.includes('logo.clearbit.com/')
}

/** Prefer a working logo URL; rewrite stale Clearbit links when we have a domain. */
export function resolveAccountLogo(logo, domain) {
  if (logo && !isClearbitLogoUrl(logo)) return logo
  return logoUrlForDomain(domain) || logo || null
}
