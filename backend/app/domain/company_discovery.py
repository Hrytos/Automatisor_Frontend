"""Find a company's other US warehouse sites from its domain and save them on account_sites.

Port of supabase/functions/start-company-discovery and the server half of src/api/companyDiscovery.js.
Three web-search prompts run at once; each site needs a full street address, is located with
Google Places (must be operational), and is saved on the account only. Nothing goes on the team.
"""

from __future__ import annotations

import asyncio
import json
import logging
import re
from urllib.parse import quote, urlparse

from app.ai.openai_client import create_response, default_model
from app.ai.prompts import load_prompt
from app.core.auth import CurrentUser
from app.core.db import APIError, maybe_one, rows, service_db
from app.core.endpoint import endpoint
from app.core.errors import AppError
from app.core.pages import select_all
from app.core.super_admin import is_super_admin
from app.domain.discovery.places import get_place_details, search_places

log = logging.getLogger(__name__)

SITE_LIMIT = 40
PROMPTS = ["primary-discovery", "official-sweep", "supporting-sweep"]
# Import/export record sites: their addresses are where goods were delivered, often another
# company's warehouse, so a site found only there is not kept.
SHIPMENT_RECORD_HOSTS = [
    "importinfo.com", "importgenius.com", "importyeti.com", "panjiva.com", "volza.com", "datamyne.com",
    "trademo.com", "importkey.com", "usimportdata.com", "seair.co.in", "zauba.com",
]
SITE_FIELDS = ["site_name", "site_address", "site_street", "site_city", "site_state", "site_zip", "site_type", "source_url", "source_title"]
FIND_SITES_SCHEMA = {
    "type": "object",
    "additionalProperties": False,
    "properties": {
        "account_name": {"type": "string"},
        "company_domain": {"type": "string"},
        "number_of_sites": {"type": "integer"},
        "sites": {
            "type": "array",
            "items": {
                "type": "object",
                "additionalProperties": False,
                "properties": {f: {"type": "string"} for f in SITE_FIELDS},
                "required": SITE_FIELDS,
            },
        },
    },
    "required": ["account_name", "company_domain", "number_of_sites", "sites"],
}


def _clean(value) -> str:
    return str(value or "").strip()


def _normalize_domain(value) -> str:
    v = _clean(value).lower()
    v = re.sub(r"^https?://", "", v)
    v = re.sub(r"^www\.", "", v)
    return v.split("/")[0]


def _address_key(value) -> str:
    return re.sub(r"[^a-z0-9]", "", str(value or "").lower())


def _from_shipment_record(url: str) -> bool:
    try:
        host = (urlparse(url).hostname or "").lower()
    except ValueError:
        return False
    host = re.sub(r"^www\.", "", host)
    return any(host == h or host.endswith(f".{h}") for h in SHIPMENT_RECORD_HOSTS)


def _normalize_site(site: dict) -> dict | None:
    street, city = _clean(site.get("site_street")), _clean(site.get("site_city"))
    state, zip_code = _clean(site.get("site_state")).upper(), _clean(site.get("site_zip"))
    if not street or not city or not re.match(r"^[A-Z]{2}$", state) or not re.match(r"^\d{5}(?:-\d{4})?$", zip_code):
        return None
    return {
        "siteName": _clean(site.get("site_name")) or f"{city} site",
        "street": street,
        "city": city,
        "state": state,
        "zip": zip_code,
        "sourceUrl": _clean(site.get("source_url")),
        "sourceTitle": _clean(site.get("source_title")),
        "siteType": _clean(site.get("site_type")),
        "address": f"{street}, {city}, {state} {zip_code}",
    }


def _parse_output(payload: dict):
    for item in payload.get("output") or []:
        for part in (item or {}).get("content") or []:
            if (part or {}).get("type") == "output_text" and part.get("text"):
                try:
                    return json.loads(part["text"])
                except ValueError:
                    continue
    if isinstance(payload.get("output_text"), str):
        try:
            return json.loads(payload["output_text"])
        except ValueError:
            return None
    return None


async def _search_with_prompt(prompt: str) -> list[dict]:
    payload = await create_response(
        {
            "model": default_model(),
            "tools": [{"type": "web_search"}],
            "input": prompt,
            "text": {"format": {"type": "json_schema", "name": "find_sites_output", "strict": True, "schema": FIND_SITES_SCHEMA}},
        }
    )
    parsed = _parse_output(payload) or {}
    return parsed.get("sites") if isinstance(parsed.get("sites"), list) else []


def _render(template: str, account: dict) -> str:
    company = account["name"] or account["domain"]
    return template.replace("<<account_name>>", company).replace("<<company_domain>>", account["domain"]).replace("<<company_aliases>>", "none known")


async def _find_company_sites(account: dict) -> list[dict]:
    batches = await asyncio.gather(*(_search_with_prompt(_render(load_prompt(f"company-discovery/{p}.md"), account)) for p in PROMPTS))
    seen: set = set()
    out: list[dict] = []
    for batch in batches:
        for raw in batch:
            site = _normalize_site(raw or {})
            if not site or _from_shipment_record(site["sourceUrl"]):
                continue
            key = _address_key(site["address"])
            if not key or key in seen:
                continue
            seen.add(key)
            out.append(site)
            if len(out) >= SITE_LIMIT:
                return out
    return out


async def _locate_place(account: dict, site: dict) -> dict | None:
    found = await search_places(f"{account['name'] or account['domain']} {site['address']}", max_result_count=1)
    place = found[0] if found else None
    loc = (place or {}).get("location") or {}
    lat, lng = loc.get("latitude"), loc.get("longitude")
    if not (place or {}).get("id") or not isinstance(lat, (int, float)) or not isinstance(lng, (int, float)):
        return None
    status = str(place.get("businessStatus") or "")
    if status and status != "OPERATIONAL":
        return None
    return {
        "placeId": place["id"],
        "mapsUri": _clean(place.get("googleMapsUri")),
        "formatted": _clean(place.get("formattedAddress")),
        "lat": lat,
        "lng": lng,
    }


def _site_row(account: dict, site: dict, place: dict) -> dict:
    maps_uri = place["mapsUri"] or f"https://www.google.com/maps/search/?api=1&query_place_id={quote(place['placeId'], safe='')}"
    address = place["formatted"] or site["address"]
    company = account["name"] or account["domain"]
    return {
        "account_id": account["accountId"],
        "company_name": company,
        "full_address": address,
        "street": site["street"],
        "city": site["city"],
        "state": site["state"],
        "zip": site["zip"],
        "country": "US",
        "verified": True,
        "google_maps_uri": maps_uri,
        "metadata": {
            "place_id": place["placeId"],
            "google_map_url": maps_uri,
            "gps_coordinates": {"latitude": place["lat"], "longitude": place["lng"]},
            "recommendation_site_discovery": {
                "place_id": place["placeId"],
                "site_address": address,
                "google_maps_uri": maps_uri,
                "company_name": company,
                "source_url": site["sourceUrl"],
                "source_title": site["sourceTitle"],
                "site_type": site["siteType"],
            },
        },
    }


async def _insert_site(admin, row: dict) -> bool:
    def without(keys):
        return {k: v for k, v in row.items() if k not in keys}

    attempts = [row, without({"verified"}), without({"verified", "google_maps_uri"}), without({"verified", "street", "city", "state", "zip", "country"})]
    last = ""
    for payload in attempts:
        try:
            await rows(admin.from_("account_sites").insert(payload, returning="minimal"))
            return True
        except APIError as err:
            last = err.message or ""
            if not re.search(r"column|schema cache", last, re.I):
                break
    log.warning("[company-discovery] skipped site %s", last)
    return False


async def _save_sites(admin, account: dict, sites: list[dict]) -> int:
    existing = await rows(admin.from_("account_sites").select("full_address").eq("account_id", account["accountId"]))
    seen = {_address_key(r.get("full_address")) for r in existing}
    saved = 0
    for site in sites:
        key = _address_key(site["address"])
        if not key or key in seen:
            continue
        try:
            place = await _locate_place(account, site)
        except Exception:  # noqa: BLE001
            place = None
        if not place:
            continue
        if not await _insert_site(admin, _site_row(account, site, place)):
            continue
        seen.add(key)
        saved += 1
    return saved


async def _checked_account(user: CurrentUser, team_id: str, account_id: str) -> dict:
    tid, aid = _clean(team_id), _clean(account_id)
    if not tid or not aid:
        raise AppError("teamId and accountId are required.")
    admin = service_db()
    me = await rows(admin.from_("automatisor_user").select("user_id").ilike("email", user.email or "").limit(1))
    if not me:
        raise AppError("Automatisor user not found.", 404)
    uid = me[0]["user_id"]
    if not is_super_admin(uid):
        member = await rows(admin.from_("automatisor_team_member").select("team_id").eq("user_id", uid).eq("team_id", tid).limit(1))
        if not member:
            raise AppError("Not allowed for this team.", 403)
    link = await maybe_one(admin.from_("automatisor_team_account").select("account_id").eq("team_id", tid).eq("account_id", aid))
    if not (link or {}).get("account_id"):
        raise AppError("That account is not on this team.", 403)
    row = await maybe_one(admin.from_("accounts").select("account_id, company_name, account_domain").eq("account_id", aid))
    account = {"accountId": aid, "name": _clean((row or {}).get("company_name")), "domain": _normalize_domain((row or {}).get("account_domain"))}
    if not account["domain"]:
        raise AppError("That account has no domain.")
    return account


@endpoint("company-discovery")
async def status(user: CurrentUser, team_id: str = "", account_id: str = "") -> dict:
    account = await _checked_account(user, team_id, account_id)
    res = await service_db().from_("account_sites").select("site_id", count="exact", head=True).eq("account_id", account["accountId"]).execute()
    existing = int(res.count or 0)
    return {"status": "review" if existing else "idle", "siteCount": existing, "domain": account["domain"], "existing": bool(existing), "error": None}


@endpoint("company-discovery")
async def start(user: CurrentUser, team_id: str = "", account_id: str = "") -> dict:
    """Search the web for the company's sites and save new ones (takes a minute or two)."""
    account = await _checked_account(user, team_id, account_id)
    found = await _find_company_sites(account)
    saved = await _save_sites(service_db(), account, found)
    return {"status": "review", "siteCount": saved, "domain": account["domain"], "existing": False, "error": None}


# ---------- map pins for an account's sites (prepareAccountMapSites) ----------


async def _fill_pin(db, row: dict) -> None:
    from app.domain.discovery.map_sites import parse_site_metadata

    meta = parse_site_metadata(row.get("metadata"))
    recorded = meta.get("recommendation_site_discovery") if isinstance(meta.get("recommendation_site_discovery"), dict) else {}
    place_id = _clean(meta.get("place_id") or recorded.get("place_id"))
    place = None
    if place_id:
        try:
            place = await get_place_details(place_id)
        except Exception:  # noqa: BLE001
            place = None
    lat = (place or {}).get("lat")
    if not isinstance(lat, (int, float)) and row.get("full_address"):
        try:
            found = await search_places(row["full_address"], max_result_count=1)
        except Exception:  # noqa: BLE001
            found = []
        if found:
            raw = found[0]
            loc = raw.get("location") or {}
            place = {"placeId": raw.get("id"), "mapsUri": raw.get("googleMapsUri"), "lat": loc.get("latitude"), "lng": loc.get("longitude")}
    lat, lng = (place or {}).get("lat"), (place or {}).get("lng")
    pid = (place or {}).get("placeId") or place_id
    maps_uri = (
        (place or {}).get("mapsUri")
        or recorded.get("google_maps_uri")
        or meta.get("google_map_url")
        or row.get("google_maps_uri")
        or (f"https://www.google.com/maps/search/?api=1&query_place_id={quote(pid, safe='')}" if pid else "")
    )
    if not maps_uri or not isinstance(lat, (int, float)) or not isinstance(lng, (int, float)):
        return
    metadata = {**meta, "gps_coordinates": {"latitude": lat, "longitude": lng}, "place_id": pid or meta.get("place_id"), "google_map_url": maps_uri}
    try:
        await rows(db.from_("account_sites").update({"google_maps_uri": maps_uri, "metadata": metadata}, returning="minimal").eq("site_id", row["site_id"]))
    except APIError as err:
        log.warning("[discovery] Could not store a map pin %s", err.message)
        return
    row["google_maps_uri"] = maps_uri
    row["metadata"] = metadata


def _has_pin(row: dict) -> bool:
    from app.domain.discovery.map_sites import parse_site_metadata

    gps = parse_site_metadata(row.get("metadata")).get("gps_coordinates") or {}
    return bool(_clean(row.get("google_maps_uri"))) and isinstance(gps.get("latitude"), (int, float)) and isinstance(gps.get("longitude"), (int, float))


@endpoint("company-discovery")
async def account_map_sites(user: CurrentUser, account_id: str = "") -> dict:
    """Sites for one account in the Discover map shape, filling missing pins from Google."""
    from app.domain.discovery.map_sites import SITE_COLUMNS, to_map_site

    aid = _clean(account_id)
    if not aid:
        return {"sites": [], "unplaced": 0}
    db = user.db
    try:
        found = await select_all(lambda: db.from_("account_sites").select(f"{SITE_COLUMNS}, warehouse_evidence").eq("account_id", aid), order_column="site_id")
    except APIError as err:
        if not re.search(r"warehouse_evidence", err.message or "", re.I):
            raise
        found = await select_all(lambda: db.from_("account_sites").select(SITE_COLUMNS).eq("account_id", aid), order_column="site_id")
    missing = [r for r in found if not _has_pin(r)]
    sem = asyncio.Semaphore(3)

    async def fill(r):
        async with sem:
            await _fill_pin(db, r)

    await asyncio.gather(*(fill(r) for r in missing))
    sites, unplaced = [], 0
    for r in found:
        s = to_map_site(r)
        if s:
            sites.append(s)
        else:
            unplaced += 1
    return {"sites": sites, "unplaced": unplaced}
