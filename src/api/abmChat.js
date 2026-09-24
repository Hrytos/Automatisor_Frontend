import { supabase } from '../lib/supabaseClient.js'
import { getCurrentAbmUser } from '../lib/abmUser.js'
import { getTeamId } from '../lib/teamId.js'

export const CHAT_TOPIC = {
  ACCOUNT_SIGNALS: 'Account signals',
  FACILITY_SIGNALS: 'Facility Signals',
  FITMENT: 'Fitment',
  ICP: 'icp',
  FACILITY_ICP: 'facility ICP',
  MESSAGING_SIGNALS: 'messaging signals',
  MESSAGING_STRATEGY: 'messaging strategy',
  FACILITY_REPORT: 'facility report',
  /** Geo warehouse site finder (`src/services/discovery/`). */
  DISCOVERY: 'discovery',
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
]

const SESSION_SELECT =
  'session_id, title, created_at, updated_at, topic, site_id, account_id, icp_id, signal, messages'
const SESSION_META_ROLE = 'session_meta'

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

const LEGACY_TOPICS = {
  [CHAT_TOPIC.FITMENT]: ['fitment'],
  [CHAT_TOPIC.FACILITY_REPORT]: ['facility_report'],
  [CHAT_TOPIC.ICP]: ['icp'],
  [CHAT_TOPIC.FACILITY_ICP]: ['icp'],
}

function asText(value) {
  return String(value || '').trim()
}

function asUuid(value) {
  const trimmed = asText(value)
  return UUID_RE.test(trimmed) ? trimmed : null
}

function publicMessages(messages) {
  return (Array.isArray(messages) ? messages : []).filter((msg) => msg?.role !== SESSION_META_ROLE)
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
    archivedAt: null,
    archiveReason: null,
    archived: false,
  }
}

export function isFacilityReportTopic(topic) {
  return topic === CHAT_TOPIC.FACILITY_REPORT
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
  return false
}

function topicsToSearch(topic) {
  return [topic, ...(LEGACY_TOPICS[topic] || [])]
}

function applyIdentityLookup(query, ident) {
  const topics = topicsToSearch(ident.topic)
  query = topics.length === 1 ? query.eq('topic', topics[0]) : query.in('topic', topics)

  if (ident.topic === CHAT_TOPIC.ACCOUNT_SIGNALS) {
    return query.eq('account_id', ident.account_id).eq('signal', ident.signal)
  }
  if (ident.topic === CHAT_TOPIC.FACILITY_SIGNALS) {
    return query.eq('site_id', ident.site_id).eq('signal', ident.signal)
  }
  if (ident.topic === CHAT_TOPIC.FITMENT) {
    return query.eq('site_id', ident.site_id)
  }
  if (ident.topic === CHAT_TOPIC.ICP) {
    return query.eq('icp_id', ident.icp_id).is('site_id', null)
  }
  if (ident.topic === CHAT_TOPIC.FACILITY_ICP) {
    return query.eq('icp_id', ident.icp_id).eq('site_id', ident.site_id)
  }
  if (ident.topic === CHAT_TOPIC.MESSAGING_SIGNALS || ident.topic === CHAT_TOPIC.MESSAGING_STRATEGY) {
    return query.eq('account_id', ident.account_id)
  }
  if (ident.topic === CHAT_TOPIC.FACILITY_REPORT) {
    query = query.eq('account_id', ident.account_id)
    if (ident.site_id) query = query.eq('site_id', ident.site_id)
    return query
  }
  return query
}

function insertPayload(owner, ident, { title = null, messages = [] } = {}) {
  return {
    user_id: owner.userId,
    team_id: owner.teamId,
    topic: ident.topic,
    account_id: ident.account_id,
    site_id: ident.site_id,
    icp_id: ident.icp_id,
    signal: ident.signal,
    title,
    messages,
  }
}

async function resolveChatOwner() {
  const [user, teamId] = await Promise.all([getCurrentAbmUser(), getTeamId()])
  return { userId: user.user_id, teamId }
}

function selectOwnedSessions(owner, columns) {
  return supabase
    .from('automatisor_chatbot')
    .select(columns)
    .eq('user_id', owner.userId)
    .eq('team_id', owner.teamId)
}

function updateOwnedSessions(owner, patch) {
  return supabase
    .from('automatisor_chatbot')
    .update(patch)
    .eq('user_id', owner.userId)
    .eq('team_id', owner.teamId)
}

function pickSession(rows, ident) {
  if (!rows?.length) return null
  if (ident.topic === CHAT_TOPIC.FACILITY_REPORT) return rows[0]
  const ranked = [...rows].sort((a, b) => {
    const delta = publicMessages(b.messages).length - publicMessages(a.messages).length
    return delta
  })
  return ranked[0]
}

async function listSessionsByIdentity(owner, ident) {
  const query = applyIdentityLookup(selectOwnedSessions(owner, SESSION_SELECT), ident).order(
    'updated_at',
    { ascending: false },
  )
  const { data, error } = await query
  if (error) throw error
  return data || []
}

async function adoptLegacyRow(owner, row, ident) {
  if (!row?.session_id) return row
  if (
    row.topic === ident.topic &&
    (row.account_id || null) === ident.account_id &&
    (row.site_id || null) === ident.site_id &&
    (row.icp_id || null) === ident.icp_id &&
    (row.signal || null) === ident.signal
  ) {
    return row
  }
  const { error } = await updateOwnedSessions(owner, {
    topic: ident.topic,
    account_id: ident.account_id,
    site_id: ident.site_id,
    icp_id: ident.icp_id,
    signal: ident.signal,
    updated_at: new Date().toISOString(),
  }).eq('session_id', row.session_id)
  if (error) return row
  return { ...row, ...ident, topic: ident.topic }
}

function isUniqueViolation(error) {
  return error?.code === '23505' || /duplicate key|unique constraint/i.test(String(error?.message || ''))
}

/**
 * Archive is not stored on the simplified chatbot table. Keep the Settings hook
 * from throwing; solution change still regenerates research.
 */
export async function archiveSolutionStaleChatSessions() {
  return { archivedCount: 0 }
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

  const pending = findOrCreateChatSessionNow(ident).finally(() => {
    if (inflightByIdentity.get(key) === pending) inflightByIdentity.delete(key)
  })
  inflightByIdentity.set(key, pending)
  return pending
}

async function findOrCreateChatSessionNow(ident) {
  const owner = await resolveChatOwner()

  let rows
  try {
    rows = await listSessionsByIdentity(owner, ident)
  } catch (err) {
    throw new Error(`Session lookup failed: ${err.message}`)
  }

  const match = pickSession(rows, ident)
  if (match?.session_id) {
    const adopted = await adoptLegacyRow(owner, match, ident)
    return adopted.session_id
  }

  const { data: created, error: createError } = await supabase
    .from('automatisor_chatbot')
    .insert(insertPayload(owner, ident))
    .select('session_id')
    .single()

  if (createError) {
    try {
      const raced = await listSessionsByIdentity(owner, ident)
      const racedMatch = pickSession(raced, ident)
      if (racedMatch?.session_id) return racedMatch.session_id
      if (isUniqueViolation(createError) && racedMatch?.session_id) return racedMatch.session_id
    } catch {
      /* fall through */
    }
    throw new Error(`Session create failed: ${createError.message}`)
  }

  return created.session_id
}

export async function listAskContextSessions(input) {
  const ident = chatIdentity(input)
  const owner = await resolveChatOwner()
  const rows = await listSessionsByIdentity(owner, ident)
  return rows.map(mapSession)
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

export async function createFacilityReportSession(input) {
  const ident = chatIdentity({ ...input, topic: CHAT_TOPIC.FACILITY_REPORT })
  if (!ident.account_id) throw new Error('accountId is required')
  const owner = await resolveChatOwner()

  const { data, error } = await supabase
    .from('automatisor_chatbot')
    .insert(insertPayload(owner, ident, { title: input.title || null, messages: [] }))
    .select(SESSION_SELECT)
    .single()

  if (error) throw new Error(`Failed to create chat session: ${error.message}`)
  return mapSession(data)
}

export async function openFacilityReportSession(input) {
  const sessions = await listFacilityReportSessions(input)
  if (sessions.length) {
    const latest = sessions[0]
    const messages = await getSessionMessages(latest.sessionId)
    return { session: latest, sessions, messages }
  }
  const created = await createFacilityReportSession(input)
  return { session: created, sessions: [created], messages: [] }
}

export async function getSessionDetails(sessionId) {
  const owner = await resolveChatOwner()
  const { data, error } = await selectOwnedSessions(owner, SESSION_SELECT)
    .eq('session_id', sessionId)
    .maybeSingle()

  if (error) throw new Error(`Failed to load session: ${error.message}`)
  if (!data) throw new Error('Chat session not found or access denied')

  return {
    ...mapSession(data),
    messages: publicMessages(data.messages),
  }
}

export async function getSessionMessages(sessionId) {
  const details = await getSessionDetails(sessionId)
  return details.messages
}

export async function appendMessages(sessionId, newMessages) {
  const owner = await resolveChatOwner()
  const { data: row, error: loadError } = await selectOwnedSessions(owner, 'messages, title')
    .eq('session_id', sessionId)
    .maybeSingle()
  if (loadError) throw new Error(`Failed to load messages: ${loadError.message}`)
  if (!row) throw new Error('Chat session not found or access denied')

  const current = publicMessages(row.messages)
  const updatedPublic = [...current, ...newMessages]
  const patch = {
    messages: updatedPublic,
    updated_at: new Date().toISOString(),
  }

  const wasEmpty = current.length === 0
  const firstUser = (newMessages || []).find((m) => m.role === 'user' && m.content)
  if (wasEmpty && firstUser && !String(row?.title || '').trim()) {
    const text = String(firstUser.content).trim()
    patch.title = text.length > 60 ? `${text.slice(0, 60)}…` : text
  }

  const { error } = await updateOwnedSessions(owner, patch).eq('session_id', sessionId)
  if (error) throw new Error(`Failed to save messages: ${error.message}`)
  return { messages: updatedPublic, title: patch.title ?? row?.title ?? null }
}

export async function setMessageFeedback(sessionId, messageIndex, feedback) {
  const owner = await resolveChatOwner()
  const normalizedFeedback = feedback === 'up' || feedback === 'down' ? feedback : null
  const { data: row, error: loadError } = await selectOwnedSessions(owner, 'messages')
    .eq('session_id', sessionId)
    .maybeSingle()
  if (loadError) throw new Error(`Failed to load messages: ${loadError.message}`)
  if (!row) throw new Error('Chat session not found or access denied')

  const current = publicMessages(row.messages)
  if (messageIndex < 0 || messageIndex >= current.length) {
    throw new Error('Message not found')
  }
  const target = current[messageIndex]
  if (target?.role !== 'assistant') {
    throw new Error('Feedback applies to assistant messages only')
  }

  const nextFeedback =
    normalizedFeedback && target.feedback === normalizedFeedback ? null : normalizedFeedback
  const updatedPublic = current.map((msg, index) =>
    index === messageIndex ? { ...msg, feedback: nextFeedback } : msg,
  )

  const { error } = await updateOwnedSessions(owner, {
    messages: updatedPublic,
    updated_at: new Date().toISOString(),
  }).eq('session_id', sessionId)
  if (error) throw new Error(`Failed to save feedback: ${error.message}`)
  return updatedPublic
}

/** Geo discovery — many sessions per user; resume by session_id only. */
export async function findOrCreateDiscoverySession({ sessionId = '' } = {}) {
  const owner = await resolveChatOwner()
  const existingId = asUuid(sessionId)
  if (existingId) {
    const { data, error } = await selectOwnedSessions(owner, 'session_id')
      .eq('session_id', existingId)
      .eq('topic', CHAT_TOPIC.DISCOVERY)
      .maybeSingle()
    if (error) throw new Error(`Session lookup failed: ${error.message}`)
    if (data?.session_id) return data.session_id
  }

  const ident = chatIdentity({ topic: CHAT_TOPIC.DISCOVERY })
  const { data: created, error: createError } = await supabase
    .from('automatisor_chatbot')
    .insert(insertPayload(owner, ident, { messages: [] }))
    .select('session_id')
    .single()

  if (createError) throw new Error(`Session create failed: ${createError.message}`)
  return created.session_id
}

export async function listDiscoverySessions() {
  const owner = await resolveChatOwner()
  const { data, error } = await selectOwnedSessions(owner, SESSION_SELECT)
    .eq('topic', CHAT_TOPIC.DISCOVERY)
    .order('updated_at', { ascending: false })
  if (error) throw new Error(`Failed to list discovery sessions: ${error.message}`)
  return (data || []).map((row) => ({
    ...mapSession(row),
    turns: publicMessages(row.messages).length,
  }))
}
