import { apiPost } from '../lib/apiClient.js'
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
  isIcpProcessingActive,
  summarizeAccountSiteActivity,
} from '../lib/portfolioCellState.js'
import {
  filterPeopleByDepartment,
  getTeamPlanContext,
  isAccountPeopleVisible,
  isAccountPlanQueued,
  isSeedSite,
} from '../plans/index.js'

import { isSavedOnly } from '../lib/researchState.js'

const AVATAR_COLORS = ['#fa8c16', '#4C6FFF', '#13c2c2', '#eb2f96', '#722ed1', '#52c41a']

/** Merge raw account + site research rows (loaded by the backend) per account. */
function buildResearchByAccount(accountIds, { accountRows = [], siteRows = [] } = {}) {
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
  const [bundle, plan] = await Promise.all([
    apiPost('/portfolio/team-accounts-bundle', { teamId: tid }),
    getTeamPlanContext(tid),
  ])
  const { solutionReady, links } = bundle

  const accountIds = links.map((l) => l.account_id)
  const createdAtByAccount = new Map(links.map((l) => [l.account_id, l.created_at]))
  if (!accountIds.length) return []

  const { accounts, siteLinks, catalogSiteRows, contactLinks, siteMetaRows } = bundle
  const researchByAccount = buildResearchByAccount(accountIds, bundle.research)

  const catalogSitesByAccount = new Map()
  for (const row of catalogSiteRows || []) {
    catalogSitesByAccount.set(
      row.account_id,
      (catalogSitesByAccount.get(row.account_id) || 0) + 1,
    )
  }

  const portfolioSitesByAccount = new Map()
  const siteIdsByAccount = new Map()
  for (const row of siteLinks) {
    portfolioSitesByAccount.set(
      row.account_id,
      (portfolioSitesByAccount.get(row.account_id) || 0) + 1,
    )
    if (!siteIdsByAccount.has(row.account_id)) siteIdsByAccount.set(row.account_id, [])
    siteIdsByAccount.get(row.account_id).push(row.site_id)
  }

  const siteMetaById = new Map()
  for (const row of siteMetaRows || []) {
    siteMetaById.set(row.site_id, row.metadata && typeof row.metadata === 'object' ? row.metadata : {})
  }
  const peopleByAccount = new Map()
  for (const row of contactLinks) {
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
  // Only saved, never requested: uses no slot, so it is not queued either.
  const savedOnlySiteIds = new Set((plan.processing?.savedOnlySiteIds || []).map(String))
  const applyProcessingLimits = Boolean(plan.processing?.applyLimits)
  const queuedSiteIds = new Set()
  if (applyProcessingLimits) {
    for (const [linkedAccountId, linkedSiteIds] of siteIdsByAccount) {
      for (const siteId of linkedSiteIds) {
        const sid = String(siteId)
        if (isSeedSite(sid, seedSets) || savedOnlySiteIds.has(sid)) continue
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
      const planQueued = isAccountPlanQueued(accountId, plan.processing)
      // Research was asked for at least one of this account's sites here (default sites count).
      const siteRequested = linkedSiteIds.some(
        (siteId) => isSeedSite(String(siteId), seedSets) || !savedOnlySiteIds.has(String(siteId)),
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
        solutionReady,
        siteRequested,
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
        warehousingCompany: account.warehousing_company || null,
        warehousingCompanyReason: account.warehousing_company_reason || '',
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
        // The team's solution is filled in (signals can be pulled out). Used again by the Accounts page.
        solutionReady,
        siteRequested,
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
  const teamId = await getTeamId()
  const bundle = await apiPost('/portfolio/project-accounts-bundle', { projectId, teamId })
  const accountIds = (bundle.links || []).map((l) => l.account_id)
  if (!accountIds.length) return []

  const teamRows = await listTeamAccounts()
  const wanted = new Set(accountIds)
  const rows = teamRows.filter((row) => wanted.has(row.id))

  const { peopleLinks, projectSites, teamContacts } = bundle
  const researchByAccount = buildResearchByAccount(accountIds, bundle.research)
  const plan = await getTeamPlanContext(teamId)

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

  const siteAddressById = new Map()
  for (const site of bundle.siteAddressRows || []) {
    if (!site?.site_id) continue
    const address =
      site.full_address || [site.street, site.city, site.state, site.zip].filter(Boolean).join(', ')
    if (address) siteAddressById.set(site.site_id, address)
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
    researchRequestedAt,
    // When research really started (a queued site starts later than its request).
    researchStartedAt = null,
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
  // Research shows only for this team's own request. Hidden for a site not in
  // the team (catalog browse) and for one the team only saved (requested null),
  // even when another team asked for that research.
  const hideResearch = (catalogBrowse && !inPortfolio) || isSavedOnly(researchRequestedAt)
  let preAssessmentStatus = ''
  if (!hideResearch) {
    preAssessmentStatus = resolvePreAssessmentStatus(platformStatus, researchRow, {
      platformFitment: metaFitment,
    })
  }

  const solutionFit = parseSolutionFit(researchRow?.solution_fit)
  const fitment =
    hideResearch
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
    researchReady: hideResearch ? false : researchReady,
    // Whether the research exists at all, for any team. Used to skip a re-run.
    platformResearchReady: researchReady,
    signalsReady: isSavedOnly(researchRequestedAt) ? false : hasFacilitySignalCoverage(researchRow),
    fitment,
    solutionFitScore:
      hideResearch ? null : solutionReady ? solutionFit.score : null,
    icpScoredAt: hideResearch ? null : (meta.icpScoredAt ?? null),
    icpProcessing: hideResearch ? false : isIcpProcessingActive(meta),
    inPortfolio: !!inPortfolio,
    portfolioCreatedAt: portfolioCreatedAt || null,
    // null = saved only, never requested. undefined = the column is not there
    // yet (scripts/migrate_research_requested_at.sql), so the old rule applies.
    researchRequestedAt,
    // Countdown start: when research started, else when it was requested,
    // else when the site was added.
    researchStartedAt: researchStartedAt || researchRequestedAt || portfolioCreatedAt || null,
  }
}

/**
 * Accounts panel — all platform sites for one account (catalog browse + Request).
 */
export async function listAccountSiteCatalog(accountId, teamId) {
  const aid = String(accountId || '').trim()
  if (!aid) return []

  const tid = teamId || (await getTeamId())
  const bundle = await apiPost('/portfolio/account-site-catalog-bundle', { accountId: aid, teamId: tid })
  const { solutionReady, sites } = bundle
  if (!sites?.length) return []
  const teamLinks = bundle.teamLinks || []
  const researchRows = bundle.researchRows || []
  const accountResearchRow = bundle.accountResearchRow || null

  const portfolioSiteIds = new Set((teamLinks || []).map((row) => row.site_id))
  const createdAtBySite = new Map((teamLinks || []).map((row) => [row.site_id, row.created_at]))
  const linkBySite = new Map((teamLinks || []).map((row) => [row.site_id, row]))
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
      researchRequestedAt: linkBySite.get(site.site_id)?.research_requested_at,
      researchStartedAt: linkBySite.get(site.site_id)?.research_started_at || null,
    }),
  )
}

/**
 * Facilities page — team sites → account_sites + accounts.
 */
export async function listTeamFacilities(teamId, { accountId } = {}) {
  const tid = teamId || (await getTeamId())
  const bundle = await apiPost('/portfolio/team-facilities-bundle', { teamId: tid, accountId: accountId || null })
  const { solutionReady, links } = bundle
  if (!links?.length) return []
  const { sites, accounts, accountResearchRows } = bundle
  const researchRows = bundle.researchRows || []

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
        researchRequestedAt: link.research_requested_at,
        researchStartedAt: link.research_started_at || null,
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

/**
 * People page — team_contact → contacts + accounts.
 */
/**
 * @param {string} [teamId]
 * @param {{ accountId?: string }} [options] Pass accountId to load one account only (much faster than the whole team).
 */
export async function listTeamPeople(teamId, { accountId } = {}) {
  const tid = teamId || (await getTeamId())
  // accountId loads one account only (much faster than the whole team).
  const { links, contacts, accounts } = await apiPost('/portfolio/team-people-bundle', {
    teamId: tid,
    accountId: accountId || null,
  })
  if (!links?.length) return []

  const contactById = new Map((contacts || []).map((c) => [c.id, c]))
  const acctById = new Map((accounts || []).map((a) => [a.account_id, a]))

  return links
    .map((link) => {
      const person = contactById.get(link.contact_id)
      const account = acctById.get(link.account_id)
      if (!person || !account) return null
      const meta = link.metadata && typeof link.metadata === 'object' ? link.metadata : {}
      const outreachEmail = String(
        link.outreach_email ?? meta.outreach_email ?? meta.outreachEmail ?? '',
      ).trim()
      return {
        key: `${link.account_id}:${link.contact_id}`,
        personKey: link.contact_id,
        contactId: link.contact_id,
        teamContactId: link.id,
        accountId: link.account_id,
        name: person.full_name || '',
        linkedinUrl: person.linkedin_url || '',
        email: outreachEmail || person.email || '',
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
  await apiPost('/portfolio/update-team-person-fields', { teamContactId, patch })
}

export async function updateTeamPersonMetadata(teamContactId, patch) {
  await apiPost('/portfolio/update-team-person-metadata', { teamContactId, patch })
}
