const PORTFOLIO_CHANGED_EVENT = 'automatisor:portfolio-changed'

/** Tell open portfolio screens that team links changed (delete, and the slot shuffle that follows). */
export function notifyPortfolioChanged() {
  if (typeof window === 'undefined') return
  window.dispatchEvent(new Event(PORTFOLIO_CHANGED_EVENT))
}

export function subscribePortfolioChanged(listener) {
  if (typeof window === 'undefined') return () => {}
  window.addEventListener(PORTFOLIO_CHANGED_EVENT, listener)
  return () => window.removeEventListener(PORTFOLIO_CHANGED_EVENT, listener)
}
