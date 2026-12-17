"""Fact check each hit against the one article it cites.

The same check as the event manager's link path: the claimed fact is checked by a
second call with only the cited article (up to 15,000 characters). A hit is
kept only when the verdict is "supported". Blocked hits are kept in the run
file for review, but they are not written to the event tables.

All the hits of one article (and one site) go in one call, the article once and each claim
judged on its own ([C1], [C2] ...). Tested on 2026-12-04 against one call per hit: the same
verdicts on 40 true and 40 false claims, about half the cost (experiments/cost/RESULTS.md).
The system prompt is the same in every call, so OpenAI bills most of it at the cached rate.
"""

from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor

from .clients import FACT_CHECK_MODEL, ask_json, prompt

SYSTEM = prompt("fact_check.md")
MAX_CHARS = 15_000


def claim_text(hit: dict) -> str:
    claim = hit["category_value_text"]
    if hit.get("category_value"):
        claim += f"\nValue: {hit['category_value']}"
    if hit.get("category_vendor"):
        claim += f"\nVendor: {hit['category_vendor']}"
    if hit.get("category_status"):
        claim += f"\nStatus: {hit['category_status']}"
    return claim


def check_article(group: list[dict], text: dict[str, str]) -> list[dict]:
    """The hits of one article and site, in one call. Returns them with "fact_check" set."""
    art = group[0]["article"]
    entity = f"[TARGET ENTITY]\nCompany: {art.get('company_name') or 'the company the article is about'}"
    if group[0].get("site_address"):
        entity += f"\nSite address: {group[0]['site_address']}"
    claims = [f"[C{n}]\n[EVENT QUESTION]\n{h['event']}\n[CLAIMED FACT]\n{claim_text(h)}" for n, h in enumerate(group, 1)]
    source = (f"[{art.get('published_date') or ''}] {art.get('title') or ''}  <{art['article_url']}>\n"
              + (text.get(art["article_url"]) or art.get("summary") or ""))[:MAX_CHARS]
    r = ask_json(SYSTEM, f"{entity}\n\n" + "\n\n".join(claims) + f"\n\n[SOURCE CONTENT]\n{source}", model=FACT_CHECK_MODEL)
    out = []
    for n, h in enumerate(group, 1):
        v = {} if "error" in r else (r.get(f"C{n}") or {})
        verdict = v.get("verdict") or "error"
        out.append({**h, "fact_check": {
            "verdict": verdict,
            "supported": verdict == "supported",
            "confidence": v.get("confidence"),
            "supporting_quote": v.get("supporting_quote"),
            "reason": v.get("reason") or r.get("error") or ("" if v else "no answer for this claim"),
        }})
    return out


def fact_check(hits: list[dict], text: dict[str, str], workers: int = 8) -> list[dict]:
    """Same order as the hits given (errors dropped)."""
    real = [h for h in hits if "error" not in h]
    groups = defaultdict(list)
    for i, h in enumerate(real):
        groups[(h["article"]["article_id"], h.get("site_address") or "")].append(i)
    done = [None] * len(real)
    with ThreadPoolExecutor(workers) as pool:
        for idx, checked in zip(groups.values(), pool.map(lambda idx: check_article([real[i] for i in idx], text), groups.values())):
            for i, h in zip(idx, checked):
                done[i] = h
    return done
