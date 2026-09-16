# RETIRED — do not use

This folder was the pre-production onboarding dev harness (`localhost:5178`).

**Everything is ported to the main app:**

| Was (solution-finder) | Now (production) |
|-----------------------|------------------|
| `prompts/*.md` | `src/prompts/onboarding/` |
| `lib/research.mjs`, `fit.mjs`, `icp.mjs` | `src/services/onboarding/` |
| `lib/discover.mjs` | `src/services/icpPipeline.js` + `discoverBatch.js` |
| `ui/server.mjs` | Not needed — wizard calls services directly |
| OpenAI key in Node | Lambda proxy + Supabase JWT |

**Local testing:** `npm run dev` in repo root, then `/?setup=1`.

**Smoke test before deploy:** `node scripts/smoke-onboarding.mjs`

Scripts in this folder are disabled. Safe to delete the whole directory when you no longer need the reference copy.
