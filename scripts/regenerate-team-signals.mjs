/**
 * Re-extract account + site buying signals for a team portfolio (force overwrite).
 *
 * Uses OpenAI directly from Node (VITE_OPENAI_API_KEY in .env.local).
 * Applies dynamic signal count: up to 6, no padding.
 *
 * Usage:
 *   node scripts/regenerate-team-signals.mjs
 *   node scripts/regenerate-team-signals.mjs --team-id <uuid>
 *   node scripts/regenerate-team-signals.mjs --dry-run
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createSupabaseClient, loadEnvLocal, parseCliArgs, resolveTeamId } from './lib/scriptEnv.mjs'
import { DEFAULT_OPENAI_MODEL } from '../src/lib/openaiModel.js'
import { serializeContextTier } from '../src/utils/contextSerialize.js'
import { normalizeExtractedSignals } from '../src/lib/signalNormalize.js'

const MODEL = DEFAULT_OPENAI_MODEL
const DEFAULT_SOLUTION_KEY = '1'

function readPrompt(name) {
  return readFileSync(resolve(process.cwd(), 'src/prompts', name), 'utf8')
}

function textField(value) {
  if (value == null) return ''
  return typeof value === 'string' ? value.trim() : String(value).trim()
}

function unpackContextColumn(raw) {
  const value = raw ?? {}
  return {
    high: value.high ?? value.report_context_high ?? {},
    all: value.all ?? value.report_context_all ?? {},
  }
}

function isNonEmptyObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length > 0
}

function formatSolutionForPrompt(raw) {
  if (!raw) return ''
  let payload = raw
  if (typeof raw === 'string') {
    try {
      payload = JSON.parse(raw)
    } catch {
      return raw.trim()
    }
  }
  const solutions = Array.isArray(payload?.solutions) ? payload.solutions : []
  if (!solutions.length) return ''
  return solutions
    .map((s, i) => {
      const label = textField(s.name) || `Solution ${i + 1}`
      const parts = [textField(s.description), s.goodFit ? `Good fit: ${textField(s.goodFit)}` : '', s.badFit ? `Bad fit: ${textField(s.badFit)}` : ''].filter(Boolean)
      return parts.length ? `${label}\n${parts.join('\n')}` : ''
    })
    .filter(Boolean)
    .join('\n\n')
}

async function loadTeamSolution(sb, teamId) {
  const { data, error } = await sb.from('automatisor_team').select('solution').eq('team_id', teamId).single()
  if (error) throw error
  return formatSolutionForPrompt(data?.solution)
}

async function callOpenAI(prompt) {
  const key = process.env.VITE_OPENAI_API_KEY
  if (!key) throw new Error('Missing VITE_OPENAI_API_KEY in .env.local')

  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: MODEL,
      response_format: { type: 'json_object' },
      messages: [{ role: 'user', content: prompt }],
    }),
  })

  const payload = await res.json().catch(() => ({}))
  if (!res.ok) {
    throw new Error(payload?.error?.message || `OpenAI failed (${res.status})`)
  }
  const text = payload?.choices?.[0]?.message?.content ?? ''
  return normalizeExtractedSignals(JSON.parse(text))
}

function buildAccountPrompt(template, solution, accountContext) {
  const pack = unpackContextColumn(accountContext)
  return template
    .replaceAll('{{SOLUTION}}', solution || '(no solution provided)')
    .replaceAll('{{CONTEXT_HIGH}}', serializeContextTier(pack.high))
    .replaceAll('{{CONTEXT_ALL}}', serializeContextTier(pack.all))
}

function buildSitePrompt(template, solution, siteContext, siteLabel) {
  const pack = unpackContextColumn(siteContext)
  return template
    .replaceAll('{{SOLUTION}}', solution || '(no solution provided)')
    .replaceAll('{{SITE_LABEL}}', siteLabel || 'Site')
    .replaceAll('{{CONTEXT_HIGH}}', serializeContextTier(pack.high))
    .replaceAll('{{CONTEXT_ALL}}', serializeContextTier(pack.all))
}

function toSolutionKeyedList(items) {
  if (!items?.length) return {}
  return { [DEFAULT_SOLUTION_KEY]: items }
}

async function main() {
  loadEnvLocal()
  const { teamId: cliTeamId } = parseCliArgs()
  const dryRun = process.argv.includes('--dry-run')
  const sb = createSupabaseClient()
  const teamId = await resolveTeamId(sb, { cliTeamId })
  const solution = await loadTeamSolution(sb, teamId)

  const accountPrompt = readPrompt('extract-account-signals.md')
  const sitePrompt = readPrompt('extract-site-signals.md')

  const { data: accountRows, error: acctErr } = await sb
    .from('automatisor_team_account_data')
    .select(`
      account_id,
      automatisor_account_research ( account_level_context )
    `)
    .eq('team_id', teamId)
  if (acctErr) throw acctErr

  console.log(`Team ${teamId} — regenerating account signals…`)
  for (const row of accountRows || []) {
    const nested = row.automatisor_account_research
    const base = Array.isArray(nested) ? nested[0] : nested
    const context = base?.account_level_context
    if (!isNonEmptyObject(context)) {
      console.log(`  skip account ${row.account_id} (no context)`)
      continue
    }
    if (dryRun) {
      console.log(`  would regenerate account ${row.account_id}`)
      continue
    }
    const signals = await callOpenAI(buildAccountPrompt(accountPrompt, solution, context))
    const { error } = await sb
      .from('automatisor_team_account_data')
      .update({
        account_level_signals: toSolutionKeyedList(signals),
        updated_at: new Date().toISOString(),
      })
      .eq('team_id', teamId)
      .eq('account_id', row.account_id)
    if (error) throw error
    console.log(`  account ${row.account_id}: ${signals.length} signal(s)`)
  }

  const { data: siteRows, error: siteErr } = await sb
    .from('automatisor_team_site_data')
    .select(`
      account_id,
      site_id,
      automatisor_site_research ( site_level_context )
    `)
    .eq('team_id', teamId)
  if (siteErr) throw siteErr

  const { data: sites, error: addrErr } = await sb
    .from('account_sites')
    .select('site_id, full_address, street, city, state, zip')
  if (addrErr) throw addrErr
  const addressBySite = new Map(
    (sites || []).map((s) => [
      s.site_id,
      s.full_address || [s.street, s.city, s.state, s.zip].filter(Boolean).join(', '),
    ]),
  )

  console.log(`Team ${teamId} — regenerating site signals…`)
  for (const row of siteRows || []) {
    const nested = row.automatisor_site_research
    const base = Array.isArray(nested) ? nested[0] : nested
    const context = base?.site_level_context
    if (!isNonEmptyObject(context)) {
      console.log(`  skip site ${row.site_id} (no context)`)
      continue
    }
    const address = addressBySite.get(row.site_id) || ''
    const siteLabel = address || `Site ${row.site_id}`
    if (dryRun) {
      console.log(`  would regenerate site ${row.site_id}`)
      continue
    }
    const signals = (await callOpenAI(buildSitePrompt(sitePrompt, solution, context, siteLabel))).map((s) => ({
      ...s,
      facility: siteLabel,
    }))
    const { error } = await sb
      .from('automatisor_team_site_data')
      .update({
        facility_level_signals: toSolutionKeyedList(signals),
        updated_at: new Date().toISOString(),
      })
      .eq('team_id', teamId)
      .eq('account_id', row.account_id)
      .eq('site_id', row.site_id)
    if (error) throw error
    console.log(`  site ${row.site_id}: ${signals.length} signal(s)`)
  }

  console.log('Done.')
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
