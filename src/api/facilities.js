import { supabase } from '../lib/supabaseClient.js'
import { getTeamId } from '../lib/teamId.js'
import { normalizeDomain, resolveAccountCompanyName } from '../utils/domain.js'
import { facilitiesAddressMatch } from '../utils/facilityAddress.js'
import {
  canonicalFullAddress,
  googleMapsUrisMatch,
  isAccountSitesColumnError,
  normalizeGooglePlaceId,
  placeIdsMatch,
} from '../utils/placeAddress.js'
import { resolveGoogleMapsUri } from '../lib/googleMaps.js'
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
import { isSolutionReady } from './solution.js'
import { selectAll } from '../lib/supabasePages.js'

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
  if (hasFitmentVerdict(meta.fitment) && (await isSolutionReady())) {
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
  if (!accountEligible || !siteEligible) {
    if (meta.preAssessmentStatus === 'running') {
      await updateFacility(accountId, siteId, { preAssessmentStatus: '' })
    }
    return
  }

  await updateFacility(accountId, siteId, { preAssessmentStatus: 'running' })
  const { processAccountPipeline, processSitePipeline } = await import('../services/researchPipeline.js')
  processAccountPipeline(accountId).catch((err) =>
    console.error('[facilities] Account pipeline failed after site add', err),
  )
  processSitePipeline(accountId, siteId, { address }).catch((err) =>
    console.error('[facilities] Site pipeline failed after add', err),
  )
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

function siteMetaPlaceId(siteRow) {
  const meta = asMeta(siteRow?.metadata)
  return normalizeGooglePlaceId(meta.place_id)
}

function siteMapsUri(siteRow) {
  const meta = asMeta(siteRow?.metadata)
  return String(siteRow?.google_maps_uri || meta.google_map_url || '').trim()
}

function findDuplicateAccountSite(sites, { placeId, googleMapsUri, fullAddress }) {
  const normPlace = normalizeGooglePlaceId(placeId)
  const normUri = String(googleMapsUri || '').trim()

  for (const site of sites || []) {
    if (normPlace && placeIdsMatch(normPlace, siteMetaPlaceId(site))) return site
    if (normUri && googleMapsUrisMatch(normUri, siteMapsUri(site))) return site
  }
  return (sites || []).find((s) => facilitiesAddressMatch(s.full_address, fullAddress)) || null
}

async function listAccountSitesForAccount(accountId) {
  try {
    return await selectAll(
      () =>
        supabase
          .from('account_sites')
          .select('site_id, full_address, street, city, state, zip, country, google_maps_uri, metadata')
          .eq('account_id', accountId),
      { orderColumn: 'site_id' },
    )
  } catch (error) {
    if (!isAccountSitesColumnError(error)) throw error
    return selectAll(
      () => supabase.from('account_sites').select('site_id, full_address, metadata').eq('account_id', accountId),
      { orderColumn: 'site_id' },
    )
  }
}

function buildAccountSiteRecord({
  accountId,
  formattedAddress,
  addressParts = {},
  placeId = null,
  googleMapUrl = null,
  domain = null,
}) {
  const trimmedFormatted = String(formattedAddress || '').trim()
  const full_address = canonicalFullAddress(trimmedFormatted, addressParts)
  const mapsUri = resolveGoogleMapsUri({
    googleMapsUri: googleMapUrl,
    placeId,
    address: full_address || trimmedFormatted,
  })
  const normalizedPlaceId = normalizeGooglePlaceId(placeId) || null
  const street = addressParts.street ? String(addressParts.street).trim() : null
  const city = addressParts.city ? String(addressParts.city).trim() : null
  const state = addressParts.state ? String(addressParts.state).trim() : null
  const zip = addressParts.zip ? String(addressParts.zip).trim() : null
  const country = addressParts.country ? String(addressParts.country).trim() : null

  const company_name = resolveAccountCompanyName({ domain }) || null

  return {
    account_id: accountId,
    full_address,
    street,
    city,
    state,
    zip,
    country,
    company_name,
    google_maps_uri: mapsUri || null,
    metadata: {
      notes: '',
      preAssessmentStatus: '',
      place_id: normalizedPlaceId,
      google_map_url: mapsUri || null,
      company_name,
    },
  }
}

/** Fill empty structured fields on an existing row without overwriting populated values. */
function buildAccountSiteInsertAttempts(record) {
  const { metadata, google_maps_uri, street, city, state, zip, country, company_name, ...core } = record
  const structured = { street, city, state, zip, country, company_name }
  return [
    record,
    { ...core, ...structured, google_maps_uri, metadata },
    { ...core, ...structured, google_maps_uri },
    { ...core, ...structured, metadata },
    { ...core, ...structured },
    { ...core, company_name, google_maps_uri, metadata },
    { ...core, company_name, metadata },
    { ...core, metadata },
    { ...core },
  ]
}

async function backfillAccountSiteFields(siteId, record) {
  let { data: existing, error } = await supabase
    .from('account_sites')
    .select('full_address, street, city, state, zip, country, company_name, google_maps_uri, metadata')
    .eq('site_id', siteId)
    .maybeSingle()
  if (error && isAccountSitesColumnError(error)) {
    ;({ data: existing, error } = await supabase
      .from('account_sites')
      .select('full_address, metadata')
      .eq('site_id', siteId)
      .maybeSingle())
  }
  if (error || !existing) return

  const meta = asMeta(existing.metadata)
  const patch = {}
  if (!existing.street && record.street) patch.street = record.street
  if (!existing.city && record.city) patch.city = record.city
  if (!existing.state && record.state) patch.state = record.state
  if (!existing.zip && record.zip) patch.zip = record.zip
  if (!existing.country && record.country) patch.country = record.country
  const existingCompany =
    existing.company_name || String(asMeta(existing.metadata).company_name || '').trim() || null
  if (!existingCompany && record.company_name) patch.company_name = record.company_name
  if (!existing.google_maps_uri && record.google_maps_uri) patch.google_maps_uri = record.google_maps_uri

  const metaPatch = { ...meta }
  let metaChanged = false
  if (!meta.place_id && record.metadata?.place_id) {
    metaPatch.place_id = record.metadata.place_id
    metaChanged = true
  }
  if (!meta.google_map_url && record.metadata?.google_map_url) {
    metaPatch.google_map_url = record.metadata.google_map_url
    metaChanged = true
  }
  if (!meta.company_name && record.metadata?.company_name) {
    metaPatch.company_name = record.metadata.company_name
    metaChanged = true
  }
  if (metaChanged) patch.metadata = metaPatch

  if (!Object.keys(patch).length) return

  const attempts = [patch]
  if (patch.metadata) attempts.push({ metadata: patch.metadata })
  for (const payload of attempts) {
    const { error: updateErr } = await supabase.from('account_sites').update(payload).eq('site_id', siteId)
    if (!updateErr) return
    if (!isAccountSitesColumnError(updateErr)) {
      console.warn('[facilities] Failed to backfill account_sites fields', updateErr)
      return
    }
  }
}

async function insertAccountSite(record) {
  const attempts = buildAccountSiteInsertAttempts(record)
  let lastErr = null
  for (const payload of attempts) {
    const { data: inserted, error: insertErr } = await supabase
      .from('account_sites')
      .insert(payload)
      .select('site_id')
      .single()
    if (!insertErr) return inserted
    lastErr = insertErr
    if (!isAccountSitesColumnError(insertErr) && !/metadata/i.test(String(insertErr.message || ''))) {
      throw insertErr
    }
  }
  throw lastErr || new Error('Failed to insert account site')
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
  const normalizedDomain = normalizeDomain(domain)
  const trimmedAddress = String(address || '').trim()
  const parts = addressParts && typeof addressParts === 'object' ? addressParts : {}
  const name = resolveAccountCompanyName({ name: accountName, domain: normalizedDomain })

  if (!normalizedDomain) throw new Error('Account website / domain is required')
  if (!name) throw new Error('Could not resolve a company name from that domain')
  if (!trimmedAddress) throw new Error('Facility address is required')

  const created = await addAccounts([{ name: accountName, domain: normalizedDomain }], { notify: false })
  const accountId = created[0]?.id
  if (!accountId) throw new Error('Failed to resolve account')

  const siteRecord = buildAccountSiteRecord({
    accountId,
    formattedAddress: trimmedAddress,
    addressParts: parts,
    placeId,
    googleMapUrl,
    domain: normalizedDomain,
  })
  const siteAddress = siteRecord.full_address

  const sites = await listAccountSitesForAccount(accountId)
  const hadSites = sites.length > 0

  const duplicate = findDuplicateAccountSite(sites, {
    placeId,
    googleMapsUri: siteRecord.google_maps_uri,
    fullAddress: siteAddress,
  })

  if (duplicate) {
    await backfillAccountSiteFields(duplicate.site_id, siteRecord)
    try {
      await promoteSiteToTeamPortfolio(accountId, duplicate.site_id, { siteAddress })
    } catch (err) {
      console.warn('[facilities] Failed to promote existing site to portfolio', err)
    }
    await startSitePipeline(accountId, duplicate.site_id, siteAddress)
    const { notifyResearchRequest } = await import('../lib/researchNotify.js')
    await notifyResearchRequest({ accountId, siteId: duplicate.site_id })
    return {
      status: 'already_exists',
      accountId,
      facilityKey: duplicate.site_id,
    }
  }

  let inserted
  try {
    inserted = await insertAccountSite(siteRecord)
  } catch (insertErr) {
    if (insertErr?.code === '23505') {
      const clash =
        sites.find((s) => s.full_address === siteRecord.full_address) ||
        (await listAccountSitesForAccount(accountId)).find(
          (s) => s.full_address === siteRecord.full_address,
        )
      if (clash) {
        await backfillAccountSiteFields(clash.site_id, siteRecord)
        try {
          await promoteSiteToTeamPortfolio(accountId, clash.site_id, { siteAddress })
        } catch (err) {
          console.warn('[facilities] Failed to promote existing site to portfolio', err)
        }
        await startSitePipeline(accountId, clash.site_id, siteAddress)
        const { notifyResearchRequest } = await import('../lib/researchNotify.js')
        await notifyResearchRequest({ accountId, siteId: clash.site_id })
        return {
          status: 'already_exists',
          accountId,
          facilityKey: clash.site_id,
        }
      }
    }
    throw insertErr
  }

  await backfillAccountSiteFields(inserted.site_id, siteRecord)

  try {
    await promoteSiteToTeamPortfolio(accountId, inserted.site_id, { siteAddress })
  } catch (err) {
    console.warn('[facilities] Failed to promote new site to portfolio', err)
  }

  await startSitePipeline(accountId, inserted.site_id, siteAddress)

  const { notifyResearchRequest } = await import('../lib/researchNotify.js')
  await notifyResearchRequest({ accountId, siteId: inserted.site_id })

  return {
    status: hadSites ? 'created' : 'account_created',
    accountId,
    facilityKey: inserted.site_id,
  }
}
