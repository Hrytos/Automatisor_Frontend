/**
 * Verify check_user_verified RPC exists and returns expected values.
 *
 *   node scripts/verify-check-user-verified-rpc.mjs
 *   node scripts/verify-check-user-verified-rpc.mjs --email you@company.com
 */
import { createSupabaseClient, loadEnvLocal } from './lib/scriptEnv.mjs'

loadEnvLocal()
const sb = createSupabaseClient()

const emailArg = process.argv.find((a, i) => process.argv[i - 1] === '--email') || ''

async function callRpc(email) {
  const { data, error } = await sb.rpc('check_user_verified', { p_email: email })
  if (error) throw error
  return Boolean(data)
}

console.log('check_user_verified RPC check\n')

try {
  const unknown = await callRpc('not-a-real-user@example.invalid')
  console.log('unknown email →', unknown, unknown === false ? '✓' : '✗ expected false')

  if (emailArg) {
    const known = await callRpc(emailArg)
    console.log(`${emailArg} →`, known)
  } else {
    console.log('(pass --email you@company.com to test a known address)')
  }

  console.log('\n✓ check_user_verified RPC is ready.')
} catch (err) {
  if (/function.*does not exist/i.test(err.message || '')) {
    console.error('NO — run supabase/migrate_check_user_verified_rpc.sql')
    process.exit(1)
  }
  throw err
}
