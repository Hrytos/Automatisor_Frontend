/**
 * Verify automatisor_chatbot user_id migration.
 *
 *   node scripts/verify-chatbot-user-migration.mjs
 */
import { createSupabaseClient, loadEnvLocal } from './lib/scriptEnv.mjs'

loadEnvLocal()
const sb = createSupabaseClient()

async function columnExists(column) {
  const { error } = await sb.from('automatisor_chatbot').select(column).limit(1)
  if (error) {
    if (/column.*does not exist/i.test(error.message)) return false
    throw error
  }
  return true
}

async function countNullUserId() {
  const { count, error } = await sb
    .from('automatisor_chatbot')
    .select('session_id', { count: 'exact', head: true })
    .is('user_id', null)
  if (error) throw error
  return count ?? 0
}

async function sampleRecent() {
  const { data, error } = await sb
    .from('automatisor_chatbot')
    .select('session_id, user_id, team_id, topic, updated_at')
    .order('updated_at', { ascending: false })
    .limit(5)
  if (error) throw error
  return data || []
}

console.log('Chatbot user_id migration check\n')

const hasUserId = await columnExists('user_id')
console.log('user_id column:', hasUserId ? 'YES' : 'NO — run supabase/migrate_chatbot_user_id.sql')

if (!hasUserId) {
  process.exit(1)
}

const nullRows = await countNullUserId()
console.log('rows with null user_id:', nullRows, nullRows === 0 ? '✓' : '✗ run migration DELETE + NOT NULL')

const recent = await sampleRecent()
console.log('\nRecent sessions (up to 5):')
for (const row of recent) {
  console.log(
    `  ${row.session_id?.slice(0, 8)}… user=${row.user_id?.slice(0, 8)}… team=${row.team_id?.slice(0, 8)}… topic=${row.topic}`,
  )
}

if (nullRows > 0) process.exit(1)
console.log('\n✓ Chat sessions are user-scoped.')
