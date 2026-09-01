/**
 * Configure Supabase Auth passwords for special OTP bypass users.
 *
 * Requires in .env.local:
 *   VITE_SUPABASE_URL
 *   VITE_SUPABASE_ANON_KEY
 *   VITE_SPECIAL_OTP_AUTH_PASSWORD
 *
 * Optional:
 *   VITE_SPECIAL_OTP_CODE=847291
 *
 * Usage:
 *   node scripts/setup-special-otp-auth.mjs
 */
import { createClient } from '@supabase/supabase-js'
import { loadEnvLocal } from './lib/scriptEnv.mjs'

const SPECIAL_OTP_USER_IDS = [
  'a34c1aaa-594c-46a3-91fe-2b0a053ae777',
  '4636763b-05d0-4f8c-a7c0-32bdf26aaf5e',
  '7329d48a-e603-414f-87cb-6a0791eb3a9b',
]

async function findAuthUserIdByEmail(admin, email) {
  let page = 1
  const perPage = 200
  while (page <= 20) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage })
    if (error) throw error
    const match = data.users.find((user) => String(user.email || '').toLowerCase() === email)
    if (match) return match.id
    if (data.users.length < perPage) break
    page += 1
  }
  return null
}

async function configureUser(admin, userId, password) {
  const { data: abmUser, error: userErr } = await admin
    .from('automatisor_user')
    .select('user_id, email')
    .eq('user_id', userId)
    .single()

  if (userErr) throw new Error(`automatisor_user lookup failed for ${userId}: ${userErr.message}`)
  if (!abmUser?.email) throw new Error(`No email on automatisor_user ${userId}`)

  const email = String(abmUser.email).trim().toLowerCase()
  let authUserId = await findAuthUserIdByEmail(admin, email)

  if (authUserId) {
    const { error } = await admin.auth.admin.updateUserById(authUserId, {
      password,
      email_confirm: true,
    })
    if (error) throw new Error(`Failed to update auth user for ${email}: ${error.message}`)
  } else {
    const { data, error } = await admin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
    })
    if (error) throw new Error(`Failed to create auth user for ${email}: ${error.message}`)
    authUserId = data.user.id
  }

  return { userId, email, authUserId }
}

async function main() {
  loadEnvLocal()

  const url = process.env.VITE_SUPABASE_URL
  const key = process.env.VITE_SUPABASE_ANON_KEY
  const password = String(process.env.VITE_SPECIAL_OTP_AUTH_PASSWORD || '').trim()
  const otpCode = String(process.env.VITE_SPECIAL_OTP_CODE || '847291').trim()

  if (!url || !key) {
    throw new Error('Missing VITE_SUPABASE_URL or VITE_SUPABASE_ANON_KEY in .env.local')
  }
  if (!password || password.length < 12) {
    throw new Error('Set VITE_SPECIAL_OTP_AUTH_PASSWORD in .env.local (min 12 characters)')
  }

  const admin = createClient(url, key, {
    auth: { autoRefreshToken: false, persistSession: false },
  })

  console.log('Special OTP auth configured.')
  console.log(`  special_otp_code: ${otpCode}`)
  console.log('')

  for (const userId of SPECIAL_OTP_USER_IDS) {
    const row = await configureUser(admin, userId, password)
    console.log(`  ${row.email}`)
    console.log(`    automatisor_user_id: ${row.userId}`)
    console.log(`    auth_user_id:        ${row.authUserId}`)
  }

  console.log('')
  console.log('Login flow: enter that email → Send code → enter the special OTP above.')
}

main().catch((err) => {
  console.error(err.message || err)
  process.exit(1)
})
