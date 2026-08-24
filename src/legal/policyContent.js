import termsHtml from './terms.html?raw'
import privacyHtml from './privacy.html?raw'
import cookiesHtml from './cookies.html?raw'

export const LEGAL_POLICIES = {
  terms: {
    id: 'terms',
    title: 'Terms of Service',
    bodyHtml: termsHtml.trim(),
  },
  privacy: {
    id: 'privacy',
    title: 'Privacy Policy',
    bodyHtml: privacyHtml.trim(),
  },
  cookies: {
    id: 'cookies',
    title: 'Cookie Policy',
    bodyHtml: cookiesHtml.trim(),
  },
}

export const LEGAL_POLICY_LIST = [
  LEGAL_POLICIES.terms,
  LEGAL_POLICIES.privacy,
  LEGAL_POLICIES.cookies,
]
