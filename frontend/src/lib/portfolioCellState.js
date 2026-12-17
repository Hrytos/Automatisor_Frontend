import {
  hasAccountContext,
  hasFitmentVerdict,
  hasSiteContext,
  parseSolutionFit,
  resolvePreAssessmentStatus,
} from './facilityResearchState.js'

function isNonEmptyObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length > 0
}

function isNonEmptyList(value) {
  if (!value) return false
  if (Array.isArray(value)) return value.length > 0
  if (typeof value === 'object') return Object.keys(value).length > 0
  return false
}

function hasAccountSignals(researchRow) {
  return isNonEmptyList(researchRow?.account_level_signals)
}

function needsAccountSignalExtraction(researchRow) {
  return hasAccountContext(researchRow) && !hasAccountSignals(researchRow)
}

function isFacilityPipelineComplete(researchRow) {
  if (!researchRow?.site_id) return false
  return hasSiteContext(researchRow) && hasAccountContext(researchRow)
}

function isFacilityResearchReady(researchRow) {
  return isFacilityPipelineComplete(researchRow)
}

const ICP_FIT_BANDS = [
  { key: 'High' },
  { key: 'Medium' },
  { key: 'Low' },
]

const SOLUTION_FIT_BANDS = [
  { key: 'Yes' },
  { key: 'Maybe' },
  { key: 'No' },
]

function hasBandCounts(counts, bands) {
  return bands.some(({ key }) => (counts?.[key] || 0) > 0)
}

/** An ICP run that died mid-way (tab closed, crash) leaves icpProcessing=true behind. */
export const ICP_PROCESSING_STALE_MS = 10 * 60 * 1000

/**
 * True only for a live ICP run: the flag is set and was stamped recently. A flag with no
 * timestamp (legacy) or an old one is stale — treat it as not processing so the site is re-scored.
 */
export function isIcpProcessingActive(meta) {
  if (!meta?.icpProcessing) return false
  const startedAt = Date.parse(meta.icpProcessingAt || '')
  return Number.isFinite(startedAt) && Date.now() - startedAt < ICP_PROCESSING_STALE_MS
}

export const CELL_STATE = {
  EMPTY: 'empty',
  QUEUED: 'queued',
  PROCESSING: 'processing',
  READY: 'ready',
  ERROR: 'error',
  NO_MATCH: 'noMatch',
}

/** Per-account rollup from team site links + metadata + site research rows. */
export function summarizeAccountSiteActivity(
  siteIds,
  siteMetaById,
  siteResearchRows,
  { solutionReady = false, queuedSiteIds = null } = {},
) {
  const researchBySiteId = new Map((siteResearchRows || []).map((row) => [row.site_id, row]))
  const summary = {
    running: 0,
    pendingFit: 0,
    pendingIcp: 0,
    icpProcessing: 0,
    done: 0,
    queued: 0,
    queuedDone: 0,
    total: 0,
  }

  for (const siteId of siteIds || []) {
    summary.total += 1
    const meta = siteMetaById?.get(siteId) || {}
    const researchRow = researchBySiteId.get(siteId)
    const status = resolvePreAssessmentStatus(meta.preAssessmentStatus, researchRow, {
      platformFitment: meta.fitment,
    })
    const queued = queuedSiteIds?.has(String(siteId)) ?? false

    // Outside the plan slot the report stays closed, so saved research does not
    // count as a processed facility.
    if (queued) {
      summary.queued += 1
      continue
    }

    if (status === 'running') {
      summary.running += 1
      continue
    }

    if (status === 'done') {
      summary.done += 1
      const fitment = solutionReady ? parseSolutionFit(researchRow?.solution_fit).fitment : null
      if (!hasFitmentVerdict(fitment)) {
        summary.pendingFit += 1
      }
      if (isIcpProcessingActive(meta)) {
        summary.icpProcessing += 1
      } else if (!meta.icpScoredAt) {
        summary.pendingIcp += 1
      }
    }
  }

  return summary
}

/** Accounts table — portfolio sites with research done vs full catalog size. */
export function accountFacilitiesCountParts(row) {
  const total = row?.facilitiesCount ?? 0
  const processed = row?.siteActivity?.done ?? 0
  return { processed, total }
}

export function formatAccountFacilitiesLabel(row) {
  const { processed, total } = accountFacilitiesCountParts(row)
  if (total <= 0) return '0'
  return `${processed}/${total}`
}

/** Prospect cohort table — project-linked sites vs account portfolio total. */
export function cohortFacilitiesCountParts(row) {
  const processed = row?.cohortFacilitiesCount ?? row?.facilitiesCount ?? 0
  const total =
    row?.facilitiesDenominator ?? row?.portfolioFacilitiesCount ?? processed
  return { processed, total }
}

/** Research done but Solution Fit verdict never written (matches facilitySolutionFit PROCESSING cell). */
export function siteNeedsFitmentBackfill(row) {
  if (!row) return false
  const status = row.storedPreAssessmentStatus || row.preAssessmentStatus || ''
  if (status !== 'done') return false
  if (!row.researchReady) return false
  return !hasFitmentVerdict(row.fitment)
}

export function buildAccountProcessingFlags({
  accountResearchRow,
  accountSignals = [],
  facilitiesCount = 0,
  solutionFitCounts = {},
  icpFitCounts = {},
  siteActivity = {},
  hasIcpSegments = true,
  planQueued = false,
  /** True only when `icpFitCounts` was computed from the saved segments (not a placeholder). */
  icpCountsKnown = false,
  /**
   * False when the team's solution is still blank. Signals are pulled out only once it is
   * filled in, so until then nothing is running and no cell may say Processing.
   */
  solutionReady = true,
  /**
   * False when the team has not requested research for any site of this account (its sites
   * were only saved, or it has none here). No signals are pulled out for it, so no Processing.
   */
  siteRequested = true,
}) {
  const mergedAccountRow = accountResearchRow || {}
  // Only while account research exists and its signals are still being pulled
  // out. Otherwise nothing is running and the pill says what unlocks the signals:
  // no account research, the team's solution is blank, or no site of the account was requested.
  const accountSignalsProcessing =
    solutionReady &&
    siteRequested &&
    !planQueued &&
    !accountSignals.length &&
    needsAccountSignalExtraction(mergedAccountRow)
  // Account research or its signals are missing. Not shown on screen: the page
  // uses it to start the account pipeline and to keep checking for results.
  const accountResearchPending =
    !planQueued &&
    !accountSignals.length &&
    (!hasAccountContext(mergedAccountRow) || needsAccountSignalExtraction(mergedAccountRow))

  const hasSolutionFit = hasBandCounts(solutionFitCounts, SOLUTION_FIT_BANDS)
  const hasIcpFit = hasBandCounts(icpFitCounts, ICP_FIT_BANDS)
  const sitesBlockedByQueue =
    (siteActivity.total || 0) > 0 && (siteActivity.queued || 0) === siteActivity.total
  const sitesBusy =
    siteActivity.pendingFit > 0 || siteActivity.icpProcessing > 0
  const actionableDone = Math.max(0, (siteActivity.done || 0) - (siteActivity.queuedDone || 0))
  // Research countdown is not fitment. A dash until a site is actually done.
  const researchWindowOnly =
    (siteActivity.running || 0) > 0 &&
    actionableDone === 0 &&
    (siteActivity.pendingFit || 0) === 0 &&
    (siteActivity.pendingIcp || 0) === 0 &&
    (siteActivity.icpProcessing || 0) === 0

  const solutionFitProcessing =
    !planQueued &&
    !sitesBlockedByQueue &&
    !researchWindowOnly &&
    facilitiesCount > 0 &&
    !hasSolutionFit &&
    (sitesBusy || actionableDone > 0)

  const icpFitProcessing =
    !planQueued &&
    !sitesBlockedByQueue &&
    !researchWindowOnly &&
    facilitiesCount > 0 &&
    hasIcpSegments &&
    !hasIcpFit &&
    (siteActivity.pendingIcp > 0 || siteActivity.icpProcessing > 0)

  // Every in-plan site finished research and was scored against the saved profiles, yet none
  // matched: that is a result ("No match"), not pending work.
  const icpNoMatch =
    icpCountsKnown &&
    !planQueued &&
    hasIcpSegments &&
    !hasIcpFit &&
    (siteActivity.total || 0) > 0 &&
    (siteActivity.done || 0) > 0 &&
    (siteActivity.done || 0) + (siteActivity.queued || 0) >= siteActivity.total &&
    (siteActivity.running || 0) === 0 &&
    (siteActivity.pendingIcp || 0) === 0 &&
    (siteActivity.icpProcessing || 0) === 0

  return {
    accountSignalsProcessing,
    accountResearchPending,
    solutionFitProcessing,
    icpFitProcessing,
    icpNoMatch,
    sitesBlockedByQueue,
    researchWindowOnly,
    planQueued,
  }
}

export function resolvePortfolioCellState({
  kind,
  row = {},
  processing = {},
  hasIcpSegments = true,
  planQueued = false,
}) {
  const flags = processing.accountSignalsProcessing != null
    ? processing
    : row.processing || {}

  const queued = planQueued || flags.planQueued

  switch (kind) {
    case 'accountSignals': {
      if (queued) return CELL_STATE.QUEUED
      if ((row.accountLevelBuyingSignals || []).length) return CELL_STATE.READY
      if (flags.accountSignalsProcessing) return CELL_STATE.PROCESSING
      return CELL_STATE.EMPTY
    }
    case 'facilities': {
      if (queued) return CELL_STATE.QUEUED
      if (flags.accountSignalsProcessing) return CELL_STATE.PROCESSING
      const count = row.facilitiesCount ?? 0
      if (count > 0) return CELL_STATE.READY
      return CELL_STATE.EMPTY
    }
    case 'solutionFit': {
      if (queued) return CELL_STATE.QUEUED
      if (flags.sitesBlockedByQueue || flags.researchWindowOnly) return CELL_STATE.EMPTY
      if (hasBandCounts(row.solutionFitCounts || {}, SOLUTION_FIT_BANDS)) return CELL_STATE.READY
      if (flags.solutionFitProcessing || flags.accountSignalsProcessing) return CELL_STATE.PROCESSING
      // No research is running for it: grey, not Processing.
      return CELL_STATE.EMPTY
    }
    case 'icpFit': {
      if (queued) return CELL_STATE.QUEUED
      if (flags.sitesBlockedByQueue || flags.researchWindowOnly) return CELL_STATE.EMPTY
      if (hasBandCounts(row.icpFitCounts || {}, ICP_FIT_BANDS)) return CELL_STATE.READY
      if (!hasIcpSegments) return CELL_STATE.EMPTY
      if (flags.icpNoMatch) return CELL_STATE.NO_MATCH
      if (flags.icpFitProcessing || flags.solutionFitProcessing) return CELL_STATE.PROCESSING
      // No research is running for it: grey, not Processing.
      return CELL_STATE.EMPTY
    }
    case 'people': {
      const queued = planQueued || flags.planQueued
      if (queued) return CELL_STATE.QUEUED
      if (flags.accountSignalsProcessing) return CELL_STATE.PROCESSING
      const count = row.peopleCount ?? row.people?.length ?? 0
      if (count > 0) return CELL_STATE.READY
      return CELL_STATE.EMPTY
    }
    case 'facilitySolutionFit': {
      if (row.planQueued) return CELL_STATE.QUEUED
      if (row.preAssessmentStatus === 'running') return CELL_STATE.PROCESSING
      if (row.preAssessmentStatus === 'done' && hasFitmentVerdict(row.fitment)) return CELL_STATE.READY
      if (row.researchReady && row.preAssessmentStatus === 'done') return CELL_STATE.PROCESSING
      return CELL_STATE.EMPTY
    }
    case 'facilityIcpFit': {
      if (row.planQueued) return CELL_STATE.QUEUED
      if (row.icpProcessing) return CELL_STATE.PROCESSING
      // Matches already saved for this site: show them even if a background re-score is pending.
      if (hasBandCounts(row.icpFitCounts || {}, ICP_FIT_BANDS)) return CELL_STATE.READY
      if (
        hasIcpSegments &&
        row.researchReady &&
        row.preAssessmentStatus === 'done' &&
        !row.icpScoredAt
      ) {
        return CELL_STATE.PROCESSING
      }
      if (hasBandCounts(row.icpFitCounts || {}, ICP_FIT_BANDS)) return CELL_STATE.READY
      // Scored against the saved profiles but no segment matched this site.
      if (hasIcpSegments && row.icpScoredAt) return CELL_STATE.NO_MATCH
      return CELL_STATE.EMPTY
    }
    default:
      return CELL_STATE.EMPTY
  }
}

export function emptyHintForKind(kind) {
  switch (kind) {
    case 'facilities':
      return 'No facilities yet'
    case 'solutionFit':
      return 'Add facilities to compute fit'
    case 'icpFit':
      return 'IFP appears after facility research'
    case 'people':
      return 'No people yet'
    default:
      return null
  }
}
