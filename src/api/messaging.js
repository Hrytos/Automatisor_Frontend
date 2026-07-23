import { supabase } from '../lib/supabaseClient.js'

const TABLE = 'ABM_poc'

// Returns an object keyed by department, e.g. { Fulfillment: { insights, strategy, recommendations }, ... }
export async function getMessagingContent(accountId) {
  const { data, error } = await supabase.from(TABLE).select('messaging_content').eq('id', accountId).single()
  if (error) throw error
  return data.messaging_content ?? {}
}
