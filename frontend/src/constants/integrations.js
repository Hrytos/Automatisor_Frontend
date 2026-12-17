/**
 * Mail providers a user can connect on the Integrations page.
 * Set `comingSoon: true` to show the Coming soon tag and block Connect everywhere in the UI.
 * The server also refuses Microsoft until NYLAS_MICROSOFT_ENABLED=true is set on `nylas-mailbox`.
 */
export const MAIL_PROVIDERS = {
  google: { id: 'google', comingSoon: false },
  microsoft: { id: 'microsoft', comingSoon: true },
}

export function isProviderComingSoon(provider) {
  return Boolean(MAIL_PROVIDERS[provider]?.comingSoon)
}
