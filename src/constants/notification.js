/** Inbox event kinds. Add a new string when a feature starts writing notifications. */
export const NOTIFICATION_KIND = {
  CHAT_SHARED: 'chat.shared',
}

/** In-app links only. Rejects protocol-relative and absolute URLs. */
export function safeAppHref(href) {
  const value = String(href || '').trim()
  if (!value.startsWith('/') || value.startsWith('//')) return ''
  return value
}
