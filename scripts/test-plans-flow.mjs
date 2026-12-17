/**
 * Integrated plan flow tests (pure logic, no Supabase).
 * Run: node scripts/test-plans-flow.mjs
 */

import catalog from '../frontend/src/plans/catalog.json' with { type: 'json' }
import { mergeEntitlements, canAddMore } from '../frontend/src/plans/mergeEntitlements.js'
import {
  buildProcessingEligibilityFromLinks,
  isAccountEligibleForProcessing,
  isFacilityPlanQueued,
  isFacilityProcessingEligible,
  isSiteEligibleForProcessing,
  normalizeFacilitySiteId,
} from '../frontend/src/plans/processingSlots.js'
import {
  filterPeopleByDepartment,
  filterPeopleForPlan,
  getPeopleDepartmentFilter,
} from '../frontend/src/plans/peopleFilter.js'
import { getSeedPortfolioIdSets } from '../frontend/src/plans/seedPortfolio.js'
import { getTrialStatus, isTrialExpired } from '../frontend/src/plans/trialExpiry.js'
const trial = catalog.plans.find((p) => p.plan_id === 'trial').entitlements
const starter = catalog.plans.find((p) => p.plan_id === 'starter').entitlements
const seed = getSeedPortfolioIdSets()
const seedAccount = [...seed.accountIds][0]
const seedSite = [...seed.siteIds][0]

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

function makeAccountLink(id, day) {
  return { accountId: id, created_at: `2026-01-${String(day).padStart(2, '0')}T00:00:00Z`, id: day }
}

function makeSiteLink(id, accountId, day) {
  return { siteId: id, accountId, created_at: `2026-01-${String(day).padStart(2, '0')}T00:00:00Z`, id: day }
}

console.log('\n=== Plan flow integration tests ===\n')

console.log('Flow 1: New signup → trial team defaults')
ok('default plan is trial in catalog', catalog.plans.some((p) => p.plan_id === 'trial'))
ok('trial has 14 trial_days in catalog', catalog.plans.find((p) => p.plan_id === 'trial').trial_days === 14)
ok('trial people = C-Suite', getPeopleDepartmentFilter(trial)?.[0] === 'C-Suite')

console.log('\nFlow 2: Unlimited adds, FIFO processing (trial 1 account / 5 sites)')
const trialLinks = {
  accounts: [
    makeAccountLink(seedAccount, 1),
    makeAccountLink('user-acct-1', 2),
    makeAccountLink('user-acct-2', 3),
    makeAccountLink('user-acct-3', 4),
  ],
  sites: [
    makeSiteLink(seedSite, seedAccount, 1),
    ...Array.from({ length: 6 }, (_, i) => makeSiteLink(`user-site-${i + 1}`, 'user-acct-1', i + 2)),
  ],
}
const trialEligibility = buildProcessingEligibilityFromLinks({
  limits: trial.limits,
  links: trialLinks,
  seed,
  applyLimits: true,
})
ok('seed account always eligible', isAccountEligibleForProcessing(seedAccount, trialEligibility))
ok('only oldest user account eligible', isAccountEligibleForProcessing('user-acct-1', trialEligibility))
ok('2nd user account queued', !isAccountEligibleForProcessing('user-acct-2', trialEligibility))
ok('3rd user account queued', !isAccountEligibleForProcessing('user-acct-3', trialEligibility))
ok('5 user sites eligible', trialEligibility.usage.processed_user_facilities === 5)
ok('6th user site queued', !isSiteEligibleForProcessing('user-site-6', trialEligibility))
ok('total linked > processed (unlimited adds)', trialEligibility.usage.user_accounts === 3)

console.log('\nFlow 3: Starter upgrade → higher processing caps')
const starterEligibility = buildProcessingEligibilityFromLinks({
  limits: starter.limits,
  links: trialLinks,
  seed,
  applyLimits: true,
})
ok('starter processes 3 user accounts', starterEligibility.usage.processed_user_accounts === 3)
ok('starter processes all 6 user sites', starterEligibility.usage.processed_user_facilities === 6)

console.log('\nFlow 4: Trial expiry login gate')
const future = new Date(Date.now() + 7 * 86_400_000).toISOString()
const past = new Date(Date.now() - 86_400_000).toISOString()
ok('active trial → app allowed', !isTrialExpired({ planId: 'trial', trialEndsAt: future }))
ok('expired trial → app blocked', isTrialExpired({ planId: 'trial', trialEndsAt: past }))
ok('starter ignores trial_ends_at', getTrialStatus({ planId: 'starter', trialEndsAt: past }).kind === 'not_applicable')

console.log('\nFlow 5: People Sense — trial C-Suite everywhere')
const people = [
  { name: 'CEO', department: 'C-Suite', accountId: 'a1' },
  { name: 'Ops', department: 'Operations', accountId: 'a1' },
  { name: 'CFO', department: 'C-Suite', accountId: 'a1' },
]
const trialPeople = filterPeopleByDepartment(people, getPeopleDepartmentFilter(trial))
const starterPeople = filterPeopleByDepartment(people, getPeopleDepartmentFilter(starter))
ok('trial directory/cohort shows 2 C-Suite', trialPeople.length === 2)
ok('starter shows all 3', starterPeople.length === 3)

const queuedPlan = {
  peopleDepartmentFilter: getPeopleDepartmentFilter(trial),
  processing: {
    applyLimits: true,
    eligibleAccountIds: ['a1'],
  },
  seedPortfolio: { accountIds: [], siteIds: [] },
}
const fifoPeople = [
  { name: 'CEO', department: 'C-Suite', accountId: 'a1' },
  { name: 'Queued CEO', department: 'C-Suite', accountId: 'a2' },
]
ok(
  'queued account hides people even if C-Suite',
  filterPeopleForPlan(fifoPeople, queuedPlan).length === 1,
)

console.log('\nFlow 6: Solutions hard cap (not FIFO)')
ok('trial allows saving 1 solution', canAddMore(0, 1, trial.limits.solutions))
ok('trial blocks 2 solutions on save', !canAddMore(0, 2, trial.limits.solutions))
ok('starter allows 1 solution', canAddMore(0, 1, starter.limits.solutions))
ok('starter rejects 2 solutions', !canAddMore(0, 2, starter.limits.solutions))

console.log('\nFlow 7: plan_overrides exempt team (ops-only)')
const exempt = mergeEntitlements(trial, {
  limits: { user_accounts: null, user_facilities: null },
  features: { people_departments: 'all' },
})
const exemptEligibility = buildProcessingEligibilityFromLinks({
  limits: exempt.limits,
  links: trialLinks,
  seed,
  applyLimits: true,
})
ok('override → all departments', getPeopleDepartmentFilter(exempt) === null)
ok('override → all 3 user accounts process', exemptEligibility.usage.processed_user_accounts === 3)
ok('override → all 6 user sites process', exemptEligibility.usage.processed_user_facilities === 6)

console.log('\nFlow 8: Processing limits before onboarding (not applied)')
const preOnboarding = buildProcessingEligibilityFromLinks({
  limits: trial.limits,
  links: trialLinks,
  seed,
  applyLimits: false,
})
ok('before onboarding all user accounts eligible', preOnboarding.eligibleAccountIds.size === 3)
ok('before onboarding all user sites eligible', preOnboarding.eligibleSiteIds.size === 6)

console.log('\nFlow 9: Facility ICP gate (account + site FIFO)')
ok(
  'queued account blocks facility processing even when site slot is eligible',
  isFacilityPlanQueued('user-acct-2', 'user-site-1', trialEligibility),
)
ok(
  'eligible account + site passes facility processing gate',
  isFacilityProcessingEligible('user-acct-1', 'user-site-1', trialEligibility),
)
ok(
  'queued site blocks facility processing',
  !isFacilityProcessingEligible('user-acct-1', 'user-site-6', trialEligibility),
)
ok(
  'normalizeFacilitySiteId strips account prefix from row key',
  normalizeFacilitySiteId('user-acct-1:user-site-2') === 'user-site-2',
)

console.log(`\n=== Results: ${passed} passed, ${failed} failed ===\n`)
if (failed > 0) process.exit(1)
