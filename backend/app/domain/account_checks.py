"""Checks the Add account flow runs before the Discover map opens.

Port of the server-side parts of src/services/companyWebsite.js, usPresence.js and
accountSiteDiscovery.js (the DNS reachability check stays in the browser).
"""

from __future__ import annotations

import asyncio
import logging
import re
import socket
from datetime import datetime, timezone

from app.ai.prompts import load_prompt
from app.core.auth import CurrentUser
from app.core.db import APIError, maybe_one, rows
from app.core.endpoint import endpoint
from app.domain.discovery.models import research_json
from app.domain.discovery.places import clean_domain, search_places

log = logging.getLogger(__name__)

STOP = {"inc", "llc", "ltd", "corp", "corporation", "co", "company", "the", "group", "holdings", "and"}


# ---------- company website ----------


def _name_words(name) -> list[str]:
    text = str(name or "").lower().replace("&", " and ")
    return [w for w in re.split(r"[^a-z0-9]+", text) if len(w) > 1 and w not in STOP]


def _same_company(a, b) -> bool:
    """True when the listing's name has the company's main word (its first word)."""
    left, right = _name_words(a), set(_name_words(b))
    if not left or not right:
        return False
    main = left[0]
    return main in right or any(w.startswith(main) or main.startswith(w) for w in right)


def _domain_matches_name(domain, name) -> bool:
    host = re.sub(r"[^a-z0-9]", "", str(domain or "").lower())
    return any(len(w) > 2 and w in host for w in _name_words(name))


async def _domain_reachable(domain: str) -> bool:
    """True when the domain (or www.) resolves; a lookup error counts as reachable."""
    bare = re.sub(r"^www\.", "", str(domain or "").strip().lower())
    if not bare:
        return False
    loop = asyncio.get_running_loop()
    for name in (bare, f"www.{bare}"):
        try:
            await loop.getaddrinfo(name, None)
            return True
        except socket.gaierror as err:
            if err.errno not in (socket.EAI_NONAME, getattr(socket, "EAI_NODATA", -5)):
                return True
        except OSError:
            return True
    return False


SEARCH_SCHEMA = {
    "type": "object",
    "additionalProperties": False,
    "required": ["company_website", "sure"],
    "properties": {"company_website": {"type": "string"}, "sure": {"type": "boolean"}},
}

_website_cache: dict[str, dict] = {}


@endpoint("account-checks")
async def company_website(user: CurrentUser, name: str = "", place: str = "") -> dict:
    """{domain, sure, source: 'google' | 'search' | 'none'}. Not sure: the caller asks the user."""
    if not str(name or "").strip():
        return {"domain": "", "sure": False, "source": "none"}
    key = f"{str(name).lower()}|{str(place or '').lower()}"
    if key in _website_cache:
        return _website_cache[key]
    answer = {"domain": "", "sure": False, "source": "none"}
    try:
        for p in await search_places(", ".join(x for x in (name, place) if x), max_result_count=5):
            domain = clean_domain(p.get("websiteUri"))
            if domain and _same_company(name, (p.get("displayName") or {}).get("text")):
                answer = {"domain": domain, "sure": True, "source": "google"}
                break
    except Exception:  # noqa: BLE001
        log.warning("[company website] Google Maps search failed", exc_info=True)
    if not answer["domain"]:
        try:
            prompt = load_prompt("accounts/company-website-search.md").replace("{{NAME}}", str(name)).replace("{{PLACE}}", str(place or "not given"))
            result = await research_json(prompt, SEARCH_SCHEMA, "company_website", max_searches=3)
            data = result.get("data") or {}
            domain = clean_domain(data.get("company_website"))
            if domain:
                trusted = bool(data.get("sure")) and _domain_matches_name(domain, name) and await _domain_reachable(domain)
                answer = {"domain": domain, "sure": trusted, "source": "search"}
        except Exception:  # noqa: BLE001
            log.warning("[company website] web search failed", exc_info=True)
    # A failed search may work later: keep only answers with a domain.
    if answer["domain"]:
        _website_cache[key] = answer
    return answer


# ---------- US presence ----------

US_SCHEMA = {
    "type": "object",
    "additionalProperties": False,
    "properties": {
        "us_sites": {"type": "string", "enum": ["yes", "no", "unknown"]},
        "hq_country": {"type": "string"},
        "reason": {"type": "string"},
    },
    "required": ["us_sites", "hq_country", "reason"],
}

_us_cache: dict[str, dict] = {}


def _plain_reason(text) -> str:
    """The reason without the search's source links."""
    t = re.sub(r"\s*\(\[[^\]]*\]\([^)]*\)\)", "", str(text or ""))
    return re.sub(r"\[([^\]]*)\]\([^)]*\)", r"\1", t).strip()


async def _has_us_sites(db, domain: str) -> bool:
    """Our accounts table already holds this domain with sites (the site search keeps US sites only)."""
    acc = await rows(db.from_("accounts").select("account_id").eq("account_domain", domain).limit(1))
    if not acc:
        return False
    res = await db.from_("account_sites").select("site_id", count="exact", head=True).eq("account_id", acc[0]["account_id"]).execute()
    return int(res.count or 0) > 0


@endpoint("account-checks")
async def us_presence(user: CurrentUser, name: str = "", domain: str = "") -> dict:
    """{usSites: 'yes'|'no'|'unknown', hqCountry, reason, searched}. Never fails: errors are 'unknown'."""
    key = str(domain or "").lower()
    if not key:
        return {"usSites": "unknown", "hqCountry": "", "reason": "", "searched": False}
    if key in _us_cache:
        return _us_cache[key]
    try:
        if await _has_us_sites(user.db, key):
            return {"usSites": "yes", "hqCountry": "", "reason": "We already have US facilities for this company.", "searched": False}
    except APIError:
        pass
    try:
        prompt = load_prompt("accounts/us-presence.md").replace("{{NAME}}", str(name or key)).replace("{{DOMAIN}}", key)
        data = (await research_json(prompt, US_SCHEMA, "us_presence", max_searches=2)).get("data") or {}
        answer = {
            "usSites": data.get("us_sites") if data.get("us_sites") in ("yes", "no") else "unknown",
            "hqCountry": str(data.get("hq_country") or "").strip(),
            "reason": _plain_reason(data.get("reason")),
            "searched": True,
        }
        _us_cache[key] = answer
        return answer
    except Exception:  # noqa: BLE001
        log.warning("[accounts] US check %s", key, exc_info=True)
        return {"usSites": "unknown", "hqCountry": "", "reason": "", "searched": True}


# ---------- site search freshness ----------


@endpoint("account-checks")
async def site_discovery_state(user: CurrentUser, account_id: str = "") -> dict:
    """{siteCount, searchedAt}: the account's sites and accounts.sites_searched_at."""
    db = user.db
    account = await maybe_one(db.from_("accounts").select("sites_searched_at").eq("account_id", account_id))
    res = await db.from_("account_sites").select("site_id", count="exact", head=True).eq("account_id", account_id).execute()
    return {"siteCount": int(res.count or 0), "searchedAt": (account or {}).get("sites_searched_at")}


@endpoint("account-checks")
async def mark_sites_searched(user: CurrentUser, account_id: str = "") -> None:
    await rows(
        user.db.from_("accounts").update({"sites_searched_at": datetime.now(timezone.utc).isoformat()}, returning="minimal").eq("account_id", account_id)
    )
    return None


@endpoint("account-checks")
async def sites_since(user: CurrentUser, account_id: str = "", since: str = "") -> int:
    """How many sites the account got since `since` (the site search's work)."""
    res = await user.db.from_("account_sites").select("site_id", count="exact", head=True).eq("account_id", account_id).gte("created_at", since).execute()
    return int(res.count or 0)
