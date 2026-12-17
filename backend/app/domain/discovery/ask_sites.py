"""Answers from the sites we already know (no search, no Google cost). Port of
services/discovery/askSites.js.

The Discover chat has the map's sites (`account_sites` with a position). This module picks the
ones a question is about (a company, a state or city, a ZIP, the sites the last answer showed,
or the sites in the map view) and asks the model to answer from their warehouse evidence.
"""

from __future__ import annotations

import math
import re

from app.ai.prompts import load_prompt
from app.core.jsutil import js_str
from app.domain.discovery.models import complete_json
from app.domain.discovery.search import fill_prompt, history_block

# Sites sent to the model in one question.
MAX_PROMPT_SITES = 80
MAX_EVIDENCE_CHARS = 240
# A city with the asked city's name in it, in another state, counts within this distance.
NEARBY_CITY_MILES = 40

STATE_NAMES = {
    "AL": "alabama", "AK": "alaska", "AZ": "arizona", "AR": "arkansas", "CA": "california", "CO": "colorado",
    "CT": "connecticut", "DE": "delaware", "DC": "district of columbia", "FL": "florida", "GA": "georgia",
    "HI": "hawaii", "ID": "idaho", "IL": "illinois", "IN": "indiana", "IA": "iowa", "KS": "kansas",
    "KY": "kentucky", "LA": "louisiana", "ME": "maine", "MD": "maryland", "MA": "massachusetts",
    "MI": "michigan", "MN": "minnesota", "MS": "mississippi", "MO": "missouri", "MT": "montana",
    "NE": "nebraska", "NV": "nevada", "NH": "new hampshire", "NJ": "new jersey", "NM": "new mexico",
    "NY": "new york", "NC": "north carolina", "ND": "north dakota", "OH": "ohio", "OK": "oklahoma",
    "OR": "oregon", "PA": "pennsylvania", "RI": "rhode island", "SC": "south carolina",
    "SD": "south dakota", "TN": "tennessee", "TX": "texas", "UT": "utah", "VT": "vermont",
    "VA": "virginia", "WA": "washington", "WV": "west virginia", "WI": "wisconsin", "WY": "wyoming",
}

KIND_WORDS = {
    "cold_storage": ["cold storage", "refrigerated", "frozen", "cold chain", "temperature-controlled", "freezer"],
    "third_party_logistics": ["3pl", "third-party logistics", "third party logistics", "contract logistics"],
    "fulfillment_center": ["fulfillment", "fulfilment", "e-commerce", "ecommerce"],
    "distribution_center": ["distribution center", "distribution centre", "distribution facility"],
    "cross_dock": ["cross-dock", "cross dock", "crossdock", "transload"],
}

ZIP_RE = re.compile(r"\b(\d{5})(?:-\d{4})?\b")
STREET_RE = re.compile(r"^(\d+)[A-Za-z]?(?:-\d+)?\s+(?:(?:N|S|E|W|NE|NW|SE|SW|North|South|East|West)\.?\s+)?([A-Za-z0-9]+)", re.I)
LOCATION_ZIP_RE = re.compile(r"^(\d{5})$|\b(\d{5})(?:-\d{4})?\s*(?:,?\s*USA)?$", re.I)


def _norm(value) -> str:
    return re.sub(r"[^a-z0-9]+", " ", js_str(value or "").lower()).strip()


def _num(value) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def _state_of(site: dict) -> str:
    raw = js_str(site.get("state") or "").strip()
    if re.fullmatch(r"[A-Za-z]{2}", raw):
        return raw.upper()
    by_name = next((code for code, name in STATE_NAMES.items() if name == _norm(raw)), "")
    if by_name:
        return by_name
    m = re.search(r",\s*([A-Z]{2})\s+\d{5}", js_str(site.get("address") or ""))
    return m.group(1) if m else ""


def _city_of(site: dict) -> str:
    if site.get("city"):
        return _norm(site["city"])
    parts = js_str(site.get("address") or "").split(",")
    return _norm(parts[-2]) if len(parts) >= 3 else ""


def zip_of_address(address) -> str:
    """The ZIP of an address: its LAST 5-digit number (a house number can have 5 digits too)."""
    found = ZIP_RE.findall(js_str(address or ""))
    return found[-1] if found else ""


def _street_key(address) -> str:
    """"4836|hickory|38141": house number, first word of the street, ZIP. '' without a number."""
    zip_code = zip_of_address(address)
    for part in js_str(address or "").split(","):
        m = STREET_RE.match(part.strip())
        if m:
            return f"{m.group(1)}|{m.group(2).lower()}|{zip_code}" if zip_code else ""
    return ""


def known_site_test(known: list):
    """A test for "is this one of our sites?": the same Google place, or the same street address."""
    place_ids = {s.get("placeId") for s in known if s.get("placeId")}
    streets = {k for k in (_street_key(s.get("address")) for s in known) if k}

    def test(site: dict) -> bool:
        place_id = site.get("placeId") or site.get("place_id")
        if place_id and place_id in place_ids:
            return True
        key = _street_key(site.get("address"))
        return bool(key and key in streets)

    return test


def tags_of(site: dict) -> list:
    """The facility kinds of a site, from its evidence tags or a fresh check."""
    tags = site.get("evidenceTags") or (site.get("check") or {}).get("facilityTypes") or site.get("facilityTypes") or []
    return tags if isinstance(tags, list) else []


def evidence_text(site: dict) -> str:
    raw = site.get("evidenceText") or (site.get("check") or {}).get("reason") or site.get("reason") or ""
    return re.sub(r"\s+", " ", js_str(raw)).strip()


def is_kind(site: dict, kind: str) -> bool:
    """Does the site's evidence say it is this kind? Tags first, then plain words in the evidence."""
    if not kind:
        return True
    if kind in tags_of(site):
        return True
    text = evidence_text(site).lower()
    return any(w in text for w in KIND_WORDS.get(kind, []))


def _miles_between(a: dict, b: dict) -> float:
    rad = math.radians
    d_lat, d_lng = rad(b["lat"] - a["lat"]), rad(b["lng"] - a["lng"])
    h = math.sin(d_lat / 2) ** 2 + math.cos(rad(a["lat"])) * math.cos(rad(b["lat"])) * math.sin(d_lng / 2) ** 2
    return 3958.8 * 2 * math.asin(math.sqrt(h))


def sites_in_place(sites: list, company: str = "", state: str = "", city: str = "", zip_code: str = "") -> list:
    """Our sites in a place: a company (name or website), a state, a city, or a ZIP.
    Each filter that is set must match. [] when no filter is set."""
    c, ct = _norm(company), _norm(city)
    if not c and not state and not ct and not zip_code:
        return []

    def keep(site: dict) -> bool:
        if c:
            hay = f"{_norm(site.get('name'))} {_norm(site.get('website'))}"
            if c not in hay and c.replace(" ", "") not in hay.replace(" ", ""):
                return False
        return not (zip_code and zip_of_address(site.get("address")) != zip_code)

    every = [s for s in sites or [] if keep(s)]
    if not ct:
        return [s for s in every if _state_of(s) == state] if state else every

    # A city: the city itself, and any city with its name in it ("West Memphis" for Memphis).
    # Those count across a state line only when close (West Memphis, AR is; South Portland, ME is not).
    exact = [s for s in every if _city_of(s) == ct and (not state or _state_of(s) == state)]
    located = [s for s in exact if _num(s.get("lat")) and _num(s.get("lng"))]
    centre = (
        {"lat": sum(s["lat"] for s in located) / len(located), "lng": sum(s["lng"] for s in located) / len(located)} if located else None
    )
    exact_ids = {id(s) for s in exact}

    def named(site: dict) -> bool:
        if id(site) in exact_ids or f" {ct} " not in f" {_city_of(site)} ":
            return False
        if not state or _state_of(site) == state:
            return True
        return bool(centre and _num(site.get("lat")) and _num(site.get("lng")) and _miles_between(centre, site) <= NEARBY_CITY_MILES)

    return [*exact, *(s for s in every if named(s))]


def zip_of_location(location) -> str:
    """The ZIP a location string is, when it is a bare ZIP or ends in one."""
    m = LOCATION_ZIP_RE.search(js_str(location or "").strip())
    return (m.group(1) or m.group(2)) if m else ""


def last_shown_sites(history, known_sites: list) -> list:
    """The sites the last answer in the conversation showed (stored on its message)."""
    for msg in reversed(history if isinstance(history, list) else []):
        md = (msg or {}).get("metadata") if (msg or {}).get("role") == "assistant" else None
        if not isinstance(md, dict) or not md.get("sites"):
            continue
        by_id = {s.get("siteId"): s for s in known_sites if s.get("siteId")}
        by_place = {s.get("placeId"): s for s in known_sites if s.get("placeId")}
        out = []
        for stored in md["sites"]:
            ours = by_id.get(stored.get("site_id")) or by_place.get(stored.get("place_id"))
            out.append(
                ours
                or {
                    "siteId": stored.get("site_id") or "",
                    "placeId": stored.get("place_id") or "",
                    "name": stored.get("name"),
                    "address": stored.get("address"),
                    "lat": stored.get("lat"),
                    "lng": stored.get("lng"),
                    "facilityTypes": stored.get("facility_types") or [],
                    "reason": stored.get("reason") or "",
                }
            )
        return out
    return []


def _site_line(site: dict, n: int) -> str:
    tags = tags_of(site)
    evidence = evidence_text(site)[:MAX_EVIDENCE_CHARS]
    return f"[{n}] {site.get('name')} | {site.get('address') or 'no address'} | tags: {', '.join(map(str, tags)) if tags else 'none'} | evidence: {evidence or 'none saved'}"


async def answer_about_sites(question: str, history, sites: list, scope: str = "", facility_type: str = "") -> dict:
    """Answer a question from the given sites: {text, sites (the ones the answer is about), search}."""
    pool = sites
    if len(pool) > MAX_PROMPT_SITES:
        # Too many for one prompt: the asked-for kind first, then the rest.
        matching = [s for s in pool if is_kind(s, facility_type)] if facility_type else []
        ids = {id(s) for s in matching}
        pool = [*matching, *(s for s in pool if id(s) not in ids)][:MAX_PROMPT_SITES]
    extra = f" We know {len(sites)} sites here; the list shows {len(pool)} of them." if len(sites) > len(pool) else ""
    data = await complete_json(
        fill_prompt(
            load_prompt("discovery/ask.md"),
            {
                "SCOPE": f"{scope}{extra}".strip(),
                "HISTORY": history_block(history or []),
                "SITES": "\n".join(_site_line(s, i + 1) for i, s in enumerate(pool)),
                "QUERY": js_str(question or "").strip(),
            },
        )
    )
    data = data if isinstance(data, dict) else {}
    picked, seen = [], set()
    for n in data.get("sites") if isinstance(data.get("sites"), list) else []:
        try:
            i = int(n) - 1
        except (TypeError, ValueError):
            continue
        if 0 <= i < len(pool) and id(pool[i]) not in seen:
            seen.add(id(pool[i]))
            picked.append(pool[i])
    return {
        "text": js_str(data.get("answer") or "").strip() or "I could not answer that from the sites we know.",
        "sites": picked,
        "search": data.get("search") is True,
    }
