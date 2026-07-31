import { supabase } from '../lib/supabaseClient.js'

/**
 * Seller product/solution description used by fitment classification and
 * by Ask Automatisor so both reason about the same offering.
 */
export async function getSolution(accountId) {
  const { data, error } = await supabase
    .from('ABM_poc')
    .select('solution')
    .eq('id', accountId)
    .single()
  if (error) throw new Error(`Failed to load solution: ${error.message}`)
  return (data?.solution ?? '').trim()
}
