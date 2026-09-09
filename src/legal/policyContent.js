import termsHtml from './terms.html?raw'
import privacyHtml from './privacy.html?raw'
import cookiesHtml from './cookies.html?raw'

/** Bump when policy HTML changes; logged on acceptance. */
export const POLICY_VERSION = 'V1'

export const LEGAL_POLICIES = {
  terms: {
    id: 'terms',
    title: 'Terms of Service',
    version: POLICY_VERSION,
    bodyHtml: termsHtml.trim(),
  },
  privacy: {
    id: 'privacy',
    title: 'Privacy Policy',
    version: POLICY_VERSION,
    bodyHtml: privacyHtml.trim(),
  },
  cookies: {
    id: 'cookies',
    title: 'Cookie Policy',
    version: POLICY_VERSION,
    bodyHtml: cookiesHtml.trim(),
  },
}

export const LEGAL_POLICY_LIST = [
  LEGAL_POLICIES.terms,
  LEGAL_POLICIES.privacy,
  LEGAL_POLICIES.cookies,
]

export function getPolicyVersions() {
  return {
    termsVersion: LEGAL_POLICIES.terms.version,
    privacyVersion: LEGAL_POLICIES.privacy.version,
    cookiesVersion: LEGAL_POLICIES.cookies.version,
  }
}
