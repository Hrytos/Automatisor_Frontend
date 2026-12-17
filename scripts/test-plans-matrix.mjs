/**
 * Plan entitlement matrix — pure logic (no Supabase).
 * Run: node scripts/test-plans-matrix.mjs
 */

import catalog from '../frontend/src/plans/catalog.json' with { type: 'json' }
import { mergeEntitlements, canAddMore } from '../frontend/src/plans/mergeEntitlements.js'
import {
  getPeopleDepartmentFilter,
  filterPeopleByDepartment,
} from '../frontend/src/plans/peopleFilter.js'
import {
  buildProcessingEligibilityFromLinks,
  computeEligibleIds,
  countQueued,
  sortLinksByFifo,
  isAccountEligibleForProcessing,
  isSiteEligibleForProcessing,
} from '../frontend/src/plans/processingSlots.js'
import {
  getSeedPortfolioIdSets,
  isSeedAccount,
  isSeedSite,
} from '../frontend/src/plans/seedPortfolio.js'
import { getTrialStatus, isTrialExpired } from '../frontend/src/plans/trialExpiry.js'
import {
  countUserIdealFacilityProfiles,
  formatIdealFacilityProfileCapacity,
  idealFacilityProfileLimit,
} from '../frontend/src/plans/idealFacilityProfileCount.js'

const trial = catalog.plans.find((p) => p.plan_id === 'trial').entitlements
const starter = catalog.plans.find((p) => p.plan_id === 'starter').entitlements

let passed = 0
let failed = 0

function ok(label, condition) {
  if (condition) {
    passed += 1
    console.log(`  ✓ ${label}`)
  } else {
    failed += 1
    console.log(`  ✗ ${label}`)
  }
}

function countUserAdded(links, seedSet) {
  return links.filter((id) => !seedSet.has(id)).length
}

console.log('\n=== Plan matrix tests ===\n')

console.log('1. Catalog limits (trial vs starter)')
ok('trial: 1 account, 5 facilities, 1 solution', trial.limits.user_accounts === 1 && trial.limits.user_facilities === 5 && trial.limits.solutions === 1)
ok('starter: 100 / 20 / 1', starter.limits.user_accounts === 100 && starter.limits.user_facilities === 20 && starter.limits.solutions === 1)
ok('trial: 10 ideal facility profiles besides setup', trial.limits.user_ideal_facility_profiles === 10)
ok('starter: 10 ideal facility profiles besides setup', idealFacilityProfileLimit({ limits: starter.limits }) === 10)
ok(
  'capacity line shows how many are left',
  formatIdealFacilityProfileCapacity({ planName: 'Free Trial', used: 2, limit: 10 }) ===
    '8 ideal facility profiles left on your Free Trial (2 of 10 used). Profiles from setup are not included.',
)
ok(
  'onboarding profiles do not count toward the 10',
  countUserIdealFacilityProfiles([
    { metadata: { source: 'onboarding' } },
    { metadata: { source: 'onboarding' } },
    { metadata: { source: 'onboarding' } },
    { metadata: {} },
    { metadata: { source: 'onboarding' } },
  ]) === 1,
)

console.log('\n2. People department filter')
ok('trial → C-Suite only', JSON.stringify(getPeopleDepartmentFilter(trial)) === JSON.stringify(['C-Suite']))
ok('starter → all (null filter)', getPeopleDepartmentFilter(starter) === null)

const people = [
  { name: 'CEO', department: 'C-Suite' },
  { name: 'Ops', department: 'Operations' },
  { name: 'VP', department: 'C-Suite' },
]
const trialPeople = filterPeopleByDepartment(people, getPeopleDepartmentFilter(trial))
ok('trial filters to 2 C-Suite rows', trialPeople.length === 2)
ok('starter keeps all 3 rows', filterPeopleByDepartment(people, getPeopleDepartmentFilter(starter)).length === 3)

console.log('\n3. Seed portfolio exclusion (defaultApprovalPortfolio.json)')
const seed = getSeedPortfolioIdSets()
ok('2 seed accounts', seed.accountIds.size === 2)
ok('4 seed sites', seed.siteIds.size === 4)

const seedAccountId = [...seed.accountIds][0]
const seedSiteId = [...seed.siteIds][0]
const teamAccounts = [seedAccountId, seedAccountId, 'new-account-uuid']
const teamSites = [seedSiteId, seedSiteId, seedSiteId, 'new-site-uuid']
ok('user account count = 1 when one non-seed', countUserAdded(teamAccounts, seed.accountIds) === 1)
ok('user facility count = 1 when one non-seed', countUserAdded(teamSites, seed.siteIds) === 1)
ok('isSeedAccount helper', isSeedAccount(seedAccountId) && !isSeedAccount('new-account-uuid'))
ok('isSeedSite helper', isSeedSite(seedSiteId) && !isSeedSite('new-site-uuid'))

console.log('\n4. FIFO processing slots — trial accounts')
const accountLinks = [
  { resourceId: 'acct-a', created_at: '2026-01-01T00:00:00Z', id: 1 },
  { resourceId: 'acct-b', created_at: '2026-01-02T00:00:00Z', id: 2 },
  { resourceId: 'acct-c', created_at: '2026-01-03T00:00:00Z', id: 3 },
]
const eligibleAccounts = computeEligibleIds(accountLinks, 1)
ok('trial processes only oldest account', eligibleAccounts.size === 1 && eligibleAccounts.has('acct-a'))
ok('second account is queued', !eligibleAccounts.has('acct-b'))
ok('queued count = 2 when 3 added and limit 1', countQueued(3, 1) === 2)

console.log('\n5. FIFO processing slots — trial facilities')
const siteLinks = sortLinksByFifo([
  { resourceId: 'site-1', created_at: '2026-01-05T00:00:00Z', id: 3 },
  { resourceId: 'site-2', created_at: '2026-01-01T00:00:00Z', id: 1 },
  { resourceId: 'site-3', created_at: '2026-01-03T00:00:00Z', id: 2 },
  { resourceId: 'site-4', created_at: '2026-01-02T00:00:00Z', id: 4 },
  { resourceId: 'site-5', created_at: '2026-01-04T00:00:00Z', id: 5 },
  { resourceId: 'site-6', created_at: '2026-01-06T00:00:00Z', id: 6 },
])
const eligibleSites = computeEligibleIds(siteLinks, 5)
ok('FIFO sort picks site-2 first', siteLinks[0].resourceId === 'site-2')
ok('trial allows 5 processed sites when 6 linked', eligibleSites.size === 5 && !eligibleSites.has('site-6'))
ok('6th site would queue', countQueued(6, 5) === 1)

console.log('\n6. Seed always eligible; starter limits')
const eligibility = buildProcessingEligibilityFromLinks({
  teamId: 'test-team',
  limits: trial.limits,
  applyLimits: true,
  links: {
    accounts: [
      { accountId: seedAccountId, created_at: '2026-01-01T00:00:00Z', id: 1 },
      { accountId: 'user-1', created_at: '2026-01-02T00:00:00Z', id: 2 },
      { accountId: 'user-2', created_at: '2026-01-03T00:00:00Z', id: 3 },
    ],
    sites: [
      { siteId: seedSiteId, accountId: seedAccountId, created_at: '2026-01-01T00:00:00Z', id: 1 },
      { siteId: 'user-site-1', accountId: 'user-1', created_at: '2026-01-02T00:00:00Z', id: 2 },
    ],
  },
  seed,
})
ok('seed account always eligible', isAccountEligibleForProcessing(seedAccountId, eligibility))
ok('first user account eligible', isAccountEligibleForProcessing('user-1', eligibility))
ok('second user account queued', !isAccountEligibleForProcessing('user-2', eligibility))
ok('seed site always eligible', isSiteEligibleForProcessing(seedSiteId, eligibility))
ok('user site eligible within limit', isSiteEligibleForProcessing('user-site-1', eligibility))

console.log('\n7. canAddMore — solutions (hard cap)')
ok('trial allows 1 solution', canAddMore(0, 1, trial.limits.solutions))
ok('trial rejects 2 solutions', !canAddMore(0, 2, trial.limits.solutions))
ok('starter allows 1 solution', canAddMore(0, 1, starter.limits.solutions))
ok('starter rejects 2 solutions', !canAddMore(0, 2, starter.limits.solutions))

console.log('\n8. plan_overrides — internal / exempt team pattern')
const unlimited = mergeEntitlements(trial, {
  limits: { user_accounts: null, user_facilities: null, solutions: null },
  features: { people_departments: 'all' },
})
ok('null processing limits → all user links eligible', computeEligibleIds(accountLinks, unlimited.limits.user_accounts).size === 3)
ok('override people → all departments', getPeopleDepartmentFilter(unlimited) === null)

console.log('\n9. Trial expiry')
const future = new Date(Date.now() + 7 * 86_400_000).toISOString()
const past = new Date(Date.now() - 86_400_000).toISOString()
ok('starter → not applicable', getTrialStatus({ planId: 'starter', trialEndsAt: past }).kind === 'not_applicable')
ok('trial active with future end', getTrialStatus({ planId: 'trial', trialEndsAt: future }).kind === 'active')
ok('trial expired with past end', getTrialStatus({ planId: 'trial', trialEndsAt: past }).kind === 'expired')
ok('trial null end → open-ended active', getTrialStatus({ planId: 'trial', trialEndsAt: null }).openEnded === true)
ok(
  'isTrialExpired helper',
  !isTrialExpired({ planId: 'trial', trialEndsAt: future }) &&
    isTrialExpired({ planId: 'trial', trialEndsAt: past }),
)

console.log('\n10. Integrations flags')
ok('trial: CRM off', !trial.features.integrations.crm)
ok('trial: list building off', !trial.features.integrations.account_list_building)
ok('starter: list building on', starter.features.integrations.account_list_building)
ok('starter: CRM still off', !starter.features.integrations.crm)

console.log(`\n=== Results: ${passed} passed, ${failed} failed ===\n`)
if (failed > 0) process.exit(1)
