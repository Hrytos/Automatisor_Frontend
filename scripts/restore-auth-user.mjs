/**
 * Recreate a Supabase Auth user after accidental deletion from auth.users.
 * The app resolves automatisor_user by email — auth UUID does not need to match user_id.
 *
 * Usage:
 *   node scripts/restore-auth-user.mjs <user_id|email> [--password "TempPass123!"]
 *   node scripts/restore-auth-user.mjs 28228e5a-d897-4621-9dc7-68cba1dc685b --send-reset
 *
 * Requires SUPABASE_SERVICE_ROLE_KEY in .env.local (admin Auth API — not the anon browser key).
 */
import { createClient } from '@supabase/supabase-js'
import { loadEnvLocal } from './lib/scriptEnv.mjs'

function parseArgs() {
  const args = process.argv.slice(2)
  let identifier = ''
  let password = ''
  let sendReset = false
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--password' && args[i + 1]) {
      password = args[++i]
    } else if (args[i] === '--send-reset') {
      sendReset = true
    } else if (!args[i].startsWith('-')) {
      identifier = args[i].trim()
    }
  }
  return { identifier, password, sendReset }
}

loadEnvLocal()

const url = process.env.VITE_SUPABASE_URL
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY
if (!url || !serviceKey) {
  console.error(
    'Missing VITE_SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY in .env.local (Dashboard → API → service_role)',
  )
  process.exit(1)
}

const sb = createClient(url, serviceKey, {
  auth: { autoRefreshToken: false, persistSession: false },
})

const { identifier, password, sendReset } = parseArgs()
if (!identifier) {
  console.error(
    'Usage: node scripts/restore-auth-user.mjs <user_id|email> [--password "..."] [--send-reset]',
  )
  process.exit(1)
}

const isUuid = /^[0-9a-f-]{36}$/i.test(identifier)

let userQuery = sb.from('automatisor_user').select(
  'user_id, org_id, email, full_name, user_verified',
)
userQuery = isUuid ? userQuery.eq('user_id', identifier) : userQuery.ilike('email', identifier)

const { data: users, error: userErr } = await userQuery
if (userErr) throw new Error(userErr.message)
const abmUser = users?.[0]
if (!abmUser?.email) {
  console.error(`No automatisor_user found for ${identifier}`)
  process.exit(1)
}

const email = String(abmUser.email).trim().toLowerCase()
console.log(`ABM user: ${abmUser.full_name || email}`)
console.log(`  user_id: ${abmUser.user_id}`)
console.log(`  email:   ${email}`)
console.log(`  verified: ${Boolean(abmUser.user_verified)}`)

const { data: listData, error: listErr } = await sb.auth.admin.listUsers({ perPage: 1000 })
if (listErr) throw new Error(`listUsers: ${listErr.message}`)

const existing = listData.users.find((u) => u.email?.toLowerCase() === email)
if (existing) {
  console.log(`Auth user already exists: ${existing.id}`)
  console.log('No auth recreate needed. User can sign in or use password reset.')
  process.exit(0)
}

if (!password && !sendReset) {
  console.error('Auth user missing. Pass --password "..." or --send-reset to create the account.')
  process.exit(1)
}

const tempPassword = password || crypto.randomUUID().slice(0, 16) + 'Aa1!'

const { data: created, error: createErr } = await sb.auth.admin.createUser({
  email,
  password: tempPassword,
  email_confirm: true,
  user_metadata: {
    full_name: abmUser.full_name || email.split('@')[0],
  },
})
if (createErr) throw new Error(`createUser: ${createErr.message}`)

console.log(`Created auth user: ${created.user.id}`)
if (password) {
  console.log('Password set from --password. User can sign in now.')
} else {
  console.log('Temporary password (share securely, then ask user to change):')
  console.log(`  ${tempPassword}`)
}

if (sendReset) {
  const { error: resetErr } = await sb.auth.resetPasswordForEmail(email, {
    redirectTo: `${process.env.VITE_APP_URL || 'https://app.automatisor.com'}/`,
  })
  if (resetErr) console.warn(`Password reset email failed: ${resetErr.message}`)
  else console.log('Password reset email sent.')
}

const { data: membership } = await sb
  .from('automatisor_team_member')
  .select('team_id, role')
  .eq('user_id', abmUser.user_id)

console.log(`Team memberships: ${membership?.length || 0}`)
for (const row of membership || []) {
  console.log(`  team ${row.team_id} (${row.role})`)
}

console.log('\nDone. User signs in on prod with their email — ABM profile links by email automatically.')
