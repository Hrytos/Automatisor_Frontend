/**
 * Which links are a company's own website. Browser copy of the same rule in the backend
 * (app/domain/discovery/places.py NOT_COMPANY_SITES); used to tidy Google Places results.
 */

/**
 * Hosts that are never a company's own website: maps, social and review
 * sites, and website builders / listing hosts that give a business a page on
 * their own domain (m-w-distribution.keeq.io). Their logo and domain belong to
 * the host, not the company.
 */
const NOT_COMPANY_SITES = new RegExp(
  `(^|\\.)(${[
    'google\\.[a-z.]+', 'goo\\.gl', 'business\\.site', 'facebook\\.com', 'linkedin\\.com', 'yelp\\.com',
    'mapquest\\.com', 'bbb\\.org', 'instagram\\.com', 'x\\.com', 'twitter\\.com', 'keeq\\.io',
    'wixsite\\.com', 'wix\\.com', 'godaddysites\\.com', 'square\\.site', 'weebly\\.com', 'carrd\\.co',
    'webflow\\.io', 'squarespace\\.com', 'wordpress\\.com', 'blogspot\\.com', 'site123\\.me',
    'jimdosite\\.com', 'strikingly\\.com', 'mystrikingly\\.com', 'myshopify\\.com', 'linktr\\.ee',
    'yellowpages\\.com', 'manta\\.com',
  ].join('|')})$`,
  'i',
)

/** A bare company domain ("kroger.com"), or '' for anything that is not one. */
export function cleanDomain(raw) {
  const text = String(raw || '').trim()
  if (!text) return ''
  let host = ''
  try {
    host = new URL(/^https?:/i.test(text) ? text : `https://${text}`).hostname
  } catch {
    return ''
  }
  host = host.replace(/^www\./i, '').toLowerCase()
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host) || NOT_COMPANY_SITES.test(host)) return ''
  return host
}

/** True when the link is the company's own website, not a map, social, directory or builder page. */
export function isCompanyWebsite(raw) {
  return Boolean(cleanDomain(raw))
}
