import { icpMatchSiteId } from '../api/icp.js'

/** ICP segment Ask — track which facility site_ids were explained in session messages. */

export function matchSiteIdFromIcpMatch(match) {
  return icpMatchSiteId(match)
}

export function currentIcpMatchSiteIds(matches) {
  const ids = new Set()
  for (const match of matches || []) {
    const id = matchSiteIdFromIcpMatch(match)
    if (id) ids.add(id)
  }
  return ids
}

/** Segment-wide Discover ICP Ask (not single-facility). */
export function isSegmentWideIcpAsk(topic, signalMeta) {
  if (topic !== 'icp') return false
  if (String(signalMeta?.siteIdFilter || '').trim()) return false
  if (String(signalMeta?.accountIdFilter || '').trim()) return false
  return true
}

/**
 * Site IDs already covered in this session — from message metadata, with legacy
 * fallback that matches ### facility headings to match addresses in prior replies.
 */
export function collectAnsweredIcpSiteIds(messages, matches = []) {
  const ids = new Set()

  for (const msg of messages || []) {
    const metaIds = msg?.metadata?.icp_site_ids
    if (!Array.isArray(metaIds)) continue
    for (const id of metaIds) {
      const normalized = String(id || '').trim()
      if (normalized) ids.add(normalized)
    }
  }
  if (ids.size > 0) return ids

  const assistantText = (messages || [])
    .filter((m) => m.role === 'assistant')
    .map((m) => String(m.content || ''))
    .join('\n')
  if (!assistantText.trim()) return ids

  for (const match of matches || []) {
    const siteId = matchSiteIdFromIcpMatch(match)
    if (!siteId) continue
    const address = String(match.facility_address || match.facility || '').trim()
    const account = String(match.account_name || '').trim()
    if (address && assistantText.includes(address)) {
      ids.add(siteId)
      continue
    }
    if (account && address) {
      const street = address.split(',')[0]?.trim()
      if (street && assistantText.includes(account) && assistantText.includes(street)) {
        ids.add(siteId)
      }
    }
  }

  return ids
}

export function getUnansweredIcpSiteIds(messages, matches) {
  const current = currentIcpMatchSiteIds(matches)
  const answered = collectAnsweredIcpSiteIds(messages, matches)
  return [...current].filter((id) => !answered.has(id))
}

export function buildIcpSegmentAskPlan({ topic, signalMeta, messages }) {
  const matches = signalMeta?.matches || []
  if (!isSegmentWideIcpAsk(topic, signalMeta)) {
    return { kind: 'none' }
  }

  const unanswered = getUnansweredIcpSiteIds(messages, matches)
  const hasAssistant = (messages || []).some((m) => m.role === 'assistant')

  if (!hasAssistant) {
    return {
      kind: 'initial',
      siteIds: [...currentIcpMatchSiteIds(matches)],
      userText: null,
    }
  }

  if (!unanswered.length) {
    return { kind: 'none' }
  }

  return {
    kind: 'incremental',
    siteIds: unanswered,
    userText: null,
  }
}
