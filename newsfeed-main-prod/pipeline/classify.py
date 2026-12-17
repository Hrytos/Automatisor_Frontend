"""Classify a group of articles against the 19 events.

The same batching as the event manager's link-source path (M1,
event_manager/event_classifier/tub_classifier.py):

- Articles are grouped by company and site, so each call has one target entity.
- Each group is cut into batches of up to 15 articles (BATCH_ARTICLES), each
  article cut to 8,000 characters.
- Each batch runs once per event category (Business, Finance, Customer, Labor,
  Operational), with only that category's events in the prompt.
- The model returns one item per supporting article, never one merged item.
- The events and rules are the system message, the same text in every call of a category
  (written for "the target company"), so OpenAI bills them at the cached rate; the target
  entity and the articles are the user message. Reasoning effort low. Tested on 2026-12-04:
  92.7% the same tags as before (the model run twice agrees 94.6%), 39% cheaper
  (experiments/cost/RESULTS.md).
"""
import os

from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor

from queries import events_for

from .articles import is_local, place_of
from .clients import ask_json, prompt

BATCH_ARTICLES = 15
MAX_CHARS = 8000

SYSTEM = prompt("classify_system.md")
BATCH = prompt("classify_batch.md")


LOCAL_COMPANY = "the company the article is about"
EFFORT = os.environ.get("FEED_CLASSIFY_EFFORT") or "low"
# The events are written for these; the [TARGET ENTITY] block says who they are.
TARGET_COMPANY, TARGET_SITE = "the target company", "the target site"


def entity_block(company: str, site_address: str, local: bool = False) -> str:
    lines = ["[TARGET ENTITY]", f"Company: {company}"]
    if local:
        lines.append(f"Place: {site_address or 'not stated'}")
        lines.append("This is a local news story about a place. It is not stored for a known account. "
                     "Events are about the company the article is mainly about, at this place.")
    elif site_address:
        lines.append(f"Site address: {site_address}")
        lines.append("The articles are stored for this site. Site events must be about this facility.")
    else:
        lines.append("The articles are stored for the company as a whole.")
    return "\n".join(lines)


def article_block(batch: list[dict], text: dict[str, str]) -> str:
    out = []
    for i, a in enumerate(batch, 1):
        out.append(f"[A{i}] [{a.get('published_date') or 'date unknown'}] {a.get('title') or ''}  <{a['article_url']}>")
        out.append((text.get(a["article_url"]) or a.get("summary") or "")[:MAX_CHARS])
        out.append("")
    return "\n".join(out).strip()


def event_block(cfg: dict, company: str, site_address: str) -> str:
    fmt = lambda s: (s or "").replace("{name}", company).replace("{site_address}", site_address)
    lines = [f"### {cfg['name']}", f"Rubric: {fmt(cfg['rubric'])}"]
    if cfg.get("rules"):
        lines.append("Rules:\n" + fmt(cfg["rules"]))
    if cfg.get("mention"):
        lines.append("Mention in category_value_text when stated: " + ", ".join(cfg["mention"]))
    lines.append(f"Status: \"category_status\", one of {', '.join(cfg['status_values'])}. {cfg['status']}")
    lines.append("Value: " + fmt(cfg["value"]))
    if cfg.get("vendor"):
        lines.append("Vendor: " + fmt(cfg["vendor"]))
    return "\n".join(lines)


def batches(articles: list[dict]) -> list[list[dict]]:
    """Group by company and site, then cut into batches of BATCH_ARTICLES."""
    groups = defaultdict(list)
    for a in articles:
        # A local story has no account: it is its own group, since each one names a different company.
        key = ("local", a["article_id"]) if is_local(a) else (a["account_id"], a.get("site_id"))
        groups[key].append(a)
    out = []
    for group in groups.values():
        group.sort(key=lambda a: a.get("published_date") or "", reverse=True)
        out += [group[i:i + BATCH_ARTICLES] for i in range(0, len(group), BATCH_ARTICLES)]
    return out


def classify_batch(batch: list[dict], text: dict[str, str], sites: dict[str, str]) -> list[dict]:
    """All hits for one batch: one dict per (article, event)."""
    first = batch[0]
    local = is_local(first)
    company = first.get("company_name") or LOCAL_COMPANY
    site_address = sites.get(first.get("site_id") or "", "") or (place_of(first) if local else "")
    refs = {f"A{i}": a for i, a in enumerate(batch, 1)}
    articles_text = article_block(batch, text)
    hits = []
    # A local story is about one place, so it runs the site events too.
    for category, events in events_for(bool(first.get("site_id")) or local).items():
        rules = (BATCH.replace("{events}", "\n\n".join(event_block(e, TARGET_COMPANY, TARGET_SITE) for e in events))
                 .replace("{keys}", "; ".join(e["name"] for e in events))
                 .replace("{{", "{").replace("}}", "}"))
        cut = rules.index("{entity}")
        user = rules[cut:].replace("{entity}", entity_block(company, site_address, local)).replace("{articles}", articles_text)
        result = ask_json(SYSTEM + "\n\n" + rules[:cut], user, effort=EFFORT)
        if "error" in result:
            hits.append({"error": result["error"], "category": category, "articles": list(refs)})
            continue
        for cfg in events:
            for item in result.get(cfg["name"]) or []:
                art = refs.get(str(item.get("article", "")).strip("[] "))
                if not art or not item.get("category_value_text"):
                    continue
                if (item.get("confidence") or 0) < 0.4:
                    continue
                hits.append({
                    "event": cfg["name"],
                    "article": art,
                    "site_address": site_address,
                    "category_status": item.get("category_status"),
                    "category_value": None if item.get("category_value") in (None, "", "null") else str(item["category_value"]),
                    "category_vendor": item.get("category_vendor") if cfg.get("vendor") else None,
                    "category_value_text": item["category_value_text"].strip(),
                    "confidence": float(item.get("confidence") or 0),
                })
    return hits


def classify(articles: list[dict], text: dict[str, str], sites: dict[str, str], workers: int = 4) -> list[dict]:
    with ThreadPoolExecutor(workers) as pool:
        return [h for hits in pool.map(lambda b: classify_batch(b, text, sites), batches(articles)) for h in hits]
