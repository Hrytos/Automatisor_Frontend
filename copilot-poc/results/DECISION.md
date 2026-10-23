# CopilotKit POC — decision

**Status:** Draft — partial evidence: **Ask A6**, **Discover D1** (2026-10-22). A1–A5 and D2–D5 still open.

**Full tables:** [COMPARISON-2026-10-22.md](./COMPARISON-2026-10-22.md)

## Verdict

- [ ] **GO** — adopt CopilotKit + agent server for Ask and Discover
- [ ] **DEFER** — keep backend migration; skip CopilotKit for now
- [ ] **NO-GO** — stay on legacy client/Lambda path

## Evidence index

| Scenario | Legacy artifact | Copilot artifact |
|----------|-----------------|------------------|
| **Ask A6** | [legacy-ask-runs-2026-10-22.json](./legacy-ask-runs-2026-10-22.json) | [copilot-poc-playground-runs-2026-10-22 (1).json](./copilot-poc-playground-runs-2026-10-22%20(1).json) |
| **Discover D1** | [discover legacy log.json](./discover%20legacy%20log.json) | [discover copilot log.json](./discover%20copilot%20log.json) |
| Scenarios | [ask.json](../scenarios/ask.json), [discover.json](../scenarios/discover.json) | same |
| Git commit(s) | _(fill at decision time)_ | |

Legacy exports: Automatisor dev → **Download legacy POC JSON** (Ask drawer or Geo Discovery footer).  
Copilot exports: playground → **Download JSON**.

---

## Head-to-head (recorded runs)

### Ask A6 — “which site fits the my solution” (facilities portfolio)

| | Legacy | Copilot |
|--|--------|---------|
| **totalMs** | 12,117 | 9,402 |
| **Quality** | 5/5 | 5/5 |
| **Persistence** | Supabase | localOnly |

Same ranking (G&B → Target DCs → Love’s NR); Copilot ~**2.7 s** faster with scope warm + cache hit.

### Discover D1 — “What are the warehouses around Atlanta?”

| | Legacy | Copilot |
|--|--------|---------|
| **totalMs** | 155,032 | 126,420 |
| **ttfProgressMs** | 206 | — |
| **siteCount** | 13 | 9 |
| **kind** | area | area |
| **Persistence** | Supabase session | localOnly |

Copilot ~**28.6 s** faster (~18%); **13 vs 9 sites** — review before final usefulness score ([comparison doc](./COMPARISON-2026-10-22.md)).

---

## Rubric summary

| Area | Legacy | Copilot | Pass? |
|------|--------|---------|-------|
| Ask quality (avg ≥4.0) | 5.0 (n=1) | 5.0 (n=1) | **Y** (partial) |
| Discover quality (avg ≥4.0) | 4–5 (D1, n=1) | 4–5 (D1, n=1) | **Partial** |
| Ask total time | 12.1 s | 9.4 s | Copilot faster |
| Discover total time | 155.0 s | 126.4 s | Copilot faster |
| Discover progress UX | Y | Y | **Y** |
| Session / scope | Supabase + in-turn fetch | Agent warm + scopeKey; no chat DB in playground | Partial |
| Prompts not in client bundle | n/a | Not verified | — |

---

## Notes

- **Ask:** Same brain; Copilot win on latency is largely **scope warm**, reproducible in browser with prefetch if desired.
- **Discover:** Same pipeline class; Copilot win on latency is modest; **site count mismatch** on D1 needs spot-check, not a CopilotKit-specific bug hypothesis yet.
- Remaining: **A1–A5**, **D2–D5**, prompt-in-`dist` grep, optional A6 turn-2.

## Next steps if GO

- Wire `VITE_COPILOT_*` in Automatisor (post-review)
- Host agent (e.g. ECS), prompts on server image
- Feature-scoped warm cache in prod (Redis/TTL)

## Next steps if NO-GO / DEFER

- Keep `copilot-poc/` for reference; no prod agent deploy
- Legacy + browser context cache sufficient if only Ask latency parity matters
