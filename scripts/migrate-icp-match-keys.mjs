/**
 * Rewrite ABM_poc_icp.matches JSON keys:
 *   abm_account_id → account_id
 *   facility_key   → site_id
 *
 *   node scripts/migrate-icp-match-keys.mjs
 */
import { createSupabaseClient, loadEnvLocal } from './lib/scriptEnv.mjs'

const FITMENT = new Set(['High', 'Medium', 'Low'])

function accountId(match) {
  return String(match?.account_id || match?.abm_account_id || '').trim()
}

function siteId(match) {
  return String(match?.site_id || match?.facility_key || '').trim()
}

function toStored(match) {
  const row = {
    account_id: accountId(match),
    account_name: match.account_name || match.account?.name || '',
    account_logo: match.account_logo || match.account?.logo || null,
    site_id: siteId(match),
    facility_address: match.facility_address || match.facility || '',
    fitment: FITMENT.has(match.fitment) ? match.fitment : 'Medium',
    people_active: Number(match.people_active ?? match.peopleActive) || 0,
    people_total: Number(match.people_total ?? match.peopleTotal) || 0,
    account_facilities_total: Number(match.account_facilities_total) || 0,
  }
  const reason = String(match.reason || '').trim()
  if (reason) row.reason = reason
  if (typeof match.score === 'number') row.score = match.score
  return row
}

function needsRewrite(matches) {
  return (Array.isArray(matches) ? matches : []).some(
    (m) => m && (Object.hasOwn(m, 'abm_account_id') || Object.hasOwn(m, 'facility_key')),
  )
}

loadEnvLocal()
const sb = createSupabaseClient()

const { data: rows, error } = await sb.from('ABM_poc_icp').select('icp_id, matches')
if (error) {
  console.error(error.message)
  process.exit(1)
}

let updated = 0
for (const row of rows || []) {
  if (!needsRewrite(row.matches)) continue
  const matches = (Array.isArray(row.matches) ? row.matches : []).map(toStored)
  const { error: updErr } = await sb.from('ABM_poc_icp').update({ matches }).eq('icp_id', row.icp_id)
  if (updErr) {
    console.error(`${row.icp_id}: ${updErr.message}`)
    process.exit(1)
  }
  updated += 1
  console.log(`rewrote ${row.icp_id} (${matches.length} matches)`)
}

console.log(`Done. ${updated} of ${(rows || []).length} ICP rows updated.`)
