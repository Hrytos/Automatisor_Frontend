/**
 * Set trial_ends_at for a team (14-day trial by default).
 *
 * Usage:
 *   node scripts/set-team-trial-ends.mjs <team_id>
 *   node scripts/set-team-trial-ends.mjs <team_id> --days 14
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createClient } from '@supabase/supabase-js'
import catalog from '../src/plans/catalog.json' with { type: 'json' }

const TEAM_ID = String(process.argv[2] || '').trim()
const daysArgIdx = process.argv.indexOf('--days')
const TRIAL_DAYS =
  daysArgIdx >= 0 && process.argv[daysArgIdx + 1]
    ? Number(process.argv[daysArgIdx + 1])
    : (catalog.plans.find((row) => row.plan_id === 'trial')?.trial_days ?? 14)

function loadEnvLocal() {
  const path = resolve(process.cwd(), '.env.local')
  const text = readFileSync(path, 'utf8')
  for (const line of text.split(/\r?\n/)) {
    if (!line || line.trim().startsWith('#')) continue
    const m = line.match(/^([^#=]+)=(.*)$/)
    if (m) process.env[m[1].trim()] = m[2].trim()
  }
}

function trialEndsAtIso(days) {
  const ends = new Date()
  ends.setUTCDate(ends.getUTCDate() + days)
  return ends.toISOString()
}

async function main() {
  if (!TEAM_ID) {
    throw new Error('Usage: node scripts/set-team-trial-ends.mjs <team_id> [--days 14]')
  }
  if (!Number.isFinite(TRIAL_DAYS) || TRIAL_DAYS < 1) {
    throw new Error('--days must be a positive number')
  }

  loadEnvLocal()
  const url = process.env.VITE_SUPABASE_URL
  const key =
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    process.env.VITE_SUPABASE_ANON_KEY
  if (!url || !key) {
    throw new Error('Missing VITE_SUPABASE_URL and a Supabase key in .env.local')
  }

  const sb = createClient(url, key)
  const trialEndsAt = trialEndsAtIso(TRIAL_DAYS)

  const { data: before, error: beforeErr } = await sb
    .from('automatisor_team')
    .select('team_id, name, plan_id, trial_ends_at')
    .eq('team_id', TEAM_ID)
    .single()
  if (beforeErr) throw new Error(`Team lookup failed: ${beforeErr.message}`)

  const { data: after, error: updateErr } = await sb
    .from('automatisor_team')
    .update({
      plan_id: 'trial',
      trial_ends_at: trialEndsAt,
    })
    .eq('team_id', TEAM_ID)
    .select('team_id, name, plan_id, trial_ends_at')
    .single()
  if (updateErr) throw new Error(`Update failed: ${updateErr.message}`)

  console.log('Before:', before)
  console.log('After:', after)
  console.log(`Trial ends in ${TRIAL_DAYS} days (${trialEndsAt})`)
}

main().catch((err) => {
  console.error(err.message || err)
  process.exit(1)
})
