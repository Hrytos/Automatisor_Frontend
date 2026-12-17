const PORTFOLIO_CHANGED_EVENT = 'automatisor:portfolio-changed'

// Changes often come in bursts (Add facility with 3 sites links 3 rows):
// they are merged into one signal so open pages reload once.
const MERGE_MS = 400
let pending = null

/**
 * Tell open portfolio screens (Accounts, Facilities, the slot banner) that the
 * team's sites or accounts changed: added, saved, research requested, deleted.
 */
export function notifyPortfolioChanged() {
  if (typeof window === 'undefined') return
  clearTimeout(pending)
  pending = setTimeout(() => {
    pending = null
    window.dispatchEvent(new Event(PORTFOLIO_CHANGED_EVENT))
  }, MERGE_MS)
}

export function subscribePortfolioChanged(listener) {
  if (typeof window === 'undefined') return () => {}
  window.addEventListener(PORTFOLIO_CHANGED_EVENT, listener)
  return () => window.removeEventListener(PORTFOLIO_CHANGED_EVENT, listener)
}
