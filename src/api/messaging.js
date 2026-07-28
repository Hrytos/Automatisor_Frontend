import { supabase } from '../lib/supabaseClient.js'

const TABLE = 'ABM_poc'

// Returns an object keyed by department, e.g. { Fulfillment: { insights, strategy, recommendations }, ... }
export async function getMessagingContent(accountId) {
  const { data, error } = await supabase.from(TABLE).select('messaging_content').eq('id', accountId).single()
  if (error) throw error
  return data.messaging_content ?? {}
}

export async function setMessagingContent(accountId, messagingContent) {
  const { error } = await supabase
    .from(TABLE)
    .update({ messaging_content: messagingContent })
    .eq('id', accountId)
  if (error) throw error
}
