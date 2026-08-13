import { supabase } from '../lib/supabaseClient.js'
import { getCustomerId } from '../lib/customerId.js'

/** Prefix for Facility Research Ask sessions (multi-chat). */
export const FACILITY_REPORT_SIGNAL_PREFIX = 'facility-report'

/**
 * Find an existing session or create a new one.
 * Returns the session_id (uuid — the table's primary key).
 *
 * Uses the same POC customer_id as ABM_poc (VITE_ABM_CHAT_CUSTOMER_ID).
 * That id must exist in automatisor_customer (see migrate_abm_poc_customer.sql).
 *
 * Signal / fitment / messaging: one session per (account, scope, signalKey).
 * Facility report: use createFacilityReportSession / listFacilityReportSessions instead.
 */
export async function findOrCreateSignalSession({ accountId, contextScope, signalKey }) {
  // 1. Try to find an existing session
  const { data: existing, error: findError } = await supabase
    .from('automatisor_chatbot')
    .select('session_id')
    .eq('abm_account_id', accountId)
    .eq('abm_context_scope', contextScope)
    .eq('abm_signal_key', signalKey)
    .maybeSingle()

  if (findError) throw new Error(`Session lookup failed: ${findError.message}`)
  if (existing) return existing.session_id

  // 2. Try to insert a new session
  const { data: created, error: createError } = await supabase
    .from('automatisor_chatbot')
    .insert({
      customer_id: getCustomerId(),
      site_id: null,
      chat_type: 'ABM-poc',
      messages: [],
      abm_account_id: accountId,
      abm_context_scope: contextScope,
      abm_signal_key: signalKey,
    })
    .select('session_id')
    .single()

  // 3. If the insert raced and hit the unique constraint (409), fetch the row that won
  if (createError) {
    const isConflict =
      createError.code === '23505' ||
      String(createError.message).toLowerCase().includes('duplicate') ||
      String(createError.details || '').toLowerCase().includes('already exists')

    if (isConflict) {
      const { data: raced, error: raceError } = await supabase
        .from('automatisor_chatbot')
        .select('session_id')
        .eq('abm_account_id', accountId)
        .eq('abm_context_scope', contextScope)
        .eq('abm_signal_key', signalKey)
        .maybeSingle()

      if (raceError) throw new Error(`Session conflict recovery failed: ${raceError.message}`)
      if (raced) return raced.session_id
    }
    throw new Error(`Session create failed: ${createError.message}`)
  }

  return created.session_id
}

function facilitySignalKeyFilter() {
  // Matches legacy `facility-report` and new `facility-report:<uuid>` keys
  return `${FACILITY_REPORT_SIGNAL_PREFIX}%`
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

/**
 * List Facility Research Ask sessions for this account + site scope.
 */
export async function listFacilityReportSessions({ accountId, contextScope }) {
  const { data, error } = await supabase
    .from('automatisor_chatbot')
    .select('session_id, title, created_at, updated_at, abm_signal_key, abm_context_scope')
    .eq('customer_id', getCustomerId())
    .eq('chat_type', 'ABM-poc')
    .eq('abm_account_id', accountId)
    .eq('abm_context_scope', contextScope)
    .like('abm_signal_key', facilitySignalKeyFilter())
    .order('updated_at', { ascending: false })

  if (error) throw new Error(`Failed to list chat sessions: ${error.message}`)

  return (data || []).map((row) => ({
    sessionId: row.session_id,
    title: row.title,
    displayLabel: formatSessionTitle(row),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    signalKey: row.abm_signal_key,
  }))
}

/**
 * Create a new empty Facility Research chat session.
 */
export async function createFacilityReportSession({ accountId, contextScope, title = null }) {
  const signalKey = `${FACILITY_REPORT_SIGNAL_PREFIX}:${crypto.randomUUID()}`
  const { data, error } = await supabase
    .from('automatisor_chatbot')
    .insert({
      customer_id: getCustomerId(),
      site_id: null,
      chat_type: 'ABM-poc',
      title: title || null,
      messages: [],
      abm_account_id: accountId,
      abm_context_scope: contextScope,
      abm_signal_key: signalKey,
    })
    .select('session_id, title, created_at, updated_at, abm_signal_key')
    .single()

  if (error) throw new Error(`Failed to create chat session: ${error.message}`)

  return {
    sessionId: data.session_id,
    title: data.title,
    displayLabel: formatSessionTitle(data),
    createdAt: data.created_at,
    updatedAt: data.updated_at,
    signalKey: data.abm_signal_key,
  }
}

/**
 * Open the most recent facility session for this site, or create one if none exist.
 */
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

/**
 * Load all messages for a session (returns [] if none).
 */
export async function getSessionMessages(sessionId) {
  const { data, error } = await supabase
    .from('automatisor_chatbot')
    .select('messages')
    .eq('session_id', sessionId)
    .single()

  if (error) throw new Error(`Failed to load messages: ${error.message}`)
  return Array.isArray(data?.messages) ? data.messages : []
}

/**
 * Append new messages to the session's messages array.
 * Auto-titles from the first user message when the session had no title yet
 * (same pattern as Automatisor chat.py).
 * Returns the full updated messages array.
 */
export async function appendMessages(sessionId, newMessages) {
  const { data: row, error: loadError } = await supabase
    .from('automatisor_chatbot')
    .select('messages, title')
    .eq('session_id', sessionId)
    .single()
  if (loadError) throw new Error(`Failed to load messages: ${loadError.message}`)

  const current = Array.isArray(row?.messages) ? row.messages : []
  const updated = [...current, ...newMessages]
  const patch = { messages: updated, updated_at: new Date().toISOString() }

  const wasEmpty = current.length === 0
  const firstUser = (newMessages || []).find((m) => m.role === 'user' && m.content)
  if (wasEmpty && firstUser && !String(row?.title || '').trim()) {
    const text = String(firstUser.content).trim()
    patch.title = text.length > 60 ? `${text.slice(0, 60)}…` : text
  }

  const { error } = await supabase.from('automatisor_chatbot').update(patch).eq('session_id', sessionId)

  if (error) throw new Error(`Failed to save messages: ${error.message}`)
  return { messages: updated, title: patch.title ?? row?.title ?? null }
}

/**
 * POC: wipe signal/fitment/messaging Ask sessions on app refresh.
 * Facility Research chats (`facility-report` / `facility-report:*`) are kept.
 */
export async function clearAllAbmPocChats() {
  const { error } = await supabase
    .from('automatisor_chatbot')
    .delete()
    .eq('chat_type', 'ABM-poc')
    .not('abm_signal_key', 'like', `${FACILITY_REPORT_SIGNAL_PREFIX}%`)

  if (error) throw new Error(`Failed to clear ABM-poc chats: ${error.message}`)
}
