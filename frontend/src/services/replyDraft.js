/**
 * Drafted replies for campaign conversations (browser side).
 *
 * When a prospect writes back, Automatisor drafts the seller's next email. The backend
 * usually writes the first draft the moment the reply arrives; this file asks for it when the
 * backend did not, and keeps the seller's edits. The draft lives in an Ask chat (topic
 * "reply draft"), keyed to the person and to their latest message. The prompt is built in the
 * backend for every turn of that chat: backend/app/domain/reply_draft.py.
 */
import { CHAT_TOPIC, getReplyDraftEdit, saveReplyDraftEdit } from '../api/abmChat.js'
import { draftForRequest } from '../lib/replyDraftShared.js'

export {
  REPLY_DRAFT_REQUEST,
  extractDraft,
  isReplyDraftRequest,
  latestDraftIn,
  latestInboundNeedingReply,
  replyChatKey,
  replyDraftKey,
  replyDraftRequest,
} from '../lib/replyDraftShared.js'

export function isReplyDraftTopic(topic) {
  return topic === CHAT_TOPIC.REPLY_DRAFT
}

// ---- The seller's own edits -------------------------------------------------
// Saved on this draft's chat row. Until the server confirms a save, a copy waits
// in this browser, so a closed tab or failed save loses nothing. A waiting copy
// is always newer than the server's, so it wins on load.

const PENDING_PREFIX = 'automatisor:reply-draft:'

function readPendingEdit(draftKey) {
  try {
    const value = window.localStorage.getItem(PENDING_PREFIX + draftKey)
    return typeof value === 'string' ? value : null
  } catch {
    return null
  }
}

export function keepPendingEdit(draftKey, text) {
  if (!draftKey) return
  try {
    window.localStorage.setItem(PENDING_PREFIX + draftKey, text)
  } catch {
    /* storage full or blocked: the server save still runs */
  }
}

export function forgetPendingEdit(draftKey) {
  try {
    window.localStorage.removeItem(PENDING_PREFIX + draftKey)
  } catch {
    /* ignore */
  }
}

/** Save the reply-box text to its own draft chat. */
export async function saveReplyEdit({ sessionId, draftKey, text }) {
  keepPendingEdit(draftKey, text)
  if (!sessionId) throw new Error('No draft chat yet')
  await saveReplyDraftEdit(sessionId, text, draftKey)
  // Only drop the waiting copy if nothing newer replaced it meanwhile.
  if (readPendingEdit(draftKey) === text) forgetPendingEdit(draftKey)
}

const inflightDrafts = new Map()

/**
 * Open (or create) this person's draft chat and return the draft that answers their
 * latest message, asking for it when the chat does not have it yet.
 * chatKey: the person's chat. draftKey and inbound: the message being answered. request: the
 * text that asks for a draft (the same words every time, as the server uses).
 * One request per message at a time. The chat service is passed in to avoid an import cycle.
 */
export function ensureReplyDraft({ chat, accountId, chatKey, draftKey, request, inbound, signalMeta }) {
  if (!chatKey || !draftKey || !request) return Promise.resolve({ draft: '', sessionId: null })
  const existing = inflightDrafts.get(draftKey)
  if (existing) return existing
  const pending = (async () => {
    const { sessionId, messages } = await chat.openAskSession({
      accountId,
      contextScope: 'account',
      topic: CHAT_TOPIC.REPLY_DRAFT,
      signal: chatKey,
    })
    const waiting = readPendingEdit(draftKey)
    const edit = waiting ?? (await getReplyDraftEdit(sessionId, draftKey).catch(() => null))
    const found = draftForRequest(messages, request, inbound)
    if (found) return { draft: found, sessionId, edit }
    const { messages: updated } = await chat.sendAskMessage({
      sessionId,
      accountId,
      contextScope: 'account',
      topic: CHAT_TOPIC.REPLY_DRAFT,
      signalMeta,
      userText: request,
      history: messages,
    })
    return { draft: draftForRequest(updated, request, inbound) || '', sessionId, edit }
  })().finally(() => {
    if (inflightDrafts.get(draftKey) === pending) inflightDrafts.delete(draftKey)
  })
  inflightDrafts.set(draftKey, pending)
  return pending
}
