> **Superseded.** The frontend stays React + Vite. See [migration/FASTAPI_MIGRATION_PLAN.md](migration/FASTAPI_MIGRATION_PLAN.md).

# Next.js + FastAPI migration plan

This plan moves Automatisor from a Vite single-page app plus one-off Supabase edge functions and an OpenAI Lambda into two apps:

- **frontend/** — Next.js (App Router, TypeScript). Pages, auth gates, and the shell. It does not call OpenAI and it does not hold the service-role key.
- **backend/** — FastAPI on a long-running container. Signup side effects, Slack, and every LLM pipeline.

Supabase stays the database and the login system. Row-level security stays on for data the browser is allowed to read and write.

The current app keeps shipping until each phase below is cut over. Do not rewrite the UI and the pipelines in one change.

---

## 1. Target shape

```text
Browser
  |
  |  https://<app>
  v
Next.js  (standalone Node container)
  |-- pages, layouts, middleware
  |-- Supabase Auth in the browser (anon key + user JWT)
  |-- Supabase reads/writes the user is allowed to make (RLS)
  |
  |  /api/v1/*   rewritten server-side, Authorization header forwarded
  v
FastAPI  (ECS, one service)
  |-- verifies the Supabase JWT
  |-- service-role key, OpenAI key, Slack, email secrets
  |-- pipelines and webhooks
  |
  v
Supabase Postgres + Auth
OpenAI
Slack / email
```

Rules:

1. The browser never sees `OPENAI_API_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, Slack secrets, or email secrets.
2. A new privileged or long-running job is a route and a module in FastAPI, not a new edge function or Lambda.
3. Lists, notes, settings, and other RLS-safe reads stay on the Supabase client in the browser. They do not go through FastAPI just to be proxied.
4. Anything that writes research, fitment, signals, ICP scores, or plan-gated processing goes through FastAPI once that pipeline has moved. The browser must not be able to invent those rows.
5. Jobs that can run for minutes return a job id. The page polls `GET /api/v1/jobs/{id}`. Closing the tab does not cancel the run.

---

## 2. Repository layout

```text
ABM_POC/
  frontend/                 Next.js app
  backend/                  FastAPI app
  supabase/                 migrations and Auth config only, after cutover
  scripts/                  one-off SQL and ops scripts (unchanged)
  docs/
```

The Vite app in the repo root stays until the Next app replaces it. New work lands in `frontend/` and `backend/`. Shared JSON that both sides need (default approval portfolio, plan catalog) lives in `shared/` and is imported by each app, so the two copies under `src/config` and `supabase/functions/_shared` go away.

### Deployment

| Piece | Host | Notes |
|---|---|---|
| Next.js | Node container, `output: 'standalone'` | One public origin. Dev is `next dev`. |
| FastAPI | ECS container | Not publicly required if Next rewrites `/api/v1` to it. Slack must be able to reach the webhook URL, so that one path is public. |
| Supabase | unchanged | Auth, Postgres, RLS. |
| Amplify | static hosting of the old Vite app until cutover | Retire with the Vite app. |

Secrets for FastAPI live in the task definition (Secrets Manager): `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `OPENAI_API_KEY`, Slack signing secret and bot token, email credentials. Next public env is only `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, and `NEXT_PUBLIC_SITE_URL`. `API_URL` is a server-only env used by the rewrite, not a `NEXT_PUBLIC_` variable.

---

## 3. Frontend structure

Next.js owns routing and the shell. Feature code sits next to the feature. Primitives used by every screen sit in one place.

```text
frontend/
  src/
    app/                          routes and layouts only
      layout.tsx                  root: fonts, QueryProvider, AuthProvider, toasters
      (public)/
        login/page.tsx
        signup/page.tsx
        confirm-email/page.tsx
        reset-password/page.tsx
        layout.tsx                auth shell, no sidebar
      (setup)/
        setup/page.tsx
        setup/video/page.tsx
        setup/[step]/page.tsx     steps 1–4
        layout.tsx                wizard frame, no main nav
      (app)/
        layout.tsx                session required, sidebar, banners
        qualify/page.tsx
        discover/page.tsx
        accounts/page.tsx
        people/page.tsx
        facilities/page.tsx
        facilities/[siteId]/page.tsx
        prospect/page.tsx
        prospect/[projectId]/page.tsx
        settings/page.tsx
        profile/page.tsx
        getting-started/page.tsx
        users/page.tsx            super-admin signup requests
        select-workspace/page.tsx
        trial-expired/page.tsx
    components/
      ui/                         primitives only
      shell/                      frame used by every signed-in page
      providers/
    features/                     one folder per product area
    lib/                          supabase, api client, gates, plans
    middleware.ts
```

A file belongs in exactly one of these layers:

| Layer | Holds | Does not hold |
|---|---|---|
| `app/` | `page.tsx`, `layout.tsx`, loading and error UI. A page imports one feature screen and passes route params. | Data fetching, OpenAI, Supabase queries, large JSX trees |
| `components/ui/` | Button, dialog, input, label, checkbox, alert, field, separator, card. The pieces already in `src/components/ui`. | Product concepts (accounts, ICP, facilities) |
| `components/shell/` | Sidebar, top bar, trial banner, access-pending banner, page spinner | Feature tables and panels |
| `components/providers/` | `QueryProvider`, `AuthProvider` | Feature state |
| `features/<name>/` | Screen, panels, modals, hooks, and the Supabase calls for that screen | Other features' screens |
| `lib/` | Supabase browser/server clients, API client, auth gates, plan math, analytics, shared types | JSX for a single page |

Ant Design stays for tables, spin, and form controls during the move. Do not restyle screens while moving them. Radix primitives already in `src/components/ui` stay the primitive set. A later pass can replace Ant Design; it is not part of this migration.

### 3.1 Global shell

`src/components/shell/` is the replacement for the frame currently built inside `App.jsx` and `NavigationPanel.jsx`.

| Component | Comes from | Behavior |
|---|---|---|
| `AppSidebar` | `NavigationPanel.jsx` | Same groups: Accounts, Facilities, People; Discover, Qualify, Prospect; Getting Started; Settings, Profile. Super-admin also sees Users. |
| `TrialPlanBanner` | `TrialPlanBanner.jsx` | Rendered by `(app)/layout.tsx` |
| `AccessPendingBanner` | `AccessPendingBanner.jsx` | Same |
| `AppSpinner` | `AppSpin.jsx` | Route-level loading |
| `AskDrawer` | `AskAutomatisorPanel.jsx`, `AskButton.jsx`, `AskTag.jsx` | Mounted once in the app layout. A feature opens it with a context payload. The drawer does not live inside each page. |

`(app)/layout.tsx` is a server component that loads the session and the `automatisor_user` row, then renders the sidebar around `{children}`. Client islands (`AppSidebar`, banners, Ask drawer) are marked `'use client'`.

The current `NavKeepAlive` mounts every page at once so tab switches feel instant. Next unmounts the page you leave. TanStack Query replaces that: each feature's list query uses a stable key (`['accounts', teamId]`, `['facilities', teamId]`) and a cache time long enough that switching nav does not refetch on every visit. Do not reintroduce a keep-alive that mounts every route.

### 3.2 Providers

| Provider | Responsibility |
|---|---|
| `QueryProvider` | One `QueryClient` for the app. Queries and mutations live in `features/*/hooks`. |
| `AuthProvider` | Supabase browser client, session, `onAuthStateChange`. Exposes `user`, `session`, `signOut`. Ignores `TOKEN_REFRESHED` for re-bootstrap, matching `mergeAuthSession` in `App.jsx`. |

Workspace and team id are not a third global store. `lib/workspace.ts` and `lib/team.ts` read the selected workspace and resolve `team_id` the way `workspaceContext.js` and `teamId.js` do today. Hooks call those functions. Super-admin org switch writes the selection and invalidates every query.

### 3.3 `lib/`

```text
lib/
  supabase/
    client.ts          browser client (anon key)
    server.ts          server client for layouts and middleware (cookies)
    middleware.ts      session refresh used by src/middleware.ts
  api/
    client.ts          fetch('/api/v1/...', { headers: { Authorization: Bearer <access_token> } })
    jobs.ts            startJob(), pollJob()
  auth/
    gates.ts           port of resolveRequiredPath, needsOnboarding, auth gates
  plans/               port of src/plans (catalog, entitlements, trial, slots)
  analytics.ts         PostHog
  crisp.ts
```

`lib/api/client.ts` is the only function feature code uses to reach FastAPI. It attaches the current Supabase access token, retries once after `refreshSession` on 401, and throws a typed error. Feature hooks do not call `fetch` against the API themselves.

### 3.4 Middleware and gates

`src/middleware.ts` runs on page routes, not on `/api/v1` (that traffic is rewritten to FastAPI).

| Check | Where | Redirect |
|---|---|---|
| No session | middleware | `/login` |
| Session on `/login` | middleware | continue; the app layout sends them onward |
| Password recovery | `(public)` layout | `/reset-password` |
| Email not verified | app layout | `/confirm-email` |
| Policies not accepted | app layout | `/signup` |
| Onboarding due | app layout | `/setup` |
| Super-admin, no workspace | app layout | `/select-workspace` |
| Trial expired | app layout | `/trial-expired` |
| Access pending, deep link | app layout | `/getting-started` (profile stays reachable) |

The decision function is the current `resolveRequiredPath` in `src/appRoutes.js`, moved to `lib/auth/gates.ts` and called from the app layout. Middleware only knows "is there a session?" so it does not duplicate the tenancy and plan rules.

Public paths that skip the session check: `/login`, `/signup`, `/confirm-email`, `/reset-password`, `/auth/callback`.

### 3.5 Routes

URLs stay the same so bookmarks and email links keep working.

| URL | Feature folder | Current screen |
|---|---|---|
| `/login`, `/signup`, `/confirm-email`, `/reset-password` | `features/auth` | `AuthPage.jsx` split by step. One shared `AuthShell`. |
| `/setup`, `/setup/video`, `/setup/1`–`/setup/4` | `features/setup` | `SetupWizardScreen`, `SetupIntroVideo`, `SetupStep1Solutions`–`SetupStep4Discover`, `SetupNavigationPanel` |
| `/select-workspace` | `features/workspace` | `OrgSelectPage.jsx` |
| `/trial-expired` | `features/billing` | `TrialExpiredPage.jsx` |
| `/getting-started` | `features/getting-started` | `GettingStartedPage.jsx` |
| `/qualify` | `features/qualify` | `DiscoverPage.jsx` (this is what the Qualify nav renders today) |
| `/discover` | `features/discover` | `GeoDiscoveryPage.jsx` |
| `/accounts` | `features/accounts` | `AccountsPage.jsx`, `AccountsTable.jsx` |
| `/people` | `features/people` | `PeoplePage.jsx` |
| `/facilities` | `features/facilities` | `FacilitiesPage.jsx` |
| `/facilities/[siteId]` | `features/facilities` | `FacilityResearchPage.jsx` |
| `/prospect` | `features/prospect` | cohort list inside `App.jsx` |
| `/prospect/[projectId]` | `features/prospect` | `ProspectPage.jsx` |
| `/settings` | `features/settings` | `SettingsPage.jsx` |
| `/profile` | `features/profile` | `ProfilePage.jsx` |
| `/users` | `features/signup-admin` | `SignupRequestsPage.jsx` |

`/` redirects to `/qualify`, or to `/getting-started` when access is pending. That redirect lives in `app/page.tsx`.

### 3.6 Feature folders

Each feature uses the same internal shape. Empty folders are omitted.

```text
features/accounts/
  accounts-screen.tsx       the page component
  components/               panels and modals used only here
  hooks/                    useAccounts(), mutations
  api.ts                    Supabase reads/writes for this feature
  types.ts
```

What moves where:

**auth** — `AuthPage.jsx`, `components/auth/auth-shell.jsx`, `legal/`. Steps (email, details, password, policies, confirm, reset) become components under `features/auth/components`. Policy copy stays in `features/auth/legal`. Signup side effects call the API (section 6), not `supabase.functions.invoke`.

**setup** — `SetupWizardScreen.jsx`, `SetupWizardPage.jsx`, `SetupIntroVideo.jsx`, `SetupStep1Solutions.jsx`, `SetupStep2FitExamples.jsx`, `SetupStep3IcpSegments.jsx`, `SetupStep4Discover.jsx`, `SetupIcpSegmentBox.jsx`, `SetupNavigationPanel.jsx`. Draft state stays in `sessionStorage` via a port of `onboardingDraft.js`. Step screens call `POST /api/v1/onboarding/...` and poll a job. They do not import an OpenAI client.

**qualify** — `DiscoverPage.jsx`, `EditCohortPanel.jsx`, `NewCohortModal.jsx`, `SyncedCohortModal.jsx`, ICP panels used on this screen (`AccountIcpFitPanel` when only Qualify uses it; otherwise `components/` if shared). Chat for this page goes through the Ask drawer with qualify context.

**discover** — `GeoDiscoveryPage.jsx`, `GoogleAddressPicker.jsx`, discovery session UI. Map and places UI stay here. Place search and ranking calls go to `/api/v1/discovery/...`.

**accounts** — `AccountsPage.jsx`, `AccountsTable.jsx`, `AddAccountModal.jsx`, `AccountLevelSignalsPanel.jsx`, `PortfolioMetricCell.jsx`, `FitCountBars.jsx`, `PeopleCountCell.jsx`. Table data is a Supabase query in `features/accounts/api.ts`. "Run research" calls `POST /api/v1/research/accounts/{id}`.

**facilities** — `FacilitiesPage.jsx`, `FacilitiesPanel.jsx`, `FacilityResearchPage.jsx`, `AddFacilityPanel.jsx`, `FacilityLevelSignalsPanel.jsx`, `ShareFacilityModal.jsx`. Directory list stays a Supabase read. Research actions are jobs.

**people** — `PeoplePage.jsx`, `PeoplePanel.jsx`, `AddPeopleModal.jsx`. Stays a Supabase-backed screen unless a people action starts an LLM job, in which case that action is a job route.

**prospect** — `ProspectPage.jsx`, `CampaignCard.jsx`, `SequenceTimeline.jsx`, `EngagementPanel.jsx`. Campaign generation is `POST /api/v1/campaigns/...` (a job). Reading saved campaigns stays Supabase.

**settings** — `SettingsPage.jsx`, solution profile editors. Saving the solution profile stays Supabase. Regenerating it is an onboarding-style job.

**profile** — `ProfilePage.jsx`. Supabase only.

**signup-admin** — `SignupRequestsPage.jsx`. Approve and resend-email call `/api/v1/signup/...`. The list of requests can stay a Supabase read restricted to super-admins by RLS, or move server-side if RLS is not enough. Prefer the API for approve, because approval uses the service role today.

**getting-started** — `GettingStartedPage.jsx`. No API.

**workspace** — `OrgSelectPage.jsx`.

**Shared product components** (used by more than one feature) live in `frontend/src/components/product/`:

| Component | Used by |
|---|---|
| `NotesPanel` | accounts, facilities, prospect |
| `EditPanel` | several drawers |
| `SignalsInsightsIcon` | tables |
| `AskButton` / `AskTag` | any screen that opens the drawer |

If a panel is only imported by one feature after the split, it stays in that feature. Do not create a shared folder "just in case."

### 3.7 How a screen talks to data

Two clients, and a screen picks per call:

```text
RLS-safe read or write     features/<name>/api.ts  ->  lib/supabase/client.ts
Job, secret, or webhook    features/<name>/hooks   ->  lib/api/client.ts  ->  /api/v1
```

Example, accounts:

1. `useAccounts(teamId)` queries Supabase for the portfolio rows and caches them.
2. "Research account" calls `startJob('/api/v1/research/accounts/{id}')`.
3. The hook polls until `status` is `succeeded` or `failed`, then invalidates `['accounts', teamId]`.
4. The table re-renders from the Supabase read. It does not trust the job payload as the source of the row.

---

## 4. Backend structure

```text
backend/
  app/
    main.py                     FastAPI app, CORS only if a non-Next client needs it
    core/
      config.py                 settings from env
      auth.py                   get_current_user, require_super_admin
      supabase.py               anon client (user JWT) and service-role client
      errors.py
    api/
      router.py                 mounts /api/v1
      v1/
        health.py
        jobs.py                 GET /jobs/{id}
        signup.py
        webhooks/
          slack.py              Slack calls this directly
        onboarding.py
        discovery.py
        research.py
        icp.py
        ask.py
        campaigns.py
    domain/                     the ported logic, no HTTP types
      signup/
      onboarding/
      discovery/
      research/
      icp/
      ask/
      campaigns/
      prompts/                  markdown moved out of the frontend bundle
    jobs/
      store.py                  job row in Postgres
      runner.py                 runs a job in-process (background task)
    db/
      models.py                 only if we add tables; existing tables stay in Supabase
  tests/
  Dockerfile
  pyproject.toml
```

HTTP modules in `api/v1` parse the request, call `domain/`, and return a job or a small JSON body. Domain modules do not import FastAPI. That split is what makes the pipelines testable without the server.

### 4.1 Auth dependency

Every route except `/api/v1/health` and `/api/v1/webhooks/slack` depends on `get_current_user`:

1. Read `Authorization: Bearer <jwt>`.
2. `GET {SUPABASE_URL}/auth/v1/user` with the anon key and that JWT (the check the Lambda does today).
3. Load `automatisor_user` with the service role.
4. Reject if there is no row, email is unverified, or access is disabled (admin routes use `require_super_admin` instead of the access check).

The service-role client is constructed in `core/supabase.py` and passed into domain code. Route handlers do not create clients.

### 4.2 Jobs

Table `api_job` (new migration):

| Column | Purpose |
|---|---|
| `id` | uuid |
| `team_id`, `user_id` | owner |
| `kind` | `onboarding.research`, `research.account`, `discovery.turn`, … |
| `status` | `queued`, `running`, `succeeded`, `failed` |
| `payload` | input json |
| `result` | output json, or error message |
| `created_at`, `updated_at` | |

`POST` handlers insert the row, schedule `runner.run(id)`, and return `{ id, status }`. `GET /api/v1/jobs/{id}` returns the row only when `user_id` matches the caller (super-admin can read signup jobs they started).

The first version runs jobs as FastAPI background tasks inside the same container. That is enough for one container and matches the current "user clicked, work happens now" behavior. A queue (SQS or a `SELECT … FOR UPDATE SKIP LOCKED` worker) is a later change if a deploy starts killing in-flight jobs. Do not add the queue in the first cut.

The runner writes domain results to the existing Supabase tables (research rows, ICP rows, campaigns). The job `result` is a summary for the spinner, not a second copy of the portfolio.

### 4.3 Prompts

Markdown under `src/prompts/` moves to `backend/app/domain/prompts/`. The Next bundle must not contain those files after the pipeline that uses them has moved.

---

## 5. Section-by-section behavior

### 5.1 Auth and signup

Today `src/api/signup.js` calls four edge functions, and `src/lib/abmUser.js` calls a fifth. Supabase Auth itself (sign up, confirm email, reset password) stays in the browser. Only the side effects move.

| Current call | New call | Who |
|---|---|---|
| `signUp` / `signIn` / `resetPassword` | unchanged, Supabase Auth from `features/auth` | browser |
| `send-request-received-email` | `POST /api/v1/signup/notify` | browser after sign-up, with the new session |
| `provision-signup-team` | `POST /api/v1/signup/provision-team` | browser once per user, same as `provisionSignupTeamOnce` |
| `approve-signup-request` | `POST /api/v1/signup/requests/{userId}/approve` | super-admin UI |
| `send-approval-email` | `POST /api/v1/signup/requests/{userId}/approval-email` | super-admin UI |
| `refresh-signup-slack-card` | `POST /api/v1/signup/slack-card/refresh` | browser after the user row changes |
| Slack button → `slack-signup-interactivity` | `POST /api/v1/webhooks/slack` | Slack, no user JWT |

`provision-team` keeps the current rule: caller JWT, then service role to create the team, seed the portfolio, and set the claim. The seed JSON comes from `shared/defaultApprovalPortfolio.json`.

Approve keeps `approveSignupCore` behavior: super-admin check, set `access_enabled`, send email, update the Slack card. Port that module to `domain/signup/` rather than re-deriving it.

### 5.2 Setup wizard

| Step | UI | API | Writes |
|---|---|---|---|
| Video | `features/setup` | none | |
| 1 Solutions | same | `POST /api/v1/onboarding/research` | team solution profile, via the job |
| 2 Fit examples | same | `POST /api/v1/onboarding/fit` | solution profile |
| 3 ICP segments | same | `POST /api/v1/onboarding/icp` | wizard draft until step 4 |
| 4 Discover | same | `POST /api/v1/onboarding/discover` | `ABM_poc_icp` |
| Finish | same | `POST /api/v1/onboarding/complete` | `onboarding_complete` on the user |

The browser still holds the in-progress draft in `sessionStorage` so a refresh mid-wizard does not lose answers. Completed output is only what the job persisted.

Source to port: `src/services/onboarding/*`, `src/services/icpPipeline.js` (the part step 4 uses), prompts for those steps.

### 5.3 Qualify

Qualify is the ICP / cohort workspace (`DiscoverPage.jsx`). Reading cohorts, segments, and fit counts stays Supabase. These actions become jobs:

| Action | Route | Domain source |
|---|---|---|
| Recommend or edit segments with the model | `POST /api/v1/icp/recommend` | `icpSegments.js`, `icpRecommend.js` |
| Rank / match an account | `POST /api/v1/icp/match` | `icpPipeline.js` |
| Ask on this page | `POST /api/v1/ask` with `surface=qualify` | `askAutomatisorChat.js`, `api/icpAskContext.js` context built on the server |

Context builders (`icpAskContext.js`) move to the backend so the prompt is assembled where the key is. The client sends ids (segment id, account id), not a pre-built prompt.

### 5.4 Discover

`GeoDiscoveryPage.jsx` stays a client screen (map, address picker, session transcript). Each turn is a job or, if the turn must stream, a single `POST /api/v1/discovery/turn` that streams the assistant text and then persists the session.

| Piece | Where it ends up |
|---|---|
| `services/discovery/places.js`, `nearby.js`, `area.js` | `domain/discovery/` (Google keys stay server-side) |
| `intent.js`, `relevance.js`, `chat.js`, `runTurn.js`, `prompts.js` | `domain/discovery/` |
| `api/discoveryChat.js`, `api/discoveryPortfolio.js` | session persistence called by the domain layer |
| `lib/googleMaps.js`, `GoogleAddressPicker.jsx` | stay in `features/discover` if the browser Maps key is referrer-restricted. Server key is separate and only the backend has it. |

### 5.5 Accounts, facilities, research

The tables stay client queries. The pipeline in `researchPipeline.js` and `facilityResearch.js` moves as a whole, because fitment, signals, insights, and ICP match call each other.

| Job kind | Starts from | Domain source |
|---|---|---|
| `research.account` | Accounts row action | `processPendingAccountPipelines` and the account half of `researchPipeline.js` |
| `research.site` | Facility row or facility page | `processSitePipeline`, `processRunningSitePipelines` |
| `research.fitment` | backfill | `fitment.js`, `processPendingFitmentSites` |
| `research.signals` | backfill | `signalExtraction.js` |
| `research.insights` | backfill | `insightExtraction.js` |

Plan limits (`src/plans/processingSlots.js`, `processingEligibility.js`) are enforced inside the runner before any OpenAI call. The UI can still read `getTeamPlanContext` to disable buttons, but the backend is the check that counts.

Ask on an account or facility: `POST /api/v1/ask` with `surface=account|facility` and the id. Server loads context via the port of `askContext.js` / `facilitiesAskContext.js`.

### 5.6 People

`PeoplePage` and `AddPeopleModal` stay Supabase reads and writes through `features/people/api.ts` (port of `api/people.js`). No FastAPI route until a people action needs a secret or a model.

### 5.7 Prospect

| Piece | Where |
|---|---|
| Cohort list, campaign list, sequence display | Supabase via `features/prospect/api.ts` (`api/campaigns.js`, `api/projects.js`, `api/sequence.js`, `api/messaging.js`) |
| Generate / rebuild a campaign | `POST /api/v1/campaigns/generate` job, port of `campaignBuilder.js` |
| Engagement events | stay Supabase if they are user-entered rows |

`lib/useCampaignBuilder.js` and `campaignBuilderState.js` become a hook that polls the job and reads campaign status from Supabase, instead of running the builder in the tab.

### 5.8 Settings, profile, getting started

Settings and profile stay Supabase. The only settings action that moves is "regenerate solution / fit profile," which calls the same onboarding routes as setup steps 1–2.

Getting Started has no backend.

### 5.9 Ask drawer

One route serves every surface:

`POST /api/v1/ask`

```json
{ "surface": "qualify|account|facility|discover", "entityId": "...", "messages": [] }
```

The server picks the prompt (`ask-automatisor.md`, `ask-automatisor-facility.md`, `ask-automatisor-facilities.md`, `ask-rulebook.md`) and loads context. Chat archive (`lib/chatArchive.js` and `migrate_chatbot_archive.sql`) is read and written by this route, not by the browser, so history cannot be forged into another team's transcript.

The drawer UI is `components/shell/AskDrawer`. `features/ask` holds the hook only.

### 5.10 Plans and super-admin

`src/plans/*` splits:

| Module | Stays in frontend | Moves to backend |
|---|---|---|
| `catalog.json`, labels, `planUserMessages`, `trialExpiry` display | yes, to show banners and disabled states | catalog JSON also loaded by the runner |
| `assertPlan`, `processingSlots`, `processingEligibility` | display only | enforced again in the runner |
| `resolveTeamPlan`, `usage` | read via Supabase for the banner | runner reads the same tables before work |
| `seedPortfolio`, `backfillProcessing` | removed from the client | signup provision and a `POST /api/v1/research/backfill` admin/job route |

Super-admin checks use the same `isSuperAdmin` rule, implemented in `core/auth.py` for routes and in `lib/auth` for showing the Users nav item.

---

## 6. Edge functions

All six functions are retired after the FastAPI routes are live and Slack's request URL points at the new webhook. Until that day the functions stay deployed so the Vite app still works.

| Function | What it does today | FastAPI replacement | Auth |
|---|---|---|---|
| `send-request-received-email` | Looks up the new user with the service role and posts the Slack signup card. Does not send the confirm email (Supabase Auth does that). | `POST /api/v1/signup/notify` | user JWT, email must match the caller |
| `provision-signup-team` | Creates the team and seeds the default portfolio for the signed-in user. | `POST /api/v1/signup/provision-team` | user JWT |
| `approve-signup-request` | Super-admin approves, enables access, kicks email and Slack. | `POST /api/v1/signup/requests/{userId}/approve` | super-admin JWT |
| `send-approval-email` | Sends the approval / set-password email. | `POST /api/v1/signup/requests/{userId}/approval-email` | super-admin JWT |
| `refresh-signup-slack-card` | Rebuilds the Slack message for the caller's signup. | `POST /api/v1/signup/slack-card/refresh` | user JWT |
| `slack-signup-interactivity` | Verifies the Slack signature and runs the approve action from the button. | `POST /api/v1/webhooks/slack` | Slack signing secret, no JWT |

Shared code to port with them, from `supabase/functions/_shared/`:

| Module | Backend module |
|---|---|
| `approveSignupCore.ts` | `domain/signup/approve.py` |
| `provisionSignupTeam.ts` | `domain/signup/provision.py` |
| `seedTeamPortfolio.ts` | `domain/signup/seed.py` |
| `slackSignup.ts` | `domain/signup/slack.py` |
| `approvalEmail.ts`, `signupConfirmEmail.ts`, `authLinkEmail.ts` | `domain/signup/email.py` |
| `superAdmin.ts` | `core/auth.py` |
| `defaultApprovalPortfolio.json` | `shared/defaultApprovalPortfolio.json` |

Cutover order for signup:

1. Deploy the FastAPI routes. Leave the edge functions up.
2. Point the Next app at the routes.
3. Change the Slack app request URL to `https://<api>/api/v1/webhooks/slack` and confirm a button press still approves.
4. Delete the six functions and the `deploy:signup-functions` script.

`send-request-received-email` today accepts a body email and uses the service role without a strict caller check in the snippet. The new route must ignore any email in the body and use the authenticated user's email.

---

## 7. Lambda

`lambda/openai-chat` is a proxy. It checks the Supabase JWT, then forwards the body to `https://api.openai.com/v1/chat/completions` or `/v1/responses`. Timeout 180 seconds. The browser (`src/lib/openaiClient.js`) calls it for every model step: onboarding, discovery, fitment, ICP, signals, insights, Ask, campaigns.

There is also a legacy `supabase.functions.invoke('openai-chat')` branch in `openaiClient.js`. Production uses the Lambda (`VITE_OPENAI_PROXY=lambda`). Both go away.

Replacement is not a public "forward any OpenAI body" route. That proxy is what lets the bundle contain prompts and lets a signed-in user send arbitrary model requests. The end state is the domain routes in section 5, which call OpenAI inside `domain/` with the key from the environment.

Temporary bridge, only while a pipeline still runs in the browser:

| Current | Bridge | Removed when |
|---|---|---|
| `POST /openai/chat` | `POST /api/v1/openai/chat` | no remaining caller in `frontend/` |
| `POST /openai/responses` | `POST /api/v1/openai/responses` | same |

The bridge still requires a user JWT and a server-side key. It is deleted in the last phase, together with `lambda/`, `scripts/deploy-openai-lambda.mjs`, and `VITE_OPENAI_*`. Dev stops using `VITE_OPENAI_API_KEY`. Local OpenAI calls go through FastAPI.

Direct browser mode (`VITE_OPENAI_PROXY` unset, key in Vite env) is not reimplemented.

---

## 8. Frontend integration details

### Rewrite

`frontend/next.config.ts`:

```ts
async rewrites() {
  return [
    {
      source: '/api/v1/:path*',
      destination: `${process.env.API_URL}/api/v1/:path*`,
    },
  ]
}
```

`API_URL` is the ECS origin, server-only. The browser calls `/api/v1/...` on the Next origin, so there is no CORS setup for the app. The Slack webhook is the exception: Slack posts to the FastAPI URL directly, because a rewrite would not be a stable URL to register and Next must not have the signing secret.

### Client

```ts
// lib/api/client.ts
export async function api(path: string, init?: RequestInit) {
  const token = await getAccessToken() // supabase browser session
  const res = await fetch(`/api/v1${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
      ...init?.headers,
    },
  })
  if (res.status === 401) {
    await refreshSession()
    return api(path, init) // single retry
  }
  if (!res.ok) throw await toApiError(res)
  return res.json()
}
```

Jobs:

```ts
export async function startJob(path: string, body: unknown) {
  const { id } = await api(path, { method: 'POST', body: JSON.stringify(body) })
  return pollJob(id)
}

export async function pollJob(id: string) {
  // poll GET /jobs/{id} until succeeded or failed
  // surface status on the button that started it
}
```

Feature hooks use `startJob`. Pages do not.

### What stays a Supabase call

Port these `src/api` modules into the matching `features/*/api.ts`. They keep using the browser client and RLS:

`auth.js` (session helpers), `accounts.js`, `facilities.js` (reads and user edits), `people.js`, `notes.js`, `portfolio.js`, `projects.js`, `campaigns.js` (reads), `sequence.js`, `messaging.js` (reads), `solution.js` (reads and user saves), `workspace.js`, `signals.js` (reads), `icp.js` (reads), `icpDiscoveryLog.js` (reads).

These stop being called from the browser once their pipeline has moved, because they are inputs to prompts or writes of model output:

`onboarding.js` (the model parts), `askContext.js`, `facilitiesAskContext.js`, `icpAskContext.js`, `discoveryChat.js` (writes of model turns), `teamResearch.js` (writes of signals, insights, fitment), `signup.js` (the function invokes).

`abmChat.js` folds into the Ask route.

---

## 9. Phases

Each phase is shippable. The Vite app remains the production frontend until phase 3 is done; after that, Next is production and later phases only move pipelines.

### Phase 0 — Skeleton

- Add `frontend/` (Next, TypeScript, Tailwind, Ant Design, the existing `components/ui`).
- Add `backend/` with `/api/v1/health` and `get_current_user`.
- Root layout, middleware session check, empty `(app)` layout with the sidebar linking to placeholder pages.
- `lib/api/client.ts` and `lib/supabase/*`.
- Prove in dev: sign-in, land on `/qualify` placeholder, `GET /api/v1/health` from the browser returns 200 with a valid JWT and 401 without one.

No feature behavior yet.

### Phase 1 — Shell and RLS screens

Move screens that are mostly Supabase, in this order, so nav works before the hard pipelines:

1. Auth pages and gates (`resolveRequiredPath`).
2. Profile, settings (save only), getting started, select workspace, trial expired.
3. Accounts, people, facilities list (reads and user edits).
4. Prospect list and campaign read-only view.
5. Qualify and Discover shells that read existing rows, with generation buttons still calling the old client if they must. Prefer hiding generation until phase 4 rather than keeping a second OpenAI path.

Acceptance: a user can sign in, pass the gates, and browse real data. Research buttons can be disabled with a visible "not moved yet" only on a staging deploy, not as a permanent state.

### Phase 2 — Signup, Slack, email

- Port `domain/signup` from the six edge functions.
- Point the Next signup and Users screens at the new routes.
- Switch the Slack request URL.
- Run one real signup and one Slack approval against staging.
- Remove the edge functions.

### Phase 3 — Next becomes production

- Deploy the Next container and FastAPI.
- DNS / app URL serves Next.
- Vite Amplify app stays up one release as a fallback, then is retired.
- Lambda stays up until phase 4 if any screen still uses the bridge.

### Phase 4 — Pipelines, one domain at a time

Order is the order that removes the most browser-held prompt surface first:

1. Onboarding (steps 1–4 and complete). Setup is a closed flow and already documented as browser + Lambda.
2. Ask (all surfaces). Small compared with research, and it pulls prompts out of the bundle.
3. Research pipeline (account, site, fitment, signals, insights) plus plan enforcement in the runner.
4. ICP recommend and match.
5. Discover turns.
6. Campaign builder.

After each domain: delete that domain's imports of `openaiClient` from `frontend/`, and delete the prompt files from `frontend/`.

### Phase 5 — Remove the bridge

- Confirm no frontend call hits `/api/v1/openai/*`.
- Delete those routes, `lambda/`, and the deploy scripts.
- Delete `src/lib/openaiClient.js` equivalents from the frontend.

---

## 10. Data and auth notes

- New table: `api_job`. RLS on, users select their own rows. The runner uses the service role to update status.
- Existing portfolio, ICP, research, and user tables are not redesigned.
- Cookie session: the Next server client uses `@supabase/ssr` so middleware and layouts can read the session. The browser client stays for RLS queries. Both share the same Supabase project.
- Team id on every job is taken from the user row on the server, not from the request body. A client-supplied `teamId` is ignored unless the caller is a super-admin switching workspace, and then it is checked against orgs they can access.
- Idempotency: `provision-team` and Slack approve must stay safe to retry, as they are today (already-provisioned and already-approved return success).

---

## 11. Testing

| Layer | Test |
|---|---|
| `lib/auth/gates.ts` | Port the cases already implied by `resolveRequiredPath` (logged out, confirm email, onboarding, org select, trial, access pending). |
| `domain/signup` | Approve, provision, and Slack signature failure. Use the service-role client behind a fake. |
| `domain/onboarding`, `research`, `discovery`, `ask`, `campaigns` | One fixture each that stubs the OpenAI call and checks the Supabase writes. |
| Job runner | Failed OpenAI marks the job `failed` and does not write a partial "done" research row. |
| Frontend | Smoke the gate redirects and one query hook per feature against a mocked Supabase client. |

Manual pass before the Vite app is retired: signup, email confirm, Slack approve, setup steps 1–4, open each nav item, start one account research, one facility research, one Discover turn, one Ask, one campaign generate.

---

## 12. Out of scope

- Restyling or replacing Ant Design.
- Rebuilding Supabase Auth or moving off Postgres.
- A separate worker fleet or SQS. In-process background tasks first.
- Rewriting RLS policies, except the new `api_job` policy.
- Putting LLM calls inside Next route handlers. Next is the shell and the same-origin proxy. FastAPI owns the work.
