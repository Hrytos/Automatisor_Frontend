# Solution Finder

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
cp .env.example .env      # add your OPENAI_API_KEY
npm install               # only needed if you want Logfire tracing
```

Node 18+. There are **no required dependencies** — the pipeline runs on Node's built-in
`fetch`. `npm install` only pulls the optional Logfire packages.

The API key needs access to the **Responses API** and the **`web_search`** tool.

## Use it

Web UI — a domain box and a button:

```bash
npm start          # http://localhost:5178
```

Command line:

```bash
node run.mjs cartesiankinetics.com
node run.mjs --vendors vendors.txt --concurrency 3
node run.mjs --vendors vendors.txt --only exotec
node run.mjs vecnarobotics.com --offering CaseFlow
node run.mjs vecnarobotics.com --icp
```

After step 1, pick an offering in the UI (**Use this offering**) or pass
`--offering` on the command line. That builds the fit profile (goodFit / badFit).
Then **Generate ICP recommendations** (or `--icp` on the CLI).

The offering card from step 1 is the description — step 2 deep-research is parked.

## What you get

```
output/
  <domain>/01-offerings.json    offerings, citations, proof points
  <domain>/03-fit.json          goodFit / badFit for the chosen offering
  <domain>/03-fit.md            same text, for reading next to example-solution.md
  <domain>/04-icp.json          ICP segment recommendations (criteria per segment)
  <domain>/04-icp.md            same text, for review
  <domain>/trace.json           step-1 trace — what the agent searched and opened
  <domain>/03-trace.json        step-3 trace
  <domain>/04-trace.json        step-4 trace
  offerings.json                all vendors combined
  offerings.md                  readable review sheet
```

Roughly **30–90s and ~50k tokens per vendor**, depending on catalogue size.

## How it works

One LLM call per vendor, with web search enabled. The model finds and reads pages itself —
there is no crawler, no sitemap parsing, no URL heuristics.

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

## Tuning it

Almost all the behaviour lives in `prompts/find-offerings.md`, not in code. If results are
wrong, that file is where to look. It defines what counts as an offering, how to collapse
model variants into one entry, how to treat a platform versus the modules inside it, and
how to spend the search budget.

Every rule in there came from an observed failure. A few worth knowing:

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

## Calibration target

`example-solution.md` is the quality bar the descriptions aim at: mechanism, quantified
outcomes, and a named customer. Compare output against it when judging a change.
