/**
 * Re-classify facility fitment (Yes/No/Maybe) for a team portfolio using current signals + context.
 *
 * Uses OpenAI directly from Node (VITE_OPENAI_API_KEY in .env.local).
 * Overwrites account_sites.metadata.fitment — no delete step required.
 *
 * Usage:
 *   node scripts/regenerate-team-fitment.mjs --team-id <uuid>
 *   node scripts/regenerate-team-fitment.mjs --team-id <uuid> --dry-run
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createSupabaseClient, loadEnvLocal, parseCliArgs, resolveTeamId } from './lib/scriptEnv.mjs'
import { flattenSolutionKeyedList } from '../frontend/src/lib/solutionKeyedData.js'
import { serializeContextTier } from '../frontend/src/utils/contextSerialize.js'

// Same default as the backend (backend/app/core/config.py).
const MODEL = process.env.OPENAI_MODEL || 'gpt-5.6-luna'
const DEFAULT_SOLUTION_KEY = '1'
const VALID_VERDICTS = new Set(['Yes', 'No', 'Maybe'])

function readPrompt() {
  return readFileSync(resolve(process.cwd(), 'backend/app/prompts/fitment/fitment.md'), 'utf8')
}

function textField(value) {
  if (value == null) return ''
  return typeof value === 'string' ? value.trim() : String(value).trim()
}

function isNonEmptyObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length > 0
}

function isNonEmptyList(value) {
  if (Array.isArray(value)) return value.length > 0
  if (!value || typeof value !== 'object') return false
  return Object.values(value).some((items) => Array.isArray(items) && items.length > 0)
}

function unpackContextColumn(raw) {
  const value = raw ?? {}
  return {
    high: value.high ?? value.report_context_high ?? {},
    all: value.all ?? value.report_context_all ?? {},
  }
}

function mergeTier(packs, tierKey) {
  return packs
    .map(({ scope, pack }) => {
      const body = serializeContextTier(pack[tierKey])
      return `### ${scope}\n${body}`
    })
    .join('\n\n')
}

function mergeAccountAndSiteContext(accountRaw, siteRaw, siteScope) {
  const accountPack = unpackContextColumn(isNonEmptyObject(accountRaw) ? accountRaw : {})
  const sitePack = unpackContextColumn(isNonEmptyObject(siteRaw) ? siteRaw : {})
  if (!isNonEmptyObject(accountRaw) && !isNonEmptyObject(siteRaw)) {
    return unpackContextColumn({})
  }
  if (!isNonEmptyObject(accountRaw)) return sitePack
  if (!isNonEmptyObject(siteRaw)) return accountPack
  return {
    high: mergeTier(
      [
        { scope: 'account', pack: accountPack },
        { scope: siteScope, pack: sitePack },
      ],
      'high',
    ),
    all: mergeTier(
      [
        { scope: 'account', pack: accountPack },
        { scope: siteScope, pack: sitePack },
      ],
      'all',
    ),
    preSerialized: true,
  }
}

function readSignals(raw) {
  return flattenSolutionKeyedList(raw, {
    solutionKey: DEFAULT_SOLUTION_KEY,
    nestedKey: 'signals',
  })
}

function formatSignalBlock(signals) {
  if (!signals?.length) return '(none)'
  return signals
    .map((s) => {
      const title = textField(s.signal || s.field)
      const desc = textField(s.description)
      const cost = textField(s.costOfNotAutomating)
      const risk = textField(s.risk)
      const confidence = textField(s.confidence)
      return [
        `- ${title}`,
        desc ? `  Description: ${desc}` : '',
        cost ? `  Cost of not automating: ${cost}` : '',
        risk ? `  Risk: ${risk}` : '',
        confidence ? `  Confidence: ${confidence}` : '',
      ]
        .filter(Boolean)
        .join('\n')
    })
    .join('\n\n')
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
      const parts = [
        textField(s.description),
        s.goodFit ? `Good fit: ${textField(s.goodFit)}` : '',
        s.badFit ? `Bad fit: ${textField(s.badFit)}` : '',
      ].filter(Boolean)
      return parts.length ? `${label}\n${parts.join('\n')}` : ''
    })
    .filter(Boolean)
    .join('\n\n')
}

function buildFitmentPrompt(template, { solution, siteLabel, contextData, accountSignals, facilitySignals }) {
  const highStr = contextData.preSerialized
    ? contextData.high
    : serializeContextTier(contextData.high)
  const allStr = contextData.preSerialized ? contextData.all : serializeContextTier(contextData.all)
  const solutionStr = textField(solution) || '(no solution description provided — default to Maybe)'

  return template
    .replaceAll('{{SOLUTION}}', solutionStr)
    .replaceAll('{{SITE_LABEL}}', siteLabel)
    .replaceAll('{{ACCOUNT_SIGNALS}}', formatSignalBlock(accountSignals))
    .replaceAll('{{FACILITY_SIGNALS}}', formatSignalBlock(facilitySignals))
    .replaceAll('{{CONTEXT_HIGH}}', highStr)
    .replaceAll('{{CONTEXT_ALL}}', allStr)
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
  const parsed = JSON.parse(text)
  const verdict = parsed?.fitment
  if (VALID_VERDICTS.has(verdict)) return verdict
  return 'Maybe'
}

function isFacilityPipelineComplete({ accountContext, accountSignals, siteContext, siteSignals }) {
  return (
    isNonEmptyObject(siteContext) &&
    isNonEmptyList(siteSignals) &&
    isNonEmptyList(accountSignals)
  )
}

async function loadTeamSolution(sb, teamId) {
  const { data, error } = await sb.from('automatisor_team').select('solution').eq('team_id', teamId).single()
  if (error) throw error
  return formatSolutionForPrompt(data?.solution)
}

async function updateSiteFitment(sb, siteId, fitment) {
  const { data, error } = await sb.from('account_sites').select('metadata').eq('site_id', siteId).maybeSingle()
  if (error) throw error
  if (!data) throw new Error(`Site not found: ${siteId}`)
  const metadata = { ...(data.metadata && typeof data.metadata === 'object' ? data.metadata : {}), fitment }
  const { error: updateError } = await sb.from('account_sites').update({ metadata }).eq('site_id', siteId)
  if (updateError) throw updateError
}

async function main() {
  loadEnvLocal()
  const { teamId: cliTeamId } = parseCliArgs()
  const dryRun = process.argv.includes('--dry-run')
  const sb = createSupabaseClient()
  const teamId = await resolveTeamId(sb, { cliTeamId })
  const solution = await loadTeamSolution(sb, teamId)
  const fitmentPrompt = readPrompt()

  const { data: accountRows, error: acctErr } = await sb
    .from('automatisor_team_account_data')
    .select(`
      account_id,
      account_level_signals,
      automatisor_account_research ( account_level_context )
    `)
    .eq('team_id', teamId)
  if (acctErr) throw acctErr

  const accountById = new Map()
  for (const row of accountRows || []) {
    const nested = row.automatisor_account_research
    const base = Array.isArray(nested) ? nested[0] : nested
    accountById.set(row.account_id, {
      accountContext: base?.account_level_context || {},
      accountSignals: readSignals(row.account_level_signals),
    })
  }

  const { data: siteRows, error: siteErr } = await sb
    .from('automatisor_team_site_data')
    .select(`
      account_id,
      site_id,
      facility_level_signals,
      automatisor_site_research ( site_level_context )
    `)
    .eq('team_id', teamId)
  if (siteErr) throw siteErr

  const { data: sites, error: addrErr } = await sb
    .from('account_sites')
    .select('site_id, full_address, street, city, state, zip, metadata')
  if (addrErr) throw addrErr
  const addressBySite = new Map(
    (sites || []).map((s) => [
      s.site_id,
      s.full_address || [s.street, s.city, s.state, s.zip].filter(Boolean).join(', '),
    ]),
  )

  console.log(`Team ${teamId} — re-classifying fitment…`)
  for (const row of siteRows || []) {
    const nested = row.automatisor_site_research
    const base = Array.isArray(nested) ? nested[0] : nested
    const siteContext = base?.site_level_context || {}
    const siteSignals = readSignals(row.facility_level_signals)
    const account = accountById.get(row.account_id) || { accountContext: {}, accountSignals: [] }
    const address = addressBySite.get(row.site_id) || ''
    const siteLabel = address ? `Site: ${address}` : `Site ${row.site_id}`

    if (
      !isFacilityPipelineComplete({
        accountContext: account.accountContext,
        accountSignals: account.accountSignals,
        siteContext,
        siteSignals,
      })
    ) {
      console.log(`  skip site ${row.site_id} (pipeline incomplete)`)
      continue
    }

    const contextData = mergeAccountAndSiteContext(
      account.accountContext,
      siteContext,
      address || row.site_id,
    )

    if (dryRun) {
      console.log(`  would classify site ${row.site_id} (${address || 'no address'})`)
      continue
    }

    const fitment = await callOpenAI(
      buildFitmentPrompt(fitmentPrompt, {
        solution,
        siteLabel,
        contextData,
        accountSignals: account.accountSignals,
        facilitySignals: siteSignals,
      }),
    )
    await updateSiteFitment(sb, row.site_id, fitment)
    console.log(`  site ${row.site_id}: ${fitment}`)
  }

  console.log('Done.')
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
