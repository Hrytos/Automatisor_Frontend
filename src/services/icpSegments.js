import {
  createIcpSegment,
  getIcpSegmentOrNull,
  icpMatchScore,
  icpMatchSiteId,
  listAccountsForIcpMatching,
  listIcpSegments,
  normalizeFitment,
  toStoredIcpMatch,
  updateIcpSegmentMatches,
  VALID_FITMENT,
} from '../api/icp.js'
import {
  findResearchRow,
  isIcpEligible,
  listTeamResearch,
  listTeamResearchSiteMap,
} from '../api/teamResearch.js'
import {
  hasIcpScoringEvidence,
  unpackIcpContextColumn,
} from '../lib/icpEvidence.js'
import { serializeContextTier } from '../utils/contextSerialize.js'
import { createChatCompletion, getAssistantContent } from '../lib/openaiClient.js'
import { DEFAULT_OPENAI_MODEL } from '../lib/openaiModel.js'
import { mapWithConcurrency } from '../lib/mapWithConcurrency.js'
import { logoUrlForDomain } from '../utils/logo.js'
import icpPromptTemplate from '../prompts/icp/segment.md?raw'

const MODEL = DEFAULT_OPENAI_MODEL
/** Cap parallel LLM calls — uncapped Promise.all was overloading the Lambda proxy (503). */
const ICP_SCORE_CONCURRENCY = 2
/** Model-only verdict: no ICP alignment — site is omitted from match results. */
const ICP_NO_MATCH = 'None'

function facilityLabel(address, siteId) {
  const addr = String(address || '').trim()
  if (addr) return addr
  if (siteId) return `Site ${siteId}`
  return '(unknown facility)'
}

function buildIcpPrompt({
  criteria,
  accountName,
  facilityLabel: label,
  accountContext,
  siteContext,
}) {
  const accountHigh = serializeContextTier(accountContext.high)
  const accountAll = serializeContextTier(accountContext.all)
  const siteHigh = serializeContextTier(siteContext.high)
  const siteAll = serializeContextTier(siteContext.all)

  return icpPromptTemplate
    .replaceAll('{{CRITERIA}}', criteria || '(no criteria provided)')
    .replaceAll('{{ACCOUNT_NAME}}', accountName || '(unknown account)')
    .replaceAll('{{ACCOUNT_CONTEXT_HIGH}}', accountHigh || '(none)')
    .replaceAll('{{ACCOUNT_CONTEXT_ALL}}', accountAll || '(none)')
    .replaceAll('{{FACILITY_LABEL}}', label || '(unknown facility)')
    .replaceAll('{{SITE_CONTEXT_HIGH}}', siteHigh || '(none)')
    .replaceAll('{{SITE_CONTEXT_ALL}}', siteAll || '(none)')
}

async function classifyIcpFitment(input) {
  const prompt = buildIcpPrompt(input)

  const payload = await createChatCompletion({
    model: MODEL,
    response_format: { type: 'json_object' },
    messages: [{ role: 'user', content: prompt }],
  })
  const text = getAssistantContent(payload)
  const parsed = JSON.parse(text)
  const verdict = parsed?.fitment
  if (verdict === ICP_NO_MATCH) return null
  if (!VALID_FITMENT.has(verdict)) {
    console.warn('[icp] Unexpected model output — skipping site')
    return null
  }

  const rawScore = typeof parsed?.score === 'string' ? Number(parsed.score) : parsed?.score
  const score =
    typeof rawScore === 'number' && Number.isFinite(rawScore) && rawScore >= 0 && rawScore <= 1
      ? Math.round(rawScore * 20) / 20
      : icpMatchScore({ fitment: verdict })
  const fitment = score >= 0.8 ? 'High' : score >= 0.4 ? 'Medium' : 'Low'
  return { fitment, score }
}

function aggregateFitment(matches) {
  if (!matches?.length) return 'Low'
  if (matches.some((m) => m.fitment === 'High')) return 'High'
  if (matches.some((m) => m.fitment === 'Medium')) return 'Medium'
  return 'Low'
}

function buildIcpCandidate(researchRow, account, siteId) {
  if (!researchRow || !account || !siteId) return null
  if (!isIcpEligible(researchRow)) return null

  const address = researchRow.site_address || ''
  const accountContext = unpackIcpContextColumn(researchRow.account_level_context)
  const siteContext = unpackIcpContextColumn(researchRow.site_level_context)

  if (!hasIcpScoringEvidence({ accountContext, siteContext })) {
    return null
  }

  return {
    account,
    siteId: String(siteId),
    address,
    accountContext,
    siteContext,
  }
}

function toStoredMatchRow({ account, siteId, address, label, fitment, score }) {
  const peopleTotal = account.peopleTotal || 0
  const peopleActive = account.peopleActive || 0

  return {
    account_id: account.id,
    account_name: account.name,
    account_logo: account.logo || logoUrlForDomain(account.domain),
    site_id: siteId,
    facility_address: address || label,
    fitment: normalizeFitment(fitment),
    score,
    people_active: peopleActive,
    people_total: peopleTotal,
    account_facilities_total: account.facilities?.length || 0,
  }
}

function toUiMatchRow({ account, siteId, address, label, fitment, score }) {
  const peopleTotal = account.peopleTotal || 0
  const peopleActive = account.peopleActive || 0

  return {
    key: `${account.id}:${siteId}`,
    account_id: account.id,
    account_name: account.name,
    account_logo: account.logo || logoUrlForDomain(account.domain),
    site_id: siteId,
    facility_address: address || label,
    fitment: normalizeFitment(fitment),
    score,
    people_active: peopleActive,
    people_total: peopleTotal,
    account_facilities_total: account.facilities?.length || 0,
    facility: address || label,
    account: {
      name: account.name,
      logo: account.logo || logoUrlForDomain(account.domain),
    },
    peopleActive,
    peopleTotal,
  }
}

async function scoreIcpCandidate(criteria, candidate) {
  const trimmed = String(criteria || '').trim()
  if (!trimmed || !candidate) return null

  const label = facilityLabel(candidate.address, candidate.siteId)
  try {
    const classification = await classifyIcpFitment({
      criteria: trimmed,
      accountName: candidate.account.name,
      facilityLabel: label,
      accountContext: candidate.accountContext,
      siteContext: candidate.siteContext,
    })
    if (!classification) return null

    return toUiMatchRow({
      account: candidate.account,
      siteId: candidate.siteId,
      address: candidate.address,
      label,
      fitment: classification.fitment,
      score: classification.score,
    })
  } catch (err) {
    console.error(`[icp] Failed to score site ${candidate.siteId}:`, err)
    return { error: err.message || 'AI scoring failed' }
  }
}

/**
 * Serialise read-modify-write on segment matches within this tab. Several site pipelines run
 * concurrently and each rewrites the whole `matches` array, so unguarded writes lose matches.
 */
let segmentWriteChain = Promise.resolve()
function withSegmentWriteLock(fn) {
  const run = segmentWriteChain.then(() => fn())
  segmentWriteChain = run.catch(() => {})
  return run
}

function upsertSiteInMatches(existingMatches, siteId, storedRow) {
  const sid = String(siteId)
  const next = [...(existingMatches || [])]
  const idx = next.findIndex((m) => icpMatchSiteId(m) === sid)
  if (storedRow) {
    if (idx >= 0) next[idx] = storedRow
    else next.push(storedRow)
  } else if (idx >= 0) {
    next.splice(idx, 1)
  }
  return next
}

/**
 * Score one site against every saved ICP segment and upsert/remove matches.
 * Called after site research pipeline completes (new or updated site).
 */
export async function matchSiteAgainstExistingIcpSegments(accountId, siteId, { address } = {}) {
  const normalizedSiteId = String(siteId || '').trim()
  if (!accountId || !normalizedSiteId) return { updated: [], skipped: 'invalid' }

  const segments = await listIcpSegments()
  if (!segments.length) return { updated: [], skipped: 'no_segments' }

  const [accounts, researchRows] = await Promise.all([
    listAccountsForIcpMatching(),
    listTeamResearch(accountId),
  ])
  const account = accounts.find((row) => row.id === accountId)
  if (!account) return { updated: [], skipped: 'account_not_found' }

  const researchRow = findResearchRow(researchRows, { siteId: normalizedSiteId, address })
  if (!isIcpEligible(researchRow)) {
    return { updated: [], skipped: 'waiting_for_research' }
  }
  const accountContext = unpackIcpContextColumn(researchRow.account_level_context)
  const siteContext = unpackIcpContextColumn(researchRow.site_level_context)
  if (!hasIcpScoringEvidence({ accountContext, siteContext })) {
    return { updated: [], skipped: 'insufficient_evidence' }
  }
  const candidate = buildIcpCandidate(researchRow, account, normalizedSiteId)
  if (!candidate) return { updated: [], skipped: 'insufficient_evidence' }

  const updated = []
  const failedSegments = []
  const label = facilityLabel(candidate.address, normalizedSiteId)

  for (const segment of segments) {
    const criteria = String(segment.criteria || '').trim()
    if (!criteria) continue

    // LLM scoring happens outside the write lock (slow); only the write is serialised.
    const scored = await scoreIcpCandidate(criteria, candidate)
    if (scored?.error) {
      console.warn(
        `[icp] Segment ${segment.icpId} scoring failed for site ${normalizedSiteId}: ${scored.error}`,
      )
      failedSegments.push(segment.icpId)
      continue
    }

    const storedRow = scored
      ? toStoredMatchRow({
          account,
          siteId: normalizedSiteId,
          address: candidate.address,
          label,
          fitment: scored.fitment,
          score: scored.score,
        })
      : null

    const outcome = await withSegmentWriteLock(async () => {
      // Re-read inside the lock: other sites may have written to this segment while we were
      // scoring, and writing back the array read at the start would drop their matches.
      const fresh = await getIcpSegmentOrNull(segment.icpId)
      if (!fresh) return null

      const nextMatches = upsertSiteInMatches(fresh.matches, normalizedSiteId, storedRow)
      const changed = JSON.stringify(nextMatches) !== JSON.stringify(fresh.matches || [])
      if (!changed) return null

      const result = await updateIcpSegmentMatches(fresh.icpId, {
        matches: nextMatches,
        fitment: aggregateFitment(nextMatches),
        metadata: fresh.metadata,
      })
      return {
        icpId: fresh.icpId,
        segment: fresh.segment,
        fitment: storedRow?.fitment || null,
        action: result ? (storedRow ? 'upserted' : 'removed') : 'deleted',
      }
    })
    if (outcome) updated.push(outcome)
  }

  if (failedSegments.length) {
    return { updated, failedSegments, skipped: 'scoring_failed' }
  }
  return { updated }
}

/**
 * Score facilities with site + account research against ICP criteria.
 * Lookup by site_id; eligibility requires site and account research pipeline complete.
 * Sites with no High/Medium evidence after filtering, or model verdict None, are skipped.
 */
export async function findIcpMatches(criteria) {
  const trimmed = String(criteria || '').trim()
  if (!trimmed) throw new Error('Describe profile criteria before matching')

  const [accounts, researchBySiteId] = await Promise.all([
    listAccountsForIcpMatching(),
    listTeamResearchSiteMap(),
  ])
  const candidates = []

  for (const account of accounts) {
    if (!account.facilities?.length) continue

    for (const facility of account.facilities) {
      const siteId = String(facility.key || '').trim()
      if (!siteId) continue

      const researchRow = researchBySiteId.get(siteId)
      const candidate = buildIcpCandidate(researchRow, account, siteId)
      if (!candidate) continue

      candidates.push(candidate)
    }
  }

  const scored = await mapWithConcurrency(candidates, ICP_SCORE_CONCURRENCY, async (c) => {
    const result = await scoreIcpCandidate(trimmed, c)
    if (!result || result.error) return result?.error ? result : null
    return result
  })

  const failures = scored.filter((row) => row?.error)
  const matches = scored.filter((row) => row && !row.error)

  if (failures.length && !matches.length) {
    throw new Error(
      failures[0]?.error ||
        'AI scoring unavailable. The OpenAI proxy returned errors — wait a moment and try again.',
    )
  }

  if (failures.length) {
    console.warn(`[icp] ${failures.length} of ${scored.length} facilities could not be scored`)
  }

  const ordered = matches.sort((a, b) => {
    const rank = { High: 0, Medium: 1, Low: 2 }
    return (rank[a.fitment] ?? 3) - (rank[b.fitment] ?? 3)
  })

  if (failures.length) {
    ordered.scoringFailures = failures.length
  }
  return ordered
}

/**
 * Persist ICP segment (facility matches keyed by site_id).
 */
export async function saveIcpSegment({ segmentName, criteria, matches }) {
  const matchRows = (matches || []).map((m) => toStoredIcpMatch(m))
  if (!matchRows.length) {
    throw new Error('At least one facility match is required to save an ideal facility profile')
  }

  const fitment = aggregateFitment(matchRows)
  const segment = await createIcpSegment({
    segmentName,
    criteria,
    fitment,
    matches: matchRows,
  })

  return segment
}

/** Update matches when criteria already exists — avoids duplicate segment rows. */
export async function saveOrUpdateIcpSegmentByCriteria({ segmentName, criteria, matches, source } = {}) {
  const finalCriteria = String(criteria || '').trim()
  const finalName = String(segmentName || finalCriteria).trim()
  if (!finalCriteria) throw new Error('Profile criteria is required')

  const matchRows = (matches || []).map((m) => toStoredIcpMatch(m))
  const existing = await listIcpSegments()
  const prior = existing.find((row) => row.criteria.trim().toLowerCase() === finalCriteria.toLowerCase())

  if (!matchRows.length) {
    if (prior) {
      await updateIcpSegmentMatches(prior.icpId, { matches: [] })
    }
    return null
  }

  const fitment = aggregateFitment(matchRows)
  if (prior) {
    return updateIcpSegmentMatches(prior.icpId, { matches: matchRows, fitment })
  }

  return createIcpSegment({
    segmentName: finalName,
    criteria: finalCriteria,
    fitment,
    matches: matchRows,
    source,
  })
}

export { listIcpSegments, aggregateFitment }
