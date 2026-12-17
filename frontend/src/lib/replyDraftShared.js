/**
 * Reply drafts: the pure helpers the browser needs (chat keys, finding the draft in a chat).
 * The prompt and the drafting run in the backend: backend/app/domain/reply_draft.py
 * (supabase/functions/_shared/replyDraftPrompt.js on autodeploy-dev).
 */

export const REPLY_DRAFT_TOPIC = 'reply draft'
export const REPLY_DRAFT_REQUEST = 'Draft my reply, and explain why you wrote it this way.'
// Wording used before 2026-12-14; still recognised in older chats.
const OLD_REPLY_DRAFT_REQUEST = 'Draft my reply to their latest message, and explain why you wrote it this way.'

function text(value) {
  return String(value ?? '').trim()
}

/** One chat per person: every draft for this recipient, and the questions about them, live in it. */
export function replyChatKey(enrollmentId) {
  return enrollmentId ? `reply:${enrollmentId}` : ''
}

/** Key for one reply we are answering (the person plus their message). Ties the reply box to it. */
export function replyDraftKey(enrollmentId, latestInbound) {
  if (!enrollmentId || !latestInbound) return ''
  const ref = latestInbound.id || latestInbound.nylas_message_id || latestInbound.occurred_at || ''
  return ref ? `reply:${enrollmentId}:${ref}` : ''
}

/** The prospect's message we should answer, or null when the seller spoke last. */
export function latestInboundNeedingReply(messages) {
  const list = Array.isArray(messages) ? messages : []
  const last = list[list.length - 1]
  return last?.direction === 'inbound' ? last : null
}

/** The request that opens each draft in the person's chat. Always the same words. */
export function replyDraftRequest() {
  return REPLY_DRAFT_REQUEST
}

/** True for a request that asks for a fresh draft. */
export function isReplyDraftRequest(content) {
  const s = text(content)
  return s === REPLY_DRAFT_REQUEST || s === OLD_REPLY_DRAFT_REQUEST
}

function timeOf(value) {
  const t = Date.parse(value || '')
  return Number.isFinite(t) ? t : null
}

/**
 * The draft that answers the prospect's message `inbound` in the person's chat: the newest
 * draft request made after that message arrived, and the draft that came back for it.
 * null: not asked yet. '': asked, answer not in yet. Otherwise the draft.
 */
export function draftForRequest(messages, request, inbound) {
  const list = Array.isArray(messages) ? messages : []
  const since = timeOf(inbound?.occurred_at)
  let index = -1
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const m = list[i]
    if (m?.role !== 'user' || text(m.content) !== text(request)) continue
    const asked = timeOf(m.created_at)
    if (since != null && asked != null && asked < since) break
    index = i
    break
  }
  if (index < 0) return null
  return latestDraftIn(list.slice(index + 1))
}

const DRAFT_BLOCK = /```draft[^\n]*\n([\s\S]*?)```/g

/** The last ```draft block in a chat reply, or ''. */
export function extractDraft(content) {
  const matches = [...String(content || '').matchAll(DRAFT_BLOCK)]
  const last = matches[matches.length - 1]
  return last ? last[1].trim() : ''
}

/** Newest draft anywhere in a chat. */
export function latestDraftIn(messages) {
  const list = Array.isArray(messages) ? messages : []
  for (let i = list.length - 1; i >= 0; i -= 1) {
    if (list[i]?.role !== 'assistant') continue
    const draft = extractDraft(list[i].content)
    if (draft) return draft
  }
  return ''
}

export const EMAIL_LENGTHS = [
  { value: 'short', label: 'Short (under 75 words)' },
  { value: 'medium', label: 'Medium (75 to 150 words)' },
  { value: 'detailed', label: 'Detailed (150 words or more)' },
]
