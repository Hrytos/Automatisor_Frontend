"""Ideal facility profiles (ICP segments, table ABM_poc_icp). Port of frontend/src/api/icp.js.

Data functions return the same Discover-row shape the browser built (toDiscoverRow). Pure
helpers are ported for the ICP pipeline; the browser keeps its copies for display.
"""

from __future__ import annotations

import math
import re
from typing import Any

from app.core.auth import CurrentUser
from app.core.db import maybe_one, one, rows
from app.core.endpoint import endpoint
from app.core.errors import AppError
from app.domain.icp_criteria_display import criteria_display_from_icp_row, serialize_criteria_display_for_db

ICP_TABLE = "ABM_poc_icp"
ICP_SELECT = "icp_id, created_at, team_id, segment_name, criteria, fitment, matches, metadata, criteria_display"
VALID_FITMENT = ("High", "Medium", "Low")
FITMENT_SCORE_FALLBACK = {"High": 0.9, "Medium": 0.55, "Low": 0.15}
ICP_UUID_RE = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$", re.I)


def as_id_list(raw: Any) -> list[str]:
    if not isinstance(raw, list):
        return []
    return [str(x) for x in raw if str(x)]


def icp_match_account_id(match: Any) -> str:
    m = match if isinstance(match, dict) else {}
    return str(m.get("account_id") or m.get("abm_account_id") or "").strip()


def icp_match_site_id(match: Any) -> str:
    m = match if isinstance(match, dict) else {}
    return str(m.get("site_id") or m.get("facility_key") or "").strip()


def normalize_icp_match(match: Any) -> Any:
    if not isinstance(match, dict):
        return match
    nxt = {**match, "account_id": icp_match_account_id(match), "site_id": icp_match_site_id(match)}
    nxt.pop("abm_account_id", None)
    nxt.pop("facility_key", None)
    return nxt


def normalize_icp_matches(matches: Any) -> list:
    return [normalize_icp_match(m) for m in (matches if isinstance(matches, list) else [])]


def normalize_fitment(value: Any) -> str:
    return value if value in VALID_FITMENT else "Medium"


def _num0(value: Any) -> float:
    """JavaScript `Number(v) || 0`."""
    if isinstance(value, bool):
        return float(value)
    try:
        n = float(value) if value is not None and str(value).strip() != "" else 0.0
    except (TypeError, ValueError):
        return 0.0
    return n if math.isfinite(n) else 0.0


def _int_if_whole(n: float) -> float | int:
    return int(n) if float(n).is_integer() else n


def to_stored_icp_match(match: Any) -> dict:
    n = normalize_icp_match(match) or {}
    acc = n.get("account") if isinstance(n.get("account"), dict) else {}
    row = {
        "account_id": n.get("account_id"),
        "account_name": n.get("account_name") or acc.get("name") or "",
        "account_logo": n.get("account_logo") or acc.get("logo") or None,
        "site_id": n.get("site_id"),
        "facility_address": n.get("facility_address") or n.get("facility") or "",
        "fitment": normalize_fitment(n.get("fitment")),
        "people_active": _int_if_whole(_num0(n["people_active"] if n.get("people_active") is not None else n.get("peopleActive"))),
        "people_total": _int_if_whole(_num0(n["people_total"] if n.get("people_total") is not None else n.get("peopleTotal"))),
        "account_facilities_total": _int_if_whole(_num0(n.get("account_facilities_total"))),
    }
    reason = str(n.get("reason") or "").strip()
    if reason:
        row["reason"] = reason
    if isinstance(n.get("score"), (int, float)) and not isinstance(n.get("score"), bool):
        row["score"] = n["score"]
    return row


def _site_ids_from_matches(matches: list | None) -> list[str]:
    out, seen = [], set()
    for m in matches or []:
        sid = icp_match_site_id(m)
        if sid and sid not in seen:
            seen.add(sid)
            out.append(sid)
    return out


def icp_metadata_with_site_ids(matches: list, existing: Any = None) -> dict:
    base = existing if isinstance(existing, dict) else {}
    return {**base, "site_ids": _site_ids_from_matches(matches)}


def to_discover_row(row: dict) -> dict:
    """Stored ICP row -> Discover table row."""
    matches = normalize_icp_matches(row.get("matches"))
    account_ids = {m.get("account_id") for m in matches if m.get("account_id")}
    facilities_active = len(matches)
    facilities_total = sum(_num0(m.get("account_facilities_total")) for m in matches)
    by_account_fac: dict[str, float] = {}
    people_active_by: dict[str, float] = {}
    people_total_by: dict[str, float] = {}
    for m in matches:
        aid = m.get("account_id")
        if not aid:
            continue
        by_account_fac.setdefault(aid, _num0(m.get("account_facilities_total")))
        people_active_by.setdefault(aid, _num0(m.get("people_active")))
        people_total_by.setdefault(aid, _num0(m.get("people_total")))
    unique_total = sum(by_account_fac.values())
    metadata = row.get("metadata") if isinstance(row.get("metadata"), dict) else {}
    site_ids = as_id_list(metadata.get("site_ids"))
    return {
        "key": row.get("icp_id"),
        "icpId": row.get("icp_id"),
        "segment": row.get("segment_name"),
        "criteria": row.get("criteria") or "",
        "criteriaDisplay": criteria_display_from_icp_row(row),
        "fitment": normalize_fitment(row.get("fitment")),
        "accounts": len(account_ids),
        "facilitiesActive": facilities_active,
        "facilitiesTotal": _int_if_whole(unique_total or facilities_total or facilities_active),
        "peopleActive": _int_if_whole(sum(people_active_by.values())),
        "peopleTotal": _int_if_whole(sum(people_total_by.values())),
        "matches": matches,
        "metadata": metadata,
        "siteIds": site_ids if site_ids else _site_ids_from_matches(matches),
        "createdAt": row.get("created_at"),
        "archivedAt": metadata.get("archived_at"),
    }


def is_icp_archived(row: dict | None) -> bool:
    meta = (row or {}).get("metadata") if isinstance((row or {}).get("metadata"), dict) else {}
    return bool((row or {}).get("archivedAt") or meta.get("archived_at"))


def normalize_icp_segment_id(value: Any) -> str | None:
    trimmed = str(value or "").strip()
    return trimmed if ICP_UUID_RE.match(trimmed) else None


def segment_icp_id(segment: dict | None) -> str | None:
    if not segment:
        return None
    for k in ("icpId", "icp_id", "key"):
        if segment.get(k) is not None:
            return normalize_icp_segment_id(segment.get(k))
    return None


def icp_match_score(match: dict | None) -> float | None:
    raw = (match or {}).get("score")
    score: Any = raw
    if isinstance(raw, str) and raw.strip():
        try:
            score = float(raw)
        except ValueError:
            score = None
    if isinstance(score, (int, float)) and not isinstance(score, bool) and math.isfinite(score) and 0 <= score <= 1:
        return score
    return FITMENT_SCORE_FALLBACK.get(normalize_fitment((match or {}).get("fitment")))


def icp_fitment_counts(matches: list | None) -> dict:
    counts = {"High": 0, "Medium": 0, "Low": 0}
    for m in normalize_icp_matches(matches):
        counts[normalize_fitment((m or {}).get("fitment"))] += 1
    return counts


def filter_icp_matches_by_fitment(matches: list | None, fitments: list | None) -> list:
    allowed = {f for f in (fitments or []) if f in VALID_FITMENT}
    if not allowed:
        return []
    return [m for m in normalize_icp_matches(matches) if normalize_fitment(m.get("fitment")) in allowed]


def group_icp_matches_by_account(matches: list | None) -> dict[str, list]:
    out: dict[str, list] = {}
    for m in normalize_icp_matches(matches):
        aid = m.get("account_id")
        if aid:
            out.setdefault(aid, []).append(m)
    return out


def icp_matches_to_project_sites(matches: list | None) -> list[dict]:
    return [
        {"accountId": m.get("account_id"), "siteId": m.get("site_id")}
        for m in normalize_icp_matches(matches)
        if m.get("account_id") and m.get("site_id")
    ]


# ---------- data ----------


async def delete_icp_segment_db(db, icp_id: str, team_id: str) -> None:
    iid = str(icp_id or "").strip()
    if not iid:
        return
    await db.from_(ICP_TABLE).delete(returning="minimal").eq("icp_id", iid).eq("team_id", team_id).execute()


async def archive_icp_segment_db(db, icp_id: str, team_id: str) -> dict | None:
    """Hide a profile from the active list. The row, matches and history stay."""
    iid = str(icp_id or "").strip()
    if not iid:
        return None
    current = await maybe_one(db.from_(ICP_TABLE).select(ICP_SELECT).eq("icp_id", iid).eq("team_id", team_id))
    if not current:
        return None
    if is_icp_archived(current):
        return to_discover_row(current)
    prior = current.get("metadata") if isinstance(current.get("metadata"), dict) else {}
    from datetime import datetime, timezone

    data = await rows(
        db.from_(ICP_TABLE)
        .update({"metadata": {**prior, "archived_at": datetime.now(timezone.utc).isoformat()}})
        .eq("icp_id", iid)
        .eq("team_id", team_id)
        .select(ICP_SELECT)
    )
    return to_discover_row(data[0]) if data else None


async def list_icp_segments_db(db, team_id: str) -> list[dict]:
    """Active team segments, newest first. Segments left with no matches are archived."""
    data = await rows(db.from_(ICP_TABLE).select(ICP_SELECT).eq("team_id", team_id).order("created_at", desc=True))
    active = [r for r in data if not is_icp_archived(r)]
    empty = [r["icp_id"] for r in active if not normalize_icp_matches(r.get("matches")) and r.get("icp_id")]
    for iid in empty:
        await archive_icp_segment_db(db, iid, team_id)
    return [to_discover_row(r) for r in active if r.get("icp_id") not in empty]


async def get_icp_segment_or_none_db(db, icp_id: str) -> dict | None:
    data = await maybe_one(db.from_(ICP_TABLE).select(ICP_SELECT).eq("icp_id", icp_id))
    return to_discover_row(data) if data else None


async def get_icp_segment_db(db, icp_id: str) -> dict:
    return to_discover_row(await one(db.from_(ICP_TABLE).select(ICP_SELECT).eq("icp_id", icp_id)))


async def count_team_sites_by_account_db(db, team_id: str) -> dict[str, int]:
    counts: dict[str, int] = {}
    start = 0
    while True:
        page = await rows(db.from_("automatisor_team_site").select("account_id").eq("team_id", team_id).order("id").range(start, start + 999))
        for r in page:
            aid = str(r.get("account_id") or "")
            if aid:
                counts[aid] = counts.get(aid, 0) + 1
        if len(page) < 1000:
            return counts
        start += 1000


def _metadata_for_write(extra: Any) -> dict:
    out = dict(extra) if isinstance(extra, dict) else {}
    out.pop("criteria_display", None)
    return out


async def create_icp_segment_db(
    db,
    team_id: str,
    segment_name: str,
    criteria: str | None,
    fitment: Any,
    matches: list | None,
    source: str | None = None,
    metadata: Any = None,
    criteria_display: Any = None,
) -> dict:
    from app.domain.plans import assert_can_create_ideal_facility_profile

    name = str(segment_name or "").strip()
    if not name:
        raise AppError("Segment name is required")
    stored = [to_stored_icp_match(m) for m in normalize_icp_matches(matches)]
    if not stored:
        raise AppError("At least one facility match is required to save an ideal facility profile")
    onboarding = source == "onboarding"
    if not onboarding:
        await assert_can_create_ideal_facility_profile(db, team_id)
    payload = {
        "team_id": team_id,
        "segment_name": name,
        "criteria": str(criteria or "").strip(),
        "fitment": normalize_fitment(fitment),
        "matches": stored,
        "criteria_display": serialize_criteria_display_for_db(
            criteria_display if criteria_display is not None else (metadata or {}).get("criteria_display") if isinstance(metadata, dict) else None
        ),
        "metadata": icp_metadata_with_site_ids(stored, {**({"source": "onboarding"} if onboarding else {}), **_metadata_for_write(metadata)}),
    }
    return to_discover_row(await one(db.from_(ICP_TABLE).insert(payload).select("*")))


_UNSET = object()


async def update_icp_segment_matches_db(
    db, team_id: str, icp_id: str, matches: list | None, fitment: Any = None, metadata: Any = None, criteria_display: Any = _UNSET
) -> dict | None:
    """Replace matches (+ optional rollup fitment / criteria display cards). No matches left: archive."""
    nxt = [to_stored_icp_match(m) for m in normalize_icp_matches(matches)]
    if not nxt:
        await archive_icp_segment_db(db, icp_id, team_id)
        return None
    current = await maybe_one(db.from_(ICP_TABLE).select("metadata").eq("icp_id", icp_id))
    prior = (current or {}).get("metadata") if isinstance((current or {}).get("metadata"), dict) else {}
    incoming = _metadata_for_write(metadata)
    patch: dict = {"matches": nxt, "metadata": icp_metadata_with_site_ids(nxt, {**prior, **incoming})}
    if fitment is not None:
        patch["fitment"] = normalize_fitment(fitment)
    display = criteria_display
    if display is _UNSET and isinstance(metadata, dict) and "criteria_display" in metadata:
        display = metadata["criteria_display"]
    if display is not _UNSET:
        patch["criteria_display"] = serialize_criteria_display_for_db(display)
    return to_discover_row(await one(db.from_(ICP_TABLE).update(patch).eq("icp_id", icp_id).select("*")))


# ---------- routes ----------


@endpoint("icp")
async def list_segments(user: CurrentUser, team_id: str) -> list[dict]:
    return await list_icp_segments_db(user.db, team_id)


@endpoint("icp")
async def get_segment_or_null(user: CurrentUser, icp_id: str) -> dict | None:
    return await get_icp_segment_or_none_db(user.db, icp_id)


@endpoint("icp")
async def get_segment(user: CurrentUser, icp_id: str) -> dict:
    return await get_icp_segment_db(user.db, icp_id)


@endpoint("icp")
async def count_team_sites_by_account(user: CurrentUser, team_id: str) -> dict[str, int]:
    return await count_team_sites_by_account_db(user.db, team_id)


@endpoint("icp")
async def delete_segment(user: CurrentUser, icp_id: str, team_id: str) -> None:
    await delete_icp_segment_db(user.db, icp_id, team_id)


@endpoint("icp")
async def create_segment(
    user: CurrentUser,
    team_id: str,
    segment_name: str = "",
    criteria: str | None = None,
    fitment: Any = None,
    matches: list | None = None,
    source: str | None = None,
    metadata: Any = None,
    criteria_display: Any = None,
) -> dict:
    """Save a profile (plan cap enforced unless it comes from setup)."""
    return await create_icp_segment_db(user.db, team_id, segment_name, criteria, fitment, matches, source, metadata, criteria_display)


@endpoint("icp")
async def update_segment_matches(
    user: CurrentUser,
    team_id: str,
    icp_id: str,
    matches: list | None = None,
    fitment: Any = None,
    metadata: Any = None,
    criteria_display: Any = _UNSET,
    has_criteria_display: bool = False,
) -> dict | None:
    # JSON has no "undefined": hasCriteriaDisplay says the caller sent criteriaDisplay (even null).
    display = criteria_display if has_criteria_display else _UNSET
    return await update_icp_segment_matches_db(user.db, team_id, icp_id, matches, fitment, metadata, display)


@endpoint("icp")
async def archive_segment(user: CurrentUser, icp_id: str, team_id: str) -> dict | None:
    return await archive_icp_segment_db(user.db, icp_id, team_id)


@endpoint("icp")
async def update_segment_name(user: CurrentUser, icp_id: str, segment_name: str, team_id: str) -> dict:
    """Rename the display label only (criteria, matches and cards unchanged)."""
    iid, name = str(icp_id or "").strip(), str(segment_name or "").strip()
    if not iid:
        raise AppError("icp_id is required")
    if not name:
        raise AppError("Segment name is required")
    if len(name) > 120:
        raise AppError("Name must be 120 characters or fewer")
    db = user.db
    peers = await rows(db.from_(ICP_TABLE).select("icp_id, segment_name, metadata").eq("team_id", team_id))
    lower = name.lower()
    if any(
        str(r.get("icp_id")) != iid and not is_icp_archived(r) and str(r.get("segment_name") or "").strip().lower() == lower for r in peers
    ):
        raise AppError("Another ideal facility profile already uses this name")
    return to_discover_row(await one(db.from_(ICP_TABLE).update({"segment_name": name}).eq("icp_id", iid).eq("team_id", team_id).select(ICP_SELECT)))


@endpoint("icp")
async def update_criteria_display(user: CurrentUser, icp_id: str, criteria_display: Any = None, team_id: str = "") -> dict:
    """Update the display-only criteria cards (the rubric stays in criteria)."""
    iid = str(icp_id or "").strip()
    if not iid:
        raise AppError("icp_id is required")
    patch = {"criteria_display": serialize_criteria_display_for_db(criteria_display)}
    return to_discover_row(await one(user.db.from_(ICP_TABLE).update(patch).eq("icp_id", iid).eq("team_id", team_id).select(ICP_SELECT)))
