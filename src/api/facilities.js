import { supabase } from '../lib/supabaseClient.js'
import { getTeamId } from '../lib/teamId.js'
import { normalizeDomain } from '../utils/domain.js'
import { facilitiesAddressMatch } from '../utils/facilityAddress.js'
import { buildGoogleMapsSearchLink } from '../lib/googleMaps.js'
import {
  ensureTeamSiteResearchRow,
  hasFitmentVerdict,
  saveTeamSiteSolutionFit,
} from './teamResearch.js'
import { addAccounts } from './accounts.js'
import {
  clearProcessingEligibilityCache,
  isAccountProcessingEligible,
  isSiteProcessingEligible,
} from '../plans/processingEligibility.js'

/** Link a platform site into the team portfolio and ensure research shells exist. */
export async function promoteSiteToTeamPortfolio(accountId, siteId, { siteAddress } = {}) {
  const teamId = await getTeamId()
  const aid = String(accountId || '').trim()
  const sid = String(siteId || '').trim()
  if (!aid || !sid) throw new Error('accountId and siteId are required')

  const { data: existingLink } = await supabase
    .from('automatisor_team_site')
    .select('id')
    .eq('team_id', teamId)
    .eq('site_id', sid)
    .maybeSingle()

  if (!existingLink) {
    const { error: linkErr } = await supabase.from('automatisor_team_site').insert({
      team_id: teamId,
      account_id: aid,
      site_id: sid,
    })
    if (linkErr) throw linkErr
    clearProcessingEligibilityCache()
  }

  let address = siteAddress
  if (!address) {
    const { data: siteRow } = await supabase
      .from('account_sites')
      .select('full_address, street, city, state, zip')
      .eq('site_id', sid)
      .maybeSingle()
    address =
      siteRow?.full_address ||
      [siteRow?.street, siteRow?.city, siteRow?.state, siteRow?.zip].filter(Boolean).join(', ')
  }

  await ensureTeamSiteResearchRow({ accountId: aid, siteId: sid, siteAddress: address })

  const { data: siteRow } = await supabase
    .from('account_sites')
    .select('metadata')
    .eq('site_id', sid)
    .maybeSingle()
  const meta = asMeta(siteRow?.metadata)
  if (hasFitmentVerdict(meta.fitment)) {
    await saveTeamSiteSolutionFit(aid, sid, { fitment: meta.fitment }, teamId)
  }

  return { teamId, accountId: aid, siteId: sid }
}

async function startSitePipeline(accountId, siteId, address) {
  const { data: siteRow } = await supabase
    .from('account_sites')
    .select('metadata')
    .eq('site_id', siteId)
    .maybeSingle()
  const meta = asMeta(siteRow?.metadata)
  if (meta.preAssessmentStatus === 'done') return

  const [accountEligible, siteEligible] = await Promise.all([
    isAccountProcessingEligible(accountId, { refresh: true }),
    isSiteProcessingEligible(siteId, { refresh: true }),
  ])
  if (!siteEligible) return

  if (accountEligible) {
    await updateFacility(accountId, siteId, { preAssessmentStatus: 'running' })
    const { processAccountPipeline, processSitePipeline } = await import('../services/researchPipeline.js')
    processAccountPipeline(accountId).catch((err) =>
      console.error('[facilities] Account pipeline failed after site add', err),
    )
    processSitePipeline(accountId, siteId, { address }).catch((err) =>
      console.error('[facilities] Site pipeline failed after add', err),
    )
  } else {
    await updateFacility(accountId, siteId, { preAssessmentStatus: '' })
  }
}

function asMeta(raw) {
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

function siteIdFromFacilityKey(facilityKey) {
  const key = String(facilityKey || '')
  if (key.includes(':')) return key.slice(key.lastIndexOf(':') + 1)
  return key
}

function normalizeResearchStatus(status) {
  if (!status || status === 'none') return ''
  return status
}

async function patchAccountSiteMetadata(facilityKey, patch) {
  const siteId = siteIdFromFacilityKey(facilityKey)
  const { data, error } = await supabase
    .from('account_sites')
    .select('metadata')
    .eq('site_id', siteId)
    .maybeSingle()
  if (error) throw error
  if (!data) throw new Error('Facility not found')
  const metadata = { ...asMeta(data.metadata), ...patch }
  const { error: updateError } = await supabase
    .from('account_sites')
    .update({ metadata })
    .eq('site_id', siteId)
  if (updateError) throw updateError
}

/** Facilities landing page — team portfolio sites. */
export async function listFacilitiesDirectory() {
  const { listTeamFacilities } = await import('./portfolio.js')
  return listTeamFacilities()
}

async function loadCohortSiteIds(projectId, accountId) {
  const { data, error } = await supabase
    .from('automatisor_project_site')
    .select('site_id')
    .eq('project_id', projectId)
    .eq('account_id', accountId)
  if (error) throw error
  return new Set((data || []).map((row) => row.site_id))
}

/** Link sites into a project cohort (Add to Cohort / ICP create). */
export async function addSitesToProject(projectId, sites) {
  if (!projectId || !sites?.length) return
  const teamId = await getTeamId()
  const rows = []
  const seen = new Set()
  const skipped = []
  for (const site of sites) {
    const accountId = String(site.accountId || site.account_id || '').trim()
    const siteId = String(site.siteId || site.site_id || '').trim()
    if (!accountId || !siteId) continue
    // Legacy ICP matches can carry a pre-migration facility key, which the uuid column rejects.
    if (!UUID_RE.test(accountId) || !UUID_RE.test(siteId)) {
      skipped.push(`${accountId}:${siteId}`)
      continue
    }
    const key = `${accountId}:${siteId}`
    if (seen.has(key)) continue
    seen.add(key)
    rows.push({
      project_id: projectId,
      team_id: teamId,
      account_id: accountId,
      site_id: siteId,
    })
  }
  if (skipped.length) {
    console.warn(
      `[facilities] Skipped ${skipped.length} cohort site(s) with a legacy id:`,
      skipped.join(', '),
    )
  }
  if (!rows.length) return
  const { error } = await supabase.from('automatisor_project_site').upsert(rows, {
    onConflict: 'project_id,site_id',
  })
  if (error) throw new Error(`Failed to add sites to cohort: ${error.message}`)
}

async function setFacilityCohortMembership({ projectId, accountId, siteId, inCohort }) {
  if (inCohort) {
    const teamId = await getTeamId()
    const { error } = await supabase.from('automatisor_project_site').upsert(
      {
        project_id: projectId,
        team_id: teamId,
        account_id: accountId,
        site_id: siteId,
      },
      { onConflict: 'project_id,site_id' },
    )
    if (error) throw error
    return
  }

  const { error } = await supabase
    .from('automatisor_project_site')
    .delete()
    .eq('project_id', projectId)
    .eq('site_id', siteId)
  if (error) throw error
}

async function loadIcpScopedSiteIds(projectId, accountId) {
  const { data: project, error } = await supabase
    .from('automatisor_project')
    .select('icp_id, icp_fitments')
    .eq('project_id', projectId)
    .maybeSingle()
  if (error) {
    if (/icp_id|icp_fitments/i.test(error.message || '')) return null
    throw error
  }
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
  const {
    loadProcessingEligibility,
    siteResearchRequestGate,
    isAccountEligibleForProcessing,
    isSiteEligibleForProcessing,
  } = await import('../plans/processingEligibility.js')
  const { isSeedSite } = await import('../plans/seedPortfolio.js')

  const [rows, ctx] = await Promise.all([
    listAccountSiteCatalog(accountId),
    loadProcessingEligibility({ refresh: false }),
  ])

  if (!ctx.applyLimits) {
    return rows.map((row) => ({
      ...row,
      canRequestResearch: true,
      requestBlockedReason: null,
    }))
  }

  const aid = String(accountId || '').trim()
  const siteLimit = ctx.limits?.user_facilities
  const needsLinkLookup =
    aid &&
    isAccountEligibleForProcessing(aid, ctx) &&
    siteLimit != null &&
    Number.isFinite(Number(siteLimit))

  let linkedSiteIds = new Set()
  if (needsLinkLookup && rows.length) {
    const candidates = [
      ...new Set(
        rows
          .map((row) => String(row.siteId || '').trim())
          .filter(
            (siteId) =>
              siteId && !isSeedSite(siteId, ctx.seed) && !isSiteEligibleForProcessing(siteId, ctx),
          ),
      ),
    ]
    if (candidates.length) {
      const teamId = ctx.teamId || (await getTeamId())
      const { data, error } = await supabase
        .from('automatisor_team_site')
        .select('site_id')
        .eq('team_id', teamId)
        .in('site_id', candidates)
      if (error) throw error
      linkedSiteIds = new Set((data || []).map((row) => String(row.site_id)))
    }
  }

  return rows.map((row) => {
    const gate = siteResearchRequestGate(accountId, row.siteId, ctx, { linkedSiteIds })
    return {
      ...row,
      canRequestResearch: gate.allowed,
      requestBlockedReason: gate.allowed ? null : gate.reason,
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
    }))
}

export async function updateFacility(accountId, facilityKey, patch, { projectId } = {}) {
  if ('inCohort' in patch) {
    if (!projectId) return
    const siteId = siteIdFromFacilityKey(facilityKey)
    await setFacilityCohortMembership({
      projectId,
      accountId,
      siteId,
      inCohort: !!patch.inCohort,
    })
    return
  }

  const { fitment, ...metadataPatch } = patch
  if (fitment !== undefined) {
    await saveTeamSiteSolutionFit(accountId, siteIdFromFacilityKey(facilityKey), {
      fitment,
    })
  }
  if (Object.keys(metadataPatch).length) {
    await patchAccountSiteMetadata(facilityKey, metadataPatch)
  }
}

/**
 * Store team-specific Solution Fit on the team/site data row.
 * fitmentsByKey: { [facilityKey]: { fitment?: 'Yes'|'No'|'Maybe', ... } }
 */
export async function applyFacilityFitments(accountId, fitmentsByKey) {
  const entries = Object.entries(fitmentsByKey || {})
  await Promise.all(
    entries.map(([key, patch]) =>
      saveTeamSiteSolutionFit(accountId, siteIdFromFacilityKey(key), {
        fitment: patch.fitment ?? null,
        score: patch.score ?? null,
      }),
    ),
  )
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
}) {
  const name = String(accountName || '').trim()
  const normalizedDomain = normalizeDomain(domain)
  const trimmedAddress = String(address || '').trim()

  if (!name) throw new Error('Account name is required')
  if (!normalizedDomain) throw new Error('Account website / domain is required')
  if (!trimmedAddress) throw new Error('Facility address is required')

  const teamId = await getTeamId()
  const created = await addAccounts([{ name, domain: normalizedDomain }])
  const accountId = created[0]?.id
  if (!accountId) throw new Error('Failed to resolve account')

  const { data: sites, error: siteErr } = await supabase
    .from('account_sites')
    .select('site_id, full_address')
    .eq('account_id', accountId)
  if (siteErr) throw siteErr
  const hadSites = (sites || []).length > 0

  const duplicate = (sites || []).find((s) => facilitiesAddressMatch(s.full_address, trimmedAddress))
  if (duplicate) {
    try {
      await promoteSiteToTeamPortfolio(accountId, duplicate.site_id, { siteAddress: trimmedAddress })
    } catch (err) {
      console.warn('[facilities] Failed to promote existing site to portfolio', err)
    }
    await startSitePipeline(accountId, duplicate.site_id, trimmedAddress)
    return {
      status: 'already_exists',
      accountId,
      facilityKey: duplicate.site_id,
    }
  }

  const mapsUrl = googleMapUrl || buildGoogleMapsSearchLink(trimmedAddress)
  const sitePayload = {
    account_id: accountId,
    full_address: trimmedAddress,
    metadata: {
      notes: '',
      preAssessmentStatus: '',
      place_id: placeId || null,
      google_map_url: mapsUrl,
    },
  }
  let { data: inserted, error: insertErr } = await supabase
    .from('account_sites')
    .insert(sitePayload)
    .select('site_id')
    .single()
  if (insertErr && /metadata/i.test(insertErr.message)) {
    ;({ data: inserted, error: insertErr } = await supabase
      .from('account_sites')
      .insert({ account_id: accountId, full_address: trimmedAddress })
      .select('site_id')
      .single())
  }
  if (insertErr) throw insertErr

  try {
    await promoteSiteToTeamPortfolio(accountId, inserted.site_id, { siteAddress: trimmedAddress })
  } catch (err) {
    console.warn('[facilities] Failed to promote new site to portfolio', err)
  }

  await startSitePipeline(accountId, inserted.site_id, trimmedAddress)

  return {
    status: hadSites ? 'created' : 'account_created',
    accountId,
    facilityKey: inserted.site_id,
  }
}
