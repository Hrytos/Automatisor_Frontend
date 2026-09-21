export const SUPER_ADMIN_USER_IDS = new Set([
  'dcc21c7d-904c-4785-8cee-df67e9c289d8',
  '28228e5a-d897-4621-9dc7-68cba1dc685b',
  'e42c0ffd-44a1-4404-a37e-2ecd340af7ae',
])

export function isSuperAdminUserId(userId: string) {
  return SUPER_ADMIN_USER_IDS.has(String(userId || '').trim())
}

export function parseSlackApproverIds(raw: string | undefined) {
  if (!raw?.trim()) return null
  const ids = raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  return ids.length ? new Set(ids) : null
}
