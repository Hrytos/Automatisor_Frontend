/**
 * Verify automatisor_chatbot archive migration.
 *
 *   node scripts/verify-chatbot-archive.mjs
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

console.log('Chatbot archive migration check\n')

const hasArchivedAt = await columnExists('archived_at')
const hasArchiveReason = await columnExists('archive_reason')

console.log('archived_at column:', hasArchivedAt ? 'YES' : 'NO — run supabase/migrate_chatbot_archive.sql')
console.log('archive_reason column:', hasArchiveReason ? 'YES' : 'NO — run supabase/migrate_chatbot_archive.sql')

if (!hasArchivedAt || !hasArchiveReason) {
  process.exit(1)
}

const { count, error } = await sb
  .from('automatisor_chatbot')
  .select('session_id', { count: 'exact', head: true })
  .not('archived_at', 'is', null)

if (error) throw error
console.log('archived sessions:', count ?? 0)
console.log('\n✓ Chat archive columns are ready.')

