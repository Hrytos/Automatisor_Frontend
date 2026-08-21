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

const SESSION_SELECT = 'session_id, title, created_at, updated_at, topic, topic_ref, abm_context_scope'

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

/**
 * One reusable session per user + team + account + scope + topic + topic_ref.
 * Facility-report chats are created separately (many per user per site).
 */
export async function findOrCreateChatSession({ accountId, contextScope, topic, topicRef = '' }) {
  if (!accountId || !contextScope || !topic) {
    throw new Error('accountId, contextScope, and topic are required')
  }
  const owner = await resolveChatOwner()
  const ref = asTopicRef(topicRef)

  const { data: existing, error: findError } = await selectOwnedSessions(owner, 'session_id')
    .eq('abm_account_id', accountId)
    .eq('abm_context_scope', contextScope)
    .eq('topic', topic)
    .eq('topic_ref', ref)
    .maybeSingle()

  if (findError) throw new Error(`Session lookup failed: ${findError.message}`)
  if (existing) return existing.session_id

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
      topic_ref: ref,
    })
    .select('session_id')
    .single()

  if (createError) {
    const isConflict =
      createError.code === '23505' ||
      String(createError.message).toLowerCase().includes('duplicate') ||
      String(createError.details || '').toLowerCase().includes('already exists')

    if (isConflict) {
      const { data: raced, error: raceError } = await selectOwnedSessions(owner, 'session_id')
        .eq('abm_account_id', accountId)
        .eq('abm_context_scope', contextScope)
        .eq('topic', topic)
        .eq('topic_ref', ref)
        .maybeSingle()
      if (raceError) throw new Error(`Session conflict recovery failed: ${raceError.message}`)
      if (raced) return raced.session_id
    }
    throw new Error(`Session create failed: ${createError.message}`)
  }

  return created.session_id
}

export async function listFacilityReportSessions({ accountId, contextScope }) {
  const owner = await resolveChatOwner()
  const { data, error } = await selectOwnedSessions(owner, SESSION_SELECT)
    .eq('abm_account_id', accountId)
    .eq('abm_context_scope', contextScope)
    .eq('topic', CHAT_TOPIC.FACILITY_REPORT)
    .order('updated_at', { ascending: false })

  if (error) throw new Error(`Failed to list chat sessions: ${error.message}`)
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
  if (sessions.length) {
    const latest = sessions[0]
    const messages = await getSessionMessages(latest.sessionId)
    return { session: latest, sessions, messages }
  }
  const created = await createFacilityReportSession({ accountId, contextScope })
  return { session: created, sessions: [created], messages: [] }
}

export async function getSessionMessages(sessionId) {
  const owner = await resolveChatOwner()
  const { data, error } = await selectOwnedSessions(owner, 'messages')
    .eq('session_id', sessionId)
    .maybeSingle()

  if (error) throw new Error(`Failed to load messages: ${error.message}`)
  if (!data) throw new Error('Chat session not found or access denied')
  return Array.isArray(data?.messages) ? data.messages : []
}

export async function appendMessages(sessionId, newMessages) {
  const owner = await resolveChatOwner()
  const { data: row, error: loadError } = await selectOwnedSessions(owner, 'messages, title')
    .eq('session_id', sessionId)
    .maybeSingle()
  if (loadError) throw new Error(`Failed to load messages: ${loadError.message}`)
  if (!row) throw new Error('Chat session not found or access denied')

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

export async function clearAllAbmPocChats() {
  return
}
