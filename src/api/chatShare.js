import { invokeAuthedFunction } from '../lib/invokeAuthedFunction.js'
import { workEmailError } from '../lib/workEmail.js'
import { loadChatContext } from './chatContext.js'
import { CHAT_TOPIC } from './abmChat.js'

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

export const MAX_SHARE_MESSAGE = 500

/**
 * The "Facility: Target, 2050 E Beamer St + 3 more" line of the share email.
 * Returns null when the chat has nothing worth showing, so the email leaves the line out.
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

  const topic = chatContext.topic
  const first = ctx.addresses[0] || ''
  const more = Math.max(0, (ctx.addressTotal || 0) - 1)
  const withMore = (value) => (value && more > 0 ? `${value} + ${more} more` : value)

  let label = ''
  let value = ''
  if (topic === CHAT_TOPIC.ACCOUNT_SIGNALS || topic === CHAT_TOPIC.MESSAGING_SIGNALS || topic === CHAT_TOPIC.MESSAGING_STRATEGY) {
    // primary falls back to the word "Account" when the name could not be found.
    label = 'Account'
    value = ctx.primary && ctx.primary !== 'Account' ? ctx.primary : ''
  } else if (
    topic === CHAT_TOPIC.FACILITY_SIGNALS ||
    topic === CHAT_TOPIC.FITMENT ||
    topic === CHAT_TOPIC.FACILITY_REPORT
  ) {
    label = 'Facility'
    const address = ctx.primary && ctx.primary !== 'Facility' ? ctx.primary : ''
    value = [ctx.account, address].filter(Boolean).join(', ')
  } else if (topic === CHAT_TOPIC.FACILITY_ICP) {
    label = 'Facility'
    value = first
  } else if (topic === CHAT_TOPIC.ICP) {
    label = 'Facilities'
    value = withMore(first)
  } else if (topic === CHAT_TOPIC.FACILITIES) {
    label = 'Facilities'
    value = ctx.primary
  }

  value = String(value || '').trim().slice(0, 300)
  return value ? { label, value } : null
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
  const data = await invokeAuthedFunction('share-ask-chat', {
    sessionId,
    emails: list,
    message: String(message || '').trim().slice(0, MAX_SHARE_MESSAGE),
    detail,
    askContext: compactAskContext(askContext),
  })
  return Array.isArray(data?.results) ? data.results : []
}
