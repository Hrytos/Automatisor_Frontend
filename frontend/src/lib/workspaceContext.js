const STORAGE_KEY = 'abm_selected_workspace'

export function getSelectedWorkspace() {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw)
    if (parsed?.orgId && parsed?.teamId) return parsed
  } catch {
    /* ignore corrupt session value */
  }
  return null
}

export function setSelectedWorkspace({ orgId, teamId, orgName = '', teamName = '' }) {
  sessionStorage.setItem(
    STORAGE_KEY,
    JSON.stringify({
      orgId: String(orgId),
      teamId: String(teamId),
      orgName: String(orgName || ''),
      teamName: String(teamName || ''),
    }),
  )
}

export function clearSelectedWorkspace() {
  sessionStorage.removeItem(STORAGE_KEY)
}
