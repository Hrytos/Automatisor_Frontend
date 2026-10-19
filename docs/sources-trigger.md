# sources-trigger

## Commit message

```
Start a sources research run on AWS when research is requested

Adds the research-trigger Lambda (Function URL -> AWS Batch sources-job).
It checks the Supabase login and team, skips runs already going or
researched in the last 30 days, and never blocks the request or Slack.
The app calls it beside notify-research-request once
VITE_RESEARCH_TRIGGER_URL is set.
```

## Flow

```mermaid
flowchart TD
    A["1. User clicks Request<br/>(ABM app)"]
    B["Edge Function<br/>Slack + Asana"]
    C["2. Lambda<br/>Research-Trigger-Sources"]
    D{"3. Checks pass?<br/>login, team,<br/>not running,<br/>not in last 30 days"}
    X["Stop<br/>(nothing starts)"]
    E["4. AWS Batch<br/>event-manager-queue"]
    F["5. Fargate container<br/>sources-job"]
    G["6. Results saved<br/>Supabase sources table"]

    A --> B
    A --> C
    C --> D
    D -- no --> X
    D -- yes --> E
    E --> F
    F --> G
```

## What each step uses

| Step | AWS / service | Role | Permissions / settings |
|---|---|---|---|
| 1. App | Amplify, `VITE_RESEARCH_TRIGGER_URL` | — | Sends the user's Supabase login token |
| 2. Lambda | `Research-Trigger-Sources`, Function URL (auth NONE, CORS POST) | `Research-Trigger-Lambda-Role` | `Research-Trigger` (start jobs, read job list), `AWSLambdaBasicExecutionRole` (logs), inline policy (read `/event-manager/SUPABASE_*` from SSM) |
| 3. Checks | Supabase + SSM | same role | Reads only, writes nothing |
| 4. Batch | Queue `event-manager-queue`, compute `event-manager-fargate` (max 2 vCPU) | — | Shared with Event Manager |
| 5. Container | Job definition `sources-job` (1 vCPU, 4 GB), image ECR `sources:latest` | `Event_manager_execution_role` | Pulls image, reads secrets from SSM `/event-manager/*`, writes logs |
| 6. Results | Supabase `automatisor_source_sites` | — | Only table it writes to |

**Logs:** Lambda → `/aws/lambda/Research-Trigger-Sources`. Container → `/aws/batch/sources`.

**Function URL:** `https://2docff4ihvnrmmyzjadc5o2gkm0qplgh.lambda-url.us-east-1.on.aws/`

**Code:** ABM-poc `lambda/research-trigger/`, `src/lib/researchTrigger.js`

## What AWS Batch does

AWS Batch is a job manager. You give it a job ("run the sources container with this command"), and it finds a machine, runs it, and cleans up after.

- **Queue:** jobs wait in `event-manager-queue`. If 2 runs are already going (2 vCPU limit), new ones wait their turn instead of failing.
- **Start the machine:** starts a Fargate container (1 vCPU, 4 GB) only when a job comes in.
- **Run the code:** runs `sources:latest` from ECR with the Lambda's command, e.g. `account --company-name Chewy …`.
- **Give it secrets:** passes the API keys from SSM into the container.
- **Stop and clean up:** the machine shuts down when the job ends — you only pay while it runs.
- **Track it:** shows each job's status (Runnable → Running → Succeeded / Failed); logs go to CloudWatch.
- **Timeout:** stops a job that runs over 3 hours.

**Why not run sources inside the Lambda?** A Lambda can run for at most 15 minutes. Sources runs take 20–60+ minutes and need Playwright (Chrome). Batch has no such limit.

## Rules

- Account request → account run. Site request → site run, **plus** an account run when that company has no account sources in the last 30 days (e.g. a new company added through "Add facility").
- Refused: no login, not on the team, or the team doesn't hold the account.
- Skipped: same run already going, or sources pushed in the last 30 days (per account / per site, any team).
- Never writes to app tables; users never see failures. Check failed runs in Batch and `/aws/batch/sources`.
- `RESEARCH_DRY_RUN=true` on the Lambda shows the command without starting a job.

## Checking the logs

AWS console (region N. Virginia) → **CloudWatch → Logs Insights** → pick the log group → paste the search → set the time range (e.g. last 7 days) → **Run query**.

**Search 1 — what happened to each Request** (log group `/aws/lambda/Research-Trigger-Sources`)

```
filter tag = "research-trigger"
| fields @timestamp, outcome, email, accountId, siteId, jobName, detail
| sort @timestamp desc
| limit 100
```

`outcome` is one of:
- `started` — a sources job was started (`jobName` shows which)
- `already_running` — same run already going, nothing new started
- `recently_run` — sources pushed in the last 30 days, nothing started
- `refused` — no login, not on the team, account/site not found (`detail` says why)
- `dry_run` — dry run on, nothing started
- `error` — something broke in the Lambda (`detail` has the message)

**Search 2 — which sources passed or failed in each run** (log group `/aws/batch/sources`)

```
fields @timestamp, @logStream, @message
| filter @message like /inserted \(|updated \(|not pushed|FAILED to|Collector\(s\) failed/
| sort @timestamp desc
| limit 200
```

- `inserted (N result(s))` / `updated (N result(s))` — pushed to Supabase
- `not pushed (collector failed): …` — that collector broke; its old rows were kept
- `not pushed: no new data` — collector found nothing
- `FAILED to write` / `FAILED to read` — push error
- Each run is one `@logStream`. To see which company a run was for: **Batch → Jobs → `event-manager-queue`** → open the job → its log stream name matches.

**A job shows "FAILED" in Batch** when even one collector failed — the rest still pushed. Check Search 2 for that run.

## Future to do

**Go live on prod**
1. In Amplify, add `VITE_RESEARCH_TRIGGER_URL` = the Function URL on the prod branch (main) — before merging.
2. Merge into main. Amplify rebuilds with the URL. (If merged first, click "Redeploy this version".)
3. Test: request research on a new account or site, then check AWS Batch → Jobs for `sources-account-…` / `sources-site-…`.

**Later**
- Lock CORS to the app's domain instead of `*`.