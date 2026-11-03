# Legacy vs Copilot POC — comparison (2026-10-22)

Signed-in team, same `.env.local` keys. Playground `:5174` + agent `:8787` vs Automatisor `:5173`.

## Summary

| Surface | Scenario | Legacy | Copilot | Winner (this run) |
|---------|----------|--------|---------|-------------------|
| **Ask** | A6 — facilities portfolio fit | 12.1 s, usefulness **5** | 9.4 s, usefulness **5** | **Copilot** (~22% faster); **tie** on quality |
| **Discover** | D1 — warehouses around Atlanta | 155.0 s, **13** sites | 126.4 s, **9** sites | **Copilot** (~18% faster); **legacy** more sites (verify relevance) |

**Brain:** Same `src/services` pipeline (Ask via `askAutomatisorChat`; Discover via `answer()` — legacy persists session, playground uses `runDiscoveryTurnLocal`).

**Copilot adds:** Agent transport, scope warm (Ask), streamed progress (Discover), prompts off client on agent path — not a different ranking model for A6.

---

## Ask — A6 (Facilities portfolio)

**Prompt:** `which site fits the my solution`  
**Scenarios:** [ask.json](../scenarios/ask.json) → A6

| Metric | Legacy | Copilot |
|--------|--------|---------|
| Export | [legacy-ask-runs-2026-10-22.json](./legacy-ask-runs-2026-10-22.json) | [copilot-poc-playground-runs-2026-10-22 (1).json](./copilot-poc-playground-runs-2026-10-22%20(1).json) |
| Run time (UTC) | 12:36:19 | 12:28:30 |
| **totalMs** | 12,117 | 9,402 |
| Context warm | — | 688 ms (topic load) |
| **scopeCacheHit** | — | true |
| **sessionPersisted** | true | false (`localOnly`) |
| **Usefulness (1–5)** | 5 | 5 |

### Answer alignment (both)

1. **G&B Fulfillment — Woodland** — strongest Carte+ fit (3PL / ecom / picking).
2. **Target** — Oconomowoc, Woodland CA, Indianapolis — tiered secondary / lower priority.
3. **Love’s — Locust Grove** — not qualifiable (research not ready).
4. Caveat: fit assessment, not confirmed buying signal; rack/WMS gaps noted.

**Delta:** Copilot reply includes more street addresses; ranking story matches.

---

## Discover — D1 (Area / Atlanta)

**Query:** `What are the warehouses around Atlanta?`  
**Scenarios:** [discover.json](../scenarios/discover.json) → D1

| Metric | Legacy | Copilot |
|--------|--------|---------|
| Export | [discover legacy log.json](./discover%20legacy%20log.json) (discover row) | [discover copilot log.json](./discover%20copilot%20log.json) |
| Run time (UTC) | 12:49:01 | 12:41:42 |
| **totalMs** | 155,032 (~2m 35s) | 126,420 (~2m 6s) |
| **ttfProgressMs** | 206 | not logged in playground export |
| **Headline** | Showing **13** confirmed facilities around Atlanta, GA, USA. | Showing **9** confirmed facilities around Atlanta, GA, USA. |
| **siteCount** | 13 | 9 |
| **kind** | area | area |
| **needsAddress** | false | — |
| **sessionPersisted** | true | false (`localOnly`) |
| Progress UX | Geo Discovery UI | Playground phase labels |

### Interpretation

- **Latency:** Copilot ~**28.6 s** faster; both are multi-minute (LLM + Maps + verification).
- **Site count:** **13 vs 9** — same intent path (`area`) but not identical output; likely verification non-determinism and/or persist vs local wrapper. Spot-check extra legacy sites before scoring completeness.
- **Usefulness (1–5):** Legacy **4–5** if extra sites are valid; Copilot **4–5** if nine are the stable core set — **pending manual site review**.

---

## Combined rubric (partial — n=1 per surface)

| Rubric row | Legacy | Copilot | Pass? |
|------------|--------|---------|-------|
| Ask avg usefulness ≥ 4.0 | 5.0 (A6) | 5.0 (A6) | Y |
| Discover avg usefulness ≥ 4.0 | 4–5 (D1, pending site check) | 4–5 (D1) | Partial |
| Ask total time | 12.1 s | 9.4 s | Copilot faster |
| Discover total time | 155.0 s | 126.4 s | Copilot faster |
| Discover progress visible | Y | Y | Y |
| Session persistence | Y (Ask + Discover) | N (POC) | Different by design |
| Prompts not in client bundle (agent) | n/a | Not verified | — |

---

## Not yet compared

- Ask **A1–A5**
- Discover **D2–D5**
- Ask A6 **second turn** (scope cache follow-up)
- Production build grep for prompt strings in `dist`

See [DECISION.md](./DECISION.md) for verdict when complete.
