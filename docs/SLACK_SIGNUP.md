# Slack signup notifications & approval

Self-serve signup: confirm-email link + password, then onboarding. Slack **Approve** (or **Users** in the app) only enables **`access_enabled`** (full app use).

## Flow

```
Signup (details + password, auth.signUp) → Supabase confirm email + send-request-received-email (Slack only)
Confirm link → session → accept policies → markEmailVerified → **App** calls `provision-signup-team` once (team + seed; server lock prevents duplicates)
Onboarding wizard → main app: **Getting Started** (Storylane tour) while access pending; other pages read-only until approved (email_verified required before wizard/shell)
Approve (app or Slack) → access_enabled + SES email (Open Automatisor / sign in with signup password when `signup_policies_ack` or email verified; set-password link only for legacy signups without policies ack). Approval alone does not open the product UI until email_verified.
```

Legacy **`send-approval-email`** remains for manual resend on already-approved users.

---

## Step 1 — Database migration

In Supabase **SQL Editor**, run:

`scripts/migrate_slack_signup_notification.sql`

Adds `slack_signup_channel_id` and `slack_signup_message_ts` on `automatisor_user`.

**Safe if skipped temporarily:** user email still works; card `ts` won’t persist until migration is applied.

---

## Step 2 — Slack app

1. [api.slack.com/apps](https://api.slack.com/apps) → **Create New App** → From scratch.
2. **OAuth & Permissions** → Bot Token Scopes:
   - `chat:write`
3. **Install to workspace** → copy **Bot User OAuth Token** (`xoxb-…`).
4. Create channel (e.g. `#signup-requests`) → `/invite @YourBot`.
5. Copy **Channel ID** (channel details → bottom, or right-click → View channel details).
6. **Interactivity & Shortcuts** → ON → **Request URL**:
   - `https://<project-ref>.supabase.co/functions/v1/slack-signup-interactivity`
   - Set after first deploy (Step 4).
7. **Basic Information** → **Signing Secret**.

Optional: restrict who can click **Approve** → set `SLACK_APPROVER_USER_IDS` to Slack member IDs (comma-separated). If unset, any workspace member who can see the channel can approve (still idempotent in DB).

---

## Step 3 — Supabase secrets

Set on **all** edge functions that touch Slack/approve (project → Edge Functions → Secrets), or globally:

| Secret | Used by |
|--------|---------|
| Existing `SES_*`, `SUPABASE_*` | Email + all functions |
| `SLACK_BOT_TOKEN` | Request + approve + interactivity |
| `SLACK_SIGNUP_CHANNEL_ID` | Request (post card) |
| `SLACK_SIGNING_SECRET` | Interactivity |
| `SLACK_APPROVER_USER_IDS` | Optional interactivity allowlist |
| `APP_URL` | Approval email “Open Automatisor” link (e.g. `https://app.automatisor.com`) |

Slack is **off** until `SLACK_BOT_TOKEN` + `SLACK_SIGNUP_CHANNEL_ID` are set — email-only behavior matches production today.

---

## Step 4 — Deploy edge functions

From repo root (Supabase CLI logged in, project linked). On Windows you may not have `supabase` on PATH — use **`npx supabase`** (or `npm i -g supabase` once).

**One-time:**

```bash
npx supabase login
npx supabase link --project-ref jzcgtkvelmcrgoyuurko
```

**Deploy:**

```bash
npx supabase functions deploy send-request-received-email
npx supabase functions deploy send-approval-email
npx supabase functions deploy approve-signup-request
npx supabase functions deploy slack-signup-interactivity
npx supabase functions deploy refresh-signup-slack-card
```

Or: `npm run deploy:signup-functions`

**Slack Approve:** responds within 3s with *Approving…* (no button); heavy work runs in the background. **One approval email** via atomic `access_enabled` claim. After set-password, `markEmailVerified()` refreshes the card (*Email verified: yes*).

Then paste the interactivity URL from Step 2 into the Slack app.

`supabase/config.toml`:

- `approve-signup-request` → `verify_jwt = true` (super admin session from app)
- `slack-signup-interactivity` → `verify_jwt = false` (Slack signing secret instead)

---

## Step 5 — Verify (no regressions)

1. **Signup (staging)** — submit signup form → user receives “request received” email (same as before).
2. **Slack** — card appears once (retry invoke should not duplicate if `slack_signup_message_ts` is set).
3. **Approve in app** — **Users** → Approve → team created, approval email, Slack card shows **Approved**.
4. **Approve in Slack** — new signup → **Approve** → ephemeral confirmation, card updates, user email sent.
5. **Double approve** — app + Slack or double-click → no second team; idempotent message.

---

## Code map

| Piece | Location |
|-------|----------|
| App approve button | `src/api/signup.js` → `approve-signup-request` |
| Approval engine | `legacy/supabase/functions/_shared/approveSignupCore.ts` |
| Portfolio seed (server) | `legacy/supabase/functions/_shared/seedTeamPortfolio.ts` |
| Slack post/update | `legacy/supabase/functions/_shared/slackSignup.ts` |
| User approval email | `legacy/supabase/functions/_shared/approvalEmail.ts` |
| Browser seed (unchanged for other flows) | `src/lib/seedTeamPortfolio.js` |

Keep `backend/app/data/default_approval_portfolio.json` in sync with `frontend/src/config/defaultApprovalPortfolio.json`.

---

## Troubleshooting

| Symptom | Check |
|---------|--------|
| No Slack message | Secrets, bot in channel, function logs |
| Card never updates on approve | Migration run? `slack_signup_message_ts` saved after signup? |
| Approve button 401 | `SLACK_SIGNING_SECRET`, interactivity URL, clock skew |
| App approve 403 | Caller is super admin (`src/lib/superAdmin.js` / `_shared/superAdmin.ts`) |
| Email ok, Slack failed | Expected — signup still succeeds; see `slackWarning` in function response/logs |
