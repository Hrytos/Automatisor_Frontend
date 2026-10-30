import { supabase } from '../lib/supabaseClient.js'
import { getTeamId } from '../lib/teamId.js'
import { notifyPortfolioChanged } from '../lib/portfolioEvents.js'
import { CHAT_ACTIVITY_EVENT } from './abmChat.js'
import { deleteAccountNotes } from './notes.js'
import {
  deleteIcpSegment,
  icpMatchAccountId,
  icpMatchSiteId,
  normalizeIcpMatches,
  updateIcpSegmentMatches,
} from './icp.js'
import { parseIcpSourceDescription, resolveProjectIcpId } from './projects.js'
import { refreshTeamPlanContext } from '../plans/resolveTeamPlan.js'
import { backfillQueuedPortfolioProcessing } from '../plans/backfillProcessing.js'
import { clearRecentProspectCampaign } from '../lib/recentProspectCampaign.js'

const ICP_TABLE = 'ABM_poc_icp'

function assertNoError(error, action) {
  if (error) throw new Error(`Failed to ${action}: ${error.message}`)
}

function normalizeSiteId(siteId) {
  const raw = String(siteId || '').trim()
  if (!raw) return ''
  const colon = raw.lastIndexOf(':')
  return colon >= 0 ? raw.slice(colon + 1).trim() : raw
}

function campaignAccountId(metadata) {
  const builder = metadata && typeof metadata === 'object' ? metadata.builder : null
  return String(builder?.contextAccountId || '').trim()
}

function announceChatsChanged() {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(CHAT_ACTIVITY_EVENT))
}

async function deleteProject(projectId) {
  const id = String(projectId || '').trim()
  if (!id) return

  const { error: campaignErr } = await supabase.from('automatisor_campaign').delete().eq('project_id', id)
  assertNoError(campaignErr, 'remove the campaign')

  const { error: peopleErr } = await supabase.from('automatisor_project_contact').delete().eq('project_id', id)
  assertNoError(peopleErr, 'remove people from the campaign')

  const { error: accountErr } = await supabase.from('automatisor_project_account').delete().eq('project_id', id)
  assertNoError(accountErr, 'remove accounts from the campaign')

  const { error: siteErr } = await supabase.from('automatisor_project_site').delete().eq('project_id', id)
  assertNoError(siteErr, 'remove facilities from the campaign')

  const { error: projectErr } = await supabase.from('automatisor_project').delete().eq('project_id', id)
  assertNoError(projectErr, 'remove the campaign')
  try {
    clearRecentProspectCampaign(await getTeamId(), id)
  } catch {
    /* The campaign is already gone. A missing team id should not undo that. */
  }
}

/** Drop an account from a campaign once none of its facilities remain in that campaign. */
async function dropAccountFromProject(projectId, accountId) {
  const { error: peopleErr } = await supabase
    .from('automatisor_project_contact')
    .delete()
    .eq('project_id', projectId)
    .eq('account_id', accountId)
  assertNoError(peopleErr, 'remove people from the campaign')

  const { data: campaigns, error: campaignReadErr } = await supabase
    .from('automatisor_campaign')
    .select('campaign_id, metadata')
    .eq('project_id', projectId)
  assertNoError(campaignReadErr, 'load campaigns')

  const campaignIds = (campaigns || [])
    .filter((row) => campaignAccountId(row.metadata) === accountId)
    .map((row) => row.campaign_id)
    .filter(Boolean)
  if (campaignIds.length) {
    const { error: campaignErr } = await supabase.from('automatisor_campaign').delete().in('campaign_id', campaignIds)
    assertNoError(campaignErr, 'remove the campaign for this account')
  }

  const { error: accountErr } = await supabase
    .from('automatisor_project_account')
    .delete()
    .eq('project_id', projectId)
    .eq('account_id', accountId)
  assertNoError(accountErr, 'remove the account from the campaign')
}

/**
 * After a facility leaves a campaign: drop accounts that no longer have a facility in it,
 * and delete the campaign when no facilities remain.
 */
async function pruneProjectAfterSitesRemoved(projectId) {
  const id = String(projectId || '').trim()
  if (!id) return

  const { data: sites, error: siteErr } = await supabase
    .from('automatisor_project_site')
    .select('account_id')
    .eq('project_id', id)
  assertNoError(siteErr, 'load campaign facilities')

  const accountsWithSites = new Set((sites || []).map((row) => String(row.account_id || '').trim()).filter(Boolean))
  if (!accountsWithSites.size) {
    await deleteProject(id)
    return
  }

  const { data: accounts, error: accountErr } = await supabase
    .from('automatisor_project_account')
    .select('account_id')
    .eq('project_id', id)
  assertNoError(accountErr, 'load campaign accounts')

  for (const row of accounts || []) {
    const accountId = String(row.account_id || '').trim()
    if (!accountId || accountsWithSites.has(accountId)) continue
    await dropAccountFromProject(id, accountId)
  }
}

async function campaignsLinkedToProfile(teamId, icpId) {
  const { data, error } = await supabase
    .from('automatisor_project')
    .select('project_id, icp_id, description')
    .eq('team_id', teamId)
  assertNoError(error, 'load campaigns')
  return (data || []).filter((row) => resolveProjectIcpId(row) === icpId)
}

/** A deleted profile must not stay attached to a campaign. Empty campaigns go away with it. */
async function detachCampaignsFromProfile(teamId, icpId) {
  const linked = await campaignsLinkedToProfile(teamId, icpId)
  for (const project of linked) {
    const { data: sites, error: siteErr } = await supabase
      .from('automatisor_project_site')
      .select('site_id')
      .eq('project_id', project.project_id)
      .limit(1)
    assertNoError(siteErr, 'load campaign facilities')
    if (!sites?.length) {
      await deleteProject(project.project_id)
      continue
    }

    const parsed = parseIcpSourceDescription(project.description)
    const description = parsed?.sourceIcpId === icpId ? parsed.note || '' : project.description || ''
    const { error } = await supabase
      .from('automatisor_project')
      .update({ icp_id: null, icp_fitments: [], description })
      .eq('project_id', project.project_id)
    assertNoError(error, 'unlink the campaign from the ideal facility profile')
  }
  await deleteChats(teamId, 'icp_id', icpId)
}

/**
 * Drop facility matches from this team's ideal facility profiles.
 * A profile with no facilities left is removed, and campaigns created from it are detached or deleted.
 */
async function dropFromIdealFacilityProfiles(teamId, { siteIds = [], accountId = '' } = {}) {
  const sites = new Set(siteIds.map((id) => String(id || '').trim()).filter(Boolean))
  const aid = String(accountId || '').trim()
  if (!sites.size && !aid) return

  const { data, error } = await supabase
    .from(ICP_TABLE)
    .select('icp_id, matches')
    .eq('team_id', teamId)
  assertNoError(error, 'load ideal facility profiles')

  for (const row of data || []) {
    const matches = normalizeIcpMatches(row.matches)
    const next = matches.filter((match) => {
      if (aid && icpMatchAccountId(match) === aid) return false
      const siteId = icpMatchSiteId(match)
      if (siteId && sites.has(siteId)) return false
      return true
    })
    if (next.length === matches.length) continue
    if (!next.length) {
      await detachCampaignsFromProfile(teamId, row.icp_id)
      const { error: logErr } = await supabase.from('ICP_discovery_logging').delete().eq('icp_id', row.icp_id)
      if (logErr && !/does not exist|schema cache/i.test(logErr.message || '')) {
        assertNoError(logErr, 'remove ideal facility profile history')
      }
      await deleteIcpSegment(row.icp_id, teamId)
      continue
    }
    await updateIcpSegmentMatches(row.icp_id, { matches: next })
  }
}

async function deleteChats(teamId, column, value) {
  const id = String(value || '').trim()
  if (!id) return
  const { error } = await supabase.from('automatisor_chatbot').delete().eq('team_id', teamId).eq(column, id)
  if (error) {
    console.warn(`[portfolio] Could not delete chats by ${column}`, error.message)
    return
  }
  announceChatsChanged()
}

/** Team-scoped facility rows. The shared site record stays so other teams and a later re-add still work. */
async function unlinkTeamSite(teamId, accountId, siteId) {
  const { data: memberships, error: membershipErr } = await supabase
    .from('automatisor_project_site')
    .select('project_id')
    .eq('team_id', teamId)
    .eq('site_id', siteId)
  assertNoError(membershipErr, 'load campaigns for this facility')
  const projectIds = [...new Set((memberships || []).map((row) => row.project_id).filter(Boolean))]

  const { error: projectErr } = await supabase
    .from('automatisor_project_site')
    .delete()
    .eq('team_id', teamId)
    .eq('site_id', siteId)
  assertNoError(projectErr, 'remove the facility from campaigns')

  for (const projectId of projectIds) {
    await pruneProjectAfterSitesRemoved(projectId)
  }

  const { error: dataErr } = await supabase
    .from('automatisor_team_site_data')
    .delete()
    .eq('team_id', teamId)
    .eq('site_id', siteId)
  assertNoError(dataErr, 'remove facility research')

  const { error: linkErr } = await supabase
    .from('automatisor_team_site')
    .delete()
    .eq('team_id', teamId)
    .eq('account_id', accountId)
    .eq('site_id', siteId)
  assertNoError(linkErr, 'remove the facility from your portfolio')
}

/**
 * Recompute FIFO slots from the links that remain, then start research for rows
 * that just became eligible (a deleted processed facility frees the next queued one).
 */
async function releaseFreedProcessingSlots() {
  const plan = await refreshTeamPlanContext()
  let backfill = null
  try {
    backfill = await backfillQueuedPortfolioProcessing(plan?.teamId)
  } catch (err) {
    console.error('[portfolio] Failed to start queued research after removal', err)
  }
  notifyPortfolioChanged()
  return { plan, backfill }
}

/**
 * Remove one facility from this team's portfolio.
 * Slots are the oldest remaining facilities, so deleting one that held a slot
 * makes the next queued facility eligible and starts it when its account is eligible too.
 */
export async function removeFacilityFromPortfolio(accountId, siteId) {
  const aid = String(accountId || '').trim()
  const sid = normalizeSiteId(siteId)
  if (!aid || !sid) throw new Error('accountId and siteId are required')

  const teamId = await getTeamId()
  await unlinkTeamSite(teamId, aid, sid)
  await deleteChats(teamId, 'site_id', sid)

  let profileError = null
  try {
    await dropFromIdealFacilityProfiles(teamId, { siteIds: [sid] })
  } catch (err) {
    profileError = err
    console.error('[portfolio] Failed to update ideal facility profiles after facility removal', err)
  }

  const result = await releaseFreedProcessingSlots()
  if (profileError) throw profileError
  return result
}

async function unlinkTeamAccount(teamId, accountId) {
  const { data: contactLinks, error: contactReadErr } = await supabase
    .from('automatisor_team_contact')
    .select('id')
    .eq('team_id', teamId)
    .eq('account_id', accountId)
  assertNoError(contactReadErr, 'load people for this account')

  const contactIds = (contactLinks || []).map((row) => row.id).filter(Boolean)
  if (contactIds.length) {
    const { error: projectPeopleErr } = await supabase
      .from('automatisor_project_contact')
      .delete()
      .in('team_contact_id', contactIds)
    assertNoError(projectPeopleErr, 'remove people from campaigns')
  }

  const { error: peopleErr } = await supabase
    .from('automatisor_team_contact')
    .delete()
    .eq('team_id', teamId)
    .eq('account_id', accountId)
  assertNoError(peopleErr, 'remove people from your portfolio')

  const { data: projectLinks, error: projectLinkErr } = await supabase
    .from('automatisor_project_account')
    .select('project_id')
    .eq('team_id', teamId)
    .eq('account_id', accountId)
  assertNoError(projectLinkErr, 'load campaigns for this account')
  const projectIds = [...new Set((projectLinks || []).map((row) => row.project_id).filter(Boolean))]

  const { error: projectAccountErr } = await supabase
    .from('automatisor_project_account')
    .delete()
    .eq('team_id', teamId)
    .eq('account_id', accountId)
  assertNoError(projectAccountErr, 'remove the account from campaigns')

  for (const projectId of projectIds) {
    const [{ data: accounts, error: accountsErr }, { data: sites, error: sitesErr }] = await Promise.all([
      supabase.from('automatisor_project_account').select('account_id').eq('project_id', projectId).limit(1),
      supabase.from('automatisor_project_site').select('site_id').eq('project_id', projectId).limit(1),
    ])
    assertNoError(accountsErr, 'load campaign accounts')
    assertNoError(sitesErr, 'load campaign facilities')
    if (!accounts?.length && !sites?.length) await deleteProject(projectId)
  }

  const { data: campaigns, error: campaignReadErr } = await supabase
    .from('automatisor_campaign')
    .select('campaign_id, metadata')
    .eq('team_id', teamId)
  assertNoError(campaignReadErr, 'load campaigns')

  const campaignIds = (campaigns || [])
    .filter((row) => campaignAccountId(row.metadata) === accountId)
    .map((row) => row.campaign_id)
    .filter(Boolean)
  if (campaignIds.length) {
    const { error: campaignErr } = await supabase
      .from('automatisor_campaign')
      .delete()
      .in('campaign_id', campaignIds)
    assertNoError(campaignErr, 'remove campaigns for this account')
  }

  await deleteAccountNotes(accountId)

  const { error: accountDataErr } = await supabase
    .from('automatisor_team_account_data')
    .delete()
    .eq('team_id', teamId)
    .eq('account_id', accountId)
  assertNoError(accountDataErr, 'remove account research')

  const { error: accountLinkErr } = await supabase
    .from('automatisor_team_account')
    .delete()
    .eq('team_id', teamId)
    .eq('account_id', accountId)
  assertNoError(accountLinkErr, 'remove the account from your portfolio')
}

/**
 * Remove an account and every facility on it.
 * That frees both the account slot and any facility slots those sites held,
 * then starts whatever is next in each queue.
 */
export async function removeAccountFromPortfolio(accountId) {
  const aid = String(accountId || '').trim()
  if (!aid) throw new Error('accountId is required')

  const teamId = await getTeamId()
  const { data: siteLinks, error: siteReadErr } = await supabase
    .from('automatisor_team_site')
    .select('site_id')
    .eq('team_id', teamId)
    .eq('account_id', aid)
  assertNoError(siteReadErr, 'load facilities for this account')

  const siteIds = [...new Set((siteLinks || []).map((row) => String(row.site_id || '').trim()).filter(Boolean))]
  for (const siteId of siteIds) {
    await unlinkTeamSite(teamId, aid, siteId)
    await deleteChats(teamId, 'site_id', siteId)
  }
  await deleteChats(teamId, 'account_id', aid)
  await unlinkTeamAccount(teamId, aid)

  let profileError = null
  try {
    await dropFromIdealFacilityProfiles(teamId, { accountId: aid, siteIds })
  } catch (err) {
    profileError = err
    console.error('[portfolio] Failed to update ideal facility profiles after account removal', err)
  }

  const result = await releaseFreedProcessingSlots()
  if (profileError) throw profileError
  return result
}

export function removalFollowUp(backfill, kind) {
  const started = (backfill?.accounts || 0) + (backfill?.sites || 0) > 0
  const noun = kind === 'account' ? 'Account' : 'Facility'
  if (backfill?.skipped === 'rate_limited') {
    return `${noun} removed. Queued research will start when processing resumes.`
  }
  if (started) return `${noun} removed. Queued research is starting.`
  return `${noun} removed from your portfolio.`
}
