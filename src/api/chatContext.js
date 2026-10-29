import { supabase } from '../lib/supabaseClient.js'
import { getTeamId } from '../lib/teamId.js'
import { addressFromSite } from './teamResearch.js'
import { CHAT_TOPIC } from './abmChat.js'

/** Addresses shown on the card before "+N more". */
export const CONTEXT_CARD_ADDRESS_LIMIT = 3

const ID_RE = /^[0-9a-f-]{32,36}$/i

const accountNameCache = new Map()
const siteAddressCache = new Map()

function text(value) {
  return String(value || '').trim()
}

function looksLikeId(value) {
  return ID_RE.test(text(value))
}

async function lookupAccountName(accountId) {
  const id = text(accountId)
  if (!looksLikeId(id)) return ''
  if (accountNameCache.has(id)) return accountNameCache.get(id)
  try {
    const { data, error } = await supabase
      .from('accounts')
      .select('company_name')
      .eq('account_id', id)
      .maybeSingle()
    if (error) return ''
    const name = text(data?.company_name)
    if (name) accountNameCache.set(id, name)
    return name
  } catch {
    return ''
  }
}

async function lookupSiteAddresses(siteIds) {
  const ids = [...new Set((siteIds || []).map(text).filter(looksLikeId))]
  const out = new Map()
  const missing = []
  for (const id of ids) {
    if (siteAddressCache.has(id)) out.set(id, siteAddressCache.get(id))
    else missing.push(id)
  }
  if (missing.length) {
    try {
      const { data, error } = await supabase
        .from('account_sites')
        .select('site_id, full_address, street, city, state, zip')
        .in('site_id', missing)
      if (!error) {
        for (const row of data || []) {
          const address = addressFromSite(row)
          if (address) {
            siteAddressCache.set(row.site_id, address)
            out.set(row.site_id, address)
          }
        }
      }
    } catch {
      // The card just shows less when a lookup fails.
    }
  }
  return out
}

/** Whole-team portfolio: total facility count and the first few addresses. */
async function loadPortfolioSummary() {
  try {
    const teamId = await getTeamId()
    const { data, error, count } = await supabase
      .from('automatisor_team_site')
      .select('site_id', { count: 'exact' })
      .eq('team_id', teamId)
      .order('id', { ascending: true })
      .limit(CONTEXT_CARD_ADDRESS_LIMIT)
    if (error) return { total: 0, addresses: [] }
    const siteIds = (data || []).map((row) => row.site_id)
    const byId = await lookupSiteAddresses(siteIds)
    return {
      total: Number.isFinite(count) ? count : siteIds.length,
      addresses: siteIds.map((id) => byId.get(id)).filter(Boolean),
    }
  } catch {
    return { total: 0, addresses: [] }
  }
}

function matchAddress(match) {
  return text(match?.facility_address || match?.facilityAddress || match?.facility || match?.address)
}

function icpAddresses(matches) {
  const seen = new Set()
  const addresses = []
  for (const match of Array.isArray(matches) ? matches : []) {
    const address = matchAddress(match)
    const key = address.toLowerCase()
    if (!address || seen.has(key)) continue
    seen.add(key)
    addresses.push(address)
  }
  return addresses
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

  const siteAddress = async () => {
    const fromMeta = text(
      meta.facilityAddress || (topic === CHAT_TOPIC.FITMENT ? meta.description : ''),
    )
    if (fromMeta) return fromMeta
    const looked = (await lookupSiteAddresses([siteId])).get(text(siteId))
    return looked || scopeAddress
  }

  switch (topic) {
    case CHAT_TOPIC.ACCOUNT_SIGNALS: {
      result.primary = (await lookupAccountName(accountId)) || 'Account'
      signalLines()
      break
    }
    case CHAT_TOPIC.FACILITY_SIGNALS: {
      const [address, account] = await Promise.all([siteAddress(), lookupAccountName(accountId)])
      result.primary = address || 'Facility'
      if (account) {
        result.account = account
        result.lines.push(account)
      }
      signalLines()
      break
    }
    case CHAT_TOPIC.FITMENT: {
      const [address, account] = await Promise.all([siteAddress(), lookupAccountName(accountId)])
      result.primary = address || 'Facility'
      if (account) {
        result.account = account
        result.lines.push(account)
      }
      result.tag = text(meta.fitmentVerdict)
      break
    }
    case CHAT_TOPIC.FACILITY_REPORT: {
      const [address, account] = await Promise.all([siteAddress(), lookupAccountName(accountId)])
      result.primary = address || 'Facility'
      if (account) {
        result.account = account
        result.lines.push(account)
      }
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
      const all = icpAddresses(meta.matches)
      if (all.length) result.lines.push(`${all.length} ${all.length === 1 ? 'facility' : 'facilities'} matched`)
      result.addressTotal = all.length
      result.addresses = all.slice(0, CONTEXT_CARD_ADDRESS_LIMIT)
      break
    }
    case CHAT_TOPIC.FACILITY_ICP: {
      result.primary = text(meta.segmentName) || text(meta.icpCriteria) || 'Ideal facility profile'
      if (text(meta.icpCriteria) && text(meta.icpCriteria) !== result.primary) {
        result.lines.push(clip(meta.icpCriteria, 220))
      }
      result.tag = text(meta.segmentFitment)
      const address = await siteAddress()
      if (address) {
        result.addresses = [address]
        result.addressTotal = 1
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
    default:
      return null
  }

  return result
}
