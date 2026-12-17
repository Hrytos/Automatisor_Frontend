"""Facilities: add, promote into the portfolio, cohort membership, metadata.

Port of frontend/src/api/facilities.js (writes and the queries behind the read helpers).
"""

from __future__ import annotations

import asyncio
import json
import logging
import re
from datetime import datetime, timezone

from app.core.auth import CurrentUser
from app.core.db import APIError, maybe_one, one, rows
from app.core.endpoint import endpoint
from app.core.errors import AppError
from app.core.pages import select_all
from app.domain.accounts import add_accounts
from app.domain.domains import domain_match_key, normalize_domain, resolve_account_company_name
from app.domain.addresses import (
    canonical_full_address,
    google_maps_uris_match,
    is_account_sites_column_error,
    normalize_google_place_id,
    place_ids_match,
    resolve_google_maps_uri,
    same_facility_address,
)
from app.domain.discovery.places import compact_place, get_place_details, search_places
from app.domain.research_state import has_fitment_verdict
from app.domain.team import is_solution_ready
from app.domain.team_research import ensure_team_site_research_row, save_team_site_solution_fit

log = logging.getLogger(__name__)

UUID_V_RE = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$", re.I)


def _meta(raw) -> dict:
    # About half the rows store metadata as a JSON string; read those too, so a patch keeps
    # their keys instead of replacing them.
    if isinstance(raw, str):
        try:
            raw = json.loads(raw)
        except ValueError:
            return {}
    return raw if isinstance(raw, dict) else {}


def site_id_from_facility_key(key) -> str:
    k = str(key or "")
    return k[k.rfind(":") + 1 :] if ":" in k else k


@endpoint("facilities")
async def promote_site_to_team_portfolio(user: CurrentUser, team_id: str, account_id: str, site_id: str, site_address: str | None = None) -> dict:
    """Link a platform site into the team portfolio and ensure research shells exist."""
    db = user.db
    aid, sid = str(account_id or "").strip(), str(site_id or "").strip()
    if not aid or not sid:
        raise AppError("accountId and siteId are required")
    existing = None
    try:
        existing = await maybe_one(db.from_("automatisor_team_site").select("id").eq("team_id", team_id).eq("site_id", sid))
    except APIError:
        existing = None
    if not existing:
        await db.from_("automatisor_team_site").insert({"team_id": team_id, "account_id": aid, "site_id": sid}, returning="minimal").execute()
    address = site_address
    if not address:
        site = None
        try:
            site = await maybe_one(db.from_("account_sites").select("full_address, street, city, state, zip").eq("site_id", sid))
        except APIError:
            site = None
        s = site or {}
        address = s.get("full_address") or ", ".join(str(s[k]) for k in ("street", "city", "state", "zip") if s.get(k))
    await ensure_team_site_research_row(db, team_id, aid, sid, address)
    site_row = None
    try:
        site_row = await maybe_one(db.from_("account_sites").select("metadata").eq("site_id", sid))
    except APIError:
        site_row = None
    meta = _meta((site_row or {}).get("metadata"))
    if has_fitment_verdict(meta.get("fitment")) and await is_solution_ready(user, team_id):
        await save_team_site_solution_fit(db, team_id, aid, sid, fitment=meta["fitment"])
    return {"teamId": team_id, "accountId": aid, "siteId": sid}


async def _patch_account_site_metadata(db, facility_key: str, patch: dict) -> None:
    site_id = site_id_from_facility_key(facility_key)
    data = await maybe_one(db.from_("account_sites").select("metadata").eq("site_id", site_id))
    if not data:
        raise AppError("Facility not found")
    metadata = {**_meta(data.get("metadata")), **patch}
    await rows(db.from_("account_sites").update({"metadata": metadata}, returning="minimal").eq("site_id", site_id))


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


@endpoint("facilities")
async def mark_site_research_requested(user: CurrentUser, team_id: str, site_id: str) -> str:
    """Record that this team asked for research on a site (uses a plan slot, oldest first).

    Needs automatisor_team_site.research_requested_at (scripts/migrate_research_requested_at.sql).
    The person who asked is saved too: they get the bell and email when the report is ready.
    Returns the time stored.
    """
    from app.domain.users import get_current_abm_user

    requested_at = _now_iso()
    sid = site_id_from_facility_key(site_id)
    abm = None
    try:
        abm = await get_current_abm_user(user)
    except Exception:  # noqa: BLE001
        abm = None
    patch = {"research_requested_at": requested_at}
    if (abm or {}).get("user_id"):
        patch["research_requested_by"] = abm["user_id"]

    async def save(fields: dict) -> None:
        await rows(user.db.from_("automatisor_team_site").update(fields, returning="minimal").eq("team_id", team_id).eq("site_id", sid))

    try:
        await save(patch)
    except APIError as err:
        # Database not migrated yet (no research_requested_by column): still save the time.
        if "research_requested_by" in patch and "research_requested_by" in (err.message or ""):
            try:
                await save({"research_requested_at": requested_at})
            except APIError as err2:
                log.warning("[facilities] Could not store research request time: %s", err2.message)
        else:
            log.warning("[facilities] Could not store research request time: %s", err.message)
    return requested_at


@endpoint("facilities")
async def mark_site_research_started(user: CurrentUser, team_id: str, site_id: str) -> str:
    """Record when research really starts for this team (the ETA countdown runs from here)."""
    started_at = _now_iso()
    try:
        await rows(
            user.db.from_("automatisor_team_site")
            .update({"research_started_at": started_at}, returning="minimal")
            .eq("team_id", team_id)
            .eq("site_id", site_id_from_facility_key(site_id))
        )
    except APIError as err:
        log.warning("[facilities] Could not store research start time: %s", err.message)
    return started_at


@endpoint("facilities")
async def ensure_site_coordinates(user: CurrentUser, facility_key: str) -> bool:
    """Give a site its map position (metadata.gps_coordinates) when it has none, so the Discover
    map can draw it. Uses the site's Google place id, else a search for its address. Never raises."""
    try:
        db = user.db
        sid = site_id_from_facility_key(facility_key)
        data = await maybe_one(db.from_("account_sites").select("full_address, metadata").eq("site_id", sid))
        if not data:
            return False
        meta = _meta(data.get("metadata"))
        lat = ((meta.get("gps_coordinates") or {}) if isinstance(meta.get("gps_coordinates"), dict) else {}).get("latitude")
        if isinstance(lat, (int, float)) or (isinstance(lat, str) and _is_number(lat)):
            return True
        lat = lng = None
        place_id = normalize_google_place_id(meta.get("place_id"))
        if place_id:
            try:
                place = await get_place_details(place_id)
                lat, lng = place.get("lat"), place.get("lng")
            except Exception:  # noqa: BLE001
                lat = lng = None
        if lat is None and data.get("full_address"):
            try:
                found = await search_places(data["full_address"], max_result_count=1)
            except Exception:  # noqa: BLE001
                found = []
            first = compact_place(found[0]) if found else None
            lat, lng = (first or {}).get("lat"), (first or {}).get("lng")
        if lat is None or lng is None:
            return False
        await _patch_account_site_metadata(db, sid, {"gps_coordinates": {"latitude": lat, "longitude": lng}})
        return True
    except Exception as err:  # noqa: BLE001
        log.warning("[facilities] Could not save the map position: %s", err)
        return False


def _is_number(value) -> bool:
    try:
        float(value)
    except (TypeError, ValueError):
        return False
    return True


@endpoint("facilities")
async def load_cohort_site_ids(user: CurrentUser, project_id: str, account_id: str) -> list[str]:
    data = await rows(user.db.from_("automatisor_project_site").select("site_id").eq("project_id", project_id).eq("account_id", account_id))
    return [r["site_id"] for r in data]


@endpoint("facilities")
async def load_project_icp_scope(user: CurrentUser, project_id: str) -> dict | None:
    """The cohort's ICP segment id and selected fitments (None when the columns are missing)."""
    try:
        return await maybe_one(user.db.from_("automatisor_project").select("icp_id, icp_fitments").eq("project_id", project_id))
    except APIError as err:
        if re.search(r"icp_id|icp_fitments", err.message or "", re.I):
            return None
        raise


@endpoint("facilities")
async def add_sites_to_project(user: CurrentUser, team_id: str, project_id: str, sites: list | None = None) -> None:
    """Link sites into a cohort (Add to Cohort / ICP create)."""
    if not project_id or not sites:
        return None
    out, seen, skipped = [], set(), []
    for site in sites:
        aid = str(site.get("accountId") or site.get("account_id") or "").strip()
        sid = str(site.get("siteId") or site.get("site_id") or "").strip()
        if not aid or not sid:
            continue
        if not UUID_V_RE.match(aid) or not UUID_V_RE.match(sid):
            skipped.append(f"{aid}:{sid}")
            continue
        key = f"{aid}:{sid}"
        if key in seen:
            continue
        seen.add(key)
        out.append({"project_id": project_id, "team_id": team_id, "account_id": aid, "site_id": sid})
    if skipped:
        log.warning("[facilities] Skipped %s cohort site(s) with a legacy id: %s", len(skipped), ", ".join(skipped))
    if not out:
        return None
    try:
        await user.db.from_("automatisor_project_site").upsert(out, on_conflict="project_id,site_id", returning="minimal").execute()
    except APIError as err:
        raise AppError(f"Failed to add sites to cohort: {err.message}") from err
    return None


@endpoint("facilities")
async def update_facility(
    user: CurrentUser, team_id: str, account_id: str, facility_key: str, patch: dict | None = None, project_id: str | None = None
) -> None:
    patch = dict(patch or {})
    db = user.db
    if "inCohort" in patch:
        if not project_id:
            return None
        sid = site_id_from_facility_key(facility_key)
        if patch["inCohort"]:
            await db.from_("automatisor_project_site").upsert(
                {"project_id": project_id, "team_id": team_id, "account_id": account_id, "site_id": sid},
                on_conflict="project_id,site_id",
                returning="minimal",
            ).execute()
        else:
            await db.from_("automatisor_project_site").delete(returning="minimal").eq("project_id", project_id).eq("site_id", sid).execute()
        return None
    fitment_sent = "fitment" in patch
    fitment = patch.pop("fitment", None)
    if fitment_sent:
        await save_team_site_solution_fit(db, team_id, account_id, site_id_from_facility_key(facility_key), fitment=fitment)
    if patch:
        await _patch_account_site_metadata(db, facility_key, patch)
    return None


@endpoint("facilities")
async def apply_facility_fitments(user: CurrentUser, team_id: str, account_id: str, fitments_by_key: dict | None = None) -> None:
    await asyncio.gather(
        *(
            save_team_site_solution_fit(user.db, team_id, account_id, site_id_from_facility_key(k), fitment=(p or {}).get("fitment"), score=(p or {}).get("score"))
            for k, p in (fitments_by_key or {}).items()
        )
    )


def _site_place_id(site: dict) -> str:
    return normalize_google_place_id(_meta(site.get("metadata")).get("place_id"))


def _site_maps_uri(site: dict) -> str:
    return str(site.get("google_maps_uri") or _meta(site.get("metadata")).get("google_map_url") or "").strip()


def _site_address_texts(site: dict) -> list[str]:
    texts = []
    full = str(site.get("full_address") or "").strip()
    if full:
        texts.append(full)
    composed = ", ".join(str(site.get(k) or "").strip() for k in ("street", "city", "state", "zip") if str(site.get(k) or "").strip())
    if composed:
        texts.append(composed)
    return texts


def _find_duplicate(sites: list, place_id, google_maps_uri, full_address) -> dict | None:
    """Place id first, then the same street/number/ZIP, then the Maps link."""
    norm_place = normalize_google_place_id(place_id)
    norm_uri = str(google_maps_uri or "").strip()
    for s in sites or []:
        if norm_place and place_ids_match(norm_place, _site_place_id(s)):
            return s
    for s in sites or []:
        if any(same_facility_address(stored, full_address) for stored in _site_address_texts(s)):
            return s
    for s in sites or []:
        if norm_uri and google_maps_uris_match(norm_uri, _site_maps_uri(s)):
            return s
    return None


def business_maps_match(saved_address, place: dict | None) -> dict | None:
    found = str((place or {}).get("address") or "").strip()
    if not str(saved_address or "").strip() or not found or not same_facility_address(saved_address, found):
        return None
    uri = str((place or {}).get("mapsUri") or "").strip()
    place_key = normalize_google_place_id((place or {}).get("placeId"))
    if not uri and not place_key:
        return None
    return {"placeId": place_key or None, "googleMapUrl": uri or None}


async def _lookup_business_maps(company, address, parts: dict | None) -> dict | None:
    """The company's own Google Maps listing at this address, when there is one."""
    p = parts or {}
    located = ", ".join(x for x in (str(p.get("street") or "").strip(), str(p.get("city") or "").strip()) if x) or str(address or "").strip()
    label = str(company or "").strip()
    if not label or not located:
        return None
    try:
        found = await search_places(f"{label}, {located}", max_result_count=1)
    except Exception as err:  # noqa: BLE001
        log.warning("[facilities] Business map lookup failed: %s", err)
        return None
    return business_maps_match(address, compact_place(found[0])) if found else None


async def _list_account_sites(db, account_id: str) -> list[dict]:
    try:
        return await select_all(
            lambda: db.from_("account_sites")
            .select("site_id, full_address, street, city, state, zip, country, google_maps_uri, metadata")
            .eq("account_id", account_id),
            order_column="site_id",
        )
    except APIError as err:
        if not is_account_sites_column_error(err):
            raise
        return await select_all(lambda: db.from_("account_sites").select("site_id, full_address, metadata").eq("account_id", account_id), order_column="site_id")


def build_account_site_record(account_id: str, formatted_address: str, address_parts: dict | None = None, place_id=None, google_map_url=None, company_name=None) -> dict:
    parts = address_parts or {}
    trimmed = str(formatted_address or "").strip()
    full_address = canonical_full_address(trimmed, parts)
    maps_uri = resolve_google_maps_uri(google_map_url, place_id, full_address or trimmed)
    norm_place = normalize_google_place_id(place_id) or None

    def part(k):
        return str(parts[k]).strip() if parts.get(k) else None

    company = str(company_name or "").strip() or None
    return {
        "account_id": account_id,
        "full_address": full_address,
        "street": part("street"),
        "city": part("city"),
        "state": part("state"),
        "zip": part("zip"),
        "country": part("country"),
        "company_name": company,
        "google_maps_uri": maps_uri or None,
        "metadata": {"notes": "", "preAssessmentStatus": "", "place_id": norm_place, "google_map_url": maps_uri or None, "company_name": company},
    }


def _insert_attempts(record: dict) -> list[dict]:
    core = {k: v for k, v in record.items() if k not in ("metadata", "google_maps_uri", "street", "city", "state", "zip", "country", "company_name")}
    structured = {k: record[k] for k in ("street", "city", "state", "zip", "country", "company_name")}
    meta, gm, company = record["metadata"], record["google_maps_uri"], record["company_name"]
    return [
        record,
        {**core, **structured, "google_maps_uri": gm, "metadata": meta},
        {**core, **structured, "google_maps_uri": gm},
        {**core, **structured, "metadata": meta},
        {**core, **structured},
        {**core, "company_name": company, "google_maps_uri": gm, "metadata": meta},
        {**core, "company_name": company, "metadata": meta},
        {**core, "metadata": meta},
        {**core},
    ]


async def _backfill_account_site_fields(db, site_id: str, record: dict, prefer_business_maps: bool = False) -> None:
    existing = None
    try:
        existing = await maybe_one(
            db.from_("account_sites").select("full_address, street, city, state, zip, country, company_name, google_maps_uri, metadata").eq("site_id", site_id)
        )
    except APIError as err:
        if not is_account_sites_column_error(err):
            return
        try:
            existing = await maybe_one(db.from_("account_sites").select("full_address, metadata").eq("site_id", site_id))
        except APIError:
            return
    if not existing:
        return
    meta = _meta(existing.get("metadata"))
    patch: dict = {}
    for k in ("street", "city", "state", "zip", "country"):
        if not existing.get(k) and record.get(k):
            patch[k] = record[k]
    incoming_company = str(record.get("company_name") or "").strip()
    existing_company = str(existing.get("company_name") or meta.get("company_name") or "").strip()
    if incoming_company and incoming_company != existing_company:
        patch["company_name"] = incoming_company
    new_uri = str(record.get("google_maps_uri") or "").strip()
    existing_uri = str(existing.get("google_maps_uri") or "").strip()
    if new_uri and (not existing_uri or (prefer_business_maps and new_uri != existing_uri)):
        patch["google_maps_uri"] = new_uri
    meta_patch, changed = dict(meta), False
    rec_meta = record.get("metadata") or {}

    def take(key: str, replace: bool) -> None:
        nonlocal changed
        incoming = rec_meta.get(key)
        if not incoming:
            return
        if replace or not meta.get(key):
            meta_patch[key] = incoming
            changed = True

    take("place_id", prefer_business_maps and meta.get("place_id") != rec_meta.get("place_id"))
    take("google_map_url", prefer_business_maps and meta.get("google_map_url") != rec_meta.get("google_map_url"))
    take("company_name", meta.get("company_name") != rec_meta.get("company_name"))
    if changed:
        patch["metadata"] = meta_patch
    if not patch:
        return
    attempts = [patch] + ([{"metadata": patch["metadata"]}] if "metadata" in patch else [])
    for payload in attempts:
        try:
            await rows(db.from_("account_sites").update(payload, returning="minimal").eq("site_id", site_id))
            return
        except APIError as err:
            if not is_account_sites_column_error(err):
                log.warning("[facilities] Failed to backfill account_sites fields: %s", err.message)
                return


async def _insert_account_site(db, record: dict) -> dict:
    last: APIError | None = None
    for payload in _insert_attempts(record):
        try:
            return await one(db.from_("account_sites").insert(payload).select("site_id"))
        except APIError as err:
            last = err
            if not is_account_sites_column_error(err) and not re.search("metadata", err.message or "", re.I):
                raise
    raise last or AppError("Failed to insert account site")


async def _finish_existing(
    user: CurrentUser, team_id: str, account_id: str, site_id: str, record: dict, site_address: str, request_research: bool, prefer_business_maps: bool
) -> dict:
    from app.domain.research_requests import request_site_research

    await _backfill_account_site_fields(user.db, site_id, record, prefer_business_maps)
    try:
        await promote_site_to_team_portfolio(user, team_id, account_id, site_id, site_address)
    except Exception as err:  # noqa: BLE001
        log.warning("[facilities] Failed to promote existing site to portfolio: %s", err)
    if request_research:
        await request_site_research(user, team_id, account_id, site_id, address=site_address)
    await ensure_site_coordinates(user, site_id)
    return {"status": "already_exists", "accountId": account_id, "facilityKey": site_id}


def _site_option_address(site: dict) -> str:
    full = str(site.get("full_address") or "").strip()
    if full:
        return full
    return ", ".join(str(site.get(k) or "").strip() for k in ("street", "city", "state", "zip", "country") if str(site.get(k) or "").strip())


@endpoint("facilities")
async def list_existing_sites_by_domain(user: CurrentUser, domain: str = "") -> list[dict]:
    """Sites already stored for this domain. Empty until the domain matches an accounts row."""
    key = domain_match_key(domain)
    if not key or not re.match(r"^[a-z0-9.-]+\.[a-z]{2,}$", key):
        return []
    db = user.db
    found = await select_all(
        lambda: db.from_("accounts").select("account_id, account_domain, company_name").ilike("account_domain", f"%{key}%"),
        order_column="account_id",
    )
    account = next((r for r in found if domain_match_key(r.get("account_domain")) == key), None)
    if not (account or {}).get("account_id"):
        return []
    out = []
    for site in await _list_account_sites(db, account["account_id"]):
        address = _site_option_address(site)
        if not address:
            continue
        meta = _meta(site.get("metadata"))
        out.append(
            {
                "siteId": site["site_id"],
                "accountId": account["account_id"],
                "accountName": str(account.get("company_name") or "").strip(),
                "domain": key,
                "address": address,
                **{k: str(site.get(k) or "").strip() for k in ("street", "city", "state", "zip", "country")},
                "placeId": normalize_google_place_id(meta.get("place_id")) or None,
                "googleMapUrl": str(site.get("google_maps_uri") or meta.get("google_map_url") or "").strip() or None,
            }
        )
    return out


async def ensure_platform_site(
    db, account_id: str, company_name, address: str, address_parts: dict | None = None, place_id=None, google_map_url=None
) -> dict:
    """Make sure a platform site exists for this account (reused when it matches by place id,
    address or Maps link). Nothing is added to any team. Returns {siteId, created}."""
    record = build_account_site_record(account_id, address, address_parts or {}, place_id, google_map_url, company_name)
    sites = await _list_account_sites(db, account_id)
    dup = _find_duplicate(sites, place_id, record["google_maps_uri"], record["full_address"])
    if dup:
        await _backfill_account_site_fields(db, dup["site_id"], record)
        return {"siteId": dup["site_id"], "created": False}
    inserted = await _insert_account_site(db, record)
    return {"siteId": inserted["site_id"], "created": True}


@endpoint("facilities")
async def add_existing_sites_for_customer(
    user: CurrentUser, team_id: str, account_name: str | None = None, domain: str | None = None, sites: list | None = None
) -> dict:
    """Link sites that already exist on the account into this team's portfolio and request research."""
    from app.domain.research_requests import request_site_research

    normalized = normalize_domain(domain)
    name = resolve_account_company_name(account_name, normalized)
    picked = [s for s in sites or [] if (s or {}).get("siteId") and (s or {}).get("address")]
    if not normalized:
        raise AppError("Account website / domain is required")
    if not name:
        raise AppError("Could not resolve a company name from that domain")
    if not picked:
        raise AppError("Select at least one site")
    # Add facility / Add account: research starts now, so it uses a plan slot.
    created = await add_accounts(user, team_id, accounts=[{"name": account_name, "domain": normalized}], notify=False, start_research=True)
    account_id = (created[0] if created else {}).get("id")
    if not account_id:
        raise AppError("Failed to resolve account")
    for site in picked:
        await request_site_research(user, team_id, account_id, site["siteId"], address=site["address"])
        # So it shows on the Discover map too.
        await ensure_site_coordinates(user, site["siteId"])
    return {"status": "linked", "accountId": account_id, "facilityKey": picked[0]["siteId"], "siteIds": [s["siteId"] for s in picked]}


@endpoint("facilities")
async def add_facility_for_customer(
    user: CurrentUser,
    team_id: str,
    account_name: str | None = None,
    domain: str | None = None,
    address: str | None = None,
    place_id: str | None = None,
    google_map_url: str | None = None,
    address_parts: dict | None = None,
    request_research: bool = True,
) -> dict:
    """Upsert a facility onto the team portfolio (account, site, team links, research rows).

    request_research False saves to the portfolio only; the Facilities page then shows Request.
    """
    from app.domain.research_requests import request_site_research

    normalized = normalize_domain(domain)
    trimmed = str(address or "").strip()
    parts = address_parts if isinstance(address_parts, dict) else {}
    name = resolve_account_company_name(account_name, normalized)
    if not normalized:
        raise AppError("Account website / domain is required")
    if not name:
        raise AppError("Could not resolve a company name from that domain")
    if not trimmed:
        raise AppError("Facility address is required")
    created = await add_accounts(
        user, team_id, accounts=[{"name": account_name, "domain": normalized}], notify=False, start_research=request_research
    )
    account_id = (created[0] if created else {}).get("id")
    if not account_id:
        raise AppError("Failed to resolve account")
    db = user.db

    account_row = await maybe_one(db.from_("accounts").select("company_name").eq("account_id", account_id))
    account_company = str((account_row or {}).get("company_name") or "").strip() or name
    business = await _lookup_business_maps(account_company, canonical_full_address(trimmed, parts), parts)
    business_url = (business or {}).get("googleMapUrl") or ""
    business_place = (business or {}).get("placeId") or ""
    saved_place, saved_url, prefer_business = place_id, google_map_url, False
    if business_url or (business_place and not google_map_url):
        saved_place = business_place or place_id
        saved_url = business_url or None
        prefer_business = True

    record = build_account_site_record(account_id, trimmed, parts, saved_place, saved_url, account_company)
    site_address = record["full_address"]
    sites = await _list_account_sites(db, account_id)
    had_sites = len(sites) > 0
    dup = _find_duplicate(sites, saved_place, record["google_maps_uri"], site_address)
    if dup:
        return await _finish_existing(user, team_id, account_id, dup["site_id"], record, site_address, request_research, prefer_business)
    try:
        inserted = await _insert_account_site(db, record)
    except APIError as err:
        if err.code == "23505":
            fresh = await _list_account_sites(db, account_id)
            clash = _find_duplicate([*sites, *fresh], saved_place, record["google_maps_uri"], site_address)
            if clash:
                return await _finish_existing(user, team_id, account_id, clash["site_id"], record, site_address, request_research, prefer_business)
        raise
    await _backfill_account_site_fields(db, inserted["site_id"], record, prefer_business)
    # So the new site shows on the Discover map.
    await ensure_site_coordinates(user, inserted["site_id"])
    try:
        await promote_site_to_team_portfolio(user, team_id, account_id, inserted["site_id"], site_address)
    except Exception as err:  # noqa: BLE001
        log.warning("[facilities] Failed to promote new site to portfolio: %s", err)
    if request_research:
        await request_site_research(user, team_id, account_id, inserted["site_id"], address=site_address)
    return {"status": "created" if had_sites else "account_created", "accountId": account_id, "facilityKey": inserted["site_id"]}
