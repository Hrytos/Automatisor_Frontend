"""People: cohort membership, edits, adds. Port of frontend/src/api/people.js."""

from __future__ import annotations

import math

from app.core.auth import CurrentUser
from app.core.db import APIError, maybe_one, one, rows
from app.core.endpoint import endpoint
from app.core.errors import AppError
from app.core.pages import select_all, select_all_in
from app.domain.plans import filter_people_by_department, filter_people_for_plan, is_account_people_visible, load_team_plan_context
from app.domain.portfolio import update_team_person_fields

DEFAULT_DEPARTMENT = "Others"
DEFAULT_SENIORITY = "Execution"


def _meta(row: dict) -> dict:
    return row.get("metadata") if isinstance(row.get("metadata"), dict) else {}


def read_department(row: dict) -> str:
    return row.get("department") or _meta(row).get("department") or DEFAULT_DEPARTMENT


def is_plan_visible_team_contact(row: dict, plan: dict) -> bool:
    if not is_account_people_visible(row.get("account_id"), plan):
        return False
    return len(filter_people_by_department([{"department": read_department(row)}], plan.get("peopleDepartmentFilter"))) > 0


async def _project_contact_ids(db, project_id: str, team_id: str, account_id: str, label: str) -> list[dict]:
    try:
        return await select_all(
            lambda: db.from_("automatisor_project_contact")
            .select("team_contact_id")
            .eq("project_id", project_id)
            .eq("team_id", team_id)
            .eq("account_id", account_id),
            order_column="id",
        )
    except APIError as err:
        raise AppError(f"Failed to load {label}: {err.message}") from err


@endpoint("people")
async def cohort_team_contact_ids(user: CurrentUser, project_id: str, team_id: str, account_id: str) -> list[str]:
    """team_contact ids selected for one cohort + account (listPeopleForCohort)."""
    links = await _project_contact_ids(user.db, project_id, team_id, account_id, "cohort contacts")
    return [r["team_contact_id"] for r in links if r.get("team_contact_id")]


_MISSING = object()


def _num_or(value, default: int):
    """JavaScript `Number.isFinite(Number(v)) ? Number(v) : default` (null and '' are 0)."""
    if value is _MISSING:
        return default
    if value is None or (isinstance(value, str) and not value.strip()):
        return 0
    if isinstance(value, bool):
        return int(value)
    try:
        n = float(value)
    except (TypeError, ValueError):
        return default
    if not math.isfinite(n):
        return default
    return int(n) if n.is_integer() else n


@endpoint("people")
async def list_project_people(user: CurrentUser, project_id: str, account_id: str, team_id: str) -> list[dict]:
    """People in an open cohort (plan-filtered)."""
    if not project_id or not account_id:
        return []
    db = user.db
    plan = await load_team_plan_context(db, team_id)
    links = await _project_contact_ids(db, project_id, team_id, account_id, "project contacts")
    if not links:
        return []
    team_links = await select_all_in(
        db, "automatisor_team_contact", "id, contact_id, department, seniority, metadata", "id", [r["team_contact_id"] for r in links],
        order_column="id", filter=lambda q: q.eq("team_id", team_id).eq("account_id", account_id),
    )
    if not team_links:
        return []
    contacts = await select_all_in(
        db, "contacts", "id, full_name, job_title, location, linkedin_url", "id", [t["contact_id"] for t in team_links], order_column="id"
    )
    contact_by_id = {c["id"]: c for c in contacts}
    team_by_id = {t["id"]: t for t in team_links}
    out = []
    for link in links:
        team = team_by_id.get(link.get("team_contact_id"))
        person = contact_by_id.get((team or {}).get("contact_id"))
        if not team or not person:
            continue
        meta = _meta(team)
        out.append(
            {
                "key": team["contact_id"],
                "accountId": account_id,
                "name": person.get("full_name") or "",
                "designation": person.get("job_title") or "",
                "location": person.get("location") or "",
                "linkedinUrl": person.get("linkedin_url") or "",
                "department": read_department(team),
                "seniority": team.get("seniority") or meta.get("seniority") or DEFAULT_SENIORITY,
                "isTarget": True,
                "cohorts": _num_or(meta.get("cohorts", _MISSING), 1),
            }
        )
    return filter_people_for_plan(out, plan)


async def set_person_cohort_membership(db, team_id: str, project_id: str, account_id: str, team_contact_id: str, in_cohort: bool) -> None:
    try:
        if in_cohort:
            await db.from_("automatisor_project_contact").upsert(
                {"project_id": project_id, "team_id": team_id, "account_id": account_id, "team_contact_id": team_contact_id},
                on_conflict="project_id,team_contact_id",
                returning="minimal",
            ).execute()
        else:
            await db.from_("automatisor_project_contact").delete(returning="minimal").eq("project_id", project_id).eq(
                "team_contact_id", team_contact_id
            ).execute()
    except APIError as err:
        verb = "add person to" if in_cohort else "remove person from"
        raise AppError(f"Failed to {verb} cohort: {err.message}") from err


@endpoint("people")
async def add_people_to_project(user: CurrentUser, team_id: str, project_id: str, account_ids: list | None = None) -> None:
    """Bulk-add plan-visible team contacts into project_contact (maintenance / scripts)."""
    if not project_id or not account_ids:
        return None
    db = user.db
    plan = await load_team_plan_context(db, team_id)
    ids = list(dict.fromkeys(str(a or "").strip() for a in account_ids if str(a or "").strip()))
    if not ids:
        return None
    try:
        contacts = await select_all_in(
            db, "automatisor_team_contact", "id, account_id, department, metadata", "account_id", ids,
            order_column="id", filter=lambda q: q.eq("team_id", team_id),
        )
    except APIError as err:
        raise AppError(f"Failed to load team contacts: {err.message}") from err
    out, seen = [], set()
    for c in contacts:
        if not c.get("account_id") or not c.get("id") or not is_plan_visible_team_contact(c, plan):
            continue
        key = f"{project_id}:{c['id']}"
        if key in seen:
            continue
        seen.add(key)
        out.append({"project_id": project_id, "team_id": team_id, "account_id": c["account_id"], "team_contact_id": c["id"]})
    if not out:
        return None
    try:
        await db.from_("automatisor_project_contact").upsert(out, on_conflict="project_id,team_contact_id", returning="minimal").execute()
    except APIError as err:
        raise AppError(f"Failed to add people to cohort: {err.message}") from err
    return None


async def _team_contact(db, team_id: str, account_id: str, person_key: str) -> dict:
    data = await maybe_one(
        db.from_("automatisor_team_contact")
        .select("id, department, seniority, metadata")
        .eq("team_id", team_id)
        .eq("account_id", account_id)
        .eq("contact_id", person_key)
    )
    if not data:
        raise AppError("Team contact not found")
    return data


async def _apply_person_patch(user: CurrentUser, team_contact_id: str, person_key: str, patch: dict) -> None:
    field_patch = {k: patch[k] for k in ("department", "seniority") if k in patch}
    if field_patch:
        await update_team_person_fields(user, team_contact_id, field_patch)


async def _apply_contact_patch(db, person_key: str, patch: dict) -> None:
    mapping = {"name": "full_name", "designation": "job_title", "location": "location", "linkedinUrl": "linkedin_url"}
    contact_patch = {col: patch[k] for k, col in mapping.items() if k in patch}
    if contact_patch:
        await rows(db.from_("contacts").update(contact_patch, returning="minimal").eq("id", person_key))


@endpoint("people")
async def update_person_in_cohort(user: CurrentUser, team_id: str, project_id: str, account_id: str, person_key: str, patch: dict | None = None) -> None:
    if not project_id:
        raise AppError("projectId is required")
    patch = patch or {}
    db = user.db
    data = await _team_contact(db, team_id, account_id, person_key)
    await _apply_person_patch(user, data["id"], person_key, patch)
    if "isTarget" in patch:
        await set_person_cohort_membership(db, team_id, project_id, account_id, data["id"], bool(patch["isTarget"]))
    await _apply_contact_patch(db, person_key, patch)


@endpoint("people")
async def update_person(user: CurrentUser, team_id: str, account_id: str, person_key: str, patch: dict | None = None) -> None:
    patch = patch or {}
    data = await _team_contact(user.db, team_id, account_id, person_key)
    await _apply_person_patch(user, data["id"], person_key, patch)
    await _apply_contact_patch(user.db, person_key, patch)


def _trim_or_none(value) -> str | None:
    v = str(value).strip() if value is not None else ""
    return v or None


@endpoint("people")
async def add_people(user: CurrentUser, team_id: str, account_id: str, people: list | None = None, project_id: str | None = None) -> list[dict]:
    """Insert contacts + team_contact links (and cohort links when projectId is set)."""
    db = user.db
    plan = await load_team_plan_context(db, team_id) if project_id else None
    additions = []
    for r in people or []:
        name = str(r.get("name") or "").strip()
        if not name:
            continue
        contact = await one(
            db.from_("contacts")
            .insert(
                {
                    "account_id": account_id,
                    "full_name": name,
                    "job_title": _trim_or_none(r.get("designation")),
                    "location": _trim_or_none(r.get("location")),
                    "linkedin_url": _trim_or_none(r.get("linkedinUrl")),
                }
            )
            .select("id")
        )
        department = r.get("department") or DEFAULT_DEPARTMENT
        seniority = r.get("seniority") or DEFAULT_SENIORITY
        team_link = await one(
            db.from_("automatisor_team_contact")
            .insert(
                {
                    "team_id": team_id,
                    "account_id": account_id,
                    "contact_id": contact["id"],
                    "department": department,
                    "seniority": seniority,
                    "metadata": {"cohorts": 0},
                }
            )
            .select("id")
        )
        if project_id and team_link.get("id"):
            team_row = {"account_id": account_id, "department": department, "metadata": {}}
            if not plan or is_plan_visible_team_contact(team_row, plan):
                await set_person_cohort_membership(db, team_id, project_id, account_id, team_link["id"], True)
        additions.append(
            {
                "key": contact["id"],
                "name": name,
                "designation": _trim_or_none(r.get("designation")) or "",
                "location": _trim_or_none(r.get("location")) or "",
                "linkedinUrl": _trim_or_none(r.get("linkedinUrl")) or "",
                "department": department,
                "seniority": seniority,
                "isTarget": bool(project_id),
            }
        )
    return additions
