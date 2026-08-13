/**
 * LEGACY POC key for tables that still store platform customer_id
 * (ABM_poc, automatisor_customer_sites, automatisor_chatbot).
 * ABM tenancy (ICP, team) uses org_id / user_id / team_id — see abmUser.js + teamId.js.
 * Set in .env.local as VITE_ABM_CHAT_CUSTOMER_ID until those tables are flipped.
 */
export function getCustomerId() {
  const id = String(import.meta.env.VITE_ABM_CHAT_CUSTOMER_ID || '').trim()
  if (!id) {
    throw new Error(
      'Missing VITE_ABM_CHAT_CUSTOMER_ID in .env.local (restart Vite after adding it)',
    )
  }
  return id
}
