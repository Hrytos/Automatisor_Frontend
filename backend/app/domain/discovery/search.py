"""Intent, relevance, nearby search, and area search. Port of services/discovery/
{intent,relevance,nearby,area,util,prompts}.js."""

from __future__ import annotations

import asyncio
import json
import math
import re
from functools import lru_cache
from pathlib import Path

from app.ai.prompts import load_prompt
from app.core.jobs import report_progress
from app.core.jsutil import js_str
from app.domain.discovery.models import complete_json, research_json
from app.domain.discovery.places import (
    MAX_BIAS_MILES,
    address_key,
    clean_domain,
    compact_place,
    haversine_miles,
    location_bias,
    normalize_website,
    search_places,
    zip_of,
)

DATA = Path(__file__).resolve().parents[2] / "data"


@lru_cache
def constants() -> dict:
    return json.loads((DATA / "discovery_constants.json").read_text())


@lru_cache
def relevance_schema() -> dict:
    return json.loads((DATA / "discovery_relevance_schema.json").read_text())


def fill_prompt(template: str, values: dict) -> str:
    out = template
    for k, v in (values or {}).items():
        out = out.replace("{{" + k + "}}", "" if v is None else js_str(v))
    return out


async def map_limited(items: list, limit: int, fn) -> list:
    sem = asyncio.Semaphore(max(1, limit))

    async def run(item):
        async with sem:
            return await fn(item)

    return list(await asyncio.gather(*(run(i) for i in items)))


def progress(phase: str, detail: str) -> None:
    report_progress(phase=phase, detail=detail)


# ---------- intent.js ----------

INTENTS = ["nearby_sites", "area_sites", "ask_sites", "other"]
ASKABLE_TYPES = {"distribution_center", "fulfillment_center", "cold_storage", "cross_dock", "third_party_logistics"}
MAX_LOCATIONS = 50
MAX_HISTORY_TURNS = 8
MAX_HISTORY_CHARS = 300


def _clean_locations(raw) -> list[str]:
    if not isinstance(raw, list):
        return []
    seen, out = set(), []
    for entry in raw:
        value = re.sub(r"[,;]+$", "", js_str(entry or "").strip())
        if not value:
            continue
        key = re.sub(r"\s+", " ", value.lower())
        if key in seen:
            continue
        seen.add(key)
        out.append(value)
        if len(out) >= MAX_LOCATIONS:
            break
    return out


def history_block(history) -> str:
    turns = (history if isinstance(history, list) else [])[-MAX_HISTORY_TURNS:]
    if not turns:
        return "(no earlier messages)"
    lines = []
    for t in turns:
        who = "Assistant" if (t or {}).get("role") == "assistant" else "User"
        said = re.sub(r"\s+", " ", js_str((t or {}).get("content") or "")).strip()[:MAX_HISTORY_CHARS]
        line = f"{who}: {said}"
        if not line.endswith(": "):
            lines.append(line)
    return "\n".join(lines)


async def classify(query: str, history=None, map_view: str = "") -> dict:
    """`map_view` is the place at the map centre ("Memphis, TN 38116") when the user is zoomed
    in to one, so "Parkway Street" means the one there. 'ask_sites' is a question about sites
    (ours, on the map, or shown earlier), answered by ask_sites.py."""
    t = js_str(query or "").strip()
    if not t:
        return {"intent": "other", "locations": [], "reply": "Ask me to find sites near an address."}
    data = await complete_json(
        fill_prompt(
            load_prompt("discovery/intent.md"),
            {
                "HISTORY": history_block(history or []),
                "QUERY": t,
                "MAP_VIEW": js_str(map_view or "").strip() or "not known (the map is zoomed out)",
            },
        )
    )
    data = data if isinstance(data, dict) else {}
    intent = data.get("intent") if data.get("intent") in INTENTS else "other"
    state = js_str(data.get("state") or "").strip().upper()
    return {
        "intent": intent,
        "locations": [] if intent == "other" else _clean_locations(data.get("locations")),
        "reply": js_str(data.get("reply") or "").strip(),
        "facilityType": data.get("facility_type") if data.get("facility_type") in ASKABLE_TYPES else "",
        # Where and whom, for answering from our own sites.
        "state": state if re.fullmatch(r"[A-Z]{2}", state) else "",
        "city": js_str(data.get("city") or "").strip(),
        "company": js_str(data.get("company") or "").strip(),
        # The question is about the sites the last answer showed ("which of them...").
        "aboutShown": data.get("about_shown") is True,
        # Advice or detail about facilities: the facility card's Ask Automatisor answers it.
        "facilityHelp": intent == "ask_sites" and data.get("facility_help") is True,
        # Judging sites as sales targets: the facility card answers it, not Discover.
        "qualify": intent == "ask_sites" and data.get("qualify") is True,
        # "no need to find new ones": answer from our sites only, never a live search.
        "oursOnly": intent == "ask_sites" and data.get("ours_only") is True,
        # About the sites in the map view: answered from those, never from the town at the centre.
        "inView": intent == "ask_sites" and data.get("in_view") is True,
        # "Show me the others": the next page of the sites the last answer listed.
        "more": intent != "other" and data.get("more") is True,
    }


# ---------- relevance.js ----------

FACILITY_TYPES = {"warehouse", "distribution_center", "fulfillment_center", "cold_storage", "cross_dock", "third_party_logistics"}


def _clean_sources(raw) -> list[str]:
    if not isinstance(raw, list):
        return []
    out: list[str] = []
    for e in raw:
        url = js_str(e or "").strip()
        if not re.match(r"^https?://", url, re.I) or url in out:
            continue
        out.append(url)
        if len(out) >= 5:
            break
    return out


async def check_relevance(candidate: dict) -> dict:
    """Web-grounded check that the company really operates a warehouse here. Fails closed."""
    prompt = fill_prompt(
        load_prompt("discovery/relevance.md"),
        {k: candidate.get(k) if candidate.get(k) is not None else "undefined" for k in ("name", "website", "address", "mapsUri", "sourceQuery")},
    ).replace("{{WAREHOUSE_RULES}}", load_prompt("discovery/warehouse-rules.md").rstrip("\n"))
    try:
        res = await research_json(prompt, relevance_schema())
        data = res["data"] if isinstance(res["data"], dict) else {}
        sources = _clean_sources(data.get("sources"))
        types = list(dict.fromkeys(t for t in data.get("facility_types") or [] if t in FACILITY_TYPES)) if isinstance(data.get("facility_types"), list) else []
        return {
            "isRelevant": bool(data.get("is_relevant")),
            "siteType": js_str(data.get("site_type") or ""),
            "serves": js_str(data.get("serves") or "unknown"),
            "goods": js_str(data.get("goods") or ""),
            "facilityTypes": types or ["warehouse"],
            "reason": js_str(data.get("reason") or "Marked not relevant."),
            "companyWebsite": clean_domain(data.get("company_website")),
            "citations": sources or res["citations"],
        }
    except Exception:  # noqa: BLE001
        # failed is set only here, so callers can tell "checked: no" from "could not check".
        return {"isRelevant": False, "failed": True, "siteType": "", "serves": "unknown", "goods": "", "facilityTypes": [], "reason": "Relevance check failed after retries.", "citations": []}


# ---------- nearby.js ----------

QUERIES = ["warehouse", "distribution center", "fulfillment center", "cold storage warehouse", "cross dock warehouse", "inventory storage warehouse"]
PRIMARY_ACCEPTED_MINIMUM = 5
RADIUS_BANDS_MILES = [3, 5, 10, 15]
RADIUS_STEP_MILES = 3
MAX_SEARCH_RADIUS_MILES = math.floor(MAX_BIAS_MILES)
CONCURRENCY = 6
BARREN_BANDS_BEFORE_STOP = 3
TERMINAL_CODES = {"no_coordinates", "closed", "no_website", "not_warehouse"}
US_ADDRESS = re.compile(r",\s*USA$", re.I)
BARE_ZIP = re.compile(r"^\d{5}$")
STREET_LINE = re.compile(
    r"^\d+\s|\b(street|avenue|road|boulevard|lane|drive|highway|freeway|parkway|turnpike|court|place|terrace|circle|loop|trail|plaza|square|row|walk|way)\b", re.I
)


class NeedsSpecificAddress(Exception):
    def __init__(self, input_: str, kind: str, resolved: str = ""):
        super().__init__(f'Anchor "{input_}" is {kind}{f" (matched {resolved})" if resolved else ""}.')
        self.input, self.kind, self.resolved = input_, kind, resolved


def _expanding_radii():
    yield from RADIUS_BANDS_MILES
    r = RADIUS_BANDS_MILES[-1] + RADIUS_STEP_MILES
    while r <= MAX_SEARCH_RADIUS_MILES:
        yield r
        r += RADIUS_STEP_MILES


def _ranking_bands(max_radius: float) -> list:
    bands = list(RADIUS_BANDS_MILES)
    r = RADIUS_BANDS_MILES[-1] + RADIUS_STEP_MILES
    while r <= max_radius:
        bands.append(r)
        r += RADIUS_STEP_MILES
    return bands


def _assigned_band(distance: float, bands: list):
    return next((r for r in bands if distance <= r), bands[-1])


def _rank_by_bands(sites: list, bands: list) -> list:
    ranked, seen = [], set()
    for r in bands:
        in_band = sorted((s for s in sites if s["placeId"] not in seen and s["distanceMiles"] <= r), key=lambda s: s["distanceMiles"])
        for s in in_band:
            ranked.append(s)
            seen.add(s["placeId"])
    return ranked


def _code_rejection(place: dict, target_zip: str, require_zip: bool, distance: float, radius: float) -> str:
    if place["lat"] is None or place["lng"] is None:
        return "no_coordinates"
    if distance > radius:
        return "too_far"
    if require_zip and zip_of(place["address"]) != target_zip:
        return "wrong_area"
    if place["businessStatus"] and place["businessStatus"] != "OPERATIONAL":
        return "closed"
    if not place["website"]:
        return "no_website"
    text = f"{place['name']} {' '.join(place['types'])}".lower()
    if any(term and term in text for term in constants()["EXCLUDED_PLACE_TEXT"]):
        return "not_warehouse"
    return ""


async def _fetch_band(anchor: dict, anchor_key: str, radius: float, known: dict, queries: list) -> int:
    async def one(q):
        try:
            return q, await search_places(q, location_bias(anchor, radius))
        except Exception:  # noqa: BLE001
            return q, []

    fresh = []
    for query, places in await asyncio.gather(*(one(q) for q in queries)):
        for raw in places:
            place = compact_place(raw)
            if not place["placeId"] or place["placeId"] == anchor["placeId"]:
                continue
            if address_key(place["address"]) == anchor_key or place["placeId"] in known:
                continue
            known[place["placeId"]] = {**place, "sourceQuery": query}
            fresh.append(known[place["placeId"]])
    for p in fresh:
        p["distanceMiles"] = math.inf if p["lat"] is None or p["lng"] is None else round(haversine_miles(anchor, p) * 10) / 10
    return len(fresh)


def _accepted_site(place: dict, verdict: dict, target_zip: str, bands: list) -> dict:
    """A place that passed the relevance check, in the shape the results use."""
    return {
        "placeId": place["placeId"],
        "name": place["name"],
        "address": place["address"],
        "lat": place["lat"],
        "lng": place["lng"],
        "photoName": place["photoName"],
        "website": normalize_website(place["website"]),
        "zip": zip_of(place["address"]),
        "zipMatch": zip_of(place["address"]) == target_zip,
        "mapsUri": place["mapsUri"],
        "distanceMiles": place["distanceMiles"],
        "radiusMiles": _assigned_band(place["distanceMiles"], bands),
        "siteType": verdict["siteType"] or place["sourceQuery"],
        "facilityTypes": verdict["facilityTypes"],
        "reason": verdict["reason"],
        "citations": verdict["citations"],
        # The company's own domain as the check read it (used when the site is saved).
        "companyWebsite": verdict.get("companyWebsite") or "",
    }


async def _run_search_phase(
    anchor, anchor_key, target_zip, require_zip, queries, stop_when, accepted, known, rejected, checked, skip=None, on_accept=None
) -> dict:
    """`skip`: sites we already have, never sent to the relevance check: a set of place ids, or a
    test (place) -> True for ours (the same place id or the same street address).
    `on_accept`: called with each accepted site as soon as its check passes, up to `stop_when`."""
    searched: list = []
    streamed = len(accepted)
    current = accepted
    barren = 0
    texts = constants()["REJECTION_TEXT"]
    is_skipped = skip if callable(skip) else (lambda place: bool(skip) and place.get("placeId") in skip)
    for radius in _expanding_radii():
        searched.append(radius)
        bands = _ranking_bands(radius)
        progress("searching", f"within {radius} miles")
        await _fetch_band(anchor, anchor_key, radius, known, queries)
        accepted_ids = {s["placeId"] for s in current}
        candidates = []
        for pid, place in known.items():
            if pid in accepted_ids or pid in checked:
                continue
            if is_skipped({**place, "placeId": pid}):
                continue
            if (rejected.get(pid) or {}).get("code") in TERMINAL_CODES:
                continue
            code = _code_rejection(place, target_zip, require_zip, place["distanceMiles"], radius)
            if code:
                rejected[pid] = {"name": place["name"], "address": place["address"], "code": code, "reason": texts[code]}
                continue
            rejected.pop(pid, None)
            candidates.append(place)
        candidates.sort(key=lambda p: p["distanceMiles"])
        barren = 0 if candidates else barren + 1
        if candidates:
            progress("verifying", f"{len(candidates)} sites")
            for p in candidates:
                checked.add(p["placeId"])
            async def judged(p):
                nonlocal streamed
                place, verdict = await _verdict(p)
                if on_accept and verdict["isRelevant"] and streamed < stop_when:
                    streamed += 1
                    on_accept(_accepted_site(place, verdict, target_zip, bands))
                return place, verdict

            verdicts = await map_limited(candidates, CONCURRENCY, judged)
            for place, verdict in verdicts:
                if not verdict["isRelevant"]:
                    rejected[place["placeId"]] = {"name": place["name"], "address": place["address"], "reason": verdict["reason"]}
                    continue
                current.append(_accepted_site(place, verdict, target_zip, bands))
        current = _rank_by_bands(current, bands)
        if len(current) >= stop_when:
            break
        if barren >= BARREN_BANDS_BEFORE_STOP:
            progress("searching", "no more nearby")
            break
    return {"accepted": current, "searchedBands": searched}


async def _verdict(place: dict):
    return place, await check_relevance(place)


async def resolve_anchor(address: str) -> dict:
    """A typed location -> a searchable pin, or NeedsSpecificAddress explaining why not."""
    input_ = js_str(address or "").strip()
    bare = bool(BARE_ZIP.match(input_))
    places = await search_places(f"{input_} USA" if bare else input_, max_result_count=1)
    if not places:
        raise NeedsSpecificAddress(input_, "bad-zip" if bare else "unknown")
    anchor = compact_place(places[0])
    if anchor["lat"] is None or anchor["lng"] is None:
        raise NeedsSpecificAddress(input_, "unknown")
    if not US_ADDRESS.search(anchor["address"]):
        raise NeedsSpecificAddress(input_, "bad-zip" if bare else "not-us", anchor["address"])
    zip_ = zip_of(anchor["address"])
    if not zip_:
        first = anchor["address"].split(",")[0].strip()
        raise NeedsSpecificAddress(input_, "no-zip" if STREET_LINE.search(first) else "too-broad", anchor["address"])
    if bare and zip_ != input_:
        raise NeedsSpecificAddress(input_, "bad-zip", anchor["address"])
    return {"anchor": anchor, "zip": zip_}


# Most sites a search near an address returns (10 inclusive).
NEARBY_LIMIT = 10


async def find_nearby_sites(address: str, limit: int = NEARBY_LIMIT, prefer: str = "", skip=None) -> dict:
    limit = min(max(1, int(limit or NEARBY_LIMIT)), NEARBY_LIMIT)
    input_ = js_str(address or "").strip()
    progress("locating", input_)
    resolved = await resolve_anchor(input_)
    anchor, target_zip = resolved["anchor"], resolved["zip"]
    anchor_key = address_key(anchor["address"])
    queries = constants()["QUERIES_FOR"].get(prefer) or QUERIES
    known: dict = {}
    rejected: dict = {}
    checked: set = set()
    searched: list = []
    # Inside the ZIP first, up to the limit; further out only when the ZIP has too few.
    primary = await _run_search_phase(
        anchor, anchor_key, target_zip, True, queries, max(PRIMARY_ACCEPTED_MINIMUM, limit), [], known, rejected, checked, skip
    )
    searched.extend(primary["searchedBands"])
    accepted = primary["accepted"]
    fallback_used = len(accepted) < limit
    if fallback_used:
        progress("widening", "looking further out")
        fallback = await _run_search_phase(anchor, anchor_key, target_zip, False, queries, limit, accepted, known, rejected, checked, skip)
        accepted = fallback["accepted"]
        for r in fallback["searchedBands"]:
            if r not in searched:
                searched.append(r)
    max_radius = searched[-1] if searched else RADIUS_BANDS_MILES[-1]
    return {
        "resolvedAddress": anchor["address"],
        "zip": target_zip,
        "radiusMiles": max_radius,
        "radiusBands": searched,
        "fallbackUsed": fallback_used,
        # Checks still running when the limit was reached can pass a few more: never more than the limit.
        "sites": _rank_by_bands(accepted, _ranking_bands(max_radius))[:limit],
        "fetched": len(known),
        "checked": len(checked),
    }


async def find_zip_sites(zip_code: str, limit: int = 10, skip=None, on_site=None) -> dict:
    """"Find more warehouses" on the map: up to `limit` warehouses inside one ZIP. The same search
    as find_nearby_sites with the ZIP rule only (no widening). `skip` holds the sites we already
    have (place ids, or a test); `on_site` gets each warehouse as soon as its check passes."""
    resolved = await resolve_anchor(js_str(zip_code or "").strip())
    anchor, target_zip = resolved["anchor"], resolved["zip"]
    found: list = []

    def accept(site: dict) -> None:
        found.append(site)
        if on_site:
            on_site(site)

    phase = await _run_search_phase(
        anchor, address_key(anchor["address"]), target_zip, True, QUERIES, limit, [], {}, {}, set(), skip, accept
    )
    # Checks already running when the limit was reached may have passed more.
    return {"zip": target_zip, "sites": (found or phase["accepted"])[:limit]}


# ---------- area.js ----------

PROPOSE_MULTIPLIER = 3
MIN_PROPOSED = 12
MAX_PROPOSED = 24
US_NAMED = re.compile(r"\b(usa|u\.?s\.?a?|united states)\b", re.I)


def _norm(v) -> str:
    return re.sub(r"\s+", " ", re.sub(r"[^a-z0-9 ]+", " ", js_str(v or "").lower())).strip()


def _squash(v) -> str:
    return _norm(v).replace(" ", "")


def _house_number(v) -> str:
    m = re.match(r"^(\d+)\b", _norm(v))
    return m.group(1) if m else ""


def _town_of(address) -> str:
    parts = js_str(address).split(",")
    return _norm(parts[1] if len(parts) > 1 else "")


def _same_street(proposed, resolved) -> bool:
    want = _squash(re.sub(r"^\d+\s*", "", js_str(proposed)))
    if len(want) < 4:
        return False
    if want[: min(10, len(want))] in _squash(resolved):
        return True
    a = {w for w in _norm(re.sub(r"^\d+\s*", "", js_str(proposed))).split(" ") if len(w) > 2}
    b = {w for w in _norm(resolved).split(" ") if len(w) > 2}
    if not a:
        return False
    return sum(1 for w in a if w in b) / len(a) >= 0.5


async def _verify_site(site: dict) -> dict | None:
    try:
        places = await search_places(f"{site.get('company')}, {site.get('street_address')}, {site.get('city')}", max_result_count=1)
    except Exception:  # noqa: BLE001
        places = []
    if not places:
        return None
    place = compact_place(places[0])
    if not US_ADDRESS.search(place["address"]) or place["lat"] is None or place["lng"] is None:
        return None
    if not _same_street(site.get("street_address"), place["address"]):
        return None
    wanted, found = _house_number(site.get("street_address")), _house_number(place["address"])
    src = js_str(site.get("source_url") or "")
    return {
        **place,
        "sourceQuery": site.get("submarket"),
        "submarket": js_str(site.get("submarket") or "").strip(),
        "claimedAddress": f"{site.get('street_address')}, {site.get('city')}",
        "addressDisputed": bool(wanted and found and wanted != found),
        "modelSource": src if re.match(r"^https?://", src, re.I) else "",
        "town": _town_of(place["address"]),
    }


def _spread_by_submarket(sites: list) -> list:
    lanes: dict[str, list] = {}
    for s in sites:
        lanes.setdefault(s.get("submarket") or "other", []).append(s)
    ordered = []
    took = True
    while took:
        took = False
        for q in lanes.values():
            if q:
                ordered.append(q.pop(0))
                took = True
    return ordered


def _area_label(asked: str, resolved: str) -> str:
    def flat(v):
        return re.sub(r"[^a-z0-9]+", " ", v.lower()).strip()

    if flat(asked) in flat(resolved):
        return resolved
    qualified = "," in asked
    parts = [p.strip() for p in resolved.split(",")]
    parts = parts[-1:] if qualified else parts[-2:]
    asked_words = flat(asked).split(" ")
    region = [p for p in parts if p and flat(p) not in asked_words]
    return f"{asked}, {', '.join(region)}" if region else asked


async def _resolve_area(name: str) -> dict:
    try:
        places = await search_places(name if US_NAMED.search(name) else f"{name}, USA", max_result_count=1)
    except Exception:  # noqa: BLE001
        places = []
    if not places:
        raise NeedsSpecificAddress(name, "unknown")
    place = compact_place(places[0])
    if not US_ADDRESS.search(place["address"]):
        raise NeedsSpecificAddress(name, "not-us", place["address"])
    return place


async def find_area_sites(area: str, limit: int = 5, prefer: str = "", skip=None) -> dict:
    name = js_str(area or "").strip()
    count = min(MAX_PROPOSED, max(MIN_PROPOSED, limit * PROPOSE_MULTIPLIER))
    progress("locating", name)
    anchor = await _resolve_area(name)
    resolved_name = _area_label(name, anchor["address"])
    progress("researching", f"warehouse operators around {name}")
    res = await research_json(
        fill_prompt(load_prompt("discovery/area.md"), {"AREA": resolved_name, "COUNT": count, "PREFERENCE": constants()["AREA_PREFERENCE"].get(prefer) or ""}),
        constants()["AREA_SCHEMA"],
        max_searches=12,
    )
    data = res["data"] if isinstance(res["data"], dict) else {}
    proposed = data.get("sites") if isinstance(data.get("sites"), list) else []
    if not proposed:
        return {"area": resolved_name, "asked": name, "proposed": 0, "verified": 0, "sites": [], "submarkets": []}
    progress("confirming", f"{len(proposed)} sites on the map")
    checked_places = await map_limited(proposed, CONCURRENCY, _verify_site)
    seen, verified = set(), []
    for p in checked_places:
        if not p or p["placeId"] in seen:
            continue
        seen.add(p["placeId"])
        verified.append(p)
    # The warehouse check reads a company's own site, so a place without one cannot be verified.
    # Sites we already have (skip: (place) -> True for ours) are not checked again.
    checkable = [p for p in verified if p["website"] and not (skip and skip(p))]
    progress("verifying", f"{len(checkable)} sites")
    verdicts = await map_limited(checkable, CONCURRENCY, _verdict)
    passed = [
        {
            "placeId": p["placeId"],
            "name": p["name"],
            "address": p["address"],
            "lat": p["lat"],
            "lng": p["lng"],
            "photoName": p["photoName"],
            "verified": True,
            "submarket": p["submarket"],
            "facilityTypes": v["facilityTypes"],
            "zip": zip_of(p["address"]),
            "website": normalize_website(p["website"]),
            "mapsUri": p["mapsUri"],
            "reason": v["reason"],
            # The company's own domain as the check read it (used when the site is saved).
            "companyWebsite": v.get("companyWebsite") or "",
            "sources": [s for s in [p["modelSource"], *(v["citations"] or [])] if s][:6],
            "addressDisputed": p["addressDisputed"],
            "claimedAddress": p["claimedAddress"],
        }
        for p, v in verdicts
        if v["isRelevant"]
    ]
    sites = _spread_by_submarket(passed)
    return {
        "area": resolved_name,
        "asked": name,
        "proposed": len(proposed),
        "verified": len(verified),
        "checked": len(checkable),
        # Found but skipped: already ours.
        "known": sum(1 for p in verified if skip(p)) if skip else 0,
        "accepted": len(passed),
        "sites": sites,
        "submarkets": list(dict.fromkeys(s["submarket"] for s in sites if s.get("submarket"))),
    }
