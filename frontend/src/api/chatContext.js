import { apiPost } from '../lib/apiClient.js'
import { getTeamId } from '../lib/teamId.js'
import { CHAT_TOPIC } from './abmChat.js'

/** Addresses shown on the card before "+N more". */
export const CONTEXT_CARD_ADDRESS_LIMIT = 3

const ID_RE = /^[0-9a-f-]{32,36}$/i

const accountNameCache = new Map()
const siteDetailCache = new Map()

function text(value) {
  return String(value || '').trim()
}

function looksLikeId(value) {
  return ID_RE.test(text(value))
}

async function lookupAccountNames(accountIds) {
  const ids = [...new Set((accountIds || []).map(text).filter(looksLikeId))]
  const missing = ids.filter((id) => !accountNameCache.has(id))
  if (missing.length) {
    try {
      const found = (await apiPost('/lookups/account-names', { accountIds: missing })) || {}
      for (const [accountId, name] of Object.entries(found)) {
        if (text(name)) accountNameCache.set(accountId, text(name))
      }
    } catch {
      // A missing name leaves the address on its own.
    }
    for (const id of missing) {
      if (!accountNameCache.has(id)) accountNameCache.set(id, '')
    }
  }
  return new Map(ids.map((id) => [id, accountNameCache.get(id) || '']))
}

async function lookupAccountName(accountId) {
  const names = await lookupAccountNames([accountId])
  return names.get(text(accountId)) || ''
}

/** Address plus the account it belongs to, so every address line can name the account. */
function formatAddressLine(accountName, address) {
  const name = text(accountName)
  const place = text(address)
  if (name && place) return `${name} · ${place}`
  return place || name
}

async function lookupSites(siteIds) {
  const ids = [...new Set((siteIds || []).map(text).filter(looksLikeId))]
  const out = new Map()
  const missing = []
  for (const id of ids) {
    if (siteDetailCache.has(id)) out.set(id, siteDetailCache.get(id))
    else missing.push(id)
  }
  if (missing.length) {
    try {
      const found = (await apiPost('/lookups/sites', { siteIds: missing })) || {}
      for (const [siteId, site] of Object.entries(found)) {
        if (!site?.address) continue
        const detail = { address: site.address, accountId: text(site.accountId) }
        siteDetailCache.set(siteId, detail)
        out.set(siteId, detail)
      }
    } catch {
      // The card just shows less when a lookup fails.
    }
  }
  return out
}

async function labeledAddresses(entries) {
  const names = await lookupAccountNames(entries.map((entry) => entry.accountId))
  return entries
    .map((entry) => formatAddressLine(names.get(text(entry.accountId)), entry.address))
    .filter(Boolean)
}

/** Whole-team portfolio: total facility count and the first few addresses. */
async function loadPortfolioSummary() {
  try {
    const teamId = await getTeamId()
    return await apiPost('/lookups/portfolio-summary', { teamId, limit: CONTEXT_CARD_ADDRESS_LIMIT })
  } catch {
    return { total: 0, addresses: [] }
  }
}

function matchAddress(match) {
  return text(match?.facility_address || match?.facilityAddress || match?.facility || match?.address)
}

async function icpAddresses(matches) {
  const seen = new Set()
  const entries = []
  for (const match of Array.isArray(matches) ? matches : []) {
    const address = matchAddress(match)
    const accountId = text(match?.account_id || match?.abm_account_id)
    const key = `${accountId}|${address.toLowerCase()}`
    if (!address || seen.has(key)) continue
    seen.add(key)
    entries.push({ address, accountId })
  }
  return labeledAddresses(entries)
}

function clip(value, max) {
  const s = text(value)
  return s.length > max ? `${s.slice(0, max - 1)}…` : s
}

const KIND_LABEL = {
  [CHAT_TOPIC.ACCOUNT_SIGNALS]: 'Account signal',
  [CHAT_TOPIC.FACILITY_SIGNALS]: 'Facility signal',
  [CHAT_TOPIC.FITMENT]: 'Facility fitment',
  [CHAT_TOPIC.FACILITY_REPORT]: 'Facility report',
  [CHAT_TOPIC.MESSAGING_SIGNALS]: 'Messaging · relevant signals',
  [CHAT_TOPIC.MESSAGING_STRATEGY]: 'Messaging · strategy',
  [CHAT_TOPIC.ICP]: 'Ideal facility profile',
  [CHAT_TOPIC.FACILITY_ICP]: 'Profile · facility',
  [CHAT_TOPIC.FACILITIES]: 'Facilities portfolio',
  [CHAT_TOPIC.REPLY_DRAFT]: 'Reply draft',
}

/**
 * Describe what a chat is about, for the card at the top of the Ask drawer.
 * Names come from the saved chat context first, then a light lookup by id.
 *
 * Returns null for chat types that have no card.
 * Shape: { kind, primary, lines[], tag, addresses[], addressTotal }
 */
export async function loadChatContext({
  topic,
  accountId = '',
  siteId = '',
  signal = '',
  signalMeta = null,
  contextScope = '',
  showSignalLines = true,
}) {
  const kind = KIND_LABEL[topic]
  if (!kind) return null

  const meta = signalMeta && typeof signalMeta === 'object' ? signalMeta : {}
  const result = { kind, primary: '', account: '', lines: [], tag: '', addresses: [], addressTotal: 0 }

  const signalTitle = text(signal || meta.signal)
  const signalLines = () => {
    if (!showSignalLines) return
    if (signalTitle) result.lines.push(clip(signalTitle, 140))
    const description = text(meta.description)
    // Fitment and report put the facility address in description; that is not a signal.
    if (description && topic !== CHAT_TOPIC.FITMENT && topic !== CHAT_TOPIC.FACILITY_REPORT) {
      result.lines.push(clip(description, 220))
    }
  }

  const scopeAddress =
    contextScope && !['account', 'messaging'].includes(text(contextScope)) && !looksLikeId(contextScope)
      ? text(contextScope)
      : ''

  const resolveSite = async () => {
    const fromMeta = text(
      meta.facilityAddress || (topic === CHAT_TOPIC.FITMENT ? meta.description : ''),
    )
    const site = (await lookupSites([siteId])).get(text(siteId))
    const address = fromMeta || site?.address || scopeAddress
    const account = await lookupAccountName(accountId || site?.accountId)
    return { address, account, label: formatAddressLine(account, address) }
  }

  switch (topic) {
    case CHAT_TOPIC.ACCOUNT_SIGNALS: {
      result.primary = (await lookupAccountName(accountId)) || 'Account'
      signalLines()
      break
    }
    case CHAT_TOPIC.FACILITY_SIGNALS: {
      const site = await resolveSite()
      result.primary = site.label || 'Facility'
      result.account = site.account
      signalLines()
      break
    }
    case CHAT_TOPIC.FITMENT: {
      const site = await resolveSite()
      result.primary = site.label || 'Facility'
      result.account = site.account
      result.tag = text(meta.fitmentVerdict)
      break
    }
    case CHAT_TOPIC.FACILITY_REPORT: {
      // Discover, before this team's research: the company and its warehouse check.
      if (meta.researchLevel === 'micro') {
        const evidence = meta.levelEvidence || {}
        result.kind = 'Discovery'
        result.primary = text(evidence.company) || (await lookupAccountName(accountId)) || 'Facility'
        const summary = text(evidence.text)
        if (summary) result.lines.push(summary)
        break
      }
      const site = await resolveSite()
      result.primary = site.label || 'Facility'
      result.account = site.account
      break
    }
    case CHAT_TOPIC.MESSAGING_SIGNALS:
    case CHAT_TOPIC.MESSAGING_STRATEGY: {
      result.primary = (await lookupAccountName(accountId)) || 'Account'
      if (showSignalLines && signalTitle) result.lines.push(clip(signalTitle, 140))
      break
    }
    case CHAT_TOPIC.ICP: {
      result.primary = text(meta.segmentName) || text(meta.icpCriteria) || 'Ideal facility profile'
      if (text(meta.icpCriteria) && text(meta.icpCriteria) !== result.primary) {
        result.lines.push(clip(meta.icpCriteria, 220))
      }
      result.tag = text(meta.segmentFitment)
      const all = await icpAddresses(meta.matches)
      if (all.length) result.lines.push(`${all.length} ${all.length === 1 ? 'facility' : 'facilities'} matched`)
      result.addressTotal = all.length
      result.allAddresses = all
      result.addresses = all.slice(0, CONTEXT_CARD_ADDRESS_LIMIT)
      break
    }
    case CHAT_TOPIC.FACILITY_ICP: {
      result.primary = text(meta.segmentName) || text(meta.icpCriteria) || 'Ideal facility profile'
      if (text(meta.icpCriteria) && text(meta.icpCriteria) !== result.primary) {
        result.lines.push(clip(meta.icpCriteria, 220))
      }
      result.tag = text(meta.segmentFitment)
      const site = await resolveSite()
      if (site.address) {
        result.addresses = [site.label]
        result.allAddresses = result.addresses
        result.addressTotal = 1
        result.account = site.account
      }
      break
    }
    case CHAT_TOPIC.FACILITIES: {
      const portfolio = await loadPortfolioSummary()
      result.primary = portfolio.total
        ? `All team facilities (${portfolio.total})`
        : 'All team facilities'
      result.addresses = portfolio.addresses
      result.addressTotal = portfolio.total
      break
    }
    case CHAT_TOPIC.REPLY_DRAFT: {
      result.primary = text(meta.recipientName) || 'Reply'
      result.account = text(meta.accountName) || (await lookupAccountName(accountId))
      if (text(meta.campaignName)) result.lines.push(`Campaign: ${clip(meta.campaignName, 140)}`)
      break
    }
    default:
      return null
  }

  return result
}
