"""Fact-checked warehouse check for one place clicked on the Discover map.

Port of src/services/discovery/factCheckedCheck.js (checkFromSources and verifyClaimsOnSources)
and src/services/discovery/checkPlace.js. The description is written ONLY from facts whose
quotes were found on pages we read with Exa:

  1. find links: Exa search and OpenAI web search (links only), at once
  2. read the pages with Exa; under 2 readable pages, one more Exa search
  3. AI call 1 lists facts, each with an exact quote, its page and the kind of page
  4. code keeps only facts whose quote is really on that page, marks the company's own
     pages by domain and puts the most trusted first
  5. AI call 2 sees only those facts and writes verdict, tags and description; code
     rejects any number not in the facts (one retry)
"""

from __future__ import annotations

import asyncio
import json
import re
import time
from urllib.parse import urlparse

from app.ai.openai_client import create_chat_completion, default_model, get_assistant_content
from app.ai.prompts import load_prompt
from app.core.auth import CurrentUser
from app.core.endpoint import endpoint
from app.domain.discovery.models import research_json
from app.domain.discovery.places import clean_domain
from app.domain.discovery.search import FACILITY_TYPES
from app.integrations.exa import exa_contents, exa_search

MAX_PAGES = 8
MIN_READABLE = 2
MIN_QUOTE_CHARS = 15
# Not used as sources: map links, and Exa's own generated place pages.
NOT_READABLE = re.compile(r"(^|\.)(google\.[a-z.]+|goo\.gl|exa\.ai)$", re.I)

NOT_CONFIRMED_REASON = "We couldn't confirm what this company does at this address from public pages."

SOURCE_TYPES = ["company_website", "property_or_government", "news_or_jobs", "directory"]
SOURCE_RANK = {t: i for i, t in enumerate(SOURCE_TYPES)}

LINKS_SCHEMA = {
    "type": "object",
    "additionalProperties": False,
    "required": ["urls", "company_website"],
    "properties": {"urls": {"type": "array", "items": {"type": "string"}}, "company_website": {"type": "string"}},
}
FACTS_SCHEMA = {
    "type": "object",
    "additionalProperties": False,
    "required": ["facts"],
    "properties": {
        "facts": {
            "type": "array",
            "items": {
                "type": "object",
                "additionalProperties": False,
                "required": ["statement", "quote", "url", "scope", "source_type"],
                "properties": {
                    "statement": {"type": "string"},
                    "quote": {"type": "string"},
                    "url": {"type": "string"},
                    "scope": {"type": "string", "enum": ["this_site", "company"]},
                    "source_type": {"type": "string", "enum": SOURCE_TYPES},
                },
            },
        }
    },
}
WRITE_SCHEMA = {
    "type": "object",
    "additionalProperties": False,
    "required": ["finding", "facility_types", "reason", "used_fact_ids"],
    "properties": {
        "finding": {"type": "string", "enum": ["warehouse", "something_else", "nothing_about_this_site"]},
        "facility_types": {"type": "array", "items": {"type": "string", "enum": sorted(FACILITY_TYPES)}},
        "reason": {"type": "string"},
        "used_fact_ids": {"type": "array", "items": {"type": "integer"}},
    },
}
CLAIMS_SCHEMA = {
    "type": "object",
    "additionalProperties": False,
    "required": ["claims"],
    "properties": {
        "claims": {
            "type": "array",
            "items": {
                "type": "object",
                "additionalProperties": False,
                "required": ["claim", "supported", "quote", "url"],
                "properties": {"claim": {"type": "string"}, "supported": {"type": "boolean"}, "quote": {"type": "string"}, "url": {"type": "string"}},
            },
        }
    },
}


# ---- small helpers ----


def url_key(url) -> str:
    try:
        u = urlparse(str(url or ""))
        if not u.hostname:
            raise ValueError
        return f"{re.sub(r'^www\.', '', u.hostname)}{u.path.rstrip('/')}".lower()
    except ValueError:
        return str(url or "").lower()


def host_of(url) -> str:
    try:
        return re.sub(r"^www\.", "", urlparse(str(url or "")).hostname or "").lower()
    except ValueError:
        return ""


def normalize_text(text) -> str:
    """Text as it reads, so a quote matches the page whatever the markup or quote marks."""
    t = str(text or "")
    t = re.sub(r"!?\[([^\]]*)\]\([^)]*\)", r"\1", t)
    t = re.sub("[‘’‛′]", "'", t)
    t = re.sub("[“”″]", '"', t)
    t = re.sub("[‐-―]", "-", t)
    t = re.sub(r"[*_#`>|]", " ", t)
    return re.sub(r"\s+", " ", t).strip().lower()


def quote_on_page(quote, page: dict | None) -> bool:
    """A quote counts only when it is one unbroken run that is really on that page."""
    q = normalize_text(quote)
    if len(q) < MIN_QUOTE_CHARS or re.search(r"\.\.\.|…", str(quote or "")):
        return False
    return q in normalize_text((page or {}).get("text"))


def _numbers_in(text) -> list[str]:
    return [re.sub(r",", "", re.sub(r"[,.]$", "", n)) for n in re.findall(r"\d[\d,.]*\d|\d", str(text or ""))]


async def _json_call(system: str, user: str, schema: dict, name: str) -> dict:
    payload = await create_chat_completion(
        {
            "model": default_model(),
            "messages": [{"role": "system", "content": system}, {"role": "user", "content": user}],
            "response_format": {"type": "json_schema", "json_schema": {"name": name, "strict": True, "schema": schema}},
        }
    )
    try:
        return json.loads(get_assistant_content(payload) or "{}")
    except ValueError:
        return {}


def _pages_block(pages: list[dict]) -> str:
    return "\n\n---\n\n".join(f"[PAGE {i + 1}] URL: {p['url']}\nTITLE: {p['title']}\n{p['text']}" for i, p in enumerate(pages))


def _candidate_block(c: dict) -> str:
    return f"Company name: {c.get('name')}\nAddress: {c.get('address')}\nWebsite: {c.get('website') or 'not known'}"


# ---- links and pages ----


def _rank_pages(pages: list[dict], company_domain: str) -> list[dict]:
    """Company pages first, then the order they were found in."""
    return sorted(pages, key=lambda p: 0 if company_domain and host_of(p["url"]).endswith(company_domain) else 1)


def _add_pages(into: list[dict], more: list[dict]) -> list[dict]:
    seen = {url_key(p["url"]) for p in into}
    for page in more:
        k = url_key(page["url"])
        if k not in seen and not NOT_READABLE.search(host_of(page["url"])):
            seen.add(k)
            into.append(page)
    return into


async def _safe(coro, default):
    try:
        return await coro
    except Exception:  # noqa: BLE001
        return default


async def _read_pages(urls: list[str], candidate: dict, already_read: list[dict] | None = None, company_domain: str = "") -> tuple[list[dict], bool]:
    """Read links with Exa; with too few readable pages, search Exa once more."""
    pages = _add_pages([], already_read or [])
    known = {url_key(p["url"]) for p in pages}
    to_read = [
        u for u in dict.fromkeys(urls or []) if re.match(r"^https?://", str(u), re.I) and url_key(u) not in known and not NOT_READABLE.search(host_of(u))
    ][:MAX_PAGES]
    if to_read:
        _add_pages(pages, await _safe(exa_contents(to_read), []))
    searched_again = False
    if len(pages) < MIN_READABLE:
        searched_again = True
        _add_pages(pages, await _safe(exa_search(f"{candidate.get('name')} warehouse {candidate.get('address')}"), []))
    return _rank_pages(pages, company_domain)[:MAX_PAGES], searched_again


# ---- facts ----


async def _extract_facts(candidate: dict, pages: list[dict]) -> list[dict]:
    if not pages:
        return []
    out = await _json_call(
        load_prompt("discovery/fact-check-facts.md"), f"[SITE]\n{_candidate_block(candidate)}\n\n[PAGES]\n{_pages_block(pages)}", FACTS_SCHEMA, "site_facts"
    )
    return out.get("facts") if isinstance(out.get("facts"), list) else []


def _check_facts(facts: list[dict], pages: list[dict], company_domain: str = "") -> list[dict]:
    """Keep facts whose quote is on their page; set the company's own pages by domain."""
    by_key = {url_key(p["url"]): p for p in pages}
    out = []
    for fact in facts:
        if not quote_on_page(fact.get("quote"), by_key.get(url_key(fact.get("url")))):
            continue
        own = bool(company_domain) and host_of(fact.get("url")).endswith(company_domain)
        kind = "company_website" if own else ("directory" if fact.get("source_type") == "company_website" else fact.get("source_type"))
        out.append({**fact, "source_type": kind if kind in SOURCE_RANK else "directory"})
    return out


def _by_trust(facts: list[dict]) -> list[dict]:
    return sorted(facts, key=lambda f: SOURCE_RANK[f["source_type"]])


def _write_system() -> str:
    return load_prompt("discovery/fact-check-write.md").replace("{{WAREHOUSE_RULES}}", load_prompt("discovery/warehouse-rules.md").rstrip("\n"))


def _facts_block(facts: list[dict]) -> str:
    return "\n".join(f"[{i + 1}] [{f['scope']}] [{f['source_type']}] {f['statement']} (quote: \"{f['quote']}\")" for i, f in enumerate(facts))


def _unsupported_numbers(reason: str, used: list[dict], candidate: dict) -> list[str]:
    pool = set(_numbers_in(" ".join([str(candidate.get("address") or ""), *(f"{f['statement']} {f['quote']}" for f in used)])))
    return [n for n in _numbers_in(reason) if n not in pool]


async def _write_from_facts(candidate: dict, facts: list[dict]) -> dict:
    user = f"[SITE]\nCompany name: {candidate.get('name')}\nAddress: {candidate.get('address')}\n\n[CHECKED FACTS]\n{_facts_block(facts)}"
    system = _write_system()
    out = await _json_call(system, user, WRITE_SCHEMA, "site_verdict")

    def used(o: dict) -> list[dict]:
        return [facts[i - 1] for i in (o.get("used_fact_ids") or []) if isinstance(i, int) and 0 < i <= len(facts)]

    bad = _unsupported_numbers(out.get("reason") or "", used(out), candidate)
    if bad:
        out = await _json_call(
            system,
            f"{user}\n\n[NOTE]\nYour last answer used numbers that are not in the facts: {', '.join(bad)}. Use only numbers from the facts.",
            WRITE_SCHEMA,
            "site_verdict",
        )
        bad = _unsupported_numbers(out.get("reason") or "", used(out), candidate)
    return {"out": out, "usedFacts": used(out), "unsupported": bad}


# ---- the check ----


async def check_from_sources(candidate: dict) -> dict:
    timings: dict[str, float] = {}

    async def timed(name: str, coro):
        t0 = time.monotonic()
        try:
            return await coro
        finally:
            timings[name] = round(time.monotonic() - t0, 1)

    try:
        known_domain = clean_domain(candidate.get("website"))
        state = {"companyWebsite": known_domain, "openaiDomain": "", "openaiLinks": 0, "searchedAgain": False, "factsFound": 0}
        votes: dict[str, int] = {}
        pages: list[dict] = []
        checked: list[dict] = []

        async def openai_links() -> list[str]:
            prompt = load_prompt("discovery/fact-check-links.md").replace("{{CANDIDATE}}", _candidate_block(candidate))
            links = await timed("openaiLinks", _safe(research_json(prompt, LINKS_SCHEMA, "site_links", max_searches=4), None))
            data = (links or {}).get("data") or {}
            state["openaiDomain"] = clean_domain(data.get("company_website"))
            state["companyWebsite"] = state["companyWebsite"] or state["openaiDomain"]
            urls = data.get("urls") if isinstance(data.get("urls"), list) else []
            state["openaiLinks"] = len(urls)
            return urls

        async def add_evidence(urls: list[str], rnd: int, already: list[dict]) -> None:
            nonlocal pages, checked
            seen = {url_key(p["url"]) for p in pages}
            read, again = await timed(f"readPages{rnd}", _read_pages(urls, candidate, already, state["companyWebsite"]))
            state["searchedAgain"] = state["searchedAgain"] or again
            fresh = [p for p in read if url_key(p["url"]) not in seen]
            pages = _add_pages(pages, fresh)
            facts = await timed(f"extractFacts{rnd}", _extract_facts(candidate, fresh))
            state["factsFound"] += len(facts)
            # The given website has no page here (e.g. it redirects): use the domain the pages
            # themselves show is the company's own, so its pages are trusted as such.
            for fact in facts:
                host = clean_domain(fact.get("url")) if fact.get("source_type") == "company_website" else ""
                if host:
                    votes[host] = votes.get(host, 0) + 1
            cw = state["companyWebsite"]
            if not any(cw and host_of(p["url"]).endswith(cw) for p in pages) and votes:
                state["companyWebsite"] = max(votes.items(), key=lambda kv: kv[1])[0]
            checked = _by_trust([*checked, *_check_facts(facts, fresh, state["companyWebsite"])])

        exa_found, openai_urls = await asyncio.gather(
            timed("exaSearch", _safe(exa_search(f"{candidate.get('name')} {candidate.get('address')}"), [])), openai_links()
        )
        own_pages = sum(1 for p in exa_found if known_domain and host_of(p["url"]).endswith(known_domain))
        await add_evidence(openai_urls, 1, exa_found)
        written = await timed("write1", _write_from_facts(candidate, checked)) if checked else None

        # Google's website wins when we read the company's own pages on it; otherwise the domain
        # the pages show is the company's own; then OpenAI's answer; then Google's.
        google_backed = bool(known_domain and any(host_of(p["url"]).endswith(known_domain) for p in pages))
        pages_domain = max(votes.items(), key=lambda kv: kv[1])[0] if votes else ""
        openai_domain = state["openaiDomain"]
        domain_source = (
            "google" if google_backed else "pages" if pages_domain else "search" if openai_domain else "google_unbacked" if known_domain else "none"
        )
        company_website = known_domain if google_backed else (pages_domain or openai_domain or known_domain)
        other_domains = list(dict.fromkeys(d for d in (known_domain, pages_domain, openai_domain) if d and d != company_website))
        debug = {
            "domainSource": domain_source,
            "googleDomain": known_domain,
            "openaiUsed": True,
            "openaiLinks": state["openaiLinks"],
            "exaResults": len(exa_found),
            "ownPagesFromExa": own_pages,
            "pagesRead": len(pages),
            "searchedAgain": state["searchedAgain"],
            "factsFound": state["factsFound"],
            "factsChecked": len(checked),
            "timings": timings,
        }

        def not_confirmed(extra: dict | None = None) -> dict:
            return {
                "isRelevant": False,
                "confirmed": False,
                "facilityTypes": [],
                "reason": NOT_CONFIRMED_REASON,
                "citations": [],
                "companyWebsite": company_website,
                "otherDomains": other_domains,
                "debug": {**debug, **(extra or {})},
            }

        if not written:
            return not_confirmed()
        out, used, unsupported = written["out"], written["usedFacts"], written["unsupported"]
        finding = out.get("finding")
        more = {"finding": finding, "factsUsed": len(used), "unsupportedNumbers": unsupported}
        if unsupported or finding == "nothing_about_this_site" or not str(out.get("reason") or "").strip():
            return not_confirmed(more)
        is_warehouse = finding == "warehouse"
        tags = list(dict.fromkeys(t for t in out.get("facility_types") or [] if t in FACILITY_TYPES))
        return {
            "isRelevant": is_warehouse,
            "confirmed": True,
            "facilityTypes": (tags or ["warehouse"]) if is_warehouse else [],
            "reason": str(out.get("reason")),
            "citations": list(dict.fromkeys(f["url"] for f in used))[:5],
            "companyWebsite": company_website,
            "otherDomains": other_domains,
            "debug": {**debug, **more},
        }
    except Exception as err:  # noqa: BLE001
        return {
            "isRelevant": False,
            "failed": True,
            "confirmed": False,
            "facilityTypes": [],
            "reason": "The check did not finish.",
            "citations": [],
            "debug": {"error": str(err), "timings": timings},
        }


async def verify_claims_on_sources(candidate: dict, description: str, urls: list[str]) -> dict:
    """Check a description against these links only (no extra search). Used to audit saved evidence."""
    usable = [u for u in urls or [] if not NOT_READABLE.search(host_of(u))]
    pages = await _safe(exa_contents(usable), [])
    out = (
        await _json_call(
            load_prompt("discovery/fact-check-claims.md"),
            f"[SITE]\n{_candidate_block(candidate)}\n\n[DESCRIPTION]\n{description}\n\n[PAGES]\n{_pages_block(pages)}",
            CLAIMS_SCHEMA,
            "claim_check",
        )
        if pages
        else {"claims": []}
    )
    by_key = {url_key(p["url"]): p for p in pages}
    claims = [{**c, "checked": bool(c.get("supported")) and quote_on_page(c.get("quote"), by_key.get(url_key(c.get("url"))))} for c in out.get("claims") or []]
    return {"pagesRead": [p["url"] for p in pages], "unreadable": [u for u in urls or [] if url_key(u) not in by_key], "claims": claims}


def _readable(kind) -> str:
    return str(kind or "").replace("_", " ")


@endpoint("discovery")
async def check_place(user: CurrentUser, place: dict | None = None) -> dict:
    """"Is this a warehouse?" for one place (details already loaded in the browser).

    status: 'warehouse' | 'not_warehouse' | 'unconfirmed' (never saved) | 'unknown' (failed, never saved).
    """
    place = place or {}
    verdict = await check_from_sources(
        {
            "name": place.get("name"),
            "website": place.get("website") or "",
            "address": place.get("address"),
            "mapsUri": place.get("mapsUri"),
            "sourceQuery": _readable(place.get("primaryType")) or "map selection",
        }
    )
    if verdict.get("failed"):
        return {
            "status": "unknown",
            "failed": True,
            "reason": "The warehouse check did not finish. Try again in a moment.",
            "facilityTypes": [],
            "sources": [],
        }
    if verdict.get("confirmed") is False:
        return {
            "status": "unconfirmed",
            "reason": verdict["reason"],
            "companyWebsite": verdict.get("companyWebsite") or "",
            "facilityTypes": [],
            "sources": [],
        }
    return {
        "status": "warehouse" if verdict["isRelevant"] else "not_warehouse",
        "reason": verdict["reason"],
        "companyWebsite": verdict.get("companyWebsite") or "",
        "otherDomains": verdict.get("otherDomains") or [],
        "facilityTypes": verdict["facilityTypes"] if verdict["isRelevant"] else [],
        "sources": verdict.get("citations") or [],
    }
