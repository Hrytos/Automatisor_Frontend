import { compareIcpFitmentAsc } from './fitSort.js'

const STORAGE_PREFIX = 'abm.recentIcpSegment'
const MAX_RECENT = 100

function storageKey(teamId) {
  const tid = String(teamId || '').trim()
  return tid ? `${STORAGE_PREFIX}.${tid}` : STORAGE_PREFIX
}

export function readRecentIcpOrder(teamId) {
  if (typeof localStorage === 'undefined') return []
  try {
    const raw = localStorage.getItem(storageKey(teamId))
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed?.icpIds)) return []
    return parsed.icpIds.map((id) => String(id).trim()).filter(Boolean)
  } catch {
    return []
  }
}

/** Most-recent-first icp_id list for this team. */
export function touchRecentIcp(teamId, icpId) {
  const id = String(icpId || '').trim()
  if (!id) return readRecentIcpOrder(teamId)
  const prev = readRecentIcpOrder(teamId).filter((entry) => entry !== id)
  const next = [id, ...prev].slice(0, MAX_RECENT)
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(
        storageKey(teamId),
        JSON.stringify({ icpIds: next, accessedAt: new Date().toISOString() }),
      )
    } catch {
      /* quota / private mode */
    }
  }
  return next
}

export function removeRecentIcp(teamId, icpId) {
  const id = String(icpId || '').trim()
  if (!id) return readRecentIcpOrder(teamId)
  const next = readRecentIcpOrder(teamId).filter((entry) => entry !== id)
  if (typeof localStorage === 'undefined') return next
  try {
    if (next.length) {
      localStorage.setItem(storageKey(teamId), JSON.stringify({ icpIds: next, accessedAt: new Date().toISOString() }))
    } else {
      localStorage.removeItem(storageKey(teamId))
    }
  } catch {
    /* quota / private mode */
  }
  return next
}

/** Accessed IFPs first (MRU), then fitment High → Low among the rest. */
export function sortRowsByRecentIcp(rows, recentOrder, getFitment = (row) => row.fitment) {
  const order = recentOrder || []
  return [...rows].sort((a, b) => {
    const idA = String(a.icpId || a.key || '').trim()
    const idB = String(b.icpId || b.key || '').trim()
    const indexA = order.indexOf(idA)
    const indexB = order.indexOf(idB)
    const recentA = indexA >= 0
    const recentB = indexB >= 0
    if (recentA && recentB && indexA !== indexB) return indexA - indexB
    if (recentA !== recentB) return recentA ? -1 : 1
    return compareIcpFitmentAsc(getFitment(a), getFitment(b))
  })
}