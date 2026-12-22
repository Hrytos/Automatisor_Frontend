# AWS Amplify + ECS Express Deployment Playbook

Practical reference for deploying a **React/Vite frontend + FastAPI backend** monorepo to AWS with:

- **Frontend:** AWS Amplify Hosting (Git-connected CI)
- **Backend:** Amazon ECS **Express Mode** (container + managed HTTPS URL)
- **Images:** Amazon ECR
- **Secrets:** AWS Secrets Manager
- **CI:** GitHub Actions → OIDC → ECR push → ECS image update
- **Scheduled jobs:** EventBridge Scheduler → Lambda → backend HTTP endpoint

This document is written so another project can copy the pattern. AutomatiSOR-specific names appear as **worked examples**.

Related longer design notes: [AWS_AMPLIFY_ECS_SEPARATED_DEPLOYMENT_PLAN.md](./AWS_AMPLIFY_ECS_SEPARATED_DEPLOYMENT_PLAN.md).

---

## 1. Target architecture

```text
Browser
  |
  | https://<amplify-branch>.<app-id>.amplifyapp.com
  v
AWS Amplify Hosting
  |-- static assets + SPA routes ---------> Vite build (frontend/dist)
  |
  |-- /api/*  (rewrite 200) --------------> ECS Express HTTPS URL
                                              |
                                              |-- Supabase / Stripe / Resend / ...
```

**Why this shape**

| Goal | Approach |
|---|---|
| Keep frontend on relative `/api/*` | Amplify reverse-proxies `/api` to ECS (no frontend API-base refactor) |
| Cookies stay same-origin | Browser talks only to Amplify origin |
| Backend is a real container | ECS Express + ECR |
| Secrets never in Vite/Amplify env | Secrets Manager → ECS task secrets only |
| Staging ≠ production | Separate Amplify apps, ECS services, secrets, GHA roles, branches |

**Expected public surfaces (example)**

| Surface | Example |
|---|---|
| Staging frontend | Amplify app on `main` |
| Production frontend | Amplify app on `autodeploy-prod` |
| Staging API (direct) | `https://….ecs.us-east-1.on.aws/api/*` |
| Production API (direct) | `https://….ecs.us-east-1.on.aws/api/*` |
| Browser API | Always `https://<amplify>/api/*` |

Custom domains (`app.` / `api.`) are optional later; AWS-generated URLs are enough for first go-live.

---

## 2. Repo prerequisites

### 2.1 Layout (monorepo)

```text
repo/
|-- frontend/                 # Vite/React (Amplify app root)
|   |-- package.json
|   `-- dist/                 # build output
|-- backend/                  # FastAPI
|   |-- main.py
|   `-- requirements.txt
|-- Dockerfile.backend
|-- .dockerignore
|-- amplify.yml               # monorepo buildSpec (appRoot: frontend)
|-- .github/workflows/
|   |-- deploy-backend-staging.yml
|   `-- deploy-backend-production.yml
`-- infra/
    |-- staging/
    `-- production/
```

### 2.2 Backend container

**`Dockerfile.backend` (pattern)**

- Base: `python:3.11-slim`
- Install from `backend/requirements.txt`
- Copy only `backend/`
- Bind uvicorn to `0.0.0.0`, honor `PORT` (default `3000`)

**`.dockerignore` must exclude**

- `.env`, `.env.*` (keep `.env.example` if desired)
- `frontend/`, `node_modules/`, `.git/`, venvs, docs noise

### 2.3 Required backend endpoints

| Endpoint | Purpose |
|---|---|
| `GET /api/health` | LB health — **no** DB/Stripe calls, return `{"status":"healthy"}` |
| Existing `/api/*` routes | Do not rename during migration |
| Optional `GET /api/cron/...` | Called by Lambda with `Authorization: Bearer CRON_SECRET` |

Add middleware so `/api/*` responses send `Cache-Control: no-store` (auth/billing must not be CDN-cached).

### 2.4 Frontend rules

- Keep API calls relative: `fetch("/api/...")`
- Local Vite proxies `/api` → `http://localhost:3000`
- Only browser-safe build vars in Amplify (e.g. optional `VITE_*`). **Never** put service-role keys, Stripe secrets, webhook secrets, or cron secrets in Amplify.

### 2.5 Amplify build spec (`amplify.yml`)

```yaml
version: 1
applications:
  - appRoot: frontend
    frontend:
      phases:
        preBuild:
          commands:
            - npm ci --cache .npm --prefer-offline
        build:
          commands:
            - npm run build
      artifacts:
        baseDirectory: dist
        files:
          - "**/*"
      cache:
        paths:
          - .npm/**/*
```

---

## 3. One-time AWS account setup

Region used in this project: **`us-east-1`**.

### 3.1 IAM roles for ECS Express

Create / reuse:

| Role | Purpose |
|---|---|
| `ecsTaskExecutionRole` | Pull ECR images, write logs, read Secrets Manager |
| `ecsInfrastructureRoleForExpressServices` | Express Mode infrastructure |

Ensure the execution role can `secretsmanager:GetSecretValue` on the exact secret ARNs you inject.

### 3.2 GitHub OIDC provider

In IAM → Identity providers, ensure:

```text
token.actions.githubusercontent.com
```

exists for the account (one per account is enough).

### 3.3 ECR repository

```bash
aws ecr create-repository \
  --repository-name YOUR_BACKEND_REPO \
  --region us-east-1 \
  --image-scanning-configuration scanOnPush=true
```

AutomatiSOR example: `automatisor-backend` with tags `staging`, `production`, and `${GITHUB_SHA}`.

---

## 4. Secrets Manager

### 4.1 One secret JSON blob per environment

Recommended names:

```text
yourapp/staging/backend
yourapp/production/backend
```

AutomatiSOR: `automatisor/staging/backend`, `automatisor/production/backend`.

Store a **single JSON object**; ECS injects keys with:

```text
arn:...:secret:...:KEY_NAME::
```

### 4.2 Typical secret keys (backend-only)

```text
SUPABASE_URL
SUPABASE_ANON_KEY
SUPABASE_SERVICE_ROLE_KEY
RESEND_API_KEY
RESEND_FROM_EMAIL
GOOGLE_MAPS_API_KEY
SLACK_WEBHOOK_URL
STRIPE_SECRET_KEY
STRIPE_PUBLISHABLE_KEY
STRIPE_WEBHOOK_SECRET
SHARE_TOKEN_SECRET
RECOMMENDATION_SYSTEM_URL
RECOMMENDATION_WORKER_SECRET
CRON_SECRET
TRUSTED_AUTH_BYPASS_EMAILS
OPENAI_API_KEY
```

Adjust to your app. Publishable Stripe / Maps keys may still be served to the browser via a backend `/api/frontend-config` endpoint — they still must **not** be Amplify build secrets if you can avoid it.

### 4.3 Plain ECS environment (non-secret)

```env
ENV=staging|production
PORT=3000
COOKIE_SECURE=true
AUTOMATISOR_DRY=0
ALLOW_DEV_TRIGGERS=0
APP_BASE_URL=https://<amplify-url>          # set after Amplify exists
CORS_ALLOW_ORIGINS=https://<amplify-url>    # comma-separated if multiple
```

---

## 5. Deploy backend (ECS Express)

### 5.1 Build and push first image

```bash
# Auth
aws ecr get-login-password --region us-east-1 \
  | docker login --username AWS --password-stdin \
  ACCOUNT_ID.dkr.ecr.us-east-1.amazonaws.com

# Build from repo root
docker build -f Dockerfile.backend -t YOUR_BACKEND_REPO:staging .

docker tag YOUR_BACKEND_REPO:staging \
  ACCOUNT_ID.dkr.ecr.us-east-1.amazonaws.com/YOUR_BACKEND_REPO:staging

docker push \
  ACCOUNT_ID.dkr.ecr.us-east-1.amazonaws.com/YOUR_BACKEND_REPO:staging
```

Use `:production` (or retag) for prod.

### 5.2 Create Express Mode service

Typical settings:

| Setting | Value |
|---|---|
| Service name | `yourapp-backend-staging` / `yourapp-backend-prod` |
| Cluster | `default` (Express default) |
| Image | ECR URI + tag |
| Container port | `3000` |
| Health-check path | `/api/health` |
| CPU / Memory | `1024` / `2048` (1 vCPU / 2 GB) |
| Min / max tasks | `1` / `2` (raise later) |
| Access | Public HTTPS |

Inject Secrets Manager keys on the primary container; set plain env for `APP_BASE_URL` / `CORS` after Amplify URL is known.

AutomatiSOR helper: `infra/production/scripts/create-prod-ecs.py` (pattern for `create-express-gateway-service`).

### 5.3 Validate backend directly

```bash
curl -i https://<ecs-express-hostname>/api/health
```

Expect `200` + `{"status":"healthy"}` and `Cache-Control: no-store` if you added the middleware.

### 5.4 Update image only (later deploys)

```bash
aws ecs update-express-gateway-service \
  --service-arn arn:aws:ecs:REGION:ACCOUNT:service/default/SERVICE_NAME \
  --primary-container '{"image":"ACCOUNT.dkr.ecr.REGION.amazonaws.com/REPO:TAG"}' \
  --region REGION
```

Passing **only** `image` preserves existing env/secrets/port (important for CI).

---

## 6. Deploy frontend (Amplify) — do it the Git way

### 6.1 Critical lesson: create with GitHub, not drag-and-drop

| Approach | Result |
|---|---|
| **Connect repository** (GitHub + branch) | Auto-build on push — correct |
| Manual zip / drag-and-drop only | No Git link; incomplete zips → blank page (HTML 200, JS/CSS 404) |

If you accidentally create a manual-only app, **delete and recreate with GitHub**, or find **Connect repository**. Do not keep fighting the drag-and-drop wizard.

### 6.2 Amplify app settings

| Setting | Value |
|---|---|
| Repository | your GitHub repo |
| Branch | staging branch (e.g. `main`) or prod branch (e.g. `autodeploy-prod`) |
| App root / monorepo | `frontend` |
| Build | from `amplify.yml` or console equivalent |
| Gen 2 Backend | **Off** (you already have FastAPI on ECS) |

Use **one Amplify app per environment** so staging and prod rewrite targets / env vars cannot overwrite each other.

### 6.2b Amplify Gen 3 (`frontend/amplify.jsonc`)

If the console has **no** “Rewrites and redirects” page, the app uses **Amplify Gen 3**. Rules live in `frontend/amplify.jsonc` (next to `package.json` when app root is `frontend`).

| Need | Gen 3 approach |
|---|---|
| SPA deep links | `"spa_fallback": "/index.html"` — **not** a `routes` entry per page and **not** `"/*"` → `index.html` |
| `/api` → ECS reverse proxy | **Not supported** in `routes` (rewrite targets must stay in-app). Either stay on classic Amplify Hosting for the `/api/<*>` rewrite, or set **`VITE_API_URL`** to the ECS origin at build time and **`CORS_ORIGINS`** on the backend to your Amplify URL. |

### 6.3 Rewrites and redirects — classic Amplify Hosting (order is mandatory)

```json
[
  {
    "source": "/api/<*>",
    "status": "200",
    "target": "https://ECS_BACKEND_HOSTNAME/api/<*>"
  },
  {
    "source": "</^[^.]+$|\\.(?!(css|gif|ico|jpg|jpeg|js|png|txt|svg|woff|woff2|ttf|map|json|webp)$)([^.]+$)/>",
    "status": "200",
    "target": "/index.html"
  }
]
```

1. **`/api/<*>` proxy first** — otherwise SPA fallback returns `index.html` for API calls.
2. **SPA 200 rewrite second** — React Router deep links work on refresh.

Store environment-specific copies under `infra/staging/amplify-custom-rules.json` and `infra/production/amplify-custom-rules.json`.

### 6.4 After Amplify URL exists

Update ECS plain env:

```env
APP_BASE_URL=https://BRANCH.APPID.amplifyapp.com
CORS_ALLOW_ORIGINS=https://BRANCH.APPID.amplifyapp.com
```

AutomatiSOR helper: `infra/production/scripts/update-prod-cors.py`.

### 6.5 Proxy smoke tests

```bash
# UI shell
curl -i https://AMPLIFY_URL/

# Must be JSON, not HTML
curl -i https://AMPLIFY_URL/api/health

# Assets from the built index.html must be 200 (not 404)
# Open DevTools → Network if the page is blank
```

**Failure cheat sheet**

| Symptom | Likely cause |
|---|---|
| API returns HTML | Rewrite order wrong / SPA first |
| API `502` | ECS unhealthy / wrong port / wrong target |
| Blank page, JS/CSS `404` | Bad deploy artifact or manual zip without `assets/` |
| Login once then lost | Cookies not preserved / `COOKIE_SECURE` / CORS origin mismatch |
| Wrong user’s data | Caching enabled on `/api` — fix immediately |

---

## 7. GitHub Actions (backend auto-deploy)

### 7.1 IAM role per environment

Trust policy must restrict to **one repo + one branch**:

```json
{
  "Effect": "Allow",
  "Principal": {
    "Federated": "arn:aws:iam::ACCOUNT:oidc-provider/token.actions.githubusercontent.com"
  },
  "Action": "sts:AssumeRoleWithWebIdentity",
  "Condition": {
    "StringEquals": {
      "token.actions.githubusercontent.com:aud": "sts.amazonaws.com"
    },
    "StringLike": {
      "token.actions.githubusercontent.com:sub": "repo:ORG/REPO:ref:refs/heads/BRANCH"
    }
  }
}
```

Permissions (minimum pattern):

- `ecr:GetAuthorizationToken` on `*`
- ECR push/pull on the backend repository ARN
- `ecs:UpdateExpressGatewayService` (+ describe as needed)
- `iam:PassRole` only for the ECS execution / Express infra roles

AutomatiSOR examples: `infra/*/github-actions/trust.json`, `perms.json`, `create-prod-gha-role.py`.

### 7.2 GitHub repository variables

| Variable | Value |
|---|---|
| `AWS_ROLE_ARN_STAGING` | ARN of staging GHA role |
| `AWS_ROLE_ARN_PRODUCTION` | ARN of production GHA role |

Set under: Repo → **Settings** → **Secrets and variables** → **Actions** → **Variables**.

### 7.3 Workflow pattern

Triggers:

- Staging: push to `main` when `backend/**`, `Dockerfile.backend`, `.dockerignore`, or the workflow file change
- Production: push to `autodeploy-prod` with the same path filters
- Always include `workflow_dispatch` for manual runs

Steps:

1. Checkout  
2. `aws-actions/configure-aws-credentials@v4` with OIDC (`id-token: write`)  
3. ECR login  
4. `docker build -f Dockerfile.backend` → push `:env` + `:sha`  
5. `aws ecs update-express-gateway-service` with **image only**

Frontend is **not** in this workflow — Amplify builds on push.

### 7.4 First run tips

- If Actions stuck on “Waiting for a runner…”, check [GitHub Status](https://www.githubstatus.com/) (platform outages happen).
- Set the repo variable **before** relying on the workflow (OIDC assume-role fails if `vars.AWS_ROLE_ARN_*` is empty).
- Re-run after fixing variables; no code change required.

---

## 8. Stripe webhooks

1. Point a Stripe endpoint at **direct ECS** (not Amplify):

   ```text
   https://ECS_HOSTNAME/api/stripe/webhook
   ```

2. Subscribe only to events your backend handles.
3. Put the new signing secret in Secrets Manager as `STRIPE_WEBHOOK_SECRET`.
4. Redeploy / refresh the ECS task so the new secret is loaded.
5. Use **test** keys on staging and **live** keys on production.
6. During migration, avoid dual live endpoints unless you understand idempotency.

**Gotcha:** Customers created under Stripe **test** mode cannot be retrieved with **live** keys (and vice versa). Shared Supabase + mixed Stripe modes causes `500` on billing/pre-assessment until `stripe_customer_id` is cleared or recreated in the correct mode.

---

## 9. Scheduled jobs (billing cron pattern)

### 9.1 Flow

```text
EventBridge Scheduler  (cron)
  -> Lambda
     -> GET https://ECS_HOSTNAME/api/cron/billing
        Authorization: Bearer CRON_SECRET
```

Lambda is stdlib-only (`urllib`); env:

```env
BILLING_CRON_URL=https://ECS_HOSTNAME/api/cron/billing
CRON_SECRET=<same as ECS>
```

Reference implementation: `infra/billing-cron/lambda_function.py`.

### 9.2 Safe cutover from another platform (e.g. Vercel Cron)

1. Deploy Lambda + schedule **DISABLED**.
2. Manual invoke → confirm `200` and logs.
3. Enable EventBridge schedule.
4. **Immediately** disable the old cron.
5. Never leave both production schedules enabled (double charges).

Staging schedule may stay enabled; production schedule should stay disabled until E2E passes.

---

## 10. Staging vs production checklist

| Resource | Staging | Production |
|---|---|---|
| Git branch | e.g. `main` | e.g. `autodeploy-prod` |
| Amplify app | Separate app | Separate app |
| Amplify rewrite target | Staging ECS URL | Prod ECS URL |
| ECR image tag | `staging` | `production` |
| ECS Express service | `…-staging` | `…-prod` |
| Secrets Manager | `…/staging/backend` | `…/production/backend` |
| Stripe mode | test | live |
| GHA IAM role | staging role + branch trust | prod role + branch trust |
| GitHub variable | `AWS_ROLE_ARN_STAGING` | `AWS_ROLE_ARN_PRODUCTION` |
| Billing schedule | often enabled | enable only after cutover |

Keep infra templates under `infra/staging/` and `infra/production/` so merges cannot overwrite the other environment’s ARNs/URLs.

---

## 11. Recommended deploy order (greenfield)

1. Add `Dockerfile.backend`, `.dockerignore`, `/api/health`, API no-cache middleware.  
2. Create ECR + Secrets Manager secret.  
3. Build/push image; create ECS Express service; smoke `/api/health`.  
4. Create Amplify app **with GitHub** (app root `frontend`); wait for successful build.  
5. Add Amplify rewrites: `/api` → ECS, then SPA.  
6. Set ECS `APP_BASE_URL` + `CORS_ALLOW_ORIGINS` to Amplify URL.  
7. E2E: password auth cookies, core workflows, payments in test mode.  
8. Stripe webhook → ECS; store webhook secret.  
9. Billing Lambda + schedule (disabled until cutover).  
10. GitHub OIDC role + repo variable + backend workflow; run once manually.  
11. Clone the stack for production with live secrets and a separate branch/app.  
12. Custom domains + retire old host (Vercel/etc.) only after a rollback window.

---

## 12. Ongoing operations

| Change type | What deploys |
|---|---|
| Frontend-only push to connected branch | Amplify only |
| Backend path push | GitHub Actions → ECR → ECS image |
| Secret value change | Update Secrets Manager → force new ECS deployment / restart tasks |
| Amplify URL change | Update ECS `APP_BASE_URL` / `CORS` + Amplify rewrite if ECS host changed |
| ECS host change | Update Amplify `/api` rewrite target |

### Logs

- ECS: CloudWatch log groups like `/aws/ecs/default/<service-…>`
- Lambda: `/aws/lambda/<function-name>`
- Set finite retention; health checks are chatty

### Cost ballpark (us-east-1, low traffic, 2 envs × 1 task × 1 vCPU / 2 GB)

Roughly **~$90–130/month** for Fargate + ALB + logs + Amplify + secrets. Biggest levers: stop/shrink staging, shorter log retention. Verify in Cost Explorer.

---

## 13. Acceptance criteria

- [ ] Amplify loads UI; assets are not 404  
- [ ] `GET /api/health` through Amplify returns JSON `200`  
- [ ] Auth cookies work across login → refresh → protected calls → logout  
- [ ] Core product flows work end-to-end  
- [ ] Stripe test (staging) / live (prod) webhooks succeed  
- [ ] Backend GHA deploy is green (OIDC → ECR → ECS)  
- [ ] Amplify auto-builds on frontend pushes  
- [ ] Billing schedule strategy is clear (only one producer in prod)  
- [ ] No secrets in Amplify frontend env or git  

---

## 14. Rollback

| Layer | Action |
|---|---|
| Frontend | Redeploy previous Amplify job, or point DNS back to previous host |
| Backend | `update-express-gateway-service` to previous image digest/tag |
| API path | Point Amplify `/api` rewrite back to previous backend |
| Billing | Disable EventBridge; re-enable old cron only after confirming AWS will not fire again |
| Stripe | Disable broken endpoint; keep prior endpoint during window; watch idempotency |

---

## 15. AutomatiSOR map (worked example)

| Item | Value / location |
|---|---|
| Region | `us-east-1` |
| Staging branch | `main` |
| Production branch | `autodeploy-prod` |
| ECR | `automatisor-backend` |
| Staging ECS | `automatisor-backend-staging` |
| Prod ECS | `automatisor-backend-prod` |
| Secrets | `automatisor/staging/backend`, `automatisor/production/backend` |
| Amplify build | root `amplify.yml`, `appRoot: frontend` |
| Backend workflows | `.github/workflows/deploy-backend-staging.yml`, `deploy-backend-production.yml` |
| Infra | `infra/staging/`, `infra/production/`, shared `infra/billing-cron/` |
| Rewrite templates | `infra/*/amplify-custom-rules.json` |

---

## 16. Official AWS docs

- [Amplify redirects and rewrites](https://docs.aws.amazon.com/amplify/latest/userguide/redirect-rewrite-examples.html)
- [Amplify monorepo configuration](https://docs.aws.amazon.com/amplify/latest/userguide/monorepo-configuration.html)
- [ECS Express Mode overview](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/express-service-overview.html)
- [Push images to ECR](https://docs.aws.amazon.com/AmazonECR/latest/userguide/docker-push-ecr-image.html)
- [Secrets in ECS tasks](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/secrets-envvar-secrets-manager.html)
- [GitHub Actions OIDC with AWS](https://docs.github.com/en/actions/deployment/security-hardening-your-deployments/configuring-openid-connect-in-amazon-web-services)

---

## 17. Pitfalls we hit (read before you start)

1. **Manual Amplify deploy ≠ Git connected** — branch name alone does not mean GitHub is linked; blank UI was missing JS/CSS from a bad zip.  
2. **Rewrite order** — `/api` before SPA.  
3. **Update CORS after Amplify URL** — auth/cookies fail if `CORS` / `APP_BASE_URL` still point at an old domain.  
4. **Image-only ECS updates in CI** — do not resend the full secret blob every deploy unless intentional.  
5. **Stripe test vs live** — same DB customer IDs break across modes.  
6. **Dual billing crons** — never enable AWS + Vercel (or any previous scheduler) together in prod.  
7. **Secrets stay off Amplify** — frontend build env is not your backend vault.  
8. **Separate Amplify apps for staging/prod** — shared apps make rewrite/env mistakes too easy.
