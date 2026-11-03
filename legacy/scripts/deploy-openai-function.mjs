/**
 * Deploy the openai-chat Supabase Edge Function and set OPENAI_API_KEY secret.
 *
 * Prerequisites (once per machine):
 *   npx supabase login
 *
 * Usage:
 *   node scripts/deploy-openai-function.mjs
 *   node scripts/deploy-openai-function.mjs --project-ref jzcgtkvelmcrgoyuurko
 */
import { spawnSync } from 'node:child_process'
import { loadEnvLocal } from './lib/scriptEnv.mjs'

function projectRefFromUrl(url) {
  try {
    const host = new URL(url).hostname
    return host.split('.')[0] || ''
  } catch {
    return ''
  }
}

function parseArgs() {
  const args = process.argv.slice(2)
  let projectRef = ''
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--project-ref' && args[i + 1]) {
      projectRef = args[i + 1].trim()
      i += 1
    }
  }
  return { projectRef }
}

function runSupabase(args) {
  const result = spawnSync('npx', ['--yes', 'supabase', ...args], {
    stdio: 'inherit',
    shell: true,
  })
  if (result.status !== 0) {
    process.exit(result.status ?? 1)
  }
}

function main() {
  loadEnvLocal()
  const { projectRef: cliRef } = parseArgs()
  const projectRef = cliRef || projectRefFromUrl(process.env.VITE_SUPABASE_URL || '')
  const openaiKey = String(process.env.VITE_OPENAI_API_KEY || process.env.OPENAI_API_KEY || '').trim()

  if (!projectRef) {
    console.error('Missing project ref. Pass --project-ref <id> or set VITE_SUPABASE_URL in .env.local')
    process.exit(1)
  }
  if (!openaiKey) {
    console.error('Missing OpenAI key. Set VITE_OPENAI_API_KEY or OPENAI_API_KEY in .env.local')
    process.exit(1)
  }

  console.log(`Project ref: ${projectRef}`)
  console.log('Setting OPENAI_API_KEY secret on Supabase…')
  runSupabase(['secrets', 'set', `OPENAI_API_KEY=${openaiKey}`, '--project-ref', projectRef])

  console.log('Deploying openai-chat edge function…')
  runSupabase(['functions', 'deploy', 'openai-chat', '--project-ref', projectRef])

  console.log('')
  console.log('Done. Production builds use the Supabase proxy automatically (see src/lib/openaiClient.js).')
  console.log('Remove VITE_OPENAI_API_KEY from Amplify/hosting env — the key now lives in Supabase secrets only.')
}

main()
