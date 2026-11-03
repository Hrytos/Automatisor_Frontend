# Onboarding — production architecture (finalized)

First-login setup wizard: vendor research → fit profile → ICP segments → Qualify Q&A → save → Qualify page.

**Status:** Full wizard in production — steps 1–4 in browser + Lambda proxy + ICP save. Port complete.

<!-- RETIRED: legacy/solution-finder/ was the pre-port dev harness. Logic now lives in src/services/onboarding/ and src/prompts/onboarding/. Kept on disk for reference only — do not run. -->

---

## Decisions (locked)

| Topic | Decision |
|-------|----------|
| **Trigger** | After password + policy setup on first login — not `?setup=1` (preview only) |
| **Completion flag** | `automatisor_user.onboarding_complete` (per user) |
| **New signups** | `onboarding_complete = false` via RPC + client insert |
| **Existing users** | First migration defaulted `true`; signup fix migration sets default `false` |
| **Wizard progress** | `sessionStorage` until completion (`src/lib/onboardingDraft.js`) |
| **Vendor domain** | `automatisor_org.company_domain` (same as signup) |
| **Team context** | `team_id` from `getTeamId()`, `user_id` from session |
| **Step 4 Q&A** | Real Qualify batch — one segment at a time, then rank all |
| **Finish** | Save ICP segments to `ABM_poc_icp`, mark user complete, land on **Qualify** |
| **Runtime** | Browser app + authenticated AI proxy — **not** a separate `localhost:5178` server in prod |

---

## Auth gate sequence (`App.jsx`)

```
1. Signup details              (name + company)
2. Password                    (auth.signUp; Supabase sends confirm email)
3. Slack notify                (edge: send-request-received-email — Slack only)
4. Confirm email link          (Supabase Auth → session at app origin)
5. Finish signup session       (after confirm: auto `accept_user_policies` when `signup_policies_ack` on `automatisor_user`; else policy screen — see `scripts/migrate_signup_policies_ack.sql`)
6. Legacy invite/recovery      (?setPassword=1 / invite|recovery — password setup only)
7. Onboarding wizard           (requires automatisor_user.email_verified; does not require access_enabled; intro Vimeo on first visit)
8. Access pending in-app       (banner + read-only shell until admin/Slack sets access_enabled — only after email_verified)
9. Org select                  (super admin only)
10. Main app                   (Qualify default via POST_LOGIN_NAV_ID)
```

Helper: `src/lib/onboarding.js` — `needsOnboarding()`, `isSetupPreview()`.

---

## Wizard steps → backend → persistence

| Step | UI component | Backend (production target) | Saves to |
|------|--------------|----------------------------|----------|
| 1 | `SetupStep1Solutions` | Vendor research + pick offering | Team solution profile (Settings) |
| 2 | `SetupStep2FitExamples` | Fit profile (goodFit / badFit) | Team solution profile |
| 3 | `SetupStep3IcpSegments` | ICP recommendations (≤4) | Wizard state → step 4 |
| 4 | `SetupStep4Discover` | Batch ambiguity → answer all → batch rank | `ABM_poc_icp` via `saveOrUpdateIcpSegmentByCriteria()` |

**Context for every call:** `getOnboardingContext()` in `src/api/onboarding.js`:

```javascript
{ userId, orgId, teamId, vendorDomain, companyName, firstName }
```

---

## Production hosting (not POC sidecar)

The main app already runs LLM work from the **browser** through `src/lib/openaiClient.js`:

| Environment | Path |
|-------------|------|
| Dev | Direct OpenAI (`VITE_OPENAI_API_KEY`) or Lambda (`VITE_OPENAI_PROXY=lambda`) |
| Prod | Lambda Function URL with user JWT (`VITE_OPENAI_PROXY=lambda`) |

Onboarding, Discover, fitment, and ICP scoring all use `src/lib/openaiClient.js` → Lambda (prod) or direct key (dev).

| Pipeline stage | Service | API |
|----------------|---------|-----|
| Step 1 — vendor research | `src/services/onboarding/research.js` | Responses + `web_search` via Lambda `/openai/responses` |
| Step 2 — fit profile | `src/services/onboarding/fit.js` | Responses + `web_search` |
| Step 3 — ICP segments | `src/services/onboarding/icpRecommend.js` | Chat Completions via `/openai/chat` |
| Step 4 — Discover batch | `src/services/onboarding/discoverBatch.js` → `icpPipeline.js` | Chat Completions via `/openai/chat` |

<!--
RETIRED — pre-port plan (solution-finder sidecar):
Port legacy/solution-finder/lib/* into src/services/onboarding/ …
legacy/solution-finder/ local dev harness on localhost:5178 …
-->

---

## Discover corpus

On approval, `seedTeamPortfolio(team_id)` links the default onboarding accounts/sites (same 3 sites as the harness test corpus).

Ranking during onboarding uses **`loadTeamCorpus()`** in `src/services/icpPipeline.js` (team portfolio + Supabase research).

---

## Database

Run in Supabase (in order):

```bash
scripts/migrate_onboarding_complete.sql   # add column (existing users default true)
scripts/migrate_onboarding_signup_fix.sql # RPC fix + default false + backfill pending signups
```

Column: `automatisor_user.onboarding_complete boolean NOT NULL DEFAULT false`.

Complete wizard: `markOnboardingComplete()` in `src/lib/abmUser.js` — only after step 4 saves ICP segments.

### Signup RPC (`submit_signup_request`)

New users are created **before** they have a Supabase Auth session (signup form runs as `anon`).

| Step | What happens |
|------|----------------|
| 1 | User submits signup form → browser calls `submitSignupRequest()` in `src/api/signup.js` |
| 2 | Client calls **`submit_signup_request` RPC** (SECURITY DEFINER) — runs in Postgres with elevated privileges |
| 3 | RPC finds or creates `automatisor_org` by company domain, inserts `automatisor_user` with `access_enabled=false`, `user_verified=false`, **`onboarding_complete=false`** |
| 4 | User clicks email confirm link → Auth session exists → password + policy setup |
| 5 | Admin approves → `approveSignupRequest()` sets `access_enabled=true`, **`onboarding_complete=false`** (safety net), creates team |
| 6 | User logs in → wizard if `onboarding_complete=false` → step 4 save → `markOnboardingComplete()` |

Why RPC instead of a direct client insert? RLS blocks anonymous inserts on `automatisor_user`; the RPC is trusted server-side logic that also dedupes by email and joins existing orgs by domain.

Client fallback insert (when RPC fails) also sets `onboarding_complete: false` in `signup.js`.

### Wizard progress (browser session)

While `onboarding_complete=false`, draft progress is stored in **`sessionStorage`** per user (`src/lib/onboardingDraft.js`): current step, research/fit/segments, and step 4 Discover state. Back navigation and refresh within the same tab do not restart completed steps. Cleared on wizard completion.

---

## File map

```
src/
  SetupWizardScreen.jsx           Wizard shell (nav + steps)
  SetupWizardPage.jsx             Step router
  SetupStep1Solutions.jsx         Step 1 — vendor research
  SetupStep2FitExamples.jsx       Step 2 — fit profile
  SetupStep3IcpSegments.jsx       Step 3 — ICP recommendations
  SetupStep4Discover.jsx          Step 4 — Discover Q&A + rank + save
  services/onboarding/            research, fit, icpRecommend, discoverBatch, persist
  prompts/onboarding/             find-offerings, fit-profile, icp-recommendations
  prompts/icp/                    ambiguity, conflicts, synthesize, rank
  lib/onboarding.js               Gate helpers
  lib/onboardingDraft.js          Session draft persistence
  lib/openaiClient.js             Lambda / direct OpenAI
  api/onboarding.js               Domain + session context
  lib/abmUser.js                  markOnboardingComplete()
  services/icpPipeline.js         Shared Discover pipeline (onboarding + Discover page)

legacy/lambda/openai-chat/             Thin proxy: /openai/chat + /openai/responses
docs/ONBOARDING.md                This document
scripts/migrate_onboarding_complete.sql
scripts/smoke-onboarding.mjs      Pre-deploy smoke test (node scripts/smoke-onboarding.mjs)

# legacy/solution-finder/  RETIRED — archived dev harness, not used by prod build
```

---

## Implementation phases

| Phase | Work | Status |
|-------|------|--------|
| **0** | Merge Setup UI from `ui-dev`, CSS, App gate | Done |
| **1** | `onboarding_complete` column + signup insert | Done |
| **2** | Wire steps 2–3 via onboarding API proxy | Done |
| **3** | Batch Discover in browser + save to `ABM_poc_icp` | Done |
| **4** | Wire step 1 research via Lambda `/openai/responses` | Done |
| **5** | Deploy Lambda proxy + Amplify env (`VITE_OPENAI_PROXY=lambda`) | Done |

---

## Dev preview

- **Real gate:** sign in as user with `onboarding_complete = false`
- **Preview:** `http://localhost:5173/?setup=1` (requires signed-in session; skips completion check)

### Local dev (single terminal)

```bash
npm run dev   # http://localhost:5173/?setup=1
```

Set in `.env.local`:

```bash
VITE_OPENAI_PROXY=lambda          # or direct for local key-only testing
VITE_OPENAI_LAMBDA_URL=https://…lambda-url…/on.aws/openai/chat
```

All wizard steps run in the browser — no sidecar server.

<!--
RETIRED — two-terminal harness (solution-finder on :5178):
cd legacy/solution-finder && npm start
VITE_ONBOARDING_API=http://localhost:5178
-->
