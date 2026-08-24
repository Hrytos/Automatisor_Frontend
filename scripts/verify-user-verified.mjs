/**
 * Verify automatisor_user.user_verified column exists.
 *
 *   node scripts/verify-user-verified.mjs
 */
import { createSupabaseClient, loadEnvLocal } from './lib/scriptEnv.mjs'

loadEnvLocal()
const sb = createSupabaseClient()

async function columnExists(column) {
  const { error } = await sb.from('automatisor_user').select(column).limit(1)
  if (error) {
    if (/column.*does not exist/i.test(error.message)) return false
    throw error
  }
  return true
}

console.log('User verified migration check\n')

const hasUserVerified = await columnExists('user_verified')
console.log(
  'user_verified column:',
  hasUserVerified ? 'YES' : 'NO — run supabase/migrate_user_verified.sql',
)

if (!hasUserVerified) {
  process.exit(1)
}

const { count, error } = await sb
  .from('automatisor_user')
  .select('user_id', { count: 'exact', head: true })
  .eq('user_verified', false)

if (error) throw error
console.log('users pending acceptance (user_verified = false):', count ?? 0)
console.log('\n✓ user_verified column is ready.')
