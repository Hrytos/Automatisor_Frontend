"""Facilities: add, promote into the portfolio, cohort membership, metadata.

Port of frontend/src/api/facilities.js (writes and the queries behind the read helpers).
"""

from __future__ import annotations

import asyncio
import logging
import re

from app.core.auth import CurrentUser
from app.core.db import APIError, maybe_one, one, rows
from app.core.endpoint import endpoint
from app.core.errors import AppError
from app.core.pages import select_all
from app.core.tasks import spawn
from app.domain.accounts import add_accounts, notify_research_request
from app.domain.domains import normalize_domain, resolve_account_company_name
from app.domain.addresses import (
    canonical_full_address,
    facilities_address_match,
    google_maps_uris_match,
    is_account_sites_column_error,
    normalize_google_place_id,
    place_ids_match,
    resolve_google_maps_uri,
)
from app.domain.plans import (
    is_account_eligible_for_processing,
    is_site_eligible_for_processing,
    load_processing_eligibility,
)
from app.domain.research_state import has_fitment_verdict
from app.domain.team import is_solution_ready
from app.domain.team_research import ensure_team_site_research_row, save_team_site_solution_fit

log = logging.getLogger(__name__)

UUID_V_RE = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$", re.I)


def _meta(raw) -> dict:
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


async def start_site_pipeline(user: CurrentUser, team_id: str, account_id: str, site_id: str, address: str) -> None:
    db = user.db
    site_row = None
    try:
        site_row = await maybe_one(db.from_("account_sites").select("metadata").eq("site_id", site_id))
    except APIError:
        site_row = None
    meta = _meta((site_row or {}).get("metadata"))
    if meta.get("preAssessmentStatus") == "done":
        return
    ctx = await load_processing_eligibility(db, team_id)
    eligible = not ctx["applyLimits"] or (
        is_account_eligible_for_processing(account_id, ctx) and is_site_eligible_for_processing(site_id, ctx)
    )
    if not eligible:
        if meta.get("preAssessmentStatus") == "running":
            await _patch_account_site_metadata(db, site_id, {"preAssessmentStatus": ""})
        return
    await _patch_account_site_metadata(db, site_id, {"preAssessmentStatus": "running"})
    from app.domain.research_pipeline import process_account_pipeline, process_site_pipeline

    spawn(process_account_pipeline(user, account_id, team_id), "account-pipeline")
    spawn(process_site_pipeline(user, account_id, site_id, team_id, address=address), "site-pipeline")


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


def _find_duplicate(sites: list, place_id, google_maps_uri, full_address) -> dict | None:
    norm_place = normalize_google_place_id(place_id)
    norm_uri = str(google_maps_uri or "").strip()
    for s in sites or []:
        if norm_place and place_ids_match(norm_place, _site_place_id(s)):
            return s
        if norm_uri and google_maps_uris_match(norm_uri, _site_maps_uri(s)):
            return s
    return next((s for s in sites or [] if facilities_address_match(s.get("full_address"), full_address)), None)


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


def build_account_site_record(account_id: str, formatted_address: str, address_parts: dict | None = None, place_id=None, google_map_url=None, domain=None) -> dict:
    parts = address_parts or {}
    trimmed = str(formatted_address or "").strip()
    full_address = canonical_full_address(trimmed, parts)
    maps_uri = resolve_google_maps_uri(google_map_url, place_id, full_address or trimmed)
    norm_place = normalize_google_place_id(place_id) or None

    def part(k):
        return str(parts[k]).strip() if parts.get(k) else None

    company = resolve_account_company_name(None, domain) or None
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


async def _backfill_account_site_fields(db, site_id: str, record: dict) -> None:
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
    existing_company = existing.get("company_name") or str(meta.get("company_name") or "").strip() or None
    if not existing_company and record.get("company_name"):
        patch["company_name"] = record["company_name"]
    if not existing.get("google_maps_uri") and record.get("google_maps_uri"):
        patch["google_maps_uri"] = record["google_maps_uri"]
    meta_patch, changed = dict(meta), False
    for k in ("place_id", "google_map_url", "company_name"):
        if not meta.get(k) and (record.get("metadata") or {}).get(k):
            meta_patch[k] = record["metadata"][k]
            changed = True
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


async def _finish_existing(user: CurrentUser, team_id: str, account_id: str, site_id: str, record: dict, site_address: str) -> dict:
    await _backfill_account_site_fields(user.db, site_id, record)
    try:
        await promote_site_to_team_portfolio(user, team_id, account_id, site_id, site_address)
    except Exception as err:  # noqa: BLE001
        log.warning("[facilities] Failed to promote existing site to portfolio: %s", err)
    await start_site_pipeline(user, team_id, account_id, site_id, site_address)
    await notify_research_request(user, team_id, account_id, site_id)
    return {"status": "already_exists", "accountId": account_id, "facilityKey": site_id}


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
) -> dict:
    """Upsert a facility onto the team portfolio (account, site, team links, research rows)."""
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
    created = await add_accounts(user, team_id, accounts=[{"name": account_name, "domain": normalized}], notify=False)
    account_id = (created[0] if created else {}).get("id")
    if not account_id:
        raise AppError("Failed to resolve account")
    record = build_account_site_record(account_id, trimmed, parts, place_id, google_map_url, normalized)
    site_address = record["full_address"]
    db = user.db
    sites = await _list_account_sites(db, account_id)
    had_sites = len(sites) > 0
    dup = _find_duplicate(sites, place_id, record["google_maps_uri"], site_address)
    if dup:
        return await _finish_existing(user, team_id, account_id, dup["site_id"], record, site_address)
    try:
        inserted = await _insert_account_site(db, record)
    except APIError as err:
        if err.code == "23505":
            clash = next((s for s in sites if s.get("full_address") == record["full_address"]), None) or next(
                (s for s in await _list_account_sites(db, account_id) if s.get("full_address") == record["full_address"]), None
            )
            if clash:
                return await _finish_existing(user, team_id, account_id, clash["site_id"], record, site_address)
        raise
    await _backfill_account_site_fields(db, inserted["site_id"], record)
    try:
        await promote_site_to_team_portfolio(user, team_id, account_id, inserted["site_id"], site_address)
    except Exception as err:  # noqa: BLE001
        log.warning("[facilities] Failed to promote new site to portfolio: %s", err)
    await start_site_pipeline(user, team_id, account_id, inserted["site_id"], site_address)
    await notify_research_request(user, team_id, account_id, inserted["site_id"])
    return {"status": "created" if had_sites else "account_created", "accountId": account_id, "facilityKey": inserted["site_id"]}
