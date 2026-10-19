import { supabase } from '../lib/supabaseClient.js'
import { getTeamId } from '../lib/teamId.js'
import { logoUrlForDomain, resolveAccountLogo } from '../utils/logo.js'
import { buildGoogleMapsSearchLink } from '../lib/googleMaps.js'
import { listCampaignsForProject, indexCampaignsByAccountId } from './campaigns.js'
import {
  buildTeamSiteResearchBySiteId,
  flattenAccountResearchNested,
  hasFacilitySignalCoverage,
  hasFitmentVerdict,
  isFacilityResearchReady,
  mergeTeamSiteResearchRow,
  parseSolutionFit,
  resolvePreAssessmentStatus,
  signalTitlesFromRows,
} from './teamResearch.js'
import {
  buildAccountProcessingFlags,
  summarizeAccountSiteActivity,
} from '../lib/portfolioCellState.js'
import {
  filterPeopleByDepartment,
  getTeamPlanContext,
  isAccountPeopleVisible,
  isSeedAccount,
  isSeedSite,
} from '../plans/index.js'
import { isSolutionReady } from './solution.js'
import { syncTeamAccountContacts } from '../lib/seedTeamPortfolio.js'

const AVATAR_COLORS = ['#fa8c16', '#4C6FFF', '#13c2c2', '#eb2f96', '#722ed1', '#52c41a']

const ACCOUNT_RESEARCH_SELECT = `
  account_id,
  account_level_signals,
  account_level_insights,
  automatisor_account_research ( account_level_context, account_report )
`

function isRetriableFetchError(error) {
  const message = String(error?.message || error || '').toLowerCase()
  return (
    message.includes('failed to fetch') ||
    message.includes('network') ||
    message.includes('quic') ||
    message.includes('timeout')
  )
}

async function loadTeamAccountResearchRows(teamId, accountIds, { attempts = 3 } = {}) {
  if (!accountIds.length) return []
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const { data, error } = await supabase
      .from('automatisor_team_account_data')
      .select(ACCOUNT_RESEARCH_SELECT)
      .eq('team_id', teamId)
      .in('account_id', accountIds)
    if (!error) return data || []
    if (!isRetriableFetchError(error) || attempt === attempts - 1) {
      console.warn('[portfolio] account research load failed', error.message)
      return []
    }
    await new Promise((resolve) => setTimeout(resolve, 300 * (attempt + 1)))
  }
  return []
}

async function loadResearchByPlatformAccountIds(accountIds, teamId) {
  if (!accountIds.length) return new Map()

  const [accountRows, { data: siteRows, error: siteErr }] = await Promise.all([
    loadTeamAccountResearchRows(teamId, accountIds),
    supabase
        .from('automatisor_team_site_data')
        .select(`
          account_id,
          site_id,
          facility_level_signals,
          facility_level_insights,
          solution_fit,
          automatisor_site_research ( site_level_context, site_report )
        `)
        .eq('team_id', teamId)
        .in('account_id', accountIds),
  ])

  if (siteErr) {
    console.warn('[portfolio] site research load failed', siteErr.message)
  }

  const byAccount = new Map()
  for (const accountId of accountIds) {
    byAccount.set(accountId, { account: null, sites: [] })
  }
  for (const row of accountRows || []) {
    if (!row.account_id) continue
    const entry = byAccount.get(row.account_id) || { account: null, sites: [] }
    const nested = row.automatisor_account_research
    const base = Array.isArray(nested) ? nested[0] : nested
    entry.account = {
      ...row,
      account_level_context: base?.account_level_context ?? {},
      account_report: base?.account_report ?? {},
    }
    byAccount.set(row.account_id, entry)
  }
  for (const row of siteRows || []) {
    if (!row.account_id) continue
    const entry = byAccount.get(row.account_id) || { account: null, sites: [] }
    const accountResearch = entry.account
      ? {
          account_level_context: entry.account.account_level_context ?? {},
          account_report: entry.account.account_report ?? {},
          account_level_signals: entry.account.account_level_signals ?? {},
          account_level_insights: entry.account.account_level_insights ?? {},
        }
      : {}
    entry.sites.push(mergeTeamSiteResearchRow(row, accountResearch))
    byAccount.set(row.account_id, entry)
  }
  return byAccount
}

function signalTitles(rows, key) {
  return signalTitlesFromRows(rows, key)
}

function siteOutsidePlan(row, queuedSiteIds) {
  return Boolean(queuedSiteIds?.has(String(row?.site_id)))
}

function accountSolutionFitPercent(siteRows, totalSites, queuedSiteIds = null) {
  const scores = (siteRows || [])
    .filter((row) => !siteOutsidePlan(row, queuedSiteIds))
    .map((row) => parseSolutionFit(row.solution_fit).score)
    .filter((score) => score != null)
  if (!scores.length) return null
  const denominator = totalSites && scores.length === totalSites ? totalSites : scores.length
  return Math.round((scores.reduce((sum, score) => sum + score, 0) / denominator) * 100)
}

function accountSolutionFitCounts(siteRows, { solutionReady = false, queuedSiteIds = null } = {}) {
  const counts = { Yes: 0, Maybe: 0, No: 0 }
  if (!solutionReady) return counts
  for (const row of siteRows || []) {
    if (siteOutsidePlan(row, queuedSiteIds)) continue
    const fitment = parseSolutionFit(row.solution_fit).fitment
    if (counts[fitment] != null) counts[fitment] += 1
  }
  return counts
}

/**
 * Accounts page — team portfolio → platform accounts.
 */
export async function listTeamAccounts(teamId) {
  const tid = teamId || (await getTeamId())
  await syncTeamAccountContacts(tid).catch((err) => {
    console.warn('[accounts] Failed to sync contacts for existing accounts', err)
  })
  const solutionReady = await isSolutionReady()

  const { data: links, error } = await supabase
    .from('automatisor_team_account')
    .select('account_id, created_at')
    .eq('team_id', tid)
    .order('created_at', { ascending: true })
  if (error) throw new Error(`Failed to load team accounts: ${error.message}`)

  const accountIds = (links || []).map((l) => l.account_id)
  const createdAtByAccount = new Map((links || []).map((l) => [l.account_id, l.created_at]))
  if (!accountIds.length) return []

  const [
    { data: accounts, error: acctErr },
    researchByAccount,
    siteLinks,
    { data: catalogSiteRows, error: catalogErr },
    contactLinks,
    plan,
  ] = await Promise.all([
      supabase
        .from('accounts')
        .select('account_id, company_name, account_domain, industry, metadata')
        .in('account_id', accountIds),
      loadResearchByPlatformAccountIds(accountIds, tid),
      supabase
        .from('automatisor_team_site')
        .select('site_id, account_id')
        .eq('team_id', tid)
        .in('account_id', accountIds),
      supabase.from('account_sites').select('account_id').in('account_id', accountIds),
      supabase
        .from('automatisor_team_contact')
        .select('account_id, department')
        .eq('team_id', tid)
        .in('account_id', accountIds),
      getTeamPlanContext(tid),
    ])

  if (acctErr) throw new Error(acctErr.message)
  if (catalogErr) throw new Error(catalogErr.message)

  const catalogSitesByAccount = new Map()
  for (const row of catalogSiteRows || []) {
    catalogSitesByAccount.set(
      row.account_id,
      (catalogSitesByAccount.get(row.account_id) || 0) + 1,
    )
  }

  const portfolioSitesByAccount = new Map()
  const siteIdsByAccount = new Map()
  const teamSiteIds = []
  for (const row of siteLinks.data || []) {
    portfolioSitesByAccount.set(
      row.account_id,
      (portfolioSitesByAccount.get(row.account_id) || 0) + 1,
    )
    if (!siteIdsByAccount.has(row.account_id)) siteIdsByAccount.set(row.account_id, [])
    siteIdsByAccount.get(row.account_id).push(row.site_id)
    teamSiteIds.push(row.site_id)
  }

  const siteMetaById = new Map()
  if (teamSiteIds.length) {
    const { data: siteMetaRows, error: siteMetaErr } = await supabase
      .from('account_sites')
      .select('site_id, metadata')
      .in('site_id', teamSiteIds)
    if (siteMetaErr && !/metadata/i.test(siteMetaErr.message || '')) {
      throw new Error(siteMetaErr.message)
    }
    for (const row of siteMetaRows || []) {
      siteMetaById.set(row.site_id, row.metadata && typeof row.metadata === 'object' ? row.metadata : {})
    }
  }
  const peopleByAccount = new Map()
  for (const row of contactLinks.data || []) {
    if (!isAccountPeopleVisible(row.account_id, plan)) continue
    const visible = filterPeopleByDepartment([{ department: row.department }], plan.peopleDepartmentFilter)
    if (!visible.length) continue
    peopleByAccount.set(row.account_id, (peopleByAccount.get(row.account_id) || 0) + 1)
  }

  const seedSets = {
    accountIds: new Set(plan.seedPortfolio?.accountIds || []),
    siteIds: new Set(plan.seedPortfolio?.siteIds || []),
  }
  const eligibleAccountIds = new Set(plan.processing?.eligibleAccountIds || [])
  const eligibleSiteIds = new Set(plan.processing?.eligibleSiteIds || [])
  const applyProcessingLimits = Boolean(plan.processing?.applyLimits)
  const queuedSiteIds = new Set()
  if (applyProcessingLimits) {
    for (const [linkedAccountId, linkedSiteIds] of siteIdsByAccount) {
      for (const siteId of linkedSiteIds) {
        const sid = String(siteId)
        if (isSeedSite(sid, seedSets)) continue
        const accountEligible = eligibleAccountIds.has(String(linkedAccountId))
        if (!accountEligible || !eligibleSiteIds.has(sid)) queuedSiteIds.add(sid)
      }
    }
  }

  const byId = new Map((accounts || []).map((a) => [a.account_id, a]))

  return accountIds
    .map((accountId) => {
      const account = byId.get(accountId)
      if (!account) return null
      const research = researchByAccount.get(accountId) || { account: null, sites: [] }
      const portfolioFacilitiesCount = portfolioSitesByAccount.get(accountId) || 0
      const facilitiesCount = catalogSitesByAccount.get(accountId) || 0
      const peopleCount = peopleByAccount.get(accountId) || 0
      const domain = account.account_domain
      const accountMeta = account.metadata && typeof account.metadata === 'object' ? account.metadata : {}
      const accountSignals = signalTitles(
        research.account ? [research.account] : [],
        'account_level_signals',
      )
      const linkedSiteIds = siteIdsByAccount.get(accountId) || []
      const accountQueuedSiteIds = linkedSiteIds.filter((siteId) => queuedSiteIds.has(String(siteId)))
      const inPlanFacilitiesCount = Math.max(0, portfolioFacilitiesCount - accountQueuedSiteIds.length)
      const solutionFitCounts = accountSolutionFitCounts(research.sites, {
        solutionReady,
        queuedSiteIds,
      })
      const siteActivity = summarizeAccountSiteActivity(
        siteIdsByAccount.get(accountId) || [],
        siteMetaById,
        research.sites,
        { solutionReady, queuedSiteIds },
      )
      const planQueued = Boolean(
        applyProcessingLimits &&
          !isSeedAccount(accountId, seedSets) &&
          !eligibleAccountIds.has(String(accountId)),
      )
      const processing = buildAccountProcessingFlags({
        accountResearchRow: research.account,
        accountSignals,
        facilitiesCount: portfolioFacilitiesCount,
        solutionFitCounts,
        icpFitCounts: {},
        siteActivity,
        hasIcpSegments: true,
        planQueued,
      })
      return {
        id: account.account_id,
        accountId: account.account_id,
        portfolioCreatedAt: createdAtByAccount.get(accountId) || null,
        name: account.company_name,
        domain,
        logo: resolveAccountLogo(null, domain) || logoUrlForDomain(domain),
        active_state: 'New Account',
        paused: !!accountMeta.paused,
        goal: '',
        sequenceSelection: { min: 3, max: 5 },
        note: '',
        icpIds: [],
        facilities: facilitiesCount ? String(facilitiesCount) : null,
        facilitiesCount,
        portfolioFacilitiesCount,
        accountLevelBuyingSignals: accountSignals,
        facilityLevelBuyingSignals: signalTitles(research.sites, 'facility_level_signals'),
        solutionFit: solutionReady
          ? accountSolutionFitPercent(research.sites, inPlanFacilitiesCount, queuedSiteIds)
          : null,
        solutionFitCounts,
        queuedSiteIds: accountQueuedSiteIds,
        siteActivity,
        processing,
        accountResearchRow: research.account,
        peopleCount,
        people: Array.from({ length: Math.min(peopleCount, 5) }, (_, i) => ({
          label: '?',
          background: AVATAR_COLORS[i % AVATAR_COLORS.length],
          color: '#fff',
        })),
        engagement: null,
        engagement_heatmap: null,
      }
    })
    .filter(Boolean)
}

/**
 * Project cohort accounts (Prospect → open cohort table).
 */
export async function listProjectAccounts(projectId) {
  const { data: links, error } = await supabase
    .from('automatisor_project_account')
    .select('account_id, created_at')
    .eq('project_id', projectId)
    .order('created_at', { ascending: true })
  if (error) throw new Error(`Failed to load project accounts: ${error.message}`)

  const accountIds = (links || []).map((l) => l.account_id)
  if (!accountIds.length) return []

  const teamRows = await listTeamAccounts()
  const wanted = new Set(accountIds)
  const rows = teamRows.filter((row) => wanted.has(row.id))

  const teamId = await getTeamId()
  const [
    { data: peopleLinks, error: peopleErr },
    { data: projectSites, error: siteErr },
    { data: teamContacts, error: teamContactErr },
    researchByAccount,
    plan,
  ] = await Promise.all([
    supabase.from('automatisor_project_contact').select('account_id').eq('project_id', projectId),
    supabase.from('automatisor_project_site').select('account_id, site_id').eq('project_id', projectId),
    supabase
      .from('automatisor_team_contact')
      .select('account_id, department, metadata')
      .eq('team_id', teamId)
      .in('account_id', accountIds),
    loadResearchByPlatformAccountIds(accountIds, teamId),
    getTeamPlanContext(teamId),
  ])
  if (peopleErr) throw new Error(`Failed to load project contacts: ${peopleErr.message}`)
  if (siteErr) throw new Error(`Failed to load project sites: ${siteErr.message}`)
  if (teamContactErr) throw new Error(`Failed to load team contacts: ${teamContactErr.message}`)

  const peopleByAccount = new Map()
  for (const row of peopleLinks || []) {
    peopleByAccount.set(row.account_id, (peopleByAccount.get(row.account_id) || 0) + 1)
  }

  const teamPeopleByAccount = new Map()
  for (const row of teamContacts || []) {
    if (!isAccountPeopleVisible(row.account_id, plan)) continue
    const meta = row.metadata && typeof row.metadata === 'object' ? row.metadata : {}
    const department = row.department || meta.department || 'Others'
    const visible = filterPeopleByDepartment([{ department }], plan.peopleDepartmentFilter)
    if (!visible.length) continue
    teamPeopleByAccount.set(row.account_id, (teamPeopleByAccount.get(row.account_id) || 0) + 1)
  }

  const cohortSiteIdsByAccount = new Map()
  for (const row of projectSites || []) {
    if (!row.account_id || !row.site_id) continue
    if (!cohortSiteIdsByAccount.has(row.account_id)) {
      cohortSiteIdsByAccount.set(row.account_id, new Set())
    }
    cohortSiteIdsByAccount.get(row.account_id).add(row.site_id)
  }

  const cohortSiteIdList = [...new Set((projectSites || []).map((r) => r.site_id).filter(Boolean))]
  const siteAddressById = new Map()
  if (cohortSiteIdList.length) {
    let { data: siteMetaRows, error: siteMetaErr } = await supabase
      .from('account_sites')
      .select('site_id, full_address, street, city, state, zip')
      .in('site_id', cohortSiteIdList)
    if (siteMetaErr && /metadata/i.test(siteMetaErr.message)) {
      ;({ data: siteMetaRows, error: siteMetaErr } = await supabase
        .from('account_sites')
        .select('site_id, full_address, street, city, state, zip')
        .in('site_id', cohortSiteIdList))
    }
    if (siteMetaErr) {
      console.warn('[portfolio] cohort site address load failed', siteMetaErr.message)
    } else {
      for (const site of siteMetaRows || []) {
        if (!site?.site_id) continue
        const address =
          site.full_address ||
          [site.street, site.city, site.state, site.zip].filter(Boolean).join(', ')
        if (address) siteAddressById.set(site.site_id, address)
      }
    }
  }

  function cohortFacilityAddressesForAccount(accountId) {
    const seen = new Set()
    const addresses = []
    for (const link of projectSites || []) {
      if (link.account_id !== accountId || !link.site_id || seen.has(link.site_id)) continue
      seen.add(link.site_id)
      const address = siteAddressById.get(link.site_id)
      if (address) addresses.push(address)
    }
    return addresses
  }

  const withCohortPeople = rows.map((row) => {
    const teamPeopleCount = teamPeopleByAccount.get(row.id) ?? row.peopleCount ?? 0
    const cohortLinkedCount = peopleByAccount.get(row.id) || 0
    const peopleDenominator = teamPeopleCount
    const cohortSiteIds = cohortSiteIdsByAccount.get(row.id) || new Set()
    const research = researchByAccount.get(row.id) || { account: null, sites: [] }
    const cohortSiteRows = (research.sites || []).filter((site) => cohortSiteIds.has(site.site_id))
    const cohortFacilitiesCount = cohortSiteIds.size
    const facilitiesDenominator = row.portfolioFacilitiesCount ?? 0
    return {
      ...row,
      peopleCount: teamPeopleCount,
      cohortTargetCount: cohortLinkedCount,
      teamPeopleCount,
      teamTargetCount: cohortLinkedCount,
      peopleDenominator,
      cohortLinkedCount,
      cohortFacilitiesCount,
      facilitiesDenominator,
      // Prospect cohort table: show sites in this project, not full account catalog.
      facilitiesCount: cohortFacilitiesCount,
      facilities: cohortFacilitiesCount ? String(cohortFacilitiesCount) : null,
      facilityLevelBuyingSignals: signalTitles(cohortSiteRows, 'facility_level_signals'),
      cohortFacilityAddresses: cohortFacilityAddressesForAccount(row.id),
    }
  })

  try {
    const campaigns = await listCampaignsForProject(projectId)
    const byAccount = indexCampaignsByAccountId(campaigns)
    return withCohortPeople.map((row) => {
      const campaign = byAccount[String(row.id)] || null
      return {
        ...row,
        goal: campaign?.goal || '',
        sequenceSelection: campaign?.sequenceSelection || { min: 3, max: 5 },
      }
    })
  } catch {
    return withCohortPeople
  }
}

function mapAccountSiteToFacilityRow(
  site,
  {
    accountId,
    researchRow,
    inPortfolio,
    catalogBrowse = false,
    solutionReady = false,
    portfolioCreatedAt = null,
  } = {},
) {
  const address =
    site.full_address || [site.street, site.city, site.state, site.zip].filter(Boolean).join(', ')
  const meta = site.metadata && typeof site.metadata === 'object' ? site.metadata : {}
  const researchReady = isFacilityResearchReady(researchRow)
  const platformStatus = meta.preAssessmentStatus || ''
  const metaFitment = hasFitmentVerdict(meta.fitment) ? meta.fitment : null

  // Always keep stored status from platform metadata (pipeline + skip-re-run logic).
  const storedPreAssessmentStatus = platformStatus
  // Catalog browse: hide running/done on sites not yet in the team portfolio.
  let preAssessmentStatus = ''
  if (!catalogBrowse || inPortfolio) {
    preAssessmentStatus = resolvePreAssessmentStatus(platformStatus, researchRow, {
      platformFitment: metaFitment,
    })
  }

  const solutionFit = parseSolutionFit(researchRow?.solution_fit)
  const fitment =
    catalogBrowse && !inPortfolio
      ? null
      : solutionReady && hasFitmentVerdict(solutionFit.fitment)
        ? solutionFit.fitment
        : null
  return {
    key: site.site_id,
    facilityKey: site.site_id,
    siteId: site.site_id,
    accountId,
    address,
    notes: meta.notes || '',
    google_map_url:
      site.google_maps_uri || meta.google_map_url || buildGoogleMapsSearchLink(address),
    preAssessmentStatus,
    storedPreAssessmentStatus,
    researchReady: catalogBrowse && !inPortfolio ? false : researchReady,
    signalsReady: hasFacilitySignalCoverage(researchRow),
    fitment,
    solutionFitScore:
      catalogBrowse && !inPortfolio ? null : solutionReady ? solutionFit.score : null,
    icpScoredAt: catalogBrowse && !inPortfolio ? null : (meta.icpScoredAt ?? null),
    icpProcessing: catalogBrowse && !inPortfolio ? false : !!meta.icpProcessing,
    inPortfolio: !!inPortfolio,
    portfolioCreatedAt: portfolioCreatedAt || null,
  }
}

/**
 * Accounts panel — all platform sites for one account (catalog browse + Request).
 */
export async function listAccountSiteCatalog(accountId, teamId) {
  const aid = String(accountId || '').trim()
  if (!aid) return []

  const tid = teamId || (await getTeamId())
  const solutionReady = await isSolutionReady()

  let { data: sites, error: siteErr } = await supabase
    .from('account_sites')
    .select('site_id, account_id, full_address, street, city, state, zip, country, metadata')
    .eq('account_id', aid)
    .order('site_id', { ascending: true })
  if (siteErr && /metadata/i.test(siteErr.message)) {
    ;({ data: sites, error: siteErr } = await supabase
      .from('account_sites')
      .select('site_id, account_id, full_address, street, city, state, zip, country')
      .eq('account_id', aid)
      .order('site_id', { ascending: true }))
  }
  if (siteErr) throw new Error(siteErr.message)
  if (!sites?.length) return []

  const siteIds = sites.map((s) => s.site_id)

  const [
    { data: teamLinks, error: linkErr },
    { data: researchRows, error: researchErr },
    { data: accountResearchRow, error: acctResearchErr },
  ] = await Promise.all([
    supabase
      .from('automatisor_team_site')
      .select('site_id, created_at')
      .eq('team_id', tid)
      .eq('account_id', aid)
      .in('site_id', siteIds),
    supabase
      .from('automatisor_team_site_data')
      .select(`
        site_id,
        account_id,
        facility_level_signals,
        solution_fit,
        automatisor_site_research ( site_level_context, site_report )
      `)
      .eq('team_id', tid)
      .eq('account_id', aid)
      .in('site_id', siteIds),
    supabase
      .from('automatisor_team_account_data')
      .select(`
        account_id,
        account_level_signals,
        automatisor_account_research ( account_level_context, account_report )
      `)
      .eq('team_id', tid)
      .eq('account_id', aid)
      .maybeSingle(),
  ])
  if (linkErr) throw new Error(linkErr.message)
  if (researchErr) {
    console.warn('[portfolio] catalog site research load failed', researchErr.message)
  }
  if (acctResearchErr) {
    console.warn('[portfolio] catalog account research load failed', acctResearchErr.message)
  }

  const portfolioSiteIds = new Set((teamLinks || []).map((row) => row.site_id))
  const createdAtBySite = new Map((teamLinks || []).map((row) => [row.site_id, row.created_at]))
  const accountResearch = flattenAccountResearchNested(accountResearchRow)
  const researchBySiteId = buildTeamSiteResearchBySiteId(researchRows, new Map([[aid, accountResearch]]))

  return sites.map((site) =>
    mapAccountSiteToFacilityRow(site, {
      accountId: aid,
      researchRow: researchBySiteId.get(site.site_id),
      inPortfolio: portfolioSiteIds.has(site.site_id),
      catalogBrowse: true,
      solutionReady,
      portfolioCreatedAt: createdAtBySite.get(site.site_id) || null,
    }),
  )
}

/**
 * Facilities page — team sites → account_sites + accounts.
 */
export async function listTeamFacilities(teamId, { accountId } = {}) {
  const tid = teamId || (await getTeamId())
  const solutionReady = await isSolutionReady()

  let siteQuery = supabase
    .from('automatisor_team_site')
    .select('site_id, account_id, created_at')
    .eq('team_id', tid)
    .order('created_at', { ascending: true })
  if (accountId) siteQuery = siteQuery.eq('account_id', accountId)

  const { data: links, error } = await siteQuery
  if (error) throw new Error(`Failed to load team sites: ${error.message}`)
  if (!links?.length) return []

  const siteIds = links.map((l) => l.site_id)
  const accountIds = [...new Set(links.map((l) => l.account_id))]

  let [{ data: sites, error: siteErr }, { data: accounts, error: acctErr }] = await Promise.all([
    supabase
      .from('account_sites')
      .select('site_id, account_id, full_address, street, city, state, zip, country, metadata')
      .in('site_id', siteIds),
    supabase.from('accounts').select('account_id, company_name, account_domain').in('account_id', accountIds),
  ])
  if (siteErr && /metadata/i.test(siteErr.message)) {
    ;({ data: sites, error: siteErr } = await supabase
      .from('account_sites')
      .select('site_id, account_id, full_address, street, city, state, zip, country')
      .in('site_id', siteIds))
  }
  if (siteErr) throw new Error(siteErr.message)
  if (acctErr) throw new Error(acctErr.message)

  const [{ data: researchRows, error: researchErr }, accountResearchRows] = await Promise.all([
    supabase
      .from('automatisor_team_site_data')
      .select(`
        site_id,
        account_id,
        facility_level_signals,
        solution_fit,
        automatisor_site_research ( site_level_context, site_report )
      `)
      .eq('team_id', tid)
      .in('site_id', siteIds),
    loadTeamAccountResearchRows(tid, accountIds),
  ])
  if (researchErr) {
    console.warn('[portfolio] site research load failed', researchErr.message)
  }

  const accountResearchByAccountId = new Map(
    (accountResearchRows || []).map((r) => [r.account_id, flattenAccountResearchNested(r)]),
  )

  const researchBySiteId = buildTeamSiteResearchBySiteId(researchRows, accountResearchByAccountId)

  const siteById = new Map((sites || []).map((s) => [s.site_id, s]))
  const acctById = new Map((accounts || []).map((a) => [a.account_id, a]))

  return links
    .map((link) => {
      const site = siteById.get(link.site_id)
      const account = acctById.get(link.account_id)
      if (!site || !account) return null
      const row = mapAccountSiteToFacilityRow(site, {
        accountId: link.account_id,
        researchRow: researchBySiteId.get(link.site_id),
        inPortfolio: true,
        solutionReady,
        portfolioCreatedAt: link.created_at || null,
      })
      return {
        ...row,
        key: `${link.account_id}:${link.site_id}`,
        account: {
          name: account.company_name,
          logo: logoUrlForDomain(account.account_domain),
        },
      }
    })
    .filter(Boolean)
}

/** PostgREST sends `.in()` on the URL. A few hundred ids makes that request 400. */
const IN_CHUNK = 80

async function selectInChunks(table, columns, column, ids) {
  const unique = [...new Set((ids || []).filter(Boolean))]
  if (!unique.length) return []
  const chunks = []
  for (let i = 0; i < unique.length; i += IN_CHUNK) chunks.push(unique.slice(i, i + IN_CHUNK))
  const pages = await Promise.all(
    chunks.map(async (chunk) => {
      const { data, error } = await supabase.from(table).select(columns).in(column, chunk)
      if (error) throw error
      return data || []
    }),
  )
  return pages.flat()
}

/**
 * People page — team_contact → contacts + accounts.
 */
export async function listTeamPeople(teamId) {
  const tid = teamId || (await getTeamId())
  await syncTeamAccountContacts(tid).catch((err) => {
    console.warn('[people] Failed to sync contacts for existing accounts', err)
  })

  const { data: links, error } = await supabase
    .from('automatisor_team_contact')
    .select('id, contact_id, account_id, department, seniority, metadata, created_at')
    .eq('team_id', tid)
    .order('created_at', { ascending: true })
  if (error) throw new Error(`Failed to load team contacts: ${error.message}`)
  if (!links?.length) return []

  const contactIds = links.map((l) => l.contact_id)
  const accountIds = [...new Set(links.map((l) => l.account_id))]

  let contacts
  let accounts
  try {
    ;[contacts, accounts] = await Promise.all([
      selectInChunks('contacts', 'id, account_id, full_name, job_title, location, linkedin_url', 'id', contactIds),
      selectInChunks('accounts', 'account_id, company_name, account_domain', 'account_id', accountIds),
    ])
  } catch (err) {
    throw new Error(err.message)
  }

  const contactById = new Map((contacts || []).map((c) => [c.id, c]))
  const acctById = new Map((accounts || []).map((a) => [a.account_id, a]))

  return links
    .map((link) => {
      const person = contactById.get(link.contact_id)
      const account = acctById.get(link.account_id)
      if (!person || !account) return null
      const meta = link.metadata && typeof link.metadata === 'object' ? link.metadata : {}
      return {
        key: `${link.account_id}:${link.contact_id}`,
        personKey: link.contact_id,
        contactId: link.contact_id,
        teamContactId: link.id,
        accountId: link.account_id,
        name: person.full_name || '',
        linkedinUrl: person.linkedin_url || '',
        designation: person.job_title || '',
        location: person.location || '',
        cohorts: Number.isFinite(Number(meta.cohorts)) ? Number(meta.cohorts) : 0,
        department: link.department || meta.department || 'Others',
        seniority: link.seniority || meta.seniority || 'Execution',
        isTarget: !!meta.isTarget,
        account: {
          name: account.company_name,
          logo: logoUrlForDomain(account.account_domain),
        },
      }
    })
    .filter(Boolean)
}

export async function updateTeamPersonFields(teamContactId, patch) {
  const allowed = {}
  if (patch.department !== undefined) allowed.department = patch.department
  if (patch.seniority !== undefined) allowed.seniority = patch.seniority
  if (!Object.keys(allowed).length) return
  const { error: updateError } = await supabase
    .from('automatisor_team_contact')
    .update(allowed)
    .eq('id', teamContactId)
  if (updateError) throw updateError
}

export async function updateTeamPersonMetadata(teamContactId, patch) {
  const { data, error } = await supabase
    .from('automatisor_team_contact')
    .select('metadata')
    .eq('id', teamContactId)
    .single()
  if (error) throw error
  const metadata = { ...(data.metadata || {}), ...patch }
  const { error: updateError } = await supabase
    .from('automatisor_team_contact')
    .update({ metadata })
    .eq('id', teamContactId)
  if (updateError) throw updateError
}
