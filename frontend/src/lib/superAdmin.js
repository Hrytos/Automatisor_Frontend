/** Super admins can impersonate any org via the org picker after login. */
const SUPER_ADMIN_USER_IDS = new Set([
  'dcc21c7d-904c-4785-8cee-df67e9c289d8',
  '28228e5a-d897-4621-9dc7-68cba1dc685b',
  'e42c0ffd-44a1-4404-a37e-2ecd340af7ae',
])

export function isSuperAdmin(userId) {
  return SUPER_ADMIN_USER_IDS.has(String(userId || '').trim())
}
