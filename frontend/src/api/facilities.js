import { apiPost } from '../lib/apiClient.js'
import { getTeamId } from '../lib/teamId.js'
import { clearProcessingEligibilityCache } from '../plans/processingEligibility.js'

/** Link a platform site into the team portfolio and ensure research shells exist. */
export async function promoteSiteToTeamPortfolio(accountId, siteId, { siteAddress } = {}) {
  const teamId = await getTeamId()
  const aid = String(accountId || '').trim()
  const sid = String(siteId || '').trim()
  if (!aid || !sid) throw new Error('accountId and siteId are required')
  const result = await apiPost('/facilities/promote-site-to-team-portfolio', {
    teamId,
    accountId: aid,
    siteId: sid,
    siteAddress: siteAddress || null,
  })
  clearProcessingEligibilityCache()
  return result
}

function normalizeResearchStatus(status) {
  if (!status || status === 'none') return ''
  return status
}

/** Facilities landing page — team portfolio sites. */
export async function listFacilitiesDirectory() {
  const { listTeamFacilities } = await import('./portfolio.js')
  return listTeamFacilities()
}

async function loadCohortSiteIds(projectId, accountId) {
  const ids = await apiPost('/facilities/load-cohort-site-ids', { projectId, accountId })
  return new Set(ids || [])
}

/** Link sites into a project cohort (Add to Cohort / ICP create). */
export async function addSitesToProject(projectId, sites) {
  if (!projectId || !sites?.length) return
  const teamId = await getTeamId()
  await apiPost('/facilities/add-sites-to-project', { teamId, projectId, sites })
}

async function loadIcpScopedSiteIds(projectId, accountId) {
  const project = await apiPost('/facilities/load-project-icp-scope', { projectId })
  if (!project?.icp_id) return null

  const { filterIcpMatchesByFitment, getIcpSegment, icpMatchAccountId, icpMatchSiteId, VALID_FITMENT } =
    await import('./icp.js')
  const segment = await getIcpSegment(project.icp_id)
  const selected = (project.icp_fitments || []).filter((value) => VALID_FITMENT.has(value))
  const matches = filterIcpMatchesByFitment(
    segment.matches,
    selected.length ? selected : [...VALID_FITMENT],
  )
  const ids = new Set()
  for (const match of matches) {
    if (icpMatchAccountId(match) !== String(accountId)) continue
    const siteId = icpMatchSiteId(match)
    if (siteId) ids.add(siteId)
  }
  return ids
}

/**
 * Accounts panel — all account_sites with plan-aware Request eligibility.
 */
export async function listAccountSiteCatalogForPanel(accountId) {
  const { listAccountSiteCatalog } = await import('./portfolio.js')
  const { loadProcessingEligibility, siteCatalogRequestGate } = await import(
    '../plans/processingEligibility.js'
  )

  const [rows, ctx] = await Promise.all([
    listAccountSiteCatalog(accountId),
    loadProcessingEligibility({ refresh: false }),
  ])

  const { isFacilityPlanQueued } = await import('../plans/processingSlots.js')

  return rows.map((row) => {
    const gate = siteCatalogRequestGate(accountId, row.siteId, ctx, {
      inPortfolio: row.inPortfolio,
    })
    const planQueued =
      row.inPortfolio && ctx.applyLimits
        ? isFacilityPlanQueued(accountId, row.siteId, ctx)
        : false
    return {
      ...row,
      canRequestResearch: gate.allowed,
      requestBlockedReason: gate.allowed ? null : gate.reason,
      planQueued,
    }
  })
}

/** Facilities for one platform account (from team portfolio). */
export async function listFacilities(accountId, { projectId } = {}) {
  const { listTeamFacilities } = await import('./portfolio.js')
  const [rows, cohortSiteIds, icpSiteIds] = await Promise.all([
    listTeamFacilities(undefined, { accountId }),
    projectId ? loadCohortSiteIds(projectId, accountId) : Promise.resolve(null),
    projectId ? loadIcpScopedSiteIds(projectId, accountId) : Promise.resolve(null),
  ])
  return rows
    .filter((r) => r.accountId === accountId)
    .filter((r) => !icpSiteIds || icpSiteIds.has(r.siteId))
    .map((r) => ({
      key: r.siteId || r.facilityKey,
      siteId: r.siteId,
      address: r.address,
      notes: r.notes || '',
      google_map_url: r.google_map_url,
      preAssessmentStatus: normalizeResearchStatus(r.preAssessmentStatus),
      storedPreAssessmentStatus: normalizeResearchStatus(r.storedPreAssessmentStatus),
      researchReady: !!r.researchReady,
      signalsReady: !!r.signalsReady,
      fitment: r.fitment,
      solutionFitScore: r.solutionFitScore ?? null,
      icpScoredAt: r.icpScoredAt ?? null,
      icpProcessing: !!r.icpProcessing,
      inCohort: cohortSiteIds ? cohortSiteIds.has(r.siteId) : false,
      portfolioCreatedAt: r.portfolioCreatedAt || null,
    }))
}

export async function updateFacility(accountId, facilityKey, patch, { projectId } = {}) {
  if ('inCohort' in patch && !projectId) return
  const teamId = await getTeamId()
  await apiPost('/facilities/update-facility', {
    teamId,
    accountId,
    facilityKey,
    patch,
    projectId: projectId || null,
  })
}

/**
 * Store team-specific Solution Fit on the team/site data row.
 * fitmentsByKey: { [facilityKey]: { fitment?: 'Yes'|'No'|'Maybe', ... } }
 */
export async function applyFacilityFitments(accountId, fitmentsByKey) {
  const teamId = await getTeamId()
  await apiPost('/facilities/apply-facility-fitments', { teamId, accountId, fitmentsByKey: fitmentsByKey || {} })
}

/**
 * Upsert a facility onto the team portfolio:
 *   accounts + account_sites + automatisor_team_account + automatisor_team_site
 *
 * Returns { status: 'created'|'already_exists'|'account_created', accountId, facilityKey }
 */
export async function addFacilityForCustomer({
  accountName,
  domain,
  address,
  placeId = null,
  googleMapUrl = null,
  addressParts = null,
}) {
  const teamId = await getTeamId()
  const result = await apiPost('/facilities/add-facility-for-customer', {
    teamId,
    accountName,
    domain,
    address,
    placeId,
    googleMapUrl,
    addressParts,
  })
  clearProcessingEligibilityCache()
  return result
}
