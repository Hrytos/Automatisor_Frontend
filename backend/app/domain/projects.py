"""Prospect cohorts (automatisor_project). Port of frontend/src/api/projects.js.

`list_bundle` returns raw rows; the browser builds the cohort cards as before.
Timestamps shown to users ("Nov 1, 2026, 3:04 PM") are formatted by the browser in the
user's time zone and passed in.
"""

from __future__ import annotations

import asyncio
import logging
import re

from app.core.auth import CurrentUser
from app.core.db import APIError, maybe_one, one, rows
from app.core.endpoint import endpoint
from app.core.errors import AppError
from app.core.pages import select_all_in
from app.domain.accounts import add_accounts_to_project
from app.domain.facilities import add_sites_to_project
from app.domain.plans import assert_campaign_account_links_allowed, load_team_plan_context
from app.domain.users import load_current_user

log = logging.getLogger(__name__)

PROJECT_SELECT = "project_id, team_id, name, status, owner_name, description, created_at, icp_id, icp_fitments"
PROJECT_SELECT_LEGACY = "project_id, team_id, name, status, owner_name, description, created_at"
UUID_RE = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$", re.I)


def normalize_icp_segment_id(value) -> str | None:
    """Same rule as normalizeIcpSegmentId in frontend/src/api/icp.js."""
    from app.domain.icp import normalize_icp_segment_id as _n

    return _n(value)


def encode_icp_source_description(source_icp_id, note: str = "") -> str:
    sid = normalize_icp_segment_id(source_icp_id)
    note_trim = str(note or "").strip()
    if not sid:
        return note_trim
    return f"ifp_source:{sid}|{note_trim}" if note_trim else f"ifp_source:{sid}"


def _missing_icp_column(err: APIError) -> bool:
    return bool(re.search(r"icp_id|icp_fitments", err.message or "", re.I))


async def _select_projects(build):
    try:
        return await build(PROJECT_SELECT)
    except APIError as err:
        if not _missing_icp_column(err):
            raise AppError(f"Failed to load projects: {err.message}") from err
    try:
        return await build(PROJECT_SELECT_LEGACY)
    except APIError as err:
        raise AppError(f"Failed to load projects: {err.message}") from err


@endpoint("projects")
async def list_bundle(user: CurrentUser, team_id: str) -> dict:
    """Raw rows for listProjects."""
    db = user.db
    projects = await _select_projects(
        lambda cols: rows(db.from_("automatisor_project").select(cols).eq("team_id", team_id).order("created_at", desc=True))
    )
    if not projects:
        return {"projects": []}
    ids = [p["project_id"] for p in projects]
    account_rows, site_rows, contact_rows = await asyncio.gather(
        select_all_in(db, "automatisor_project_account", "project_id, account_id", "project_id", ids, order_column="id"),
        select_all_in(db, "automatisor_project_site", "project_id", "project_id", ids, order_column="id"),
        select_all_in(db, "automatisor_project_contact", "project_id", "project_id", ids, order_column="id"),
    )
    cohort_accounts = list(dict.fromkeys(r["account_id"] for r in account_rows if r.get("project_id") and r.get("account_id")))
    platform_accounts: list[dict] = []
    team_contacts: list[dict] = []
    team_sites: list[dict] = []
    if cohort_accounts:
        try:
            platform_accounts = await select_all_in(
                db, "accounts", "account_id, company_name, account_domain", "account_id", cohort_accounts, order_column="account_id"
            )
        except APIError as err:
            log.warning("[projects] account metadata load failed %s", err.message)
        team_filter = lambda q: q.eq("team_id", team_id)  # noqa: E731
        team_contacts, team_sites = await asyncio.gather(
            select_all_in(db, "automatisor_team_contact", "account_id, department, metadata", "account_id", cohort_accounts, order_column="id", filter=team_filter),
            select_all_in(db, "automatisor_team_site", "account_id", "account_id", cohort_accounts, order_column="id", filter=team_filter),
        )
    return {
        "projects": projects,
        "accountRows": account_rows,
        "siteRows": site_rows,
        "contactRows": contact_rows,
        "platformAccounts": platform_accounts,
        "teamContacts": team_contacts,
        "teamSites": team_sites,
    }


@endpoint("projects")
async def archive_project(user: CurrentUser, project_id: str, latest_update: str) -> dict:
    """Mark a cohort and all its campaign rows archived."""
    pid = str(project_id or "").strip()
    if not pid:
        raise AppError("Missing cohort id")
    note = f"Cohort archived · {latest_update}"
    # A live campaign keeps sending until it is stopped: stop queued Nylas mail first.
    try:
        campaign_rows = await rows(user.db.from_("automatisor_campaign").select("campaign_id, team_id, metadata, status").eq("project_id", pid))
    except APIError as err:
        raise AppError(f"Failed to load cohort campaigns: {err.message}") from err
    from app.domain.campaigns import campaign_context_account_id, stop_live_campaign_sends_if_needed

    for row in campaign_rows:
        account_id = campaign_context_account_id(row)
        if account_id:
            await stop_live_campaign_sends_if_needed(user, row.get("team_id") or "", row.get("campaign_id"), row.get("status") or "", pid, account_id)
    try:
        await rows(user.db.from_("automatisor_project").update({"status": "Archived"}, returning="minimal").eq("project_id", pid))
    except APIError as err:
        raise AppError(f"Failed to archive cohort: {err.message}") from err
    try:
        await rows(user.db.from_("automatisor_campaign").update({"status": "Archived", "latest_update": note}, returning="minimal").eq("project_id", pid))
    except APIError as err:
        raise AppError(f"Failed to archive cohort campaigns: {err.message}") from err
    return {"status": "Archived", "latestUpdate": note}


@endpoint("projects")
async def update_cohort_name(user: CurrentUser, project_id: str, name: str, latest_update: str) -> dict:
    trimmed = str(name or "").strip()
    if not project_id:
        raise AppError("Missing cohort id")
    if not trimmed:
        raise AppError("Cohort name is required")
    try:
        await rows(user.db.from_("automatisor_project").update({"name": trimmed}, returning="minimal").eq("project_id", project_id))
    except APIError as err:
        raise AppError(f"Failed to update cohort name: {err.message}") from err
    try:
        await rows(user.db.from_("automatisor_campaign").update({"name": trimmed, "latest_update": latest_update}, returning="minimal").eq("project_id", project_id))
    except APIError as err:
        raise AppError(f"Failed to update campaign name: {err.message}") from err
    return {"name": trimmed, "latestUpdate": latest_update}


async def get_project_row(db, project_id: str) -> dict | None:
    async def load(cols):
        return await maybe_one(db.from_("automatisor_project").select(cols).eq("project_id", project_id))

    try:
        return await load(PROJECT_SELECT)
    except APIError as err:
        if not _missing_icp_column(err):
            raise AppError(f"Failed to load project: {err.message}") from err
    try:
        return await load(PROJECT_SELECT_LEGACY)
    except APIError as err:
        raise AppError(f"Failed to load project: {err.message}") from err


@endpoint("projects")
async def get_project(user: CurrentUser, project_id: str) -> dict | None:
    """Raw automatisor_project row (the browser maps it)."""
    return await get_project_row(user.db, project_id)


@endpoint("projects")
async def list_icp_linked_project_ids(user: CurrentUser, team_id: str) -> dict:
    """icp_id -> project_id for synced cohorts."""
    try:
        data = await rows(user.db.from_("automatisor_project").select("project_id, icp_id").eq("team_id", team_id).not_.is_("icp_id", "null"))
    except APIError as err:
        raise AppError(f"Failed to load synced campaigns: {err.message}") from err
    return {r["icp_id"]: r["project_id"] for r in data if r.get("icp_id")}


async def get_project_by_icp_id_row(db, icp_id: str, team_id: str) -> dict | None:
    iid = str(icp_id or "").strip()
    if not iid:
        return None
    try:
        data = await maybe_one(db.from_("automatisor_project").select(PROJECT_SELECT).eq("team_id", team_id).eq("icp_id", iid))
    except APIError as err:
        raise AppError(f"Failed to load synced campaign: {err.message}") from err
    return await get_project_row(db, data["project_id"]) if data else None


@endpoint("projects")
async def get_project_by_icp_id(user: CurrentUser, icp_id: str, team_id: str) -> dict | None:
    return await get_project_by_icp_id_row(user.db, icp_id, team_id)


async def ensure_project_icp_link(db, project_id: str, icp_id, fitments: list) -> None:
    linked = normalize_icp_segment_id(icp_id)
    if not project_id or not linked:
        return
    try:
        data = await rows(
            db.from_("automatisor_project").update({"icp_id": linked, "icp_fitments": fitments}).eq("project_id", project_id).select("project_id, icp_id, icp_fitments")
        )
    except APIError as err:
        raise AppError(f"Failed to link campaign to ideal facility profile: {err.message}") from err
    if not data or data[0].get("icp_id") != linked:
        raise AppError("Campaign was created but could not be linked to the ideal facility profile (icp_id was not saved).")


def _display_user_name(u: dict | None) -> str:
    u = u or {}
    return u.get("full_name") or " ".join(x for x in (u.get("first_name"), u.get("last_name")) if x) or u.get("email") or ""


@endpoint("projects")
async def create_project(
    user: CurrentUser,
    team_id: str,
    name: str = "",
    account_ids: list | None = None,
    owner_name: str | None = None,
    icp_id: str | None = None,
    icp_fitments: list | None = None,
    source_icp_id: str | None = None,
    sites: list | None = None,
) -> dict:
    """Create (or reuse the ICP-synced) cohort, link accounts and sites. Returns {projectId, owner}."""
    db = user.db
    trimmed = str(name or "").strip()
    if not trimmed:
        raise AppError("Cohort name is required.")
    linked = normalize_icp_segment_id(icp_id)
    secondary = None if linked else normalize_icp_segment_id(source_icp_id)
    fitments = list(dict.fromkeys(str(v or "").strip() for v in (icp_fitments or []) if str(v or "").strip()))
    if fitments and not linked:
        raise AppError("Ideal facility profile id is required to create a synced campaign.")
    ids = list(dict.fromkeys(str(a or "").strip() for a in (account_ids or []) if str(a or "").strip()))
    if ids:
        plan = await load_team_plan_context(db, team_id)
        assert_campaign_account_links_allowed(plan, current_linked=0, add_count=len(ids))

    async def link_contents(project_id: str) -> None:
        if ids:
            await add_accounts_to_project(user, team_id, project_id, ids)
        if sites:
            await add_sites_to_project(user, team_id, project_id, sites)

    async def reuse(existing: dict) -> dict:
        await ensure_project_icp_link(db, existing["project_id"], linked, fitments)
        await link_contents(existing["project_id"])
        return {"projectId": existing["project_id"], "existing": True}

    if linked:
        existing = await get_project_by_icp_id_row(db, linked, team_id)
        if existing:
            return await reuse(existing)

    owner = str(owner_name or "").strip()
    if not owner or owner == "—":
        try:
            owner = _display_user_name(await load_current_user(user)) or "—"
        except Exception:  # noqa: BLE001
            owner = "—"
    payload = {
        "team_id": team_id,
        "name": trimmed,
        "status": "Active",
        "owner_name": owner,
        "description": encode_icp_source_description(secondary) if secondary else "",
    }
    if linked:
        payload["icp_id"] = linked
        payload["icp_fitments"] = fitments
    try:
        project = await one(db.from_("automatisor_project").insert(payload).select("project_id"))
    except APIError as err:
        project, error = None, err
        if linked and re.search(r"icp_id|foreign key|23503", err.message or "", re.I):
            fallback = {k: v for k, v in payload.items() if k not in ("icp_id", "icp_fitments")}
            try:
                project, error = await one(db.from_("automatisor_project").insert(fallback).select("project_id")), None
            except APIError as err2:
                error = err2
        if error is not None:
            if linked and re.search(r"duplicate|unique|23505", error.message or "", re.I):
                existing = await get_project_by_icp_id_row(db, linked, team_id)
                if existing:
                    return await reuse(existing)
            raise AppError(f"Failed to create cohort: {error.message}") from error
    project_id = project["project_id"]
    if linked:
        await ensure_project_icp_link(db, project_id, linked, fitments)
    await link_contents(project_id)
    return {"projectId": project_id, "existing": False, "owner": owner}
