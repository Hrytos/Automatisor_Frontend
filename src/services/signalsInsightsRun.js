import { saveTeamAccountSignalsAndInsights, saveTeamSiteSignalsAndInsights } from '../api/teamResearch.js'
import { DEFAULT_SOLUTION_KEY, toSolutionKeyedList } from '../lib/solutionKeyedData.js'
import { buildResearchFieldPool } from '../lib/researchFieldPool.js'
import {
  accountSignalsInsightsNeedWork,
  legacySignalsWithoutEvidence,
  siteSignalsInsightsNeedWork,
  storedAccountSignals,
  storedSiteSignals,
} from '../lib/signalsPairState.js'
import { extractAccountSignals, extractSiteSignals } from './signalExtraction.js'
import { extractAccountInsights, extractSiteInsights } from './insightExtraction.js'

function textField(value) {
  if (value == null) return ''
  return typeof value === 'string' ? value.trim() : String(value).trim()
}

/** Labels the model may cite in evidenceFields (deduped, sorted). */
export function formatResearchFieldCatalog({ report, context, scope }) {
  const pool = buildResearchFieldPool({ report, context, scope })
  const labels = new Set()
  for (const field of pool.values()) {
    if (field.label) labels.add(field.label)
  }
  if (!labels.size) return '(no indexed fields — use exact [Section] Label strings from context above)'
  return [...labels].sort((a, b) => a.localeCompare(b)).map((label) => `- ${label}`).join('\n')
}

/**
 * One pass: extract (or reload) account signals → build insights → single DB write.
 */
export async function runAccountSignalsAndInsights(accountRow, { solution, force = false, solutionKey = DEFAULT_SOLUTION_KEY, teamId } = {}) {
  const accountId = accountRow?.account_id
  if (!accountId) return { status: 'invalid' }

  const existingSignals = storedAccountSignals(accountRow)
  const needsWork = accountSignalsInsightsNeedWork(accountRow, { force })

  if (!needsWork) {
    return { status: 'complete', signalCount: existingSignals.length, skipped: true }
  }

  const mustExtract =
    force || !existingSignals.length || legacySignalsWithoutEvidence(existingSignals)

  if (mustExtract && !solution) {
    return { status: 'waiting_for_solution' }
  }

  const signals = mustExtract
    ? await extractAccountSignals({
        solution,
        accountContext: accountRow.account_level_context,
        accountReport: accountRow.account_report,
        fieldCatalog: formatResearchFieldCatalog({
          report: accountRow.account_report,
          context: accountRow.account_level_context,
          scope: 'account',
        }),
      })
    : existingSignals

  const insights = extractAccountInsights({
    signals,
    accountReport: accountRow.account_report,
    accountContext: accountRow.account_level_context,
  })

  await saveTeamAccountSignalsAndInsights(
    accountId,
    toSolutionKeyedList(signals, solutionKey),
    toSolutionKeyedList(insights, solutionKey),
    teamId,
  )

  return { status: 'complete', signalCount: signals.length, insightCount: insights.length }
}

/**
 * One pass: extract (or reload) site signals → build insights → single DB write.
 * Does not require account signals (fitment joins later).
 */
export async function runSiteSignalsAndInsights(researchRow, { solution, siteLabel, force = false, solutionKey = DEFAULT_SOLUTION_KEY, teamId, accountId, siteId } = {}) {
  const resolvedAccountId = accountId || researchRow?.account_id
  const resolvedSiteId = siteId || researchRow?.site_id
  if (!resolvedAccountId || !resolvedSiteId) return { status: 'invalid' }

  const existingSignals = storedSiteSignals(researchRow)
  if (!siteSignalsInsightsNeedWork(researchRow, { force })) {
    return { status: 'complete', signalCount: existingSignals.length, skipped: true }
  }

  const mustExtract =
    force || !existingSignals.length || legacySignalsWithoutEvidence(existingSignals)

  if (mustExtract && !solution) {
    return { status: 'waiting_for_solution' }
  }

  const label = textField(siteLabel) || researchRow.site_address || `Site ${resolvedSiteId}`

  const signals = mustExtract
    ? await extractSiteSignals({
        solution,
        siteContext: researchRow.site_level_context,
        siteReport: researchRow.site_report,
        siteLabel: label,
        fieldCatalog: formatResearchFieldCatalog({
          report: researchRow.site_report,
          context: researchRow.site_level_context,
          scope: 'site',
        }),
      })
    : existingSignals.map((row) => ({
        ...row,
        facility: row.facility || label,
      }))

  const insights = extractSiteInsights({
    signals,
    siteReport: researchRow.site_report,
    siteContext: researchRow.site_level_context,
    siteLabel: label,
  })

  await saveTeamSiteSignalsAndInsights(
    resolvedAccountId,
    resolvedSiteId,
    toSolutionKeyedList(signals, solutionKey),
    toSolutionKeyedList(insights, solutionKey),
    teamId,
  )

  return { status: 'complete', signalCount: signals.length, insightCount: insights.length }
}
