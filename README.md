# ABM POC

A front-end proof of concept for an account-based marketing (ABM) dashboard, built with React, Vite, and Ant Design.

## Stack

- **React 19** + **Vite 6** (dev server, build tooling)
- **Ant Design (antd v6)** + `@ant-design/icons` as the component/design library

## What's on the page

`App.jsx` renders two things:

1. **`CampaignCard`** — a full-width card summarizing a campaign ("Modex 2026 Retail enterprises"): name, tags, team avatars, start date, latest update, Star/Follow/Edit/Archive actions, and a **"+ Add Account"** button.
2. **`AccountsTable`** — the main table of accounts, one row per account, with columns: Accounts, Facilities, Account level buying signals, Facility level buying signals, People, Engagement, Actions (Notes/Edit/Archive).

## Key components

- **`AccountsTable.jsx`** — renders the accounts table. Most cells are clickable and open a 50%-width side `Drawer` showing that cell's full data for the row. Cell content is read per-row from `getActiveState(record)` rather than static data, so the same row can look different depending on which "state" it's in (see below).
- **`accountStates.js`** — mock data file that simulates what a future API would return. Each account (keyed by row `key`) has a list of named `states` and an `activeState` pointing at the one currently in effect. This lets the states/behaviors be designed and tested in the UI before a real backend exists. To preview a different state for an account, change its `activeState` to match one of the `name`s in its `states` list.

  A cell's value can be:
  - a plain value (string, array of tag strings, array of person avatars) — rendered normally
  - `null` — rendered as `-` (blank)
  - `{ loading: true, ... }` — rendered as a loading indicator (spinning tag, disabled button, etc.) and not clickable
  - `{ tag: '...' }` — rendered as a clickable pill tag (e.g. "Discover Facilities")
  - `{ progress: <percent> }` — rendered as a segmented `Progress` bar (Engagement column)

- **`CampaignCard.jsx`** — the summary card described above; opens `AddAccountModal` on "+ Add Account".
- **`AddAccountModal.jsx`** — modal with two tabs: "Manually" (repeatable company name/domain input rows, with an "Add more" button) and "Upload CSV" (drag-and-drop CSV uploader). Footer has an "Add Accounts" submit button. Not wired to a backend yet.
- **`tagStyles.js`** — shared inline style objects (`pillTagStyle`, `avatarMaxStyle`, `circleTagStyle`) used across components so tags/avatars look consistent: white background, black border, black text, pill/circle shaped.

## Notable UI details

- Buying-signal tags show up to 3 items plus a static "+4" overflow indicator.
- The People column uses Ant Design's `Avatar.Group` with `max` to collapse extra avatars into a "+N" bubble.
- The Accounts column is intentionally excluded from the "states" behavior — it always shows the plain account name/logo.

## Development

```bash
npm install
npm run dev
```

### Environment (`.env.local`)

```bash
VITE_SUPABASE_URL=...
VITE_SUPABASE_ANON_KEY=...   # anon public JWT (Dashboard → Settings → API)
VITE_OPENAI_API_KEY=sk-...
VITE_CRISP_WEBSITE_ID=...   # optional; in-app Support chat (see docs/CRISP.md)
```

**Supabase keys in this repo:** The Vite app, Amplify hosting, and OpenAI Lambda use **anon + URL only**. Supabase Edge Functions (signup Slack, approve, provision) use `SUPABASE_SERVICE_ROLE_KEY` **on Supabase’s servers** when deployed — you do not add that to Amplify or `VITE_*`. Optional: add `SUPABASE_SERVICE_ROLE_KEY` to `.env.local` only when running admin scripts such as `scripts/restore-auth-user.mjs`.

`VITE_OPENAI_API_KEY` is used by the browser for **Formulate Messaging** / **Create Campaign** (POC only — the key is exposed in the client bundle). Restart Vite after changing env vars.

### Campaign flow

After People are discovered, the **Campaign** column shows **Create** (same entry as the Edit icon). In the side panel: Goal → Formulate Messaging → Create Campaign (all dept×seniority) → Launch. The Campaign cell then shows engagement progress.

Note: this project currently requires Node `^20.19.0` or `>=22.12.0` for some dev dependencies (oxlint); on Node 20.18.x you'll see `EBADENGINE` warnings on install, but `npm run dev` still works via Vite 6.
