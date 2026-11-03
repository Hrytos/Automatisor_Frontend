import { isAccountEligibleForProcessing } from './processingSlots.js'
import { getSeedPortfolioIdSets } from './seedPortfolio.js'

/** null = all departments; array = allow-list (e.g. trial → C-Suite only). */
export function getPeopleDepartmentFilter(entitlements) {
  const raw = entitlements?.features?.people_departments
  if (raw == null || raw === 'all') return null
  if (Array.isArray(raw)) {
    const values = raw.map((value) => String(value || '').trim()).filter(Boolean)
    return values.length ? values : null
  }
  return null
}

export function filterPeopleByDepartment(rows, departmentFilter) {
  if (!departmentFilter?.length) return rows || []
  const allowed = new Set(departmentFilter)
  return (rows || []).filter((row) => allowed.has(row.department))
}

function processingGateFromPlan(plan) {
  if (!plan?.processing?.applyLimits) return null
  const seed = plan.seedPortfolio
    ? {
        accountIds: new Set(plan.seedPortfolio.accountIds || []),
        siteIds: new Set(plan.seedPortfolio.siteIds || []),
      }
    : getSeedPortfolioIdSets()
  return {
    seed,
    eligibleAccountIds: new Set(plan.processing.eligibleAccountIds || []),
  }
}

/** True when People Sense may show contacts for this account (FIFO processing slot + seed exempt). */
export function isAccountPeopleVisible(accountId, plan) {
  const gate = processingGateFromPlan(plan)
  if (!gate) return true
  return isAccountEligibleForProcessing(accountId, gate)
}

/** Department allow-list + processing slot gate (trial: C-Suite on eligible accounts only). */
export function filterPeopleForPlan(rows, plan) {
  const byDept = filterPeopleByDepartment(rows, plan?.peopleDepartmentFilter)
  const gate = processingGateFromPlan(plan)
  if (!gate) return byDept
  return byDept.filter((row) => isAccountEligibleForProcessing(row.accountId, gate))
}
