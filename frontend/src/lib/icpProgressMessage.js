/** Onboarding step 4 — while ambiguity batch runs (UI only). */
export const ONBOARDING_SEED_ACCOUNTS_HEADLINE =
  'Adding few target accounts for free to get you started. You can always add more.'

/** User-facing status while ICP ranking runs (UI only). */
export function formatRankProgressMessage({ account, address } = {}) {
  const name = String(account || '').trim() || 'Account'
  const addr = String(address || '').trim()
  if (addr) return `Scoring ${name} — ${addr}`
  return `Scoring ${name}…`
}

const AMBIGUITY_TICK_MS = 2500

/** User-facing status while ambiguity runs (UI only). */
export function formatAmbiguityProgressMessage({ segmentLabel, account, address } = {}) {
  const segment = String(segmentLabel || '').trim() || 'ideal facility profile'
  const acct = String(account || '').trim()
  const addr = String(address || '').trim()
  if (acct && addr) return `Reviewing criteria for ${segment} — ${acct} — ${addr}`
  if (acct) return `Reviewing criteria for ${segment} — ${acct}`
  return `Reviewing criteria for ${segment}…`
}

function siteAccountLabel(site) {
  return site?.accountName || site?.account?.name || ''
}

/**
 * UI-only: rotate portfolio sites while an ambiguity LLM call is in flight.
 * Does not change scoring — gives the user a single updating status line.
 */
export function startAmbiguityProgressTicker(sites, { segmentLabel, onTick }) {
  const list = sites || []
  if (!list.length) {
    onTick?.(formatAmbiguityProgressMessage({ segmentLabel }))
    return () => {}
  }

  let index = 0
  const fire = () => {
    const site = list[index % list.length]
    index += 1
    onTick?.(
      formatAmbiguityProgressMessage({
        segmentLabel,
        account: siteAccountLabel(site),
        address: site.address,
      }),
    )
  }

  fire()
  const handle = list.length > 1 ? setInterval(fire, AMBIGUITY_TICK_MS) : null
  return () => {
    if (handle) clearInterval(handle)
  }
}
