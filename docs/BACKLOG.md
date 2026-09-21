# Automatisor backlog

Single source of truth for deferred work. Update this file when items are added, completed, or reprioritized.

**Last updated:** 2026-09-21 (G4 added)

---

## Plans & billing

| ID | Item | Notes | Status |
|----|------|-------|--------|
| P1 | Stripe checkout + subscription | **Deferred** — do after core plan polish; wire `TrialExpiredPage` + in-app upgrade CTAs | pending |
| P2 | Stripe webhooks → plan change | On `plan_id` → `starter`, call `backfillQueuedPortfolioProcessing(teamId)` | pending — blocked by P1 |
| P3 | Delete/archive portfolio rows | No delete UX yet | pending |
| P4 | FIFO slot recycling on delete | When a **processed** account/site is removed, auto-promote next queued row (FIFO) | pending — depends on P3 |

---

## Plans & product gaps

| ID | Item | Notes | Status |
|----|------|-------|--------|
| G2 | Catalog vs DB entitlements drift | `src/plans/catalog.json` vs `plans` table — treat DB as runtime source; keep catalog as reference doc | pending |
| G3 | Manual plan UI matrix | Walkthrough: unlimited adds, FIFO, trial expiry, backfill | pending |
| G4 | Trial expiry — Auth + API enforcement | Today: Supabase sign-in succeeds; `App.jsx` plan gate shows `TrialExpiredPage` when `plan_id=trial` and `trial_ends_at` passed (`trialExpiry.js`). Gaps: no Auth hook / post-login RPC deny, no RLS or server-side block, plan gate **fail-open** on `getTeamPlanContext` error. Add defense in depth so expired teams cannot use product (including direct API). | pending |

---

## Features (entitlements in catalog — gate when feature ships)

Keep flags in `plans` / `catalog.json` today. When each feature is built, enforce via `hasIntegration()` or feature checks at entry points.

| ID | Item | Notes | Status |
|----|------|-------|--------|
| F1 | Discover (geo) | `discover_geo` in catalog; enable gate when geo Discover UI exists | pending |
| F2 | CRM integration | `integrations.crm`; enable when CRM pull/sync ships | pending |
| F3 | List building integration | Starter entitlement; gate when feature ships | pending |
| F4 | Email automation integration | Starter entitlement; gate when feature ships | pending |
| F5 | LinkedIn automation integration | Starter entitlement; gate when feature ships | pending |
| F6 | Call automation integration | Off on all plans; gate when feature ships | pending |

---

## Infrastructure & ops

| ID | Item | Notes | Status |
|----|------|-------|--------|
| O2 | Trial ends backfill | User will run `migrate_plans_trial_ends_backfill.sql` when ready | pending — manual |

### Team exempt / custom entitlements (ops-only)

Set `automatisor_team.plan_overrides` in Supabase — **no app code required**. Merged in `resolveTeamPlan.js` via `mergeEntitlements()`.

Example (unlimited processing + all People departments):

```json
{
  "limits": {
    "user_accounts": null,
    "user_facilities": null,
    "solutions": null
  },
  "features": {
    "people_departments": "all"
  }
}
```

`null` limits = unlimited for that dimension.

---

## Completed (reference)

| ID | Item | Completed |
|----|------|-----------|
| C1 | Team-scoped plans (`trial` / `starter`) + entitlements | 2026-03 |
| C2 | Unlimited adds + FIFO processing slots | 2026-03 |
| C3 | Trial expiry hard login block (`TrialExpiredPage`) | 2026-03 |
| C4 | Upgrade auto-backfill on login / onboarding complete | 2026-03 |
| C5 | Plan matrix tests (`npm run test:plans-matrix`) | 2026-03 |
| C6 | FIFO link migration (`migrate_portfolio_link_created_at.sql`) | 2026-03 |
| C7 | Team exempt via `plan_overrides` (ops-only, no code) | 2026-03 |
| C8 | `listProjectPeople()` + ICP matching people plan filter | 2026-03 |
| C9 | Profile plan summary (plan, trial, people scope, processing) | 2026-03 |
| C10 | Remove dead `src/lib/freeTrial.js` | 2026-03 |

---

## How to add items

1. Pick a category (or add a new `##` section).
2. Append a row with a unique ID prefix: `P` plans/billing, `G` gaps, `F` features, `O` ops.
3. Set status: `pending`, `in_progress`, `blocked`, or move to **Completed**.
4. Bump **Last updated** at the top.
