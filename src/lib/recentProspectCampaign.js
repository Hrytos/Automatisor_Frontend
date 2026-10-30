const STORAGE_PREFIX = 'abm.recentProspect2Campaign'

function storageKey(teamId) {
  const tid = String(teamId || '').trim()
  return tid ? `${STORAGE_PREFIX}.${tid}` : STORAGE_PREFIX
}

/** Last Prospect campaign (project) the user opened for this team. */
export function readRecentProspectCampaign(teamId) {
  if (typeof localStorage === 'undefined') return null
  try {
    const raw = localStorage.getItem(storageKey(teamId))
    if (!raw) return null
    const parsed = JSON.parse(raw)
    const id = parsed?.projectId
    return id != null && String(id).trim() ? String(id) : null
  } catch {
    return null
  }
}

export function clearRecentProspectCampaign(teamId, projectId) {
  if (typeof localStorage === 'undefined') return
  const id = projectId != null ? String(projectId).trim() : ''
  if (!id || readRecentProspectCampaign(teamId) !== id) return
  try {
    localStorage.removeItem(storageKey(teamId))
  } catch {
    /* quota / private mode */
  }
}

export function writeRecentProspectCampaign(teamId, projectId) {
  if (typeof localStorage === 'undefined') return
  const id = projectId != null ? String(projectId).trim() : ''
  if (!id) return
  try {
    localStorage.setItem(
      storageKey(teamId),
      JSON.stringify({ projectId: id, accessedAt: new Date().toISOString() }),
    )
  } catch {
    /* quota / private mode */
  }
}
