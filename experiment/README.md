# ICP ranking (per account)

Clarify the criteria against the corpus, settle any conflicting answers, then rank
each account's sites in one call.

```bash
node experiment/test/server.js                       # browser UI on http://localhost:5174
node experiment/test/run.js "80% case pick from ground level"
node experiment/test/run.js "..." --auto              # take option 1 on every question
node experiment/test/run.js "..." --answers 2,1,3     # answer by option number
node experiment/test/run.js "..." --questions-file experiment/.cache/questions/100k-sqft-dc.json --strict-presets
node experiment/test/snapshot-questions.js            # freeze clarifying questions per criteria
node experiment/test/run-parallel-matrix.js             # fair medium/high + varied presets (parallel)
node experiment/test/selftest.js                        # deterministic checks, no LLM
```

Reads `.env` / `.env.local` from the repo root: `VITE_OPENAI_API_KEY`,
`VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`. No install step, no dependencies.
All experiment code is plain JavaScript (`.js`, ES modules — `"type": "module"` in the repo root `package.json`).

| Flag | Effect |
|---|---|
| `--auto` | take option 1 on every question (no prompt) |
| `--answers 2,1,3` | answer by option number; use `\|` to separate when an answer contains a comma |
| `--answers 'ft:my own wording'` | choose the free-text option and supply the text |
| `--strict-presets` | fail instead of falling back when `--answers` runs out of tokens |
| `--questions-file <path>` | reuse a frozen question set instead of recomputing |
| `--refresh` | re-download the research into `.cache/` |
| `--tag <name>` | suffix the report filename, for telling runs apart |

Any other `--flag` is rejected rather than swept into the criteria text.

**What the model sees.** Only the account and site research context —
`account_level_context` and `site_level_context`. The extracted buying signals
(`facility_level_signals` / `account_level_signals`) are deliberately **not** sent: they are
written to assess fit for the seller's own product rather than to describe the site, and they
speculate in the criteria's own vocabulary ("may align ... *if* outbound case picking is
performed to pallets"). Rendered alongside research they were indistinguishable from it and made
up 10% of every ranking prompt. See the note at the top of `code/corpus.js`.

```
criteria
  -> ambiguity   ask only when answers would move sites between bands
  -> conflicts   if two answers cannot both hold, ask which wins (replaces them)
  -> synthesize  one resolved criteria sentence
  -> rank        one call per account → confidence + evidence per site
  -> outputs/    markdown report
```

| Path | Role |
|---|---|
| `test/server.js` | browser UI — same pipeline, for people who do not want a terminal |
| `ui/index.html` | the page it serves (no build step, no dependencies) |
| `test/run.js` | CLI |
| `prompts/` | ambiguity, conflicts, synthesize, rank |
| `code/` | corpus load, ranking, reports (shared library) |
| `output/` | one folder per criteria, markdown reports inside |
| `test/snapshot-questions.js` | freeze a question set per criteria, for repeatable A/B runs |
| `test/run-parallel-matrix.js` | fair medium/high + varied-preset matrix, in parallel |
| `test/run-reasoning-matrix.js` | reasoning-effort comparison runs |
| `test/smoke-cli-server.js` | end-to-end check that CLI and server agree |
| `test/test-set.md` | sample criteria |
| `.cache/` | downloaded research (from Supabase), and any question sets frozen by `snapshot-questions.js` |

## How a site gets its band

The model returns **`evidence` first, then a `score`** from 0.00 to 1.00 — it never picks the
band. The band is derived in code, so two runs cannot disagree about what "High" means:

```
score >= 0.80  ->  High        0.95-1.00  every element stated on this site's own lines
score >= 0.40  ->  Medium      0.60-0.75  defining element present, a qualifier unstated
otherwise      ->  Low         0.15-0.35  generic activity, or the defining element absent
```

A score that cannot be read is **not** zero — the site is reported `Unranked` and kept out of the
band counts, because "no answer" is not "no evidence". An `evidence` field containing a question
mark is treated the same way: the model argued with itself instead of settling first, so the row
is re-asked rather than scored (`isSelfArguing` in `code/rank.js`).

Each account is ranked in one call, so its sites are judged against each other. Accounts over
`ICP_CHUNK_SIZE` sites are split by locality — same street, same town, same call.

## Tuning

| Variable | Default | What it does |
|---|---|---|
| `ICP_REASONING_EFFORT` | model default (medium) | `low` / `medium` / `high` / `xhigh`. Reasoning bills as **output**; `high` roughly doubles output tokens for ~+30% total cost |
| `ICP_MODEL` | `gpt-5.6-luna` | any chat-completions model id |
| `ICP_HIGH_AT` | `0.8` | the High cut point |
| `ICP_MEDIUM_AT` | `0.4` | the Medium cut point |
| `ICP_CHUNK_SIZE` | `15` | sites per ranking call; larger loses sites, smaller costs more |
| `OPTIONA_CONCURRENCY` | `4` | parallel LLM calls |

A full 61-site run is roughly **$0.06–0.10** at medium effort — mostly input, because the
research corpus dominates every prompt.

## Sharing it with colleagues

`node experiment/test/server.js` prints a link. The OpenAI key stays in this process, so the page
never carries it and the link is safe to hand to someone on the same network. Add `--port 8080`
to move it.

Questions are recomputed on every run in both the CLI and the browser — editing
`prompts/ambiguity.md` takes effect immediately, with no cache to invalidate. Pass
`--questions-file` when you deliberately want a frozen set for a repeatable comparison.

The browser and the CLI ask the same questions and rank the same way. One thing differs on
purpose:

- **The corpus is read live.** The CLI reads the file cache in `.cache/`; the server goes to
  Supabase on every run, so a link you hand someone never ranks against a stale copy of the
  research.

Every run still writes the same markdown report into `output/`, tagged `--ui`.
