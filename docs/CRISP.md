# Crisp support chat (Web SDK)

In-app **Support** in the left nav opens the [Crisp Web Chat SDK](https://docs.crisp.chat/guides/chatbox-sdks/web-sdk/). The default floating bubble stays hidden; users open chat from **Support** (above Settings / Profile).

## Step 1 — Crisp dashboard

Crisp uses one **workspace** = one chatbox = one **Website ID**. You do not add a second “website” unless you create another workspace (Settings → **Create a new workspace**).

1. Sign in at [app.crisp.chat](https://app.crisp.chat/) and open your workspace (e.g. **Automatisor**).
2. **Website ID:** **Settings** (gear) → **Workspace settings** → **Setup & integrations** → copy **Website ID** (UUID).  
   [Crisp help: find Website ID](https://help.crisp.chat/en/article/how-to-find-your-crisp-website-id-1ylqx1s/)
3. **Local + prod domains (optional but recommended):**
   - **Settings → Workspace settings** → open your workspace → **Additional domains** → add `localhost` and your prod host (e.g. `app.automatisor.com`).
   - **Settings → Chatbox settings → Chatbox security** → enable **Lock the chatbox to website domain (and subdomains)** if you want domain lock (only after `localhost` is in additional domains, or chat fails on `http://localhost:5173`).  
   [Crisp help: chatbox security](https://help.crisp.chat/en/article/how-to-configure-chatbox-security-and-anti-bot-protection-6ppd9t/)

For local dev only, you can leave domain lock **off** until you deploy.

## Step 2 — Local env

Add to `.env.local` at the repo root (same file as Supabase / PostHog vars):

```bash
VITE_CRISP_WEBSITE_ID=your-website-id-uuid
```

Restart Vite after changing env vars (`npm run dev`).

If the variable is omitted, Support still appears in the nav but opening it logs a console warning and does nothing (no script load).

## Step 3 — Code map (already wired)

| Piece | Role |
|-------|------|
| `src/lib/crisp.js` | Init, hide bubble, identify user, open chat, reset on logout |
| `src/main.jsx` | `initCrisp()` at startup when ID is set |
| `src/App.jsx` | `identifyCrispUser` with PostHog identify; `onSupportClick` → open + analytics |
| `src/NavigationPanel.jsx` | **Support** nav item |
| `src/api/auth.js` | `resetCrispIfIdentified()` on sign-out |

Dependency: `crisp-sdk-web` (see `package.json`).

## Step 4 — Verify locally

1. `npm install` (if you pulled fresh).
2. Set `VITE_CRISP_WEBSITE_ID` and run `npm run dev`.
3. Log in as an approved user (not signup-pending / not onboarding-only gate if chat should identify).
4. Click **Support** in the bottom of the left nav → Crisp panel should open.
5. In Crisp inbox, the conversation should show the user email / name and session data (`user_id`, `org_id`, `team_id` when available).
6. **Profile → Log out** → start a new session; Crisp session should reset (no prior user email on a fresh anonymous visitor until login again).

PostHog event: `support_opened` when Support is clicked (only when Crisp is enabled).

## Step 5 — Production (Amplify / hosting)

1. Add `VITE_CRISP_WEBSITE_ID` to the hosting env (build-time `VITE_*` only — safe to expose; it is not a secret).
2. Redeploy the front end.
3. Confirm production domain is allowed in Crisp restrictions.

## Optional — Identity verification (recommended for prod)

Without verification, a user could spoof another email in the widget. For production:

1. Crisp dashboard: **Settings → Website Settings → Chatbox → Security** → enable **Identity verification** and copy the **secret key**.
2. Add a small server endpoint (e.g. Supabase Edge Function) that returns `{ email, signature }` where `signature = HMAC-SHA256(secret, email)` (see [Crisp identity verification](https://docs.crisp.chat/guides/chatbox-sdks/web-sdk/identity-verification/)).
3. Call `Crisp.user.setEmail(email, signature)` from the client after fetching the signature with the user JWT.

Not implemented in this repo yet; current POC uses plain `setEmail` after Supabase login.

## Launcher behavior

Crisp loads with **`autoload: false`** and **`chat:hide`** so there is no floating bubble. Only **Support** opens the panel (`chat:open`, never `chat:show`). The launcher is hidden again when the visitor closes chat.
