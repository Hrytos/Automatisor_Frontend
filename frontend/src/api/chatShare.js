import { apiPost } from '../lib/apiClient.js'
import { workEmailError } from '../lib/workEmail.js'
import { loadChatContext } from './chatContext.js'

const MAX_RECIPIENTS = 10

export function parseShareEmails(raw) {
  const parts = String(raw || '')
    .split(/[\s,;]+/)
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean)
  return [...new Set(parts)]
}

// Database limit is 256 KB for the saved context; stay clear of it.
const ASK_CONTEXT_SOFT_LIMIT = 200_000

/**
 * Large ICP segments carry a long `matches` list. When the context is too big, keep only
 * what the context card and the chat need to identify each match.
 */
export function compactAskContext(askContext) {
  if (!askContext || typeof askContext !== 'object') return null
  let size = 0
  try {
    size = JSON.stringify(askContext).length
  } catch {
    return null
  }
  const matches = askContext.signalMeta?.matches
  if (size <= ASK_CONTEXT_SOFT_LIMIT || !Array.isArray(matches)) return askContext

  const slim = matches.map((match) => ({
    account_id: match?.account_id,
    account_name: match?.account_name,
    site_id: match?.site_id,
    facility_address: match?.facility_address || match?.facility || '',
    fitment: match?.fitment,
  }))
  let next = { ...askContext, signalMeta: { ...askContext.signalMeta, matches: slim } }
  if (JSON.stringify(next).length > ASK_CONTEXT_SOFT_LIMIT) {
    next = { ...next, signalMeta: { ...next.signalMeta, matches: slim.slice(0, 500) } }
  }
  return next
}

export const MAX_SHARE_MESSAGE = 1000

function splitFacilityLine(line, accountName) {
  const value = String(line || '').trim()
  const name = String(accountName || '').trim()
  if (!value || value === 'Account' || value === 'Facility' || value.startsWith('All team facilities')) {
    return { accountName: name, address: '' }
  }
  if (name && value.startsWith(`${name} · `)) {
    return { accountName: name, address: value.slice(name.length + 3).trim() }
  }
  const sep = value.indexOf(' · ')
  if (sep > 0) {
    return { accountName: value.slice(0, sep).trim(), address: value.slice(sep + 3).trim() }
  }
  if (name) return { accountName: name, address: value === name ? '' : value }
  return { accountName: value, address: '' }
}

/**
 * Facility and topic lines for the share email.
 * Returns null when the chat has nothing worth showing.
 */
export async function buildShareEmailDetail(chatContext) {
  if (!chatContext?.topic) return null
  let ctx = null
  try {
    ctx = await loadChatContext(chatContext)
  } catch {
    return null
  }
  if (!ctx) return null

  const first = ctx.addresses?.[0] || ''
  const split = splitFacilityLine(first || ctx.primary, ctx.account)
  const more = first ? Math.max(0, (ctx.addressTotal || ctx.addresses.length) - 1) : 0
  const accountName = String(split.accountName || '').trim().slice(0, 120)
  const address = String(split.address || '').trim().slice(0, 180)
  const topic = String(ctx.kind || '').trim().slice(0, 80)
  if (!accountName && !address && !topic) return null
  return { accountName, address, more, topic }
}

export async function shareAskChat({ sessionId, emails, askContext = null, message = '', chatContext = null }) {
  const list = (emails || []).map((value) => String(value || '').trim().toLowerCase()).filter(Boolean)
  if (!sessionId) throw new Error('Open a chat before sharing it.')
  if (!list.length) throw new Error('Add at least one work email.')
  if (list.length > MAX_RECIPIENTS) throw new Error('Share with up to 10 people at a time.')
  for (const email of list) {
    const problem = workEmailError(email)
    if (problem) throw new Error(`${email}: ${problem}`)
  }

  const detail = await buildShareEmailDetail(chatContext)
  const data = await apiPost('/chat-share/share', {
    sessionId,
    emails: list,
    message: String(message || '').trim().slice(0, MAX_SHARE_MESSAGE),
    detail,
    askContext: compactAskContext(askContext),
  })
  return Array.isArray(data?.results) ? data.results : []
}
