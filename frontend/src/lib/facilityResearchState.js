const SOLUTION_FIT_LABELS = new Set(['Yes', 'No', 'Maybe'])

function asObject(value) {
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value)
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null
    } catch {
      return null
    }
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) return value
  return null
}

function isNonEmptyObject(value) {
  const obj = asObject(value)
  return Boolean(obj && Object.keys(obj).length > 0)
}

/** Normalize the JSON stored in automatisor_team_site_data.solution_fit. */
export function parseSolutionFit(raw) {
  let value = raw
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (SOLUTION_FIT_LABELS.has(trimmed)) return { fitment: trimmed, score: null }
    try {
      value = JSON.parse(trimmed)
    } catch {
      return { fitment: null, score: null }
    }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { fitment: null, score: null }
  }
  const fitment = SOLUTION_FIT_LABELS.has(value.fitment) ? value.fitment : null
  const rawScore = typeof value.score === 'string' ? Number(value.score) : value.score
  const score =
    typeof rawScore === 'number' && Number.isFinite(rawScore) && rawScore >= 0 && rawScore <= 1
      ? rawScore
      : null
  return { fitment, score }
}

export function hasFitmentVerdict(fitment) {
  return SOLUTION_FIT_LABELS.has(fitment)
}

export function hasAccountContext(researchRow) {
  return isNonEmptyObject(researchRow?.account_level_context)
}

function hasDerivedSiteResearchArtifacts(researchRow) {
  const signals = researchRow?.facility_level_signals
  if (signals) {
    if (Array.isArray(signals) && signals.length > 0) return true
    if (typeof signals === 'object' && Object.keys(signals).length > 0) return true
  }
  const { fitment, score } = parseSolutionFit(researchRow?.solution_fit)
  return hasFitmentVerdict(fitment) || score != null
}

export function hasSiteContext(researchRow) {
  if (!researchRow?.site_id) return false
  if (isNonEmptyObject(researchRow.site_level_context)) return true
  return hasDerivedSiteResearchArtifacts(researchRow)
}

export function isFacilityPipelineComplete(researchRow) {
  if (!researchRow?.site_id) return false
  return hasSiteContext(researchRow) && hasAccountContext(researchRow)
}

export function flattenAccountResearchNested(row) {
  if (!row) return {}
  const nested = row.automatisor_account_research
  const base = Array.isArray(nested) ? nested[0] : nested
  return {
    account_level_context: base?.account_level_context ?? row.account_level_context ?? {},
    account_report: base?.account_report ?? row.account_report ?? {},
    account_level_signals: row.account_level_signals ?? {},
    account_level_insights: row.account_level_insights ?? {},
  }
}

export function mergeTeamSiteResearchRow(row, accountResearch = {}) {
  if (!row?.site_id) return null
  const nested = row.automatisor_site_research
  const siteBase = Array.isArray(nested) ? nested[0] : nested
  return {
    site_id: row.site_id,
    account_id: row.account_id,
    facility_level_signals: row.facility_level_signals,
    facility_level_insights: row.facility_level_insights,
    solution_fit: row.solution_fit ?? null,
    site_level_context: siteBase?.site_level_context ?? row.site_level_context ?? {},
    site_report: siteBase?.site_report ?? row.site_report ?? {},
    account_level_context: accountResearch.account_level_context ?? {},
    account_report: accountResearch.account_report ?? {},
    account_level_signals: accountResearch.account_level_signals ?? {},
    account_level_insights: accountResearch.account_level_insights ?? {},
  }
}

export function buildTeamSiteResearchBySiteId(researchRows, accountResearchByAccountId) {
  return new Map(
    (researchRows || []).map((r) => [
      r.site_id,
      mergeTeamSiteResearchRow(r, accountResearchByAccountId.get(r.account_id) || {}),
    ]),
  )
}

function hasSavedSiteResearch(researchRow) {
  if (!researchRow?.site_id) return false
  if (isNonEmptyObject(researchRow.site_level_context) || isNonEmptyObject(researchRow.site_report)) {
    return true
  }
  return hasDerivedSiteResearchArtifacts(researchRow)
}

function hasSavedAccountResearch(researchRow) {
  return isNonEmptyObject(researchRow?.account_level_context) || isNonEmptyObject(researchRow?.account_report)
}

/** Report is already stored, so the Research column should be View, not the ETA clock. */
export function isResearchReadyToView(researchRow, { platformFitment } = {}) {
  const teamFit = parseSolutionFit(researchRow?.solution_fit).fitment
  const hasFit = hasFitmentVerdict(teamFit) || hasFitmentVerdict(platformFitment)
  if (isFacilityPipelineComplete(researchRow)) return true
  if (hasSiteContext(researchRow) && (hasFit || hasAccountContext(researchRow))) return true
  if (!researchRow && hasFit) return true
  return hasSavedSiteResearch(researchRow) && (hasSavedAccountResearch(researchRow) || hasFit)
}

export function resolvePreAssessmentStatus(storedStatus, researchRow, { platformFitment } = {}) {
  const stored = storedStatus || ''
  if (stored === 'done' || stored === 'running') {
    return isResearchReadyToView(researchRow, { platformFitment }) ? 'done' : 'running'
  }
  return stored
}
