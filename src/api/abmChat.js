import { supabase } from '../lib/supabaseClient.js'
import { getCustomerId } from '../lib/customerId.js'

/**
 * Find an existing session or create a new one.
 * Returns the session_id (uuid — the table's primary key).
 *
 * Uses the same POC customer_id as ABM_poc (VITE_ABM_CHAT_CUSTOMER_ID).
 * That id must exist in automatisor_customer (see migrate_abm_poc_customer.sql).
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
 * Returns the full updated messages array.
 */
export async function appendMessages(sessionId, newMessages) {
  const current = await getSessionMessages(sessionId)
  const updated = [...current, ...newMessages]

  const { error } = await supabase
    .from('automatisor_chatbot')
    .update({ messages: updated, updated_at: new Date().toISOString() })
    .eq('session_id', sessionId)

  if (error) throw new Error(`Failed to save messages: ${error.message}`)
  return updated
}

/** POC: wipe Ask Automatisor sessions on app refresh so chats start fresh. */
export async function clearAllAbmPocChats() {
  const { error } = await supabase
    .from('automatisor_chatbot')
    .delete()
    .eq('chat_type', 'ABM-poc')

  if (error) throw new Error(`Failed to clear ABM-poc chats: ${error.message}`)
}
