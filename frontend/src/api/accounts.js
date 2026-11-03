import { apiPost } from '../lib/apiClient.js'
import { getTeamId } from '../lib/teamId.js'
import { clearProcessingEligibilityCache } from '../plans/processingEligibility.js'

/** Team portfolio accounts (Accounts page + default list). */
export async function listAccounts() {
  const { listTeamAccounts } = await import('./portfolio.js')
  return listTeamAccounts()
}

/** Project cohort accounts (Prospect open-cohort table). */
export async function listAccountsForProject(projectId) {
  const { listProjectAccounts } = await import('./portfolio.js')
  return listProjectAccounts(projectId)
}

/**
 * Add accounts into the team portfolio (and project if projectId provided).
 * rows: [{ name, domain }] — when domain is set, company_name is derived from domain.
 * The backend links contacts, notifies research, and starts the account pipeline.
 */
export async function addAccounts(rows, { projectId, notify = true } = {}) {
  const teamId = await getTeamId()
  const created = await apiPost('/accounts/add-accounts', {
    teamId,
    accounts: rows || [],
    projectId: projectId || null,
    notify,
  })
  clearProcessingEligibilityCache()
  return created || []
}

/** Link existing team portfolio accounts into a project cohort. */
export async function addAccountsToProject(projectId, accountIds) {
  if (!projectId || !accountIds?.length) return
  const teamId = await getTeamId()
  await apiPost('/accounts/add-accounts-to-project', { teamId, projectId, accountIds })
}

/** Pause flag on existing accounts.metadata (join tables stay id-only). */
export async function setAccountPaused(id, paused) {
  await apiPost('/accounts/set-account-paused', { accountId: id, paused: !!paused })
}
