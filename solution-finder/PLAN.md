# Roadmap — from a vendor domain to ICP recommendations

This folder builds **step 1** of a five-step pipeline. This document explains what step 1
does, what the remaining steps are for, and the decisions already settled so nobody
re-litigates them.

For how to run what exists today, see `README.md`.

## Why this exists

A seller of warehouse automation has to describe their own product before any account
scoring can happen: what it is, what a good-fit facility looks like, and what a bad-fit one
looks like. That description then drives everything downstream — which buying signals
matter, how each facility scores, which accounts are worth pursuing.

Today that description is typed by hand into a form. It is the slowest part of onboarding a
new customer, and the quality of what they type silently caps the quality of everything
after it. A vague "we automate warehouses" flattens every facility's score toward the
middle and the whole system becomes noise.

The goal: **company domain in → a reviewed solution profile and ICP recommendations out**,
in a few clicks, with the user able to edit at every stage.

## The quality bar

`example-solution.md` is the target. It is not marketing prose. It has:

- **Mechanism** — how the product actually works, naming real components
- **Quantified outcomes** in the vendor's own numbers — 90% of travel, 2x+ UPH, sub-12-month
  ROI, under 4 weeks to implement
- **A named customer with a measured result** — GEODIS Indianapolis, picking efficiency up
  over 100%
- **Fit criteria as measurable thresholds** — "10+ pickers per shift", "2M+ annual case
  volume", "80%+ case pick volume from ground level"

Judge any change to this pipeline by holding its output next to that file.

## The five steps

```
domain
  → 1. offerings        what the vendor sells            ← user picks one     [BUILT]
  → 2. description      deep research on the chosen one  ← user edits
  → 3. fit profile      goodFit / badFit thresholds      ← user edits
  → 4. ICP criteria     segment recommendations          ← user picks/edits
  → 5. assemble         { name, description, goodFit, badFit }
```

Each step reads the previous step's JSON and writes its own. **Editing between steps is just
editing a file**, which is what makes "edit at every stage" cheap, resumable, and free of
hidden state. Keep that property.

## Step 1 — Offerings (built)

One LLM call per vendor with web search enabled. The model finds and reads pages itself,
then every URL it cites is fetched and checked. See `README.md` for output shape.

Measured on real vendors:

| Vendor | Offerings | Proof points |
|---|---|---|
| Vecna Robotics | 6 | 6 |
| Locus Robotics | 4 | 2 |
| Cartesian Kinetics | 6 | 2 |
| Vanderlande | 14 | 3 |
| Swisslog | 15 | 10 |

Roughly 30–90s and ~50k tokens per vendor.

## Steps 2–5 — still to build

### Step 2 — Description

Deep-research the chosen offering: its own pages plus linked case studies. Write the
`description` against the rubric in the bar above — what it is, **the mechanism and why that
mechanism produces the gain**, deployment facts, quantified outcomes, named customer proof.

Every factual claim must trace to a cited page. Drop uncited numbers rather than keep them;
a hallucinated ROI figure is worse than a missing one. Step 1's citation verification
should be reused here unchanged.

### Step 3 — Fit profile (the hard one)

Produce `goodFit` and `badFit` as newline-separated **measurable thresholds**, never prose.

Two findings from research on Vecna, and they shape the whole step:

- **`goodFit` is usually published.** Vecna's case-picking page states outright: *"CaseFlow
  is ideal for case picking operations that: Have 10+ pickers today per shift / Are running
  multiple shifts per day, 5+ days per week / Move more than 2 million cases per year…"* —
  nearly verbatim the `goodFit` block in `example-solution.md`. This is extraction.
- **`badFit` is never published.** No vendor writes "don't sell to us if you have fewer than
  7 pickers" or "frozen environment". Disqualifiers must be **derived** from the mechanism:
  robots absorb travel ⇒ very short pick-face distances are a bad fit; the workflow is
  explicitly case-to-pallet ⇒ pick-to-tote is a bad fit.

So tag every line `source: "published" | "derived"` and show the user which is which.
`badFit` will be almost entirely derived, and this is the stage most needing human review.
Design the UI so the derived lines are the ones that catch the eye.

### Step 4 — ICP recommendations

Generate as many as the solution genuinely supports — no fixed minimum, no padding. Derive
them from the solution alone, and force diversity across axes so they are not several
rewordings of one idea: operation type, scale band, timing or trigger, vertical, workflow
signature.

Each must be a **precise, self-contained criteria statement**, written so a downstream
scorer reads it one way only. Vague criteria are the failure mode here — the same phrase
over the same data lands in different bands depending on how it is read.

### Step 5 — Assemble

Emit `{ name, description, goodFit, badFit }`. Also render markdown so the result can be
held next to `example-solution.md` by eye.

## Decisions already settled

Each of these came from an observed failure. Changing one means re-testing the vendors in
the table above.

- **Offerings are scoped to warehouse and distribution.** Airport baggage, parcel-hub
  sortation and marine cargo are excluded. Without this, Vanderlande returned 40 offerings,
  mostly airport products, and the warehouse flagships were missing entirely.
- **Model variants collapse into one entry.** `CROSSORTER 700` and `CROSSORTER 1200` are one
  offering, not two.
- **Platform vs modules is decided by the vendor's own words**, not by naming. If they say
  modules can be adopted independently, each is an offering; if the parts are only ever
  pieces of one purchase, only the platform is. Assuming the opposite made results oscillate
  between 3 and 6 offerings for the same vendor.
- **Citations are verified against the live web, in three states.** `ok`, `blocked` (bot
  protection or a JS shell — content unconfirmed), `dead`. A Cloudflare challenge page is
  often served with HTTP 200, so a status check alone marks pages we never read as verified.
- **Search budget is shared across offerings.** Left alone, the agent spends every search
  confirming one well-known customer and leaves the other offerings with no evidence.
- **No caching.** Every run checks every URL fresh so each run shows exactly what it found,
  rather than inheriting an earlier run's verdicts.

## Integrating with the ABM app

The output is already shaped for it — step 5 emits exactly the `{ name, description,
goodFit, badFit }` payload the app stores per team. No migration, no new column.

Two things to know when porting:

- **The research must stay server-side.** A browser cannot fetch third-party vendor sites,
  and the API key must not reach the client. This runs as a Node service or Lambda, never
  in the front end.
- **Swap one function.** The direct OpenAI call in `lib/agent.mjs` becomes the app's existing
  chat client, which already handles routing and retries.

Step 4's criteria strings feed the app's existing ICP ranking flow unchanged.

## Open questions

- **Run-to-run variance.** Vendors whose site is ambiguous about what is separately sellable
  return different counts across runs. `output/<domain>/trace.json` records every search and
  page opened, which is how to diagnose it — the cause is nearly always a different search.
- **Should step 4 be grounded in real site data?** Deriving criteria from the solution alone
  is portable but can suggest segments that nothing in the portfolio matches. Grounding them
  against real facilities would guarantee matchable criteria at the cost of portability.
- **Blocked vendors.** Roughly 1 in 10 sites sit behind bot protection. Currently reported
  honestly as `blocked` rather than worked around.
