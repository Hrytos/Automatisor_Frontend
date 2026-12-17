"""Sites from account_sites for the Discover map, saving check results on them, and logging
map clicks. Port of src/api/discoveryMapSites.js and src/api/discoveryClicks.js.

`metadata` is stored two ways (a JSON object, or a JSON-encoded string from an older import).
Everything here reads both and writes back an object with every existing key kept.
The warehouse check lives in `warehouse_evidence` ({tags, evidence_text, sources}), only when
the site passed. Older results in `metadata.discovery_check` are read only without that column.
"""

from __future__ import annotations

import asyncio
import json
import logging
import re
import time
from datetime import datetime, timezone
from urllib.parse import urlparse

from app.core.auth import CurrentUser
from app.core.db import APIError, maybe_one, rows
from app.core.endpoint import endpoint
from app.core.errors import AppError
from app.core.pages import SUPABASE_PAGE_SIZE
from app.domain.addresses import canonical_full_address, is_account_sites_column_error, parse_formatted_us_address
from app.domain.domains import domain_match_key, resolve_account_company_name

log = logging.getLogger(__name__)

US_COUNTRIES = {"us", "usa", "united states", "united states of america"}
EVIDENCE_MAX_AGE_DAYS = 90
SITE_COLUMNS = "site_id, account_id, company_name, full_address, city, state, country, google_maps_uri, metadata, updated_at"

# False once we learn the warehouse_evidence column is not there.
_has_check_column = True


def parse_site_metadata(raw) -> dict:
    value = raw
    if isinstance(value, str):
        try:
            value = json.loads(value)
        except ValueError:
            return {}
    return value if isinstance(value, dict) else {}


def _list(value) -> list:
    return value if isinstance(value, list) else []


def _num(value) -> float | None:
    try:
        n = float(value)
    except (TypeError, ValueError):
        return None
    return n if n == n and n not in (float("inf"), float("-inf")) else None


def _in_us(lat: float, lng: float) -> bool:
    """Rough box around the US incl. Alaska and Hawaii. Catches bad coordinates."""
    return 17 <= lat <= 72 and -180 <= lng <= -64


def _is_stale(when) -> bool:
    try:
        t = datetime.fromisoformat(str(when or "").replace("Z", "+00:00"))
    except ValueError:
        return True
    if t.tzinfo is None:
        t = t.replace(tzinfo=timezone.utc)
    return (datetime.now(timezone.utc) - t).total_seconds() > EVIDENCE_MAX_AGE_DAYS * 86400


def _saved_check(row: dict, meta: dict) -> dict | None:
    """The stored check, or None (then the card runs the check). Evidence 90+ days old runs again."""
    if _has_check_column:
        evidence = row.get("warehouse_evidence")
        if not isinstance(evidence, dict) or _is_stale(row.get("updated_at")):
            return None
        return {
            "status": "warehouse",
            "reason": str(evidence.get("evidence_text") or ""),
            "facilityTypes": _list(evidence.get("tags")),
            "sources": _list(evidence.get("sources")),
        }
    legacy = meta.get("discovery_check") if isinstance(meta.get("discovery_check"), dict) else {}
    if legacy.get("status") != "warehouse":
        return None
    return {
        "status": "warehouse",
        "reason": str(legacy.get("reason") or ""),
        "facilityTypes": _list(legacy.get("facility_types")),
        "sources": _list(legacy.get("sources")),
    }


def to_map_site(row: dict) -> dict | None:
    meta = parse_site_metadata(row.get("metadata"))
    gps = meta.get("gps_coordinates") if isinstance(meta.get("gps_coordinates"), dict) else {}
    lat, lng = _num(gps.get("latitude")), _num(gps.get("longitude"))
    if lat is None or lng is None or not _in_us(lat, lng):
        return None
    country = str(row.get("country") or "").strip().lower()
    if country and country not in US_COUNTRIES:
        return None
    return {
        "siteId": row.get("site_id"),
        "accountId": row.get("account_id"),
        "name": str(row.get("company_name") or meta.get("company_name") or meta.get("title") or "").strip() or "Unnamed site",
        "address": str(row.get("full_address") or "").strip(),
        "city": str(row.get("city") or "").strip(),
        "state": str(row.get("state") or "").strip(),
        "lat": lat,
        "lng": lng,
        "placeId": str(meta.get("place_id") or "").strip(),
        "mapsUri": row.get("google_maps_uri") or meta.get("google_map_url") or "",
        "website": str(parse_site_metadata(meta.get("original_json")).get("website") or "").strip(),
        # The older, free-text label some imports carry ("Warehousing", "Distribution").
        "roughType": meta.get("facility_type") if isinstance(meta.get("facility_type"), str) else "",
        "check": _saved_check(row, meta),
        # A site with stored evidence (any age) or a recent "no warehouse" check is not checked
        # again in the background.
        "hasEvidence": bool(row.get("warehouse_evidence")),
        # The stored evidence of any age, for the Discover chat's answers about our sites.
        "evidenceTags": _list((row.get("warehouse_evidence") or {}).get("tags")) if isinstance(row.get("warehouse_evidence"), dict) else [],
        "evidenceText": str((row.get("warehouse_evidence") or {}).get("evidence_text") or "") if isinstance(row.get("warehouse_evidence"), dict) else "",
        "lastCheck": meta.get("last_check") if isinstance(meta.get("last_check"), dict) else None,
        # '' | 'running' | 'done' — the same field the Facilities page reads.
        "researchStatus": str(meta.get("preAssessmentStatus") or ""),
    }


def _site_query(db, count: str | None = None):
    columns = f"{SITE_COLUMNS}, warehouse_evidence" if _has_check_column else SITE_COLUMNS
    q = db.from_("account_sites").select(columns, count=count) if count else db.from_("account_sites").select(columns)
    return q.not_.is_("google_maps_uri", "null").order("site_id")


async def _fetch_site_rows(db) -> list[dict]:
    """First page with a total count, then the other pages at the same time."""
    global _has_check_column
    try:
        first = await _site_query(db, "exact").range(0, SUPABASE_PAGE_SIZE - 1).execute()
    except APIError as err:
        if not (_has_check_column and is_account_sites_column_error(err)):
            raise
        _has_check_column = False
        first = await _site_query(db, "exact").range(0, SUPABASE_PAGE_SIZE - 1).execute()
    out = list(first.data or [])
    total = first.count if first.count is not None else len(out)
    starts = list(range(SUPABASE_PAGE_SIZE, total, SUPABASE_PAGE_SIZE))
    sem = asyncio.Semaphore(8)

    async def page(start: int):
        async with sem:
            res = await _site_query(db).range(start, start + SUPABASE_PAGE_SIZE - 1).execute()
            return res.data or []

    for chunk in await asyncio.gather(*(page(s) for s in starts)):
        out.extend(chunk)
    return out


# Map sites change slowly; keep one copy per process for a short while.
_CACHE_SECONDS = 120
_cache: dict = {"at": 0.0, "data": None}


@endpoint("discovery-map")
async def sites(user: CurrentUser, fresh: bool = False) -> dict:
    """Every account site with a Maps link and a US position, shaped for the map."""
    if not fresh and _cache["data"] is not None and time.monotonic() - _cache["at"] < _CACHE_SECONDS:
        return _cache["data"]
    found = await _fetch_site_rows(user.db)
    shaped = [s for s in (to_map_site(r) for r in found) if s]
    data = {"sites": shaped, "linked": len(found)}
    _cache.update(at=time.monotonic(), data=data)
    return data


def _evidence_payload(check: dict) -> dict:
    return {"tags": check.get("facilityTypes") or [], "evidence_text": check.get("reason") or "", "sources": (check.get("sources") or [])[:5]}


async def _read_metadata(db, site_id: str) -> dict:
    data = await maybe_one(db.from_("account_sites").select("metadata").eq("site_id", site_id))
    if not data:
        raise AppError("Site not found.")
    return parse_site_metadata(data.get("metadata"))


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def whole_sentences(value, max_len: int = 1500) -> str:
    """A check's reason as saved: whole, up to `max_len` characters, ending at a full sentence when longer."""
    text = str(value or "").strip()
    if len(text) <= max_len:
        return text
    clipped = text[:max_len]
    end = max(clipped.rfind(". "), clipped.rfind("! "), clipped.rfind("? "))
    return clipped[: end + 1] if end > 0 else clipped


async def save_site_check_db(db, site_id: str, check: dict | None) -> None:
    """Store a passing check (and updated_at); note any other result in metadata.last_check;
    drop old evidence when a new check says not a warehouse. A failed check changes nothing."""
    global _has_check_column
    if not check or check.get("failed"):
        return
    now = _now()
    status = check.get("status")
    if status != "warehouse":
        metadata = {
            **await _read_metadata(db, site_id),
            "last_check": {
                "status": status,
                "checked_at": now,
                "reason": whole_sentences(check.get("reason")),
                "sources": [
                    u
                    for u in (
                        src if isinstance(src, str) else (src or {}).get("url") or ""
                        for src in (check.get("sources") if isinstance(check.get("sources"), list) else [])
                    )
                    if u
                ][:8],
            },
        }
        await rows(db.from_("account_sites").update({"metadata": metadata}, returning="minimal").eq("site_id", site_id))
    if status == "not_warehouse":
        if not _has_check_column:
            return
        try:
            await rows(
                db.from_("account_sites")
                .update({"warehouse_evidence": None, "updated_at": now}, returning="minimal")
                .eq("site_id", site_id)
                .not_.is_("warehouse_evidence", "null")
            )
        except APIError as err:
            if not is_account_sites_column_error(err):
                raise
        return
    if status != "warehouse":
        return
    if _has_check_column:
        try:
            await rows(
                db.from_("account_sites").update({"warehouse_evidence": _evidence_payload(check), "updated_at": now}, returning="minimal").eq("site_id", site_id)
            )
            return
        except APIError as err:
            if not is_account_sites_column_error(err):
                raise
            _has_check_column = False
    metadata = {
        **await _read_metadata(db, site_id),
        "discovery_check": {
            "status": "warehouse",
            "reason": check.get("reason") or "",
            "facility_types": check.get("facilityTypes") or [],
            "sources": (check.get("sources") or [])[:5],
            "checked_at": now,
        },
    }
    await rows(db.from_("account_sites").update({"metadata": metadata, "updated_at": now}, returning="minimal").eq("site_id", site_id))


async def store_map_details_db(db, site_id: str, lat=None, lng=None, check: dict | None = None) -> dict:
    """After a Google place is saved as a site: store its position (unless it has one) and its check."""
    meta = await _read_metadata(db, site_id)
    gps = meta.get("gps_coordinates") if isinstance(meta.get("gps_coordinates"), dict) else {}
    has_position = _num(gps.get("latitude")) is not None
    la, ln = _num(lat), _num(lng)
    if not has_position and la is not None and ln is not None:
        metadata = {**meta, "gps_coordinates": {"latitude": la, "longitude": ln}, "gps_source": "discover_click", "gps_resolved_at": _now()}
        await rows(db.from_("account_sites").update({"metadata": metadata}, returning="minimal").eq("site_id", site_id))
    if check:
        await save_site_check_db(db, site_id, check)
    return {"meta": meta, "hasPosition": has_position}


@endpoint("discovery-map")
async def save_site_check(user: CurrentUser, site_id: str, check: dict | None = None) -> None:
    await save_site_check_db(user.db, site_id, check)


@endpoint("discovery-map")
async def store_map_details(user: CurrentUser, site_id: str, lat=None, lng=None, check: dict | None = None) -> dict:
    result = await store_map_details_db(user.db, site_id, lat, lng, check)
    return {"hasPosition": result["hasPosition"]}


def _host_of(url) -> str:
    raw = str(url or "").strip()
    if not raw:
        return ""
    try:
        host = urlparse(raw if re.match(r"^https?:", raw, re.I) else f"https://{raw}").hostname or ""
    except ValueError:
        return ""
    return re.sub(r"^www\.", "", host)


@endpoint("discovery-map")
async def add_discovered_site(user: CurrentUser, place: dict | None = None, check: dict | None = None) -> dict | None:
    """A Google place that passed the warehouse check becomes one of our sites (account found
    by domain or created, site reused or created). Nothing is added to the team. With no domain,
    returns None and saves nothing."""
    from app.domain.accounts import find_or_create_account
    from app.domain.facilities import ensure_platform_site

    place, check = place or {}, check or {}
    google_domain = domain_match_key(_host_of(place.get("website")))
    domain = domain_match_key(check.get("companyWebsite") or "") or google_domain
    raw_address = str(place.get("address") or "").strip()
    if not domain or not raw_address or check.get("status") != "warehouse":
        return None
    db = user.db
    name = resolve_account_company_name(place.get("name"), domain)
    also = [google_domain, *(domain_match_key(d) for d in check.get("otherDomains") or [])]
    account_id = await find_or_create_account(db, name, domain, [d for d in also if d])
    parts = parse_formatted_us_address(raw_address)
    address = canonical_full_address(raw_address, parts)
    # Google sometimes names a place by its street address: then the site takes the company's name.
    google_name = str(place.get("name") or "").strip()
    site_name = google_name if google_name and not re.match(r"^\d", google_name) else name
    ensured = await ensure_platform_site(db, account_id, site_name, address, parts, place.get("placeId") or None, place.get("mapsUri") or None)
    site_id = ensured["siteId"]
    details = await store_map_details_db(db, site_id, place.get("lat"), place.get("lng"), check)
    meta, has_position = details["meta"], details["hasPosition"]
    gps = meta.get("gps_coordinates") or {}
    _cache["data"] = None
    return {
        "siteId": site_id,
        "accountId": account_id,
        "name": site_name,
        "address": address,
        "city": parts.get("city") or "",
        "state": parts.get("state") or "",
        "lat": _num(gps.get("latitude")) if has_position else place.get("lat"),
        "lng": _num(gps.get("longitude")) if has_position else place.get("lng"),
        "placeId": place.get("placeId") or "",
        "mapsUri": place.get("mapsUri") or "",
        "website": place.get("website") or f"https://{domain}",
        "roughType": "",
        "check": {**check, "status": "warehouse"},
        "researchStatus": str(meta.get("preAssessmentStatus") or ""),
    }


# ---------- click log ----------

_click_table_ready = True


def _text(value) -> str | None:
    return str(value if value is not None else "").strip() or None


@endpoint("discovery-map")
async def record_click(
    user: CurrentUser, address: str = "", parts: dict | None = None, lat=None, lng=None, place_id: str = "", name: str = ""
) -> None:
    """One row in discovery_click per map click, for later analysis. Never fails the caller."""
    global _click_table_ready
    if not _click_table_ready:
        return None
    from app.domain.users import load_current_user

    try:
        me = await load_current_user(user)
        if not (me or {}).get("user_id"):
            return None
        parts = parts or {}
        split = parse_formatted_us_address(address)
        # Not in "street, city, ST 12345" form: take the last 5-digit number as the ZIP.
        if not split.get("street"):
            zips = re.findall(r"\b\d{5}\b", str(address or ""))
            split["zip"] = zips[-1] if zips else ""
        await rows(
            user.db.from_("discovery_click").insert(
                {
                    "user_id": me["user_id"],
                    "street": _text(parts.get("street") or split.get("street")),
                    "city": _text(parts.get("city") or split.get("city")),
                    "state": _text(parts.get("state") or split.get("state")),
                    "zip": _text(parts.get("zip") or split.get("zip")),
                    "country": _text(parts.get("country") or split.get("country") or ("USA" if split.get("zip") else "")),
                    "lat": _num(lat),
                    "lng": _num(lng),
                    "place_id": _text(place_id),
                    "place_name": _text(name),
                },
                returning="minimal",
            )
        )
    except APIError as err:
        if re.search(r"discovery_click|schema cache|does not exist", err.message or "", re.I):
            _click_table_ready = False
    except Exception:  # noqa: BLE001
        log.debug("[discovery] click not recorded", exc_info=True)
    return None
