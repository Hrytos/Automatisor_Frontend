# FastAPI migration

The app is now two parts:

- `frontend/`: the React (Vite) app. It shows screens and handles login. It talks to the backend for everything else.
- `backend/`: a FastAPI (Python 3.12) app. It does all data access, every OpenAI call, research runs, Discover, signup, Slack, email, and the work that used to live in Supabase edge functions and AWS Lambdas.

`Platform-Agent/` (test code for an agent chat) is not on this branch. It lives on `feature/platform-agent`, together with its "Automatisor AI" page and the super-admin raw OpenAI route it uses.

This replaces `docs/NEXTJS_FASTAPI_MIGRATION.md`, which planned a move to Next.js. The frontend stays React + Vite.

Status: code complete on the local branch `fastapi-migration`. Nothing is committed, pushed, or deployed. See "Before go-live".

## How it fits together

```text
Browser (React)
  |  Supabase Auth only: sign up, sign in, reset password, email links, session refresh
  |  Supabase Realtime: notification "something changed" signal only
  |
  |  /api/v1/*   (Vite dev proxy locally; Amplify rewrite in production)
  v
FastAPI (ECS Fargate)
  |-- checks the Supabase JWT on every request
  |-- data: Supabase data API with the caller's JWT, so existing RLS still applies
  |-- service role only where an edge function / Lambda used it before
  |-- OpenAI, Google Places, SES, Slack, Asana
  |-- research runs: forwards to the research-trigger Lambda (which starts the sources container)
  v
Supabase Postgres + Auth, OpenAI, Google, AWS
```

## Decisions

| Topic | Decision |
|---|---|
| Frontend | React + Vite, same screens. Lives in `frontend/`. npm workspaces from the repo root. |
| Backend | FastAPI, Python 3.12, `uv`. Lives in `backend/`. |
| Hosting | Backend container on AWS ECS Fargate (`backend/Dockerfile`), frontend on Amplify. Amplify rewrites `/api/<*>` to the backend so the browser only talks to one origin. |
| Login | Unchanged: Supabase Auth in the browser. |
| Auth check | `Authorization: Bearer <supabase jwt>` on every route, checked with Supabase Auth (or locally with `SUPABASE_JWT_SECRET`). |
| Database access | **Supabase data API (PostgREST) through `postgrest-py`, not SQLAlchemy.** See "Why not SQLAlchemy" below. |
| Row security | User requests send the caller's JWT, so RLS and `auth.uid()` SQL functions behave exactly as before. Service role only for signup provisioning, admin, Slack, research notices: the places that already used it. |
| Secrets | Backend only. The browser keeps the Supabase URL + anon key and public keys (PostHog, Crisp, the referrer-locked Maps key for the address picker). |
| Long work | Any endpoint can run as a background job: the browser posts with `"__job": true`, gets a job id, and polls `GET /api/v1/jobs/{id}` (with progress). Research, Discover turns, Ask replies, Qualify ranking, onboarding steps and campaign generation use this. |
| Prompts | Moved from `src/prompts/` to `backend/app/prompts/`. The browser bundle no longer contains them. |

### Why not SQLAlchemy

The plan was SQLAlchemy with a direct Postgres connection. The live table definitions are not in this repo (`supabase/schema.sql` only has the old `ABM_poc` table), so about 300 queries would have had to be rewritten as SQL against a schema that could not be checked or tested. Those queries were written for the Supabase query builder, including nested selects like `automatisor_account_research ( ... )` that PostgREST resolves from foreign keys.

`postgrest-py` uses the same query builder as supabase-js, so each Python query is a line-for-line copy of the JS one. Sending the caller's JWT keeps RLS on, which is the same safety the SQLAlchemy plan was going to add with `SET LOCAL ROLE`. Moving to SQLAlchemy later is still possible once a schema dump exists (`supabase db dump --schema public`); the data functions are in one place per area (`backend/app/domain/*.py`).

## Layout

```text
frontend/                 React app (was the repo root)
  src/api/*.js            same exported functions; bodies call the backend
  src/lib/apiClient.js    apiPost / apiGet / apiJob: adds the JWT, retries once on 401
  vite.config.js          reads frontend/.env, dev proxy /api -> localhost:8000
  .env.example            public frontend settings (copy to frontend/.env)
backend/
  app/main.py             FastAPI app, /api/v1
  app/core/               config, auth, db clients, errors, jobs, paging, endpoint registry
  app/routes/             health, jobs, Slack webhook, and the generated domain routes
  app/domain/             ported logic, one module per area
  app/ai/                 OpenAI client (retries, rate-limit pause), prompt loader
  app/prompts/            prompt markdown (moved from src/prompts)
  app/data/               default portfolio, onboarding/Discover schemas, Ask reply shapes
  tests/                  JS-vs-Python parity tests and API tests (all outside calls mocked)
  Dockerfile, .env.example
tools/migration-check.mjs every pre-migration export mapped, every frontend call has a route
docs/migration/feature-map.json   where each of the 968 original exports went
lambda/research-trigger/  KEPT: still starts the sources container; the backend forwards to it
legacy/                   reference only: old edge functions, OpenAI Lambda, solution-finder, copilot-poc (see legacy/README.md)
```

Each domain function decorated with `@endpoint("area")` becomes `POST /api/v1/area/<kebab-name>`; the JSON body uses the camelCase names of its parameters.

## What moved where

| Area | Backend module |
|---|---|
| Current user, policies, team lookup | `domain/users.py` |
| Plans, trial, FIFO processing slots | `domain/plans.py` |
| Notes, solution profile, onboarding context, setup completion | `domain/team.py` |
| Workspace / super-admin org picker | `domain/workspace.py`, `domain/admin.py` |
| Notifications | `domain/notifications.py` (live updates still use Supabase Realtime as a signal) |
| Accounts, facilities, people, portfolio lists, removal | `domain/accounts.py`, `facilities.py`, `people.py`, `portfolio.py`, `portfolio_removal.py` |
| Prospect cohorts and campaign rows | `domain/projects.py`, `domain/campaigns.py` |
| Campaign messaging and sequences (model) | `domain/messaging_ai.py` |
| Research data, signals, insights, Solution Fit, pipelines, backfill | `domain/team_research.py`, `research_state.py`, `research_fields.py`, `signals.py`, `fitment.py`, `research_pipeline.py` |
| Qualify / ICP profiles, matching, ranking | `domain/icp.py`, `icp_segments.py`, `icp_pipeline.py`, `icp_discovery_log.py` |
| Ask chat (storage, context, replies, sharing) | `domain/chats.py`, `ask_context.py`, `ask_research.py`, `ask_chat.py`, `chat_share.py`, `lookups.py` |
| Shared chats (one chat for everyone invited; questions answered in turn) | `domain/chats.py` (`append-shared`, `claim-turn`, `remove-participant`, feedback), `ask_chat.py` (`send-message` queue; "Waiting for …" comes back as job progress). Live updates: Supabase Realtime signals a change and the browser re-reads through the API. Needs `scripts/migrate_automatisor_chat_collaborate.sql` (falls back to the single-owner path without it). |
| Discover | `domain/discovery/` |
| Setup wizard model steps | `domain/onboarding.py` |
| Signup, approval, emails, Slack card, team provisioning | `domain/signup.py`, `domain/seed_portfolio.py`, `routes/webhooks.py` |
| Research request notice (Slack, Asana); forwarding research runs to the research-trigger Lambda | `domain/research_requests.py` |

Edge functions replaced: `send-request-received-email` → `signup/notify`, `provision-signup-team` → `signup/provision-team`, `approve-signup-request` → `signup/approve`, `send-approval-email` → `signup/approval-email`, `refresh-signup-slack-card` → `signup/refresh-slack-card`, `slack-signup-interactivity` → `webhooks/slack`, `super-admin-provision-team` → `admin/provision-team`, `super-admin-team-invite` → `admin/team-invite`, `notify-research-request` → `research/notify-request`, `share-ask-chat` → `chat-share/share`. Lambdas: `research-trigger` **stays**: the browser no longer calls it directly; `research/trigger-run` forwards the user's request (with their login token) to its Function URL, and the Lambda still does all the checks and the AWS Batch submit. `openai-chat` → removed (every feature has its own route; Platform-Agent's raw route is on `feature/platform-agent`).

## How it was checked

- `node tools/migration-check.mjs`: all 968 exports at commit `afde8dd` are mapped (383 in the backend, 575 browser helpers, 10 removed with a reason); every `apiPost`/`apiJob` path in the frontend exists as a backend route; no frontend file queries Supabase data, calls OpenAI, or calls the old Lambdas.
- `npm run test:backend`: 325 tests. Parity tests run the original JS helpers (from `afde8dd`) and the Python ports on the same inputs. API tests cover auth, JWT forwarding, error shapes, plan limits, jobs, Slack signatures, forwarding to the research Lambda and OpenAI rate limits. Two sweeps call every backend route (once with an empty database, once with realistic rows) and fail on any Python crash. No real network calls.
- A field check confirms every frontend `apiPost`/`apiJob` call sends exactly the parameters its backend function takes.
- Frontend: `npm run build` and `npm run lint` (only warnings that already existed), plus the existing JS test scripts (`test:plans-matrix`, `test:plans-flow`, `test:portfolio-cell-state`, `test:post-app-nav`, `test:onboarding-gate`).

Not checked: nothing ran against the live Supabase project, OpenAI, Google, SES, Slack, Asana, or AWS. That needs a staging run (below).

## Before go-live

1. **Secrets**: create `backend/.env` locally from `backend/.env.example` (set `RESEARCH_TRIGGER_URL` to the `Research-Trigger-Sources` Function URL). In AWS, put the same values in Secrets Manager for the ECS task. `GOOGLE_MAPS_SERVER_KEY` must allow server-side calls (no referrer restriction).
2. **Deploy the backend**: build `backend/Dockerfile`, push to ECR, run on ECS Fargate with **one** uvicorn worker per task (background jobs live in process memory). Set the load balancer idle timeout to at least 120s.
3. **Amplify**: add the rewrite `/api/<*>` → `https://<backend>/api/<*>` (200 rewrite). `amplify.yml` already builds `frontend/` and publishes `frontend/dist`. Remove `VITE_OPENAI_*` and `VITE_RESEARCH_TRIGGER_URL` from Amplify env vars.
4. **Slack**: point the app's interactivity URL to `https://<backend>/api/v1/webhooks/slack`.
5. **Staging pass**: sign up, confirm email, Slack approve, setup steps 1–4, open every nav item, add an account and a facility, one research run, one Discover search, one Ask question, one Qualify profile, one campaign (messaging + sequences), share a chat, remove a facility.
6. **Then retire** the `abm-openai-chat` AWS stack and the Supabase edge functions. Their code is kept for reference in `legacy/`.

## Known differences and risks

- **Background runs use the caller's token.** Research and backfills run as the user (RLS applies, as when they ran in the tab). Supabase access tokens last about an hour, so a run longer than that can fail partway; it picks up again on the next poll, as it did before when a tab closed.
- **One backend process.** Job status and pipeline locks are in memory. With more than one ECS task, a status poll can land on another task and report `unknown` (the browser shows "interrupted, try again"). Use one task, or add sticky sessions or a job table later.
- **Request timeouts.** Long runs go through jobs, so no single request should be long. Short endpoints still need the Amplify rewrite and load balancer to allow normal API latency.
- **Policy-acceptance IP** now reaches Supabase through the backend; the backend forwards the browser's IP in `X-Forwarded-For`, which `get_request_client_ip()` reads first.
- **Plan-limit errors** now return HTTP 403 with `code: PLAN_LIMIT` (402 means "OpenAI credits exhausted" to the browser).
