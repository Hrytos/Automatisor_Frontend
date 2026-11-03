"""Team research rows (account + site context, signals, insights, Solution Fit).

Port of frontend/src/api/teamResearch.js. Data functions take a PostgREST client so the
pipelines and the HTTP routes share them. Pure helpers are here for the pipelines; the
browser keeps its own copies for display.
"""

from __future__ import annotations

import asyncio
import math
import re
from datetime import datetime, timezone
from typing import Any

from app.core.auth import CurrentUser
from app.core.db import maybe_one, one, rows
from app.core.endpoint import endpoint
from app.core.pages import select_all, select_all_in
from app.domain.research_state import (
    account_signals_insights_need_work,
    addresses_match,
    dedupe_insight_rows,
    flatten_solution_keyed_list,
    has_account_context,
    has_site_context,
    is_facility_pipeline_complete,
    is_non_empty_list,
    normalize_solution_keyed_list,
    parse_solution_fit,
)

ACCOUNT_RESEARCH_TABLE = "automatisor_account_research"
SITE_RESEARCH_TABLE = "automatisor_site_research"
ACCOUNT_DATA_TABLE = "automatisor_team_account_data"
SITE_DATA_TABLE = "automatisor_team_site_data"

SCOPE_SITE_ADDRESS = {
    "oconomowoc": "1100 Valley Rd, Oconomowoc, WI 53066",
    "indianapolis": "7551 W Morris St, Indianapolis, IN 46231",
}
UUID_RE = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$", re.I)

ACCOUNT_BASE_SELECT = "id, account_id, account_level_context, account_report, updated_at"
SITE_BASE_SELECT = "id, site_id, account_id, site_level_context, site_report, updated_at"
ACCOUNT_DATA_SELECT = "id, team_id, account_id, account_research_id, account_level_signals, account_level_insights, notes, updated_at"
SITE_DATA_SELECT = (
    "id, team_id, site_id, account_id, site_research_id, facility_level_signals, facility_level_insights, solution_fit, notes, updated_at"
)
ACCOUNT_DATA_JOIN = f"\n  {ACCOUNT_DATA_SELECT},\n  {ACCOUNT_RESEARCH_TABLE} ( {ACCOUNT_BASE_SELECT} )\n"
SITE_DATA_JOIN = f"\n  {SITE_DATA_SELECT},\n  {SITE_RESEARCH_TABLE} ( {SITE_BASE_SELECT} )\n"


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def as_list(raw: Any, nested_key: str) -> list:
    if isinstance(raw, list):
        return raw
    if isinstance(raw, dict) and isinstance(raw.get(nested_key), list):
        return raw[nested_key]
    return []


def _non_empty_dict(value: Any) -> bool:
    return isinstance(value, dict) and len(value) > 0


def _is_report_leaf(node: Any) -> bool:
    return _non_empty_dict(node) and "value" in node


def _merge_scoped(a: Any, b: Any) -> dict:
    if not _non_empty_dict(a) and not _non_empty_dict(b):
        return {}
    out = dict(a) if _non_empty_dict(a) else {}
    if not _non_empty_dict(b):
        return out
    for key, value in b.items():
        out[key] = _merge_scoped(out[key], value) if _non_empty_dict(value) and _non_empty_dict(out.get(key)) else value
    return out


def _merge_report_nodes(account_node: Any, site_node: Any) -> Any:
    if site_node is None:
        return account_node if account_node is not None else {}
    if account_node is None:
        return site_node
    if _is_report_leaf(account_node) or _is_report_leaf(site_node):
        a = account_node if _is_report_leaf(account_node) else {}
        s = site_node if _is_report_leaf(site_node) else {}
        return {
            **a,
            **s,
            "value": _merge_scoped(a.get("value"), s.get("value")),
            "description": _merge_scoped(a.get("description"), s.get("description")),
        }
    if not _non_empty_dict(account_node) or not _non_empty_dict(site_node):
        return site_node if _non_empty_dict(site_node) else account_node
    keys = list(dict.fromkeys([*account_node.keys(), *site_node.keys()]))
    return {k: _merge_report_nodes(account_node.get(k), site_node.get(k)) for k in keys}


def merge_report_metadata(account_report: Any, site_report: Any) -> dict:
    """Deep-merge account-scoped and site-scoped report parts for display / Ask."""
    account = account_report if _non_empty_dict(account_report) else {}
    site = site_report if _non_empty_dict(site_report) else {}
    if not account and not site:
        return {}
    if not account:
        return dict(site)
    if not site:
        return dict(account)
    return _merge_report_nodes(account, site)


def read_signals_or_insights(raw: Any, nested_key: str, solution_key: Any = None, solution_keys: list | None = None, solution_labels: dict | None = None) -> list:
    return flatten_solution_keyed_list(raw, solution_key=solution_key, solution_keys=solution_keys, nested_key=nested_key, solution_labels=solution_labels)


def normalize_signals_payload(raw: Any) -> dict:
    return normalize_solution_keyed_list(raw, "signals")


def _unwrap(row: dict | None, table: str) -> dict | None:
    nested = (row or {}).get(table)
    if isinstance(nested, list):
        return nested[0] if nested else None
    return nested or None


def flatten_account_row(data_row: dict | None, base_row: dict | None = None) -> dict | None:
    base = base_row or _unwrap(data_row, ACCOUNT_RESEARCH_TABLE)
    if not data_row and not base:
        return None
    d, b = data_row or {}, base or {}
    return {
        "id": d.get("id"),
        "account_research_id": b.get("id") or d.get("account_research_id"),
        "team_id": d.get("team_id"),
        "account_id": d.get("account_id") or b.get("account_id"),
        "account_level_signals": d.get("account_level_signals") or {},
        "account_level_insights": d.get("account_level_insights") or {},
        "account_level_context": b.get("account_level_context") or {},
        "account_report": b.get("account_report") or {},
        "notes": d.get("notes") or "",
        "updated_at": d.get("updated_at") or b.get("updated_at"),
    }


def flatten_site_row(data_row: dict | None, base_row: dict | None = None, site_address: str = "") -> dict | None:
    base = base_row or _unwrap(data_row, SITE_RESEARCH_TABLE)
    if not data_row and not base:
        return None
    d, b = data_row or {}, base or {}
    return {
        "id": d.get("id"),
        "site_data_id": d.get("id"),
        "site_research_id": b.get("id") or d.get("site_research_id"),
        "team_id": d.get("team_id"),
        "site_id": d.get("site_id") or b.get("site_id"),
        "account_id": d.get("account_id") or b.get("account_id"),
        "site_address": site_address,
        "facility_level_signals": d.get("facility_level_signals") or {},
        "facility_level_insights": d.get("facility_level_insights") or {},
        "solution_fit": d.get("solution_fit"),
        "site_level_context": b.get("site_level_context") or {},
        "site_report": b.get("site_report") or {},
        "notes": d.get("notes") or "",
        "updated_at": d.get("updated_at") or b.get("updated_at"),
    }


def address_from_site(site: dict | None) -> str:
    if not site:
        return ""
    return site.get("full_address") or ", ".join(str(site[k]) for k in ("street", "city", "state", "zip") if site.get(k))


async def hydrate_site_addresses(db, items: list[dict]) -> list[dict]:
    site_ids = list(dict.fromkeys(r["site_id"] for r in items if r.get("site_id")))
    if not site_ids:
        return [{**r, "site_address": r.get("site_address") or ""} for r in items]
    sites = await select_all_in(db, "account_sites", "site_id, full_address, street, city, state, zip", "site_id", site_ids, order_column="site_id")
    by_id = {s["site_id"]: s for s in sites}
    return [{**r, "site_address": r.get("site_address") or address_from_site(by_id.get(r.get("site_id")))} for r in items]


def merge_research_view(account_row: dict | None, site_rows: list[dict] | None) -> list[dict]:
    a = account_row or {}
    merged = [
        {
            "site_data_id": s.get("id"),
            "site_research_id": s.get("site_research_id"),
            "team_id": s.get("team_id"),
            "site_id": s.get("site_id"),
            "account_id": s.get("account_id"),
            "site_address": s.get("site_address") or "",
            "account_level_signals": a.get("account_level_signals") or {},
            "account_level_insights": a.get("account_level_insights") or {},
            "account_level_context": a.get("account_level_context") or {},
            "facility_level_signals": s.get("facility_level_signals") or {},
            "facility_level_insights": s.get("facility_level_insights") or {},
            "solution_fit": s.get("solution_fit"),
            "site_level_context": s.get("site_level_context") or {},
            "site_report": merge_report_metadata(a.get("account_report"), s.get("site_report")),
            "account_report": a.get("account_report") or {},
            "notes": s.get("notes") or a.get("notes") or "",
            "updated_at": s.get("updated_at"),
        }
        for s in site_rows or []
    ]
    if merged:
        return merged
    if not account_row:
        return []
    return [
        {
            "site_data_id": None,
            "site_research_id": a.get("account_research_id"),
            "team_id": a.get("team_id"),
            "site_id": None,
            "account_id": a.get("account_id"),
            "site_address": "",
            "account_level_signals": a.get("account_level_signals") or {},
            "account_level_insights": a.get("account_level_insights") or {},
            "account_level_context": a.get("account_level_context") or {},
            "facility_level_signals": {},
            "facility_level_insights": {},
            "solution_fit": None,
            "site_level_context": {},
            "site_report": a.get("account_report") or {},
            "account_report": a.get("account_report") or {},
            "notes": a.get("notes") or "",
            "updated_at": a.get("updated_at"),
        }
    ]


# ---------- reads ----------


async def get_team_account_base_research(db, account_id: str) -> dict | None:
    return await maybe_one(db.from_(ACCOUNT_RESEARCH_TABLE).select(ACCOUNT_BASE_SELECT).eq("account_id", account_id))


async def get_team_account_research(db, account_id: str, team_id: str) -> dict | None:
    data = await maybe_one(db.from_(ACCOUNT_DATA_TABLE).select(ACCOUNT_DATA_JOIN).eq("team_id", team_id).eq("account_id", account_id))
    if not data:
        return flatten_account_row(None, await get_team_account_base_research(db, account_id))
    return flatten_account_row(data)


async def list_team_site_research(db, account_id: str, team_id: str) -> list[dict]:
    data = await select_all(
        lambda: db.from_(SITE_DATA_TABLE).select(SITE_DATA_JOIN).eq("team_id", team_id).eq("account_id", account_id), order_column="id"
    )
    return await hydrate_site_addresses(db, [r for r in (flatten_site_row(x) for x in data) if r])


async def list_team_research(db, account_id: str, team_id: str) -> list[dict]:
    account_row, site_rows = await asyncio.gather(
        get_team_account_research(db, account_id, team_id), list_team_site_research(db, account_id, team_id)
    )
    return merge_research_view(account_row, site_rows)


async def list_team_research_site_map(db, team_id: str) -> dict[str, dict]:
    """Every team portfolio site -> merged research row, keyed by site_id."""
    links = await select_all(lambda: db.from_("automatisor_team_site").select("account_id, site_id").eq("team_id", team_id), order_column="id")
    if not links:
        return {}
    account_ids = list(dict.fromkeys(r["account_id"] for r in links if r.get("account_id")))
    site_ids = list(dict.fromkeys(r["site_id"] for r in links if r.get("site_id")))
    if not site_ids:
        return {}
    account_rows = await asyncio.gather(*(get_team_account_research(db, aid, team_id) for aid in account_ids))
    account_by_id = dict(zip(account_ids, account_rows))
    site_data = await select_all_in(db, SITE_DATA_TABLE, SITE_DATA_JOIN, "site_id", site_ids, order_column="id", filter=lambda q: q.eq("team_id", team_id))
    hydrated = await hydrate_site_addresses(db, [r for r in (flatten_site_row(x) for x in site_data) if r])
    site_by_id = {str(r["site_id"]): r for r in hydrated}
    out: dict[str, dict] = {}
    for link in links:
        site_row = site_by_id.get(str(link.get("site_id")))
        if not site_row:
            continue
        merged = merge_research_view(account_by_id.get(link.get("account_id")), [site_row])
        if merged and merged[0].get("site_id"):
            out[str(merged[0]["site_id"])] = merged[0]
    return out


# ---------- pure lookups ----------


def find_research_row_by_site_id(items: list | None, site_id: Any) -> dict | None:
    if not site_id or not items:
        return None
    return next((r for r in items if r.get("site_id") and str(r["site_id"]) == str(site_id)), None)


def find_research_row_by_address(items: list | None, address: Any) -> dict | None:
    if not address or not items:
        return None
    return next((r for r in items if r.get("site_address") and addresses_match(address, r["site_address"])), None)


def find_research_row(items: list | None, site_id: Any = None, address: Any = None) -> dict | None:
    return find_research_row_by_site_id(items, site_id) or find_research_row_by_address(items, address)


def find_research_row_by_scope(items: list | None, scope: str) -> dict | None:
    address = SCOPE_SITE_ADDRESS.get(scope)
    return find_research_row_by_address(items, address) if address else None


def pick_account_level_research(items: list | None) -> dict | None:
    if not items:
        return None
    return next(
        (
            r
            for r in items
            if is_non_empty_list(r.get("account_level_signals"))
            or is_non_empty_list(r.get("account_level_insights"))
            or _non_empty_dict(r.get("account_level_context"))
        ),
        items[0],
    )


def get_account_level_signals_from_rows(items: list | None, **opts) -> list:
    row = pick_account_level_research(items)
    return read_signals_or_insights(row.get("account_level_signals"), "signals", **opts) if row else []


def get_account_level_insights_from_rows(items: list | None, **opts) -> list:
    row = pick_account_level_research(items)
    return dedupe_insight_rows(read_signals_or_insights(row.get("account_level_insights"), "insights", **opts)) if row else []


def get_account_level_context_from_rows(items: list | None) -> dict | None:
    row = pick_account_level_research(items)
    return (row or {}).get("account_level_context") or None


def get_facility_level_signal_rows_from_research(items: list | None, **opts) -> list:
    out = []
    for r in items or []:
        if not r.get("site_id"):
            continue
        for sig in read_signals_or_insights(r.get("facility_level_signals"), "signals", **opts):
            out.append({**sig, "facility": sig.get("facility") or r.get("site_address"), "siteId": r["site_id"]})
    return out


def get_facility_level_insights_from_research(items: list | None, **opts) -> list:
    out = []
    for r in items or []:
        if not r.get("site_id"):
            continue
        scoped = [
            {**ins, "facility": ins.get("facility") or r.get("site_address"), "siteId": r["site_id"]}
            for ins in read_signals_or_insights(r.get("facility_level_insights"), "insights", **opts)
        ]
        out.extend(dedupe_insight_rows(scoped))
    return dedupe_insight_rows(out)


def signal_titles_from_rows(items: list | None, field: str) -> list[str]:
    nested = "insights" if "insight" in field else "signals"
    seen: set[str] = set()
    out = []
    for r in items or []:
        for item in read_signals_or_insights(r.get(field), nested):
            title = str(item.get("signal") or item.get("field") or "").strip()
            if title and title not in seen:
                seen.add(title)
                out.append(title)
    return out


def get_site_level_context_from_rows(items: list | None, scope_or_address_or_site_id: Any) -> dict | None:
    scoped = str(scope_or_address_or_site_id or "").strip()
    if scoped in SCOPE_SITE_ADDRESS:
        return (find_research_row_by_scope(items, scoped) or {}).get("site_level_context") or None
    row = find_research_row_by_site_id(items, scoped) if UUID_RE.match(scoped) else find_research_row_by_address(items, scoped)
    return (row or {}).get("site_level_context") or None


def get_facility_report_metadata(items: list | None, address: Any, site_id: Any) -> dict | None:
    row = find_research_row(items, site_id=site_id, address=address)
    if not row:
        return None
    merged = merge_report_metadata(row.get("account_report"), row.get("site_report"))
    return merged if _non_empty_dict(merged) else None


def has_account_signals(row: dict | None) -> bool:
    return is_non_empty_list((row or {}).get("account_level_signals"))


def has_account_insights(row: dict | None) -> bool:
    return is_non_empty_list((row or {}).get("account_level_insights"))


def has_site_signals(row: dict | None) -> bool:
    return bool((row or {}).get("site_id")) and is_non_empty_list(row.get("facility_level_signals"))


def has_site_insights(row: dict | None) -> bool:
    return bool((row or {}).get("site_id")) and is_non_empty_list(row.get("facility_level_insights"))


def needs_account_signal_extraction(row: dict | None) -> bool:
    return has_account_context(row) and account_signals_insights_need_work(row)


def is_icp_eligible(row: dict | None) -> bool:
    """ICP criteria do not depend on the seller solution, so signals are not required."""
    return bool((row or {}).get("site_id")) and has_site_context(row) and has_account_context(row)


def has_solution_fit_score(row: dict | None) -> bool:
    return parse_solution_fit((row or {}).get("solution_fit"))["score"] is not None


def has_facility_signal_coverage(row: dict | None) -> bool:
    if not (row or {}).get("site_id"):
        return False
    return has_site_context(row) and has_site_signals(row) and has_site_insights(row) and has_account_signals(row)


def is_facility_research_ready(row: dict | None) -> bool:
    return is_facility_pipeline_complete(row)


def is_address_research_ready(items: list | None, address: Any, site_id: Any) -> bool:
    return is_facility_research_ready(find_research_row(items, site_id=site_id, address=address))


# ---------- writes ----------


async def _ensure_account_base(db, account_id: str) -> dict:
    existing = await get_team_account_base_research(db, account_id)
    if existing:
        return existing
    return await one(
        db.from_(ACCOUNT_RESEARCH_TABLE)
        .insert({"account_id": account_id, "account_level_context": {}, "account_report": {}, "updated_at": now_iso()})
        .select(ACCOUNT_BASE_SELECT)
    )


async def _ensure_team_account_data(db, team_id: str, account_id: str, account_research_id: str | None) -> dict:
    existing = await maybe_one(db.from_(ACCOUNT_DATA_TABLE).select(ACCOUNT_DATA_SELECT).eq("team_id", team_id).eq("account_id", account_id))
    if existing:
        if not existing.get("account_research_id") and account_research_id:
            await rows(db.from_(ACCOUNT_DATA_TABLE).update({"account_research_id": account_research_id}, returning="minimal").eq("id", existing["id"]))
        return existing
    return await one(
        db.from_(ACCOUNT_DATA_TABLE)
        .insert(
            {
                "team_id": team_id,
                "account_id": account_id,
                "account_research_id": account_research_id,
                "account_level_signals": {},
                "account_level_insights": {},
                "notes": "",
                "updated_at": now_iso(),
            }
        )
        .select(ACCOUNT_DATA_SELECT)
    )


async def _ensure_site_base(db, account_id: str, site_id: str) -> dict:
    existing = await maybe_one(db.from_(SITE_RESEARCH_TABLE).select(SITE_BASE_SELECT).eq("site_id", site_id))
    if existing:
        return existing
    return await one(
        db.from_(SITE_RESEARCH_TABLE)
        .insert({"site_id": site_id, "account_id": account_id, "site_level_context": {}, "site_report": {}, "updated_at": now_iso()})
        .select(SITE_BASE_SELECT)
    )


async def ensure_team_account_research_row(db, account_id: str, team_id: str) -> dict | None:
    """Ensure platform + team account research rows exist (no site required)."""
    if not account_id:
        return None
    base = await _ensure_account_base(db, account_id)
    await _ensure_team_account_data(db, team_id, account_id, base.get("id"))
    return await get_team_account_research(db, account_id, team_id)


async def ensure_team_site_research_row(db, team_id: str, account_id: str, site_id: str | None, site_address: str | None = None) -> dict | None:
    if not account_id or not site_id:
        return None
    base = await _ensure_account_base(db, account_id)
    await _ensure_team_account_data(db, team_id, account_id, base.get("id"))
    existing = await list_team_research(db, account_id, team_id)
    already = find_research_row_by_site_id(existing, site_id) or find_research_row_by_address(existing, site_address)
    if (already or {}).get("site_id"):
        return already
    site_base = await _ensure_site_base(db, account_id, site_id)
    data = await one(
        db.from_(SITE_DATA_TABLE)
        .insert(
            {
                "team_id": team_id,
                "site_id": site_id,
                "account_id": account_id,
                "site_research_id": site_base.get("id"),
                "facility_level_signals": {},
                "facility_level_insights": {},
                "solution_fit": None,
                "notes": "",
                "updated_at": now_iso(),
            }
        )
        .select(SITE_DATA_SELECT)
    )
    account_row = await get_team_account_research(db, account_id, team_id)
    hydrated = await hydrate_site_addresses(db, [flatten_site_row(data, site_base)])
    return merge_research_view(account_row, hydrated)[0]


async def _update_account_data(db, team_id: str, account_id: str, patch: dict) -> None:
    await rows(db.from_(ACCOUNT_DATA_TABLE).update({**patch, "updated_at": now_iso()}, returning="minimal").eq("team_id", team_id).eq("account_id", account_id))


async def _update_site_data(db, team_id: str, account_id: str, site_id: str, patch: dict) -> None:
    await rows(
        db.from_(SITE_DATA_TABLE)
        .update({**patch, "updated_at": now_iso()}, returning="minimal")
        .eq("team_id", team_id)
        .eq("account_id", account_id)
        .eq("site_id", site_id)
    )


async def save_team_account_signals(db, team_id: str, account_id: str, signals: Any) -> None:
    await _update_account_data(db, team_id, account_id, {"account_level_signals": normalize_signals_payload(signals)})


async def save_team_account_signals_and_insights(db, team_id: str, account_id: str, signals: Any, insights: Any) -> None:
    await _update_account_data(
        db, team_id, account_id, {"account_level_signals": normalize_signals_payload(signals), "account_level_insights": insights}
    )


async def save_team_account_insights(db, team_id: str, account_id: str, insights: Any) -> None:
    await _update_account_data(db, team_id, account_id, {"account_level_insights": insights})


async def save_team_site_signals(db, team_id: str, account_id: str, site_id: str, signals: Any) -> None:
    await _update_site_data(db, team_id, account_id, site_id, {"facility_level_signals": normalize_signals_payload(signals)})


async def save_team_site_signals_and_insights(db, team_id: str, account_id: str, site_id: str, signals: Any, insights: Any) -> None:
    await _update_site_data(
        db, team_id, account_id, site_id, {"facility_level_signals": normalize_signals_payload(signals), "facility_level_insights": insights}
    )


async def save_team_site_insights(db, team_id: str, account_id: str, site_id: str, insights: Any) -> None:
    await _update_site_data(db, team_id, account_id, site_id, {"facility_level_insights": insights})


async def save_team_site_solution_fit(db, team_id: str, account_id: str, site_id: str, fitment: Any = None, score: Any = None) -> None:
    payload: dict = {}
    if fitment in ("Yes", "No", "Maybe"):
        payload["fitment"] = fitment
    if isinstance(score, (int, float)) and not isinstance(score, bool) and math.isfinite(score) and 0 <= score <= 1:
        payload["score"] = round(score * 20) / 20
    await _update_site_data(db, team_id, account_id, site_id, {"solution_fit": payload or None})


# ---------- routes (browser reads; writes come from the pipelines) ----------


@endpoint("team-research")
async def get_account_base(user: CurrentUser, account_id: str) -> dict | None:
    return await get_team_account_base_research(user.db, account_id)


@endpoint("team-research")
async def get_account(user: CurrentUser, account_id: str, team_id: str) -> dict | None:
    return await get_team_account_research(user.db, account_id, team_id)


@endpoint("team-research")
async def list_sites(user: CurrentUser, account_id: str, team_id: str) -> list[dict]:
    return await list_team_site_research(user.db, account_id, team_id)


@endpoint("team-research")
async def list_rows(user: CurrentUser, account_id: str, team_id: str) -> list[dict]:
    return await list_team_research(user.db, account_id, team_id)


@endpoint("team-research")
async def site_map(user: CurrentUser, team_id: str) -> dict[str, dict]:
    return await list_team_research_site_map(user.db, team_id)


@endpoint("team-research")
async def ensure_account_row(user: CurrentUser, account_id: str, team_id: str) -> dict | None:
    return await ensure_team_account_research_row(user.db, account_id, team_id)


@endpoint("team-research")
async def ensure_site_row(user: CurrentUser, team_id: str, account_id: str, site_id: str | None = None, site_address: str | None = None) -> dict | None:
    return await ensure_team_site_research_row(user.db, team_id, account_id, site_id, site_address)


@endpoint("team-research")
async def save_account(
    user: CurrentUser, team_id: str, account_id: str, signals: Any = None, insights: Any = None, fields: list | None = None
) -> None:
    """Save account signals and/or insights. `fields` names which ones were sent."""
    sent = set(fields or [k for k, v in (("signals", signals), ("insights", insights)) if v is not None])
    if "signals" in sent and "insights" in sent:
        await save_team_account_signals_and_insights(user.db, team_id, account_id, signals, insights)
    elif "signals" in sent:
        await save_team_account_signals(user.db, team_id, account_id, signals)
    elif "insights" in sent:
        await save_team_account_insights(user.db, team_id, account_id, insights)


@endpoint("team-research")
async def save_site(
    user: CurrentUser, team_id: str, account_id: str, site_id: str, signals: Any = None, insights: Any = None, fields: list | None = None
) -> None:
    sent = set(fields or [k for k, v in (("signals", signals), ("insights", insights)) if v is not None])
    if "signals" in sent and "insights" in sent:
        await save_team_site_signals_and_insights(user.db, team_id, account_id, site_id, signals, insights)
    elif "signals" in sent:
        await save_team_site_signals(user.db, team_id, account_id, site_id, signals)
    elif "insights" in sent:
        await save_team_site_insights(user.db, team_id, account_id, site_id, insights)


@endpoint("team-research")
async def save_site_solution_fit(user: CurrentUser, team_id: str, account_id: str, site_id: str, fitment: Any = None, score: Any = None) -> None:
    await save_team_site_solution_fit(user.db, team_id, account_id, site_id, fitment, score)
