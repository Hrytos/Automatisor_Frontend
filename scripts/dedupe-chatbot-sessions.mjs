/**
 * Remove duplicate singleton Ask rows, keeping the thread with more messages
 * (then the newest). facility report is left alone.
 *
 *   node scripts/dedupe-chatbot-sessions.mjs
 */
import { createSupabaseClient, loadEnvLocal } from './lib/scriptEnv.mjs'

loadEnvLocal()
const sb = createSupabaseClient()

function msgCount(messages) {
  return (Array.isArray(messages) ? messages : []).filter(
    (m) => m?.role === 'user' || m?.role === 'assistant',
  ).length
}

function groupKey(row) {
  const t = row.topic
  const base = [row.user_id, row.team_id, t]
  if (t === 'Facility Signals') return [...base, row.site_id || '', row.signal || ''].join('|')
  if (t === 'Account signals') return [...base, row.account_id || '', row.signal || ''].join('|')
  if (t === 'Fitment') return [...base, row.site_id || ''].join('|')
  if (t === 'messaging signals' || t === 'messaging strategy') {
    return [...base, row.account_id || ''].join('|')
  }
  if (t === 'icp') return [...base, row.icp_id || ''].join('|')
  if (t === 'facility ICP') return [...base, row.icp_id || '', row.site_id || ''].join('|')
  return null
}

const { data: chats, error } = await sb
  .from('automatisor_chatbot')
  .select(
    'session_id, topic, user_id, team_id, account_id, site_id, icp_id, signal, messages, updated_at, forked_from_session_id',
  )
if (error) throw error

const groups = new Map()
for (const row of chats || []) {
  // Shared-chat copies intentionally sit next to the person's own chat for the same context.
  if (row.forked_from_session_id) continue
  const key = groupKey(row)
  if (!key) continue
  if (!groups.has(key)) groups.set(key, [])
  groups.get(key).push(row)
}

let removed = 0
for (const group of groups.values()) {
  if (group.length < 2) continue
  const ranked = [...group].sort((a, b) => {
    const delta = msgCount(b.messages) - msgCount(a.messages)
    if (delta) return delta
    return String(b.updated_at).localeCompare(String(a.updated_at))
  })
  const losers = ranked.slice(1)
  for (const row of losers) {
    const { error: delErr } = await sb.from('automatisor_chatbot').delete().eq('session_id', row.session_id)
    if (delErr) {
      console.log('fail', row.session_id.slice(0, 8), delErr.message)
      continue
    }
    removed += 1
    console.log('removed', row.session_id.slice(0, 8), row.topic)
  }
}

console.log(`\nremoved ${removed} duplicate session(s)`)
