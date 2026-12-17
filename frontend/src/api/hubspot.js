import { apiPost } from '../lib/apiClient.js'
import { isActiveWorkspaceMember } from '../lib/teamMembership.js'
import { getTeamId } from '../lib/teamId.js'

// Backend: backend/app/domain/hubspot.py (was the hubspot-connect edge function).

export async function getHubspotStatus() {
  if (!(await isActiveWorkspaceMember())) return { connection: null }
  return apiPost('/hubspot/status', { teamId: await getTeamId() })
}

export async function startHubspotConnect() {
  if (!(await isActiveWorkspaceMember())) {
    throw new Error('Switch to your own workspace in Settings to connect HubSpot.')
  }
  return apiPost('/hubspot/start', { teamId: await getTeamId(), returnUrl: window.location.origin })
}

export async function disconnectHubspot() {
  return apiPost('/hubspot/disconnect', { teamId: await getTeamId() })
}

/**
 * Two-way catch-up, then start account research for companies that came in from HubSpot.
 * Returns null when HubSpot is not connected.
 */
export async function syncHubspotNow() {
  const teamId = await getTeamId()
  const result = await apiPost('/hubspot/sync', { teamId })
  if (result?.skipped) return null

  const pending = result?.pendingResearchAccountIds || []
  await startResearchForImported(teamId, pending)
  if (!pending.length && result?.pulledNew) {
    const { notifyPortfolioChanged } = await import('../lib/portfolioEvents.js')
    notifyPortfolioChanged()
  }
  return result
}

export async function setHubspotImportMode(mode) {
  return apiPost('/hubspot/set-mode', { teamId: await getTeamId(), mode })
}

/** HubSpot companies that are not in Automatisor yet. */
export async function listHubspotAvailableCompanies() {
  const data = await apiPost('/hubspot/list-available', { teamId: await getTeamId() })
  return data?.companies || []
}

/**
 * Start research for accounts that came in from HubSpot, then clear their pending flag.
 * The backend already linked the team's contacts when it imported them.
 */
async function startResearchForImported(teamId, accountIds) {
  if (!accountIds?.length) return
  const { ensureTeamAccountResearchRow } = await import('./teamResearch.js')
  const { notifyResearchRequest } = await import('../lib/researchNotify.js')
  const { processAccountPipeline } = await import('../services/researchPipeline.js')
  const { isAccountProcessingEligible, clearProcessingEligibilityCache } = await import(
    '../plans/processingEligibility.js'
  )
  clearProcessingEligibilityCache()
  for (const accountId of accountIds) {
    try {
      await notifyResearchRequest({ accountId })
      await ensureTeamAccountResearchRow(accountId, teamId)
      if (await isAccountProcessingEligible(accountId, { teamId, refresh: true })) {
        processAccountPipeline(accountId).catch((err) => console.error('[hubspot] Account pipeline failed', err))
      }
    } catch (err) {
      console.warn('[hubspot] Could not start research for', accountId, err)
    }
  }
  await apiPost('/hubspot/ack-research', { teamId, accountIds })
  const { notifyPortfolioChanged } = await import('../lib/portfolioEvents.js')
  notifyPortfolioChanged()
}

/** Import the companies the user picked, then send Automatisor-only accounts to HubSpot. */
export async function importHubspotCompanies(companyIds) {
  const teamId = await getTeamId()
  const result = await apiPost('/hubspot/import-selected', { teamId, companyIds })
  await startResearchForImported(teamId, result?.pendingResearchAccountIds)
  const pushed = await apiPost('/hubspot/sync', { teamId })
  return { ...result, pushedNew: pushed?.pushedNew || 0 }
}

/** Fire and forget: send accounts the user just added to HubSpot. Never throws. */
export async function pushAccountsToHubspot(accountIds) {
  try {
    const teamId = await getTeamId()
    await apiPost('/hubspot/push', { teamId, accountIds })
  } catch (err) {
    console.warn('[hubspot] Could not push accounts', err)
  }
}
