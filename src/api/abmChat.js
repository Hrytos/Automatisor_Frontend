import { supabase } from '../lib/supabaseClient.js'
import { getCurrentAbmUser } from '../lib/abmUser.js'
import { getTeamId } from '../lib/teamId.js'

export const CHAT_TOPIC = {
  SIGNAL: 'signal',
  FITMENT: 'fitment',
  ICP: 'icp',
  MESSAGING: 'messaging',
  FACILITY_REPORT: 'facility_report',
}

export const ARCHIVE_REASON = {
  SOLUTION_CHANGE: 'solution_change',
}

/** Topics invalidated when the team solution changes (ICP excluded). */
export const SOLUTION_STALE_TOPICS = [
  CHAT_TOPIC.SIGNAL,
  CHAT_TOPIC.FITMENT,
  CHAT_TOPIC.MESSAGING,
  CHAT_TOPIC.FACILITY_REPORT,
]

const SESSION_SELECT =
  'session_id, title, created_at, updated_at, topic, topic_ref, abm_context_scope, archived_at, archive_reason'

function asTopicRef(topicRef) {
  return String(topicRef || '')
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
    topicRef: row.topic_ref || '',
    archivedAt: row.archived_at ?? null,
    archiveReason: row.archive_reason ?? null,
    archived: !!row.archived_at,
  }
}

/** Signed-in user + active team workspace for chat ownership. */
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

function activeOnly(query) {
  return query.is('archived_at', null)
}

/**
 * Archive solution-dependent chats for the whole team workspace.
 * Called on material solution save so stale fitment/signal threads become read-only history.
 * ICP sessions are left active.
 */
export async function archiveSolutionStaleChatSessions(teamId) {
  const owner = await resolveChatOwner()
  const tid = teamId || owner.teamId
  const now = new Date().toISOString()

  const { data, error } = await supabase
    .from('automatisor_chatbot')
    .update({
      archived_at: now,
      archive_reason: ARCHIVE_REASON.SOLUTION_CHANGE,
      updated_at: now,
    })
    .eq('team_id', tid)
    .eq('user_id', owner.userId)
    .in('topic', SOLUTION_STALE_TOPICS)
    .is('archived_at', null)
    .select('session_id')

  if (error) throw new Error(`Failed to archive chat sessions: ${error.message}`)
  return { archivedCount: data?.length ?? 0 }
}

async function findActiveFitmentSession(owner, { accountId, contextScope, siteRef }) {
  const ref = asTopicRef(siteRef)
  if (ref) {
    const { data, error } = await activeOnly(selectOwnedSessions(owner, 'session_id'))
      .eq('abm_account_id', accountId)
      .eq('topic', CHAT_TOPIC.FITMENT)
      .eq('topic_ref', ref)
      .maybeSingle()
    if (error) throw error
    if (data) return data
  }

  const { data, error } = await activeOnly(selectOwnedSessions(owner, 'session_id'))
    .eq('abm_account_id', accountId)
    .eq('abm_context_scope', contextScope)
    .eq('topic', CHAT_TOPIC.FITMENT)
    .eq('topic_ref', '')
    .maybeSingle()
  if (error) throw error
  return data
}

async function listFitmentContextSessions(owner, { accountId, contextScope, siteRef }) {
  const ref = asTopicRef(siteRef)
  const queries = [
    selectOwnedSessions(owner, SESSION_SELECT)
      .eq('abm_account_id', accountId)
      .eq('topic', CHAT_TOPIC.FITMENT)
      .eq('abm_context_scope', contextScope)
      .eq('topic_ref', ''),
  ]
  if (ref) {
    queries.push(
      selectOwnedSessions(owner, SESSION_SELECT)
        .eq('abm_account_id', accountId)
        .eq('topic', CHAT_TOPIC.FITMENT)
        .eq('topic_ref', ref),
    )
  }

  const results = await Promise.all(queries.map((q) => q.order('updated_at', { ascending: false })))
  const merged = new Map()
  for (const { data, error } of results) {
    if (error) throw new Error(`Failed to list chat sessions: ${error.message}`)
    for (const row of data || []) merged.set(row.session_id, row)
  }
  return [...merged.values()]
    .sort((a, b) => new Date(b.updated_at) - new Date(a.updated_at))
    .map(mapSession)
}

/**
 * One reusable ACTIVE session per user + team + account + scope + topic + topic_ref.
 * Archived rows are ignored so a fresh session can be created after solution change.
 */
export async function findOrCreateChatSession({
  accountId,
  contextScope,
  topic,
  topicRef = '',
  siteRef = '',
}) {
  if (!accountId || !contextScope || !topic) {
    throw new Error('accountId, contextScope, and topic are required')
  }
  const owner = await resolveChatOwner()
  const ref = asTopicRef(topicRef)
  const fitmentSiteRef = topic === CHAT_TOPIC.FITMENT ? asTopicRef(siteRef || topicRef) : ''

  let existing = null
  let findError = null

  if (topic === CHAT_TOPIC.FITMENT) {
    try {
      existing = await findActiveFitmentSession(owner, {
        accountId,
        contextScope,
        siteRef: fitmentSiteRef,
      })
    } catch (err) {
      findError = err
    }
  } else {
    ;({ data: existing, error: findError } = await activeOnly(selectOwnedSessions(owner, 'session_id'))
      .eq('abm_account_id', accountId)
      .eq('abm_context_scope', contextScope)
      .eq('topic', topic)
      .eq('topic_ref', ref)
      .maybeSingle())
  }

  if (findError) throw new Error(`Session lookup failed: ${findError.message}`)
  if (existing) return existing.session_id

  const insertRef = topic === CHAT_TOPIC.FITMENT ? fitmentSiteRef : ref
  const { data: created, error: createError } = await supabase
    .from('automatisor_chatbot')
    .insert({
      user_id: owner.userId,
      team_id: owner.teamId,
      site_id: null,
      messages: [],
      abm_account_id: accountId,
      abm_context_scope: contextScope,
      topic,
      topic_ref: insertRef,
    })
    .select('session_id')
    .single()

  if (createError) {
    const isConflict =
      createError.code === '23505' ||
      String(createError.message).toLowerCase().includes('duplicate') ||
      String(createError.details || '').toLowerCase().includes('already exists')

    if (isConflict) {
      if (topic === CHAT_TOPIC.FITMENT) {
        try {
          const raced = await findActiveFitmentSession(owner, {
            accountId,
            contextScope,
            siteRef: fitmentSiteRef,
          })
          if (raced) return raced.session_id
        } catch (raceError) {
          throw new Error(`Session conflict recovery failed: ${raceError.message}`)
        }
      } else {
        const { data: raced, error: raceError } = await activeOnly(
          selectOwnedSessions(owner, 'session_id'),
        )
          .eq('abm_account_id', accountId)
          .eq('abm_context_scope', contextScope)
          .eq('topic', topic)
          .eq('topic_ref', ref)
          .maybeSingle()
        if (raceError) throw new Error(`Session conflict recovery failed: ${raceError.message}`)
        if (raced) return raced.session_id
      }
    }
    throw new Error(`Session create failed: ${createError.message}`)
  }

  return created.session_id
}

/** All sessions (active + archived) for one Ask context — used by History UI. */
export async function listAskContextSessions({
  accountId,
  contextScope,
  topic,
  topicRef = '',
  siteRef = '',
}) {
  const owner = await resolveChatOwner()
  const ref = asTopicRef(topicRef)

  if (topic === CHAT_TOPIC.FITMENT) {
    return listFitmentContextSessions(owner, {
      accountId,
      contextScope,
      siteRef: asTopicRef(siteRef || topicRef),
    })
  }

  const { data, error } = await selectOwnedSessions(owner, SESSION_SELECT)
    .eq('abm_account_id', accountId)
    .eq('abm_context_scope', contextScope)
    .eq('topic', topic)
    .eq('topic_ref', ref)
    .order('updated_at', { ascending: false })

  if (error) throw new Error(`Failed to list chat sessions: ${error.message}`)
  return (data || []).map(mapSession)
}

export async function listFacilityReportSessions({ accountId, contextScope }) {
  return listAskContextSessions({
    accountId,
    contextScope,
    topic: CHAT_TOPIC.FACILITY_REPORT,
    topicRef: '',
  })
}

/** Recent archived conversations for nav / global history. */
export async function listRecentArchivedSessions({ limit = 20 } = {}) {
  const owner = await resolveChatOwner()
  const { data, error } = await selectOwnedSessions(owner, SESSION_SELECT)
    .not('archived_at', 'is', null)
    .order('archived_at', { ascending: false })
    .limit(limit)

  if (error) throw new Error(`Failed to list recent conversations: ${error.message}`)
  return (data || []).map(mapSession)
}

export async function createFacilityReportSession({ accountId, contextScope, title = null }) {
  const owner = await resolveChatOwner()
  const { data, error } = await supabase
    .from('automatisor_chatbot')
    .insert({
      user_id: owner.userId,
      team_id: owner.teamId,
      site_id: null,
      title: title || null,
      messages: [],
      abm_account_id: accountId,
      abm_context_scope: contextScope,
      topic: CHAT_TOPIC.FACILITY_REPORT,
      topic_ref: '',
    })
    .select(SESSION_SELECT)
    .single()

  if (error) throw new Error(`Failed to create chat session: ${error.message}`)
  return mapSession(data)
}

export async function openFacilityReportSession({ accountId, contextScope }) {
  const sessions = await listFacilityReportSessions({ accountId, contextScope })
  const activeSessions = sessions.filter((row) => !row.archived)
  if (activeSessions.length) {
    const latest = activeSessions[0]
    const messages = await getSessionMessages(latest.sessionId)
    return { session: latest, sessions, messages }
  }
  const created = await createFacilityReportSession({ accountId, contextScope })
  return { session: created, sessions: [created, ...sessions], messages: [] }
}

export async function getSessionDetails(sessionId) {
  const owner = await resolveChatOwner()
  const { data, error } = await selectOwnedSessions(owner, `${SESSION_SELECT}, messages`)
    .eq('session_id', sessionId)
    .maybeSingle()

  if (error) throw new Error(`Failed to load session: ${error.message}`)
  if (!data) throw new Error('Chat session not found or access denied')

  return {
    ...mapSession(data),
    messages: Array.isArray(data.messages) ? data.messages : [],
  }
}

export async function getSessionMessages(sessionId) {
  const details = await getSessionDetails(sessionId)
  return details.messages
}

export async function appendMessages(sessionId, newMessages) {
  const owner = await resolveChatOwner()
  const { data: row, error: loadError } = await selectOwnedSessions(owner, 'messages, title, archived_at')
    .eq('session_id', sessionId)
    .maybeSingle()
  if (loadError) throw new Error(`Failed to load messages: ${loadError.message}`)
  if (!row) throw new Error('Chat session not found or access denied')
  if (row.archived_at) {
    throw new Error('This conversation is archived and cannot be continued.')
  }

  const current = Array.isArray(row?.messages) ? row.messages : []
  const updated = [...current, ...newMessages]
  const patch = { messages: updated, updated_at: new Date().toISOString() }

  const wasEmpty = current.length === 0
  const firstUser = (newMessages || []).find((m) => m.role === 'user' && m.content)
  if (wasEmpty && firstUser && !String(row?.title || '').trim()) {
    const text = String(firstUser.content).trim()
    patch.title = text.length > 60 ? `${text.slice(0, 60)}…` : text
  }

  const { error } = await updateOwnedSessions(owner, patch).eq('session_id', sessionId)
  if (error) throw new Error(`Failed to save messages: ${error.message}`)
  return { messages: updated, title: patch.title ?? row?.title ?? null }
}

export async function setMessageFeedback(sessionId, messageIndex, feedback) {
  const owner = await resolveChatOwner()
  const normalizedFeedback = feedback === 'up' || feedback === 'down' ? feedback : null
  const { data: row, error: loadError } = await selectOwnedSessions(owner, 'messages, archived_at')
    .eq('session_id', sessionId)
    .maybeSingle()
  if (loadError) throw new Error(`Failed to load messages: ${loadError.message}`)
  if (!row) throw new Error('Chat session not found or access denied')
  if (row.archived_at) throw new Error('This conversation is archived and cannot be updated.')

  const current = Array.isArray(row?.messages) ? row.messages : []
  if (messageIndex < 0 || messageIndex >= current.length) {
    throw new Error('Message not found')
  }
  const target = current[messageIndex]
  if (target?.role !== 'assistant') {
    throw new Error('Feedback applies to assistant messages only')
  }

  const nextFeedback =
    normalizedFeedback && target.feedback === normalizedFeedback ? null : normalizedFeedback
  const updated = current.map((msg, index) =>
    index === messageIndex ? { ...msg, feedback: nextFeedback } : msg,
  )

  const { error } = await updateOwnedSessions(owner, {
    messages: updated,
    updated_at: new Date().toISOString(),
  }).eq('session_id', sessionId)
  if (error) throw new Error(`Failed to save feedback: ${error.message}`)
  return updated
}
