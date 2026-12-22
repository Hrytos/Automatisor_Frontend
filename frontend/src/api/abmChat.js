import { ApiError, apiPost } from '../lib/apiClient.js'
import { supabase } from '../lib/supabaseClient.js'
import { getTeamId } from '../lib/teamId.js'
import { publicChatMessages } from '../lib/chatArchive.js'

export const CHAT_TOPIC = {
  ACCOUNT_SIGNALS: 'Account signals',
  FACILITY_SIGNALS: 'Facility Signals',
  FITMENT: 'Fitment',
  ICP: 'icp',
  FACILITY_ICP: 'facility ICP',
  MESSAGING_SIGNALS: 'messaging signals',
  MESSAGING_STRATEGY: 'messaging strategy',
  FACILITY_REPORT: 'facility report',
  /** Facilities page: one chat across the whole portfolio. */
  FACILITIES: 'facilities',
  /** Geo warehouse site finder (`src/services/discovery/`). */
  DISCOVERY: 'discovery',
  /** Conversations: the drafted next reply to one prospect, and the chat about it. */
  REPLY_DRAFT: 'reply draft',
}

export const ARCHIVE_REASON = {
  SOLUTION_CHANGE: 'solution_change',
}

/** Topics invalidated when the team solution changes (ICP excluded). */
export const SOLUTION_STALE_TOPICS = [
  CHAT_TOPIC.ACCOUNT_SIGNALS,
  CHAT_TOPIC.FACILITY_SIGNALS,
  CHAT_TOPIC.FITMENT,
  CHAT_TOPIC.MESSAGING_SIGNALS,
  CHAT_TOPIC.MESSAGING_STRATEGY,
  CHAT_TOPIC.FACILITY_REPORT,
  CHAT_TOPIC.FACILITIES,
  CHAT_TOPIC.REPLY_DRAFT,
]

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

function asText(value) {
  return String(value || '').trim()
}

function asUuid(value) {
  const trimmed = asText(value)
  return UUID_RE.test(trimmed) ? trimmed : null
}

function publicMessages(messages) {
  return publicChatMessages(messages)
}

function formatSessionTitle(row) {
  const title = String(row?.title || '').trim()
  if (title) return title
  const created = row?.created_at
  if (created) {
    try {
      return `Chat - ${new Date(created).toLocaleString()}`
    } catch {
      /* fall through */
    }
  }
  return 'New chat'
}

function mapSession(row) {
  if (!row) return null
  return {
    sessionId: row.session_id,
    title: row.title,
    displayLabel: formatSessionTitle(row),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    topic: row.topic,
    topicRef: '',
    archivedAt: row.archived_at || null,
    archiveReason: row.archive_reason || null,
    archived: !!row.archived_at,
    forked: !!row.forked_from_session_id,
  }
}

export function isFacilityReportTopic(topic) {
  return topic === CHAT_TOPIC.FACILITY_REPORT
}

export function isFacilitiesPortfolioTopic(topic) {
  return topic === CHAT_TOPIC.FACILITIES
}

export function chatIdentity({
  topic,
  accountId = '',
  siteId = '',
  siteRef = '',
  icpId = '',
  signal = '',
} = {}) {
  return {
    topic: asText(topic),
    account_id: asUuid(accountId),
    site_id: asUuid(siteId || siteRef),
    icp_id: asUuid(icpId),
    signal: asText(signal) || null,
  }
}

export function chatIdentityReady(ident) {
  const { topic, account_id, site_id, icp_id, signal } = ident || {}
  if (!topic) return false
  if (topic === CHAT_TOPIC.ACCOUNT_SIGNALS) return !!(account_id && signal)
  if (topic === CHAT_TOPIC.FACILITY_SIGNALS) return !!(site_id && signal)
  if (topic === CHAT_TOPIC.FITMENT) return !!site_id
  if (topic === CHAT_TOPIC.ICP) return !!icp_id
  if (topic === CHAT_TOPIC.FACILITY_ICP) return !!(icp_id && site_id)
  if (topic === CHAT_TOPIC.MESSAGING_SIGNALS || topic === CHAT_TOPIC.MESSAGING_STRATEGY) {
    return !!account_id
  }
  if (topic === CHAT_TOPIC.FACILITY_REPORT) return !!account_id
  if (topic === CHAT_TOPIC.FACILITIES) return true
  if (topic === CHAT_TOPIC.REPLY_DRAFT) return !!(account_id && signal)
  return false
}

/** Identity fields the backend expects (it re-derives and validates them). */
function identityBody(input = {}) {
  return {
    topic: input.topic,
    accountId: input.accountId || '',
    siteId: input.siteId || '',
    siteRef: input.siteRef || '',
    icpId: input.icpId || '',
    signal: input.signal || '',
  }
}

/**
 * Freeze open Ask threads whose answers depend on the team solution.
 * Empty threads are left live. The next open creates a new session.
 * Ideal facility profile chats are not in SOLUTION_STALE_TOPICS.
 */
export async function archiveSolutionStaleChatSessions() {
  const teamId = await getTeamId()
  return apiPost('/chats/archive-solution-stale', { teamId })
}

const inflightByIdentity = new Map()

function identityCacheKey(ident) {
  return [
    ident.topic,
    ident.account_id || '',
    ident.site_id || '',
    ident.icp_id || '',
    ident.signal || '',
  ].join('|')
}

/**
 * One row per Ask identity. Concurrent opens (React StrictMode) share the same
 * in-flight lookup/insert so we do not create two sessions for one click.
 */
export async function findOrCreateChatSession(input) {
  const ident = chatIdentity(input)
  if (!chatIdentityReady(ident)) {
    throw new Error('Chat identity is incomplete for this topic')
  }

  const key = identityCacheKey(ident)
  const existing = inflightByIdentity.get(key)
  if (existing) return existing

  const pending = findOrCreateChatSessionNow(ident, input).finally(() => {
    if (inflightByIdentity.get(key) === pending) inflightByIdentity.delete(key)
  })
  inflightByIdentity.set(key, pending)
  return pending
}

async function findOrCreateChatSessionNow(ident, input) {
  const teamId = await getTeamId()
  return apiPost('/chats/find-or-create-session', { teamId, identity: identityBody({ ...input, topic: ident.topic }) })
}

export async function listAskContextSessions(input) {
  const teamId = await getTeamId()
  const rows = await apiPost('/chats/list-identity-sessions', { teamId, identity: identityBody(input) })
  return (rows || []).map(mapSession)
}

export async function listFacilityReportSessions(input) {
  return listAskContextSessions({
    ...input,
    topic: CHAT_TOPIC.FACILITY_REPORT,
  })
}

export async function listRecentArchivedSessions() {
  return []
}

export const CHAT_ACTIVITY_EVENT = 'automatisor:chat-activity'

/** Tell listeners (the sidebar's recent chats) that a chat changed. */
function announceChatActivity() {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(CHAT_ACTIVITY_EVENT))
}

/**
 * The signed-in user's latest chats across every topic, newest first.
 * Includes copies of chats shared with them, whether or not they have written in them.
 * Returns [] when the migration is not installed yet, so the sidebar just stays empty.
 */
export async function listRecentChats(limit = 3) {
  // The workspace team, so a super admin sees the chats of the team they are working in.
  let teamId = null
  try {
    teamId = await getTeamId()
  } catch {
    teamId = null
  }
  return (await apiPost('/chats/list-recent', { teamId, limit })) || []
}

export async function createFacilityReportSession(input) {
  if (!chatIdentity({ ...input, topic: CHAT_TOPIC.FACILITY_REPORT }).account_id) {
    throw new Error('accountId is required')
  }
  const teamId = await getTeamId()
  const row = await apiPost('/chats/create-session', {
    teamId,
    identity: identityBody({ ...input, topic: CHAT_TOPIC.FACILITY_REPORT }),
    title: input.title || null,
  })
  return mapSession(row)
}

export async function createFacilitiesPortfolioSession(input = {}) {
  const teamId = await getTeamId()
  const row = await apiPost('/chats/create-session', {
    teamId,
    identity: identityBody({ topic: CHAT_TOPIC.FACILITIES }),
    title: input.title || null,
  })
  return mapSession(row)
}

export async function listFacilitiesPortfolioSessions() {
  return listAskContextSessions({ topic: CHAT_TOPIC.FACILITIES })
}

function firstLiveSession(sessions) {
  return (sessions || []).find((session) => !session?.archived && !session?.forked) || null
}

export async function openFacilitiesPortfolioSession() {
  const sessions = await listFacilitiesPortfolioSessions()
  const latest = firstLiveSession(sessions)
  if (latest) {
    const messages = await getSessionMessages(latest.sessionId)
    return { session: latest, sessions, messages }
  }
  const created = await createFacilitiesPortfolioSession()
  return { session: created, sessions: [created, ...sessions], messages: [] }
}

export async function openFacilityReportSession(input) {
  const sessions = await listFacilityReportSessions(input)
  const latest = firstLiveSession(sessions)
  if (latest) {
    const messages = await getSessionMessages(latest.sessionId)
    return { session: latest, sessions, messages }
  }
  const created = await createFacilityReportSession(input)
  return { session: created, sessions: [created, ...sessions], messages: [] }
}

export async function getReadableChatSession(sessionId) {
  return mapReadableSession(await apiPost('/chats/read-shared', { sessionId }))
}

function mapReadableSession(data) {
  const ctx = data.ask_context && typeof data.ask_context === 'object' ? data.ask_context : {}
  const access =
    data.access === 'shared_with' ? 'shared_with' : data.access === 'owner' || data.access === 'sharer' ? 'owner' : 'grant'
  return {
    access,
    sessionId: data.session_id,
    title: data.title || '',
    topic: data.topic,
    accountId: data.account_id || '',
    siteId: data.site_id || '',
    icpId: data.icp_id || '',
    signal: data.signal || '',
    messages: publicMessages(data.messages),
    archived: !!data.archived_at,
    teamId: data.team_id || '',
    contextScope: typeof ctx.contextScope === 'string' ? ctx.contextScope : null,
    signalMeta: ctx.signalMeta && typeof ctx.signalMeta === 'object' ? ctx.signalMeta : undefined,
    sharedByName: data.shared_by_name || '',
    participants: (Array.isArray(data.participants) ? data.participants : []).map((person) => ({
      userId: person.user_id,
      name: person.name || 'Teammate',
      role: person.role === 'sharer' ? 'sharer' : 'shared_with',
    })),
  }
}

/**
 * Live messages for an open chat. Supabase Realtime only signals that the chat changed;
 * the messages are re-read through the API. No-ops when Realtime is not enabled for the table.
 */
export function subscribeToChat(sessionId, onMessages) {
  if (!sessionId || !supabase) return () => {}
  const channel = supabase
    .channel(`chat-${sessionId}`)
    .on(
      'postgres_changes',
      { event: 'UPDATE', schema: 'public', table: 'automatisor_chatbot', filter: `session_id=eq.${sessionId}` },
      () => {
        getReadableChatSession(sessionId)
          .then((row) => onMessages(row.messages))
          .catch(() => {})
      },
    )
    .subscribe()
  return () => {
    supabase.removeChannel(channel)
  }
}

/** Sharer only. */
export async function removeChatParticipant(sessionId, userId) {
  await apiPost('/chats/remove-participant', { sessionId, userId })
}

/**
 * Create (or return) the signed-in user's own copy of a chat shared with them.
 * The copy starts with the transcript as it was when it was shared.
 */
export async function forkChatSession(sessionId) {
  return mapReadableSession(await apiPost('/chats/fork', { sessionId }))
}

export async function getSessionDetails(sessionId) {
  const teamId = await getTeamId()
  const row = await apiPost('/chats/get-session', { teamId, sessionId })
  return {
    ...mapSession(row),
    messages: publicMessages(row.messages),
  }
}

export async function getSessionMessages(sessionId) {
  const details = await getSessionDetails(sessionId)
  return details.messages
}

export async function appendMessages(sessionId, newMessages) {
  const teamId = await getTeamId()
  const result = await apiPost('/chats/append', { teamId, sessionId, messages: newMessages || [] })
  announceChatActivity()
  return result
}

/** Collaborative chats append on the server; falls back to the owner-only path. */
export async function appendSharedChatMessages(sessionId, newMessages) {
  const result = await apiPost('/chats/append-shared', { sessionId, messages: newMessages || [] })
  announceChatActivity()
  return result
}

export async function appendChatUserMessage(sessionId, newMessages) {
  try {
    return await appendSharedChatMessages(sessionId, newMessages)
  } catch (err) {
    if (err instanceof ApiError && err.code === 'collaborative_unavailable') {
      return appendMessages(sessionId, newMessages)
    }
    throw err
  }
}

export async function setMessageFeedback(sessionId, messageIndex, feedback) {
  const teamId = await getTeamId()
  return apiPost('/chats/set-feedback', { teamId, sessionId, messageIndex, feedback: feedback ?? null })
}

/** Geo discovery — many sessions per user; resume by session_id only. */
export async function findOrCreateDiscoverySession({ sessionId = '' } = {}) {
  const teamId = await getTeamId()
  return apiPost('/chats/find-or-create-discovery-session', { teamId, sessionId: sessionId || null })
}

export async function listDiscoverySessions() {
  const teamId = await getTeamId()
  const rows = await apiPost('/chats/list-discovery-sessions', { teamId })
  return (rows || []).map((row) => {
    const messages = publicMessages(row.messages)
    return {
      ...mapSession(row),
      turns: row.turns ?? messages.length,
      // The first thing the user searched, to name the session in Discover's recent searches.
      firstQuery: String(row.firstQuery ?? messages.find((m) => m?.role === 'user')?.content ?? '').trim(),
    }
  })
}

/**
 * The reply box of a reply-draft chat is kept on the chat row itself, in
 * ask_context.signalMeta.replyBoxText, with replyBoxFor naming the reply it answers
 * (one chat holds every reply to a person). Chat turns write the same fields (the Ask
 * panel sends the reply box with every question), so one place holds the latest text.
 */
export async function getReplyDraftEdit(sessionId, draftKey) {
  if (!sessionId) return null
  return apiPost('/chats/get-reply-draft-edit', { sessionId, draftKey: draftKey || '' })
}

/** Save the reply box on its own draft chat row. Only the chat's owner can write it. */
export async function saveReplyDraftEdit(sessionId, text, draftKey) {
  await apiPost('/chats/save-reply-draft-edit', { sessionId, text, draftKey: draftKey || '' })
}
