# Solution Finder

> **RETIRED** — Not used in production. Onboarding runs in the main app (`src/services/onboarding/` + Lambda). See [RETIRED.md](./RETIRED.md). Scripts are disabled.

<!-- Original README below kept for reference. -->

Onboarding test harness for vendor research → fit profile → ICP segments → Discover ranking.

Give it a vendor's domain. It researches what that vendor actually sells and returns, for
each offering:

- **name** — as the vendor writes it
- **description** — what it is and *how it works*, in mechanism-level detail, with the
  vendor's own numbers
- **source_url** and **citations** — every page used, each one fetched and checked
- **proof_points** — named customers with measured results, pulled from press releases and
  case studies

It is scoped to **warehouse, distribution and fulfilment** offerings. Airport baggage
handling, parcel-hub sortation and marine cargo are deliberately excluded.

## Setup

```bash
cp .env.example .env      # add OPENAI_API_KEY
npm install               # Supabase client + optional Logfire
```

Node 18+.

**Environment**

| Variable | Required for | Notes |
|---|---|---|
| `OPENAI_API_KEY` | Steps 1–5 | Responses API (steps 1–4) + Chat Completions (step 5) |
| `VITE_SUPABASE_URL` | Step 5 | Copy from repo root `.env.local` |
| `VITE_SUPABASE_ANON_KEY` | Step 5 | Loads the fixed 3-site test corpus |
| `LOGFIRE_TOKEN` | Optional | Timeline tracing in Logfire |

Steps 1–4 only need OpenAI. Step 5 (Discover) also needs Supabase to load site research
for the onboarding test corpus (3 sites, 2 accounts).

The API key needs access to the **Responses API**, the **`web_search`** tool, and **Chat
Completions**.

## The workflow (5 steps)

```
Step 1  Research vendor        →  offerings catalogue
Step 2  (parked)               →  offering card from step 1 is the description
Step 3  Fit profile            →  goodFit / badFit for one chosen offering
Step 4  ICP recommendations    →  up to 4 segments with criteria
Step 5  Discover batch         →  clarify criteria, rank all segments on test corpus
```

### Web UI

```bash
npm start          # http://localhost:5178
```

1. Enter a domain → **Research**
2. Pick an offering → **Use this offering** (builds fit profile)
3. **Generate ICP recommendations** — edit/save segments if needed (max 4)
4. **Run Discover on all** — step 5 batch flow (see below)

Logs print to the same terminal as `npm start`:

```
[11:36:11] [api] POST /discover/batch/ambiguity — 4 segment(s)
[11:36:42] [discover] batch ambiguity done — 4/4 ok
[11:40:05] [api] POST /discover/batch/conflicts — 4 segment(s)
[11:40:06] [api] POST /discover/batch/rank — 4 segment(s)
[11:40:38] [discover] batch done — 4/4 segment(s) ranked
```

No Logfire token required for stdout logs.

### Step 5 — Discover batch (UI)

When you click **Run Discover on all**:

1. **Ambiguity (all at once)** — parallel LLM calls check every segment against the test
   corpus. Segments that are already clear skip Q&A.
2. **Answer all** — one page shows every segment that needs clarifying questions. Fill them
   all in, then click **Proceed — rank all**.
3. **Conflicts (all at once)** — if any answers collide, one page asks for tie-break rules
   per affected segment.
4. **Rank (all at once)** — synthesize + rank each segment on the 3 test sites
   sequentially server-side. Results show pass/fail and fitment per site.

Failures on one segment do not stop the rest. Ambiguity/conflicts/rank errors are recorded
per segment in the results.

### Command line

```bash
node run.mjs cartesiankinetics.com
node run.mjs --vendors vendors.txt --concurrency 3
node run.mjs vecnarobotics.com --offering CaseFlow
node run.mjs vecnarobotics.com --icp
node run.mjs vecnarobotics.com --discover --rank 1    # single segment, no Q&A in CLI
node run.mjs vecnarobotics.com --discover-all         # ranks non-ambiguous segments only
```

The CLI `--discover-all` flag skips segments that need clarifying answers — use the UI for
the full batch Q&A flow.

## What you get

```
output/
  <domain>/01-offerings.json         offerings, citations, proof points
  <domain>/03-fit.json               goodFit / badFit for the chosen offering
  <domain>/03-fit.md                 same text, for reading next to example-solution.md
  <domain>/04-icp.json               ICP segment recommendations (≤4 segments)
  <domain>/04-icp.md                 same text, for review
  <domain>/05-discover-batch.json    batch Discover results (all segments)
  <domain>/05-discover-batch.md      readable batch summary
  <domain>/05-discover-rank-<n>.json per-segment rank output (successful segments)
  <domain>/trace.json                step-1 trace
  <domain>/03-trace.json             step-3 trace
  <domain>/04-trace.json             step-4 trace
  offerings.json                     all vendors combined
  offerings.md                       readable review sheet
```

Roughly **30–90s and ~50k tokens per vendor** for step 1, depending on catalogue size.
Step 5 adds ~30–60s per segment for ranking (after Q&A).

## How step 5 works

Step 5 runs the **production Discover ICP pipeline** from `src/prompts/icp/`:

```
ambiguity → conflicts → synthesize → rank
```

| Stage | What it does |
|---|---|
| **Ambiguity** | Reads criteria against the test corpus; asks clarifying questions if the criteria could mean more than one thing |
| **Conflicts** | Checks whether the user's answers contradict each other |
| **Synthesize** | Folds clarifications into one resolved criteria string |
| **Rank** | Scores each test site High / Medium / Low with evidence |

**Test corpus** — fixed 3 sites on team `aaad9ad0-…` (Indianapolis, Oconomowoc, Woodland).
Loaded from Supabase via `lib/testCorpus.mjs`.

**LLM clients** — steps 1–4 use the Responses API (`lib/agent.mjs`). Step 5 uses Chat
Completions (`lib/chatCompletion.mjs`) to match production Discover.

**API endpoints** (local server):

| Endpoint | Purpose |
|---|---|
| `POST /api/discover/batch/ambiguity` | Check all segments in parallel |
| `POST /api/discover/batch/conflicts` | Check all answer sets in parallel |
| `POST /api/discover/batch/rank` | Synthesize + rank all ready segments |
| `POST /api/discover/ambiguity` | Single-segment ambiguity (legacy) |
| `POST /api/discover/conflicts` | Single-segment conflicts (legacy) |

## How steps 1–4 work

One LLM call per vendor (step 1), with web search enabled. The model finds and reads pages
itself — there is no crawler, no sitemap parsing, no URL heuristics.

Two things happen around that call:

**Citations are verified.** The schema guarantees the *shape* of the answer, not its truth —
a URL that 404s is perfectly valid JSON. So every URL is fetched and classified:

| state | meaning |
|---|---|
| `ok` | loaded, with real content |
| `blocked` | bot protection or a JS-only shell — content unconfirmed |
| `dead` | 404, or no response |

`blocked` exists because a Cloudflare "Just a moment…" page is often served with HTTP 200.
Checking status alone would mark a page we never read as verified.

**Failures are repaired.** If an offering ends up with no citation that opens, the model is
asked again with the specific dead URLs quoted back to it. The retry is kept only if it
genuinely does better.

The offering card from step 1 is the description — step 2 deep-research is parked.

## Tuning it

Almost all the behaviour lives in prompt files, not in code:

| Step | Prompt |
|---|---|
| 1 — offerings | `prompts/find-offerings.md` |
| 3 — fit profile | `prompts/fit-profile.md` |
| 4 — ICP segments | `prompts/icp-recommendations.md` |
| 5 — Discover | `src/prompts/icp/*.md` (shared with production) |

If step 1 results are wrong, start with `prompts/find-offerings.md`. A few rules worth
knowing:

- **Model variants collapse.** `CROSSORTER 700` and `CROSSORTER 1200` are one offering.
- **Platform vs modules is decided by the vendor's own words.** If they say modules can be
  adopted independently, each is an offering; if the parts are only ever pieces of one
  purchase, only the platform is.
- **Search budget is shared across offerings.** Without that rule the agent spent every
  search confirming one well-known customer and left the other offerings with no evidence.

## Tracing

`output/<domain>/trace.json` is written on every run and records each search query, each
page opened, and token usage per attempt. This is the fastest way to work out why two runs
of the same vendor differed — the answer is nearly always a different search.

Set `LOGFIRE_TOKEN` to also stream spans to [Logfire](https://logfire.pydantic.dev) for a
timeline view and history. Without it, everything still works and traces are still written.

Note: the trace shows what the agent **did**, not what it thought. Reasoning summaries
require OpenAI organization verification, and even then return a summary rather than raw
reasoning.

## Known limits

- **Run-to-run variance is real.** Vendors whose site is ambiguous about what is separately
  sellable can return different counts across runs. The trace makes the cause visible.
- **Some sites block us.** Roughly 1 in 10 return 403 behind bot protection. Those citations
  are reported as `blocked`, never as verified.
- **Proof points depend on public evidence.** An empty `proof_points` list usually means
  nothing was published, not that the search failed — the trace shows which.
- **Step 5 is a dev harness.** Production onboarding is documented in `docs/ONBOARDING.md`
  — logic ports into `src/services/onboarding/` and runs through the main app's AI proxy.

## Calibration target

`example-solution.md` is the quality bar the descriptions aim at: mechanism, quantified
outcomes, and a named customer. Compare output against it when judging a change.
