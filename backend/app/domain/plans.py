"""Plan entitlements, trial clock, usage, and FIFO processing slots.

Port of frontend/src/plans/{mergeEntitlements,seedPortfolio,trialExpiry,peopleFilter,
processingSlots,processingEligibility,portfolioLinks,usage,resolveTeamPlan,assertPlan,
idealFacilityProfiles,idealFacilityProfileCount}.js. The browser keeps the pure helpers
for display; the backend is the check that counts.
"""

from __future__ import annotations

import asyncio
import copy
import json
import math
import re
import time
from contextlib import contextmanager
from contextvars import ContextVar
from datetime import datetime, timezone
from functools import lru_cache
from pathlib import Path
from typing import Any

from app.core.auth import CurrentUser
from app.core.db import APIError, maybe_one, one
from app.core.endpoint import endpoint
from app.core.errors import AppError
from app.core.pages import select_all

DATA_DIR = Path(__file__).resolve().parent.parent / "data"

IDEAL_FACILITY_PROFILE_LIMIT_KEY = "user_ideal_facility_profiles"
ONBOARDING_IFP_SOURCE = "onboarding"


# ---------- mergeEntitlements.js ----------


def merge_entitlements(base: Any, overrides: Any) -> dict:
    """Merge team plan_overrides onto the base plan entitlements (overrides win)."""
    root = copy.deepcopy(base) if isinstance(base, dict) else {}
    patch = overrides if isinstance(overrides, dict) else {}
    if not patch:
        return root
    if isinstance(patch.get("limits"), dict):
        root["limits"] = {**(root.get("limits") or {}), **patch["limits"]}
    if isinstance(patch.get("features"), dict):
        nxt = {**(root.get("features") or {}), **patch["features"]}
        if isinstance(patch["features"].get("integrations"), dict):
            nxt["integrations"] = {
                **((root.get("features") or {}).get("integrations") or {}),
                **patch["features"]["integrations"],
            }
        root["features"] = nxt
    if "support" in patch:
        root["support"] = patch["support"]
    return root


def _finite(limit: Any) -> float | None:
    try:
        n = float(limit)
    except (TypeError, ValueError):
        return None
    return n if math.isfinite(n) else None


def is_within_limit(used: float, limit: Any) -> bool:
    """None limit means unlimited."""
    n = None if limit is None else _finite(limit)
    return True if n is None else used < n


def can_add_more(used: float, add_count: float, limit: Any) -> bool:
    n = None if limit is None else _finite(limit)
    return True if n is None else float(used) + float(add_count) <= n


# ---------- seedPortfolio.js ----------


@lru_cache
def default_portfolio() -> dict:
    return json.loads((DATA_DIR / "default_approval_portfolio.json").read_text())


def get_seed_portfolio_id_sets() -> dict[str, set[str]]:
    """Demo portfolio ids (excluded from quotas)."""
    account_ids: set[str] = set()
    site_ids: set[str] = set()
    for entry in default_portfolio().get("accounts") or []:
        aid = str((entry or {}).get("accountId") or "").strip()
        if aid:
            account_ids.add(aid)
        for sid in (entry or {}).get("siteIds") or []:
            s = str(sid or "").strip()
            if s:
                site_ids.add(s)
    return {"accountIds": account_ids, "siteIds": site_ids}


def is_seed_account(account_id: Any, seed: dict | None = None) -> bool:
    return str(account_id or "").strip() in (seed or get_seed_portfolio_id_sets())["accountIds"]


def is_seed_site(site_id: Any, seed: dict | None = None) -> bool:
    return str(site_id or "").strip() in (seed or get_seed_portfolio_id_sets())["siteIds"]


# ---------- trialExpiry.js ----------


def parse_ts(value: Any) -> datetime | None:
    if not value:
        return None
    try:
        dt = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except ValueError:
        return None
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)


def get_trial_status(plan_id: str | None, trial_ends_at: Any) -> dict:
    """Trial clock applies only while the team is on plan_id = trial."""
    if plan_id != "trial":
        return {"kind": "not_applicable"}
    ends = parse_ts(trial_ends_at)
    if ends is None:
        return {"kind": "active", "daysLeft": None, "openEnded": True}
    now = datetime.now(timezone.utc)
    if ends <= now:
        return {"kind": "expired", "endedAt": trial_ends_at}
    days_left = max(1, math.ceil((ends - now).total_seconds() / 86400))
    return {"kind": "active", "daysLeft": days_left, "openEnded": False, "endsAt": trial_ends_at}


def is_trial_expired(plan: dict) -> bool:
    return get_trial_status(plan.get("planId"), plan.get("trialEndsAt")).get("kind") == "expired"


# ---------- peopleFilter.js ----------


def get_people_department_filter(entitlements: dict | None) -> list[str] | None:
    """None = all departments; list = allow-list (e.g. trial: C-Suite only)."""
    raw = ((entitlements or {}).get("features") or {}).get("people_departments")
    if raw is None or raw == "all":
        return None
    if isinstance(raw, list):
        values = [str(v or "").strip() for v in raw]
        values = [v for v in values if v]
        return values or None
    return None


def filter_people_by_department(people: list[dict] | None, department_filter: list[str] | None) -> list[dict]:
    if not department_filter:
        return list(people or [])
    allowed = set(department_filter)
    return [r for r in people or [] if r.get("department") in allowed]


def _gate_from_plan(plan: dict | None) -> dict | None:
    if not ((plan or {}).get("processing") or {}).get("applyLimits"):
        return None
    sp = plan.get("seedPortfolio")
    seed = (
        {"accountIds": set(sp.get("accountIds") or []), "siteIds": set(sp.get("siteIds") or [])}
        if sp
        else get_seed_portfolio_id_sets()
    )
    return {"seed": seed, "eligibleAccountIds": set(plan["processing"].get("eligibleAccountIds") or [])}


def is_account_people_visible(account_id: Any, plan: dict | None) -> bool:
    gate = _gate_from_plan(plan)
    return True if gate is None else is_account_eligible_for_processing(account_id, gate)


def filter_people_for_plan(people: list[dict] | None, plan: dict | None) -> list[dict]:
    by_dept = filter_people_by_department(people, (plan or {}).get("peopleDepartmentFilter"))
    gate = _gate_from_plan(plan)
    if gate is None:
        return by_dept
    return [r for r in by_dept if is_account_eligible_for_processing(r.get("accountId"), gate)]


# ---------- processingSlots.js ----------


def _ms(value: Any) -> float:
    dt = parse_ts(value)
    return dt.timestamp() * 1000 if dt else 0.0


def sort_links_by_fifo(links: list[dict] | None) -> list[dict]:
    return sorted(links or [], key=lambda r: (_ms(r.get("created_at")), str(r.get("id") if r.get("id") is not None else "")))


def compute_eligible_ids(user_added_links: list[dict], limit: Any) -> set[str]:
    ordered = sort_links_by_fifo(user_added_links)
    n = None if limit is None else _finite(limit)
    if n is None:
        return {str(r["resourceId"]) for r in ordered}
    return {str(r["resourceId"]) for r in ordered[: max(0, int(n))]}


def count_queued(user_added_count: int, limit: Any) -> int:
    n = None if limit is None else _finite(limit)
    return 0 if n is None else max(0, int(user_added_count - n))


def is_saved_only(row: dict) -> bool:
    """The team saved the site (heart on Discover) but never asked for research.

    `researchRequestedAt` present and None = only saved. Key absent = the column is not
    there yet (scripts/migrate_research_requested_at.sql), so every linked site counts as
    requested, the old rule. Same as isSavedOnly in frontend/src/lib/researchState.js.
    """
    return "researchRequestedAt" in row and row["researchRequestedAt"] is None


def saved_only_account_ids(sites: list[dict]) -> set[str]:
    """Accounts whose sites here were all only saved: they use no account slot either."""
    requested = {str(r.get("accountId")) for r in sites if not is_saved_only(r)}
    return {str(r.get("accountId")) for r in sites if is_saved_only(r) and str(r.get("accountId")) not in requested}


def build_processing_eligibility_from_links(
    limits: dict | None = None, links: dict | None = None, seed: dict | None = None, apply_limits: bool = True
) -> dict:
    """FIFO slots. A saved-only site holds no slot; requested sites queue by request time."""
    limits = limits or {}
    links = links or {"accounts": [], "sites": []}
    seed = seed or get_seed_portfolio_id_sets()
    sites = links.get("sites") or []
    skipped_accounts = saved_only_account_ids(sites)
    user_accounts = [
        {"resourceId": r["accountId"], "created_at": r.get("created_at"), "id": r.get("id")}
        for r in links["accounts"]
        if r["accountId"] not in seed["accountIds"] and str(r["accountId"]) not in skipped_accounts
    ]
    user_sites = [
        {"resourceId": r["siteId"], "created_at": r.get("researchRequestedAt") or r.get("created_at"), "id": r.get("id")}
        for r in sites
        if r["siteId"] not in seed["siteIds"] and not is_saved_only(r)
    ]
    account_limit = limits.get("user_accounts") if apply_limits else None
    site_limit = limits.get("user_facilities") if apply_limits else None
    eligible_accounts = compute_eligible_ids(user_accounts, account_limit)
    eligible_sites = compute_eligible_ids(user_sites, site_limit)
    return {
        "eligibleAccountIds": eligible_accounts,
        "eligibleSiteIds": eligible_sites,
        # Saved but never requested: not in the queue, they show Request.
        "savedOnlySiteIds": {str(r["siteId"]) for r in sites if is_saved_only(r)},
        "savedOnlyAccountIds": skipped_accounts,
        "applyLimits": apply_limits,
        "seed": seed,
        "usage": {
            "user_accounts": len(user_accounts),
            "user_facilities": len(user_sites),
            "processed_user_accounts": len(eligible_accounts),
            "processed_user_facilities": len(eligible_sites),
            "queued_user_accounts": count_queued(len(user_accounts), account_limit),
            "queued_user_facilities": count_queued(len(user_sites), site_limit),
        },
    }


def is_account_eligible_for_processing(account_id: Any, ctx: dict) -> bool:
    aid = str(account_id or "").strip()
    if not aid:
        return False
    if is_seed_account(aid, ctx.get("seed")):
        return True
    return aid in (ctx.get("eligibleAccountIds") or set())


def is_site_eligible_for_processing(site_id: Any, ctx: dict) -> bool:
    sid = str(site_id or "").strip()
    if not sid:
        return False
    if is_seed_site(sid, ctx.get("seed")):
        return True
    return sid in (ctx.get("eligibleSiteIds") or set())


def is_facility_processing_eligible(account_id: Any, site_id: Any, ctx: dict | None) -> bool:
    """Both account and site slots must be active for facility-level AI work."""
    if not (ctx or {}).get("applyLimits"):
        return True
    aid, sid = str(account_id or "").strip(), str(site_id or "").strip()
    if not aid or not sid:
        return False
    return is_account_eligible_for_processing(aid, ctx) and is_site_eligible_for_processing(sid, ctx)


def normalize_facility_site_id(site_id_or_key: Any) -> str:
    raw = str(site_id_or_key or "").strip()
    if not raw:
        return ""
    i = raw.rfind(":")
    return raw[i + 1 :].strip() if i >= 0 else raw


def is_facility_plan_queued(account_id: Any, site_id: Any, ctx: dict | None) -> bool:
    if not (ctx or {}).get("applyLimits"):
        return False
    aid = str(account_id or "").strip()
    sid = normalize_facility_site_id(site_id)
    # Never requested: nothing is waiting, so it is not queued (it shows Request).
    if sid and sid in (ctx.get("savedOnlySiteIds") or set()):
        return False
    if aid and not is_account_eligible_for_processing(aid, ctx):
        return True
    if sid and not is_site_eligible_for_processing(sid, ctx):
        return True
    return False


def is_account_plan_queued(account_id: Any, processing: dict | None) -> bool:
    """An account waiting for a plan slot (not: limits off, a default account, or saved-only)."""
    if not (processing or {}).get("applyLimits"):
        return False
    aid = str(account_id or "").strip()
    if not aid or is_seed_account(aid):
        return False
    if aid in {str(x) for x in processing.get("savedOnlyAccountIds") or []}:
        return False
    return aid not in {str(x) for x in processing.get("eligibleAccountIds") or []}


def processing_gate_from_plan_context(plan: dict | None, onboarding_complete: bool = True) -> dict:
    seed = get_seed_portfolio_id_sets()
    if not onboarding_complete or not ((plan or {}).get("processing") or {}).get("applyLimits"):
        return {"applyLimits": False, "eligibleAccountIds": set(), "eligibleSiteIds": set(), "seed": seed}
    return {
        "applyLimits": True,
        "eligibleAccountIds": set(plan["processing"].get("eligibleAccountIds") or []),
        "eligibleSiteIds": set(plan["processing"].get("eligibleSiteIds") or []),
        "savedOnlySiteIds": set(plan["processing"].get("savedOnlySiteIds") or []),
        "seed": seed,
    }


def site_catalog_request_gate(account_id: Any, site_id: Any, ctx: dict, in_portfolio: bool = False) -> dict:
    aid, sid = str(account_id or "").strip(), str(site_id or "").strip()
    if not aid or not sid:
        return {"allowed": False, "reason": "invalid"}
    if not ctx.get("applyLimits") or not in_portfolio or is_seed_site(sid, ctx.get("seed")):
        return {"allowed": True}
    # Only saved (heart), never requested: it holds no slot yet. Requesting it is what asks
    # for a slot: request_site_research records the request and queues it when the plan is full.
    if sid in (ctx.get("savedOnlySiteIds") or set()):
        return {"allowed": True}
    if not is_account_eligible_for_processing(aid, ctx):
        return {"allowed": False, "reason": "account_queued"}
    if is_site_eligible_for_processing(sid, ctx):
        return {"allowed": True}
    return {"allowed": False, "reason": "site_queued"}


def can_process_site_research(account_id: Any, site_id: Any, ctx: dict | None) -> dict:
    if not (ctx or {}).get("applyLimits"):
        return {"allowed": True}
    aid, sid = str(account_id or "").strip(), str(site_id or "").strip()
    if not aid or not sid:
        return {"allowed": False, "reason": "invalid"}
    if is_seed_site(sid, ctx.get("seed")):
        return {"allowed": True}
    if not is_account_eligible_for_processing(aid, ctx):
        return {"allowed": False, "reason": "account_queued"}
    if not is_site_eligible_for_processing(sid, ctx):
        return {"allowed": False, "reason": "site_queued"}
    return {"allowed": True}


# ---------- loaders (portfolioLinks.js, usage.js, processingEligibility.js) ----------


async def load_team_portfolio_links(db, team_id: str) -> dict:
    """Team portfolio link rows ordered for FIFO processing slots."""
    tid = str(team_id or "").strip()
    if not tid:
        return {"accounts": [], "sites": []}
    try:
        accounts, sites = await asyncio.gather(
            select_all(
                lambda: db.from_("automatisor_team_account")
                .select("account_id, created_at, id")
                .eq("team_id", tid)
                .order("created_at"),
                order_column="id",
            ),
            select_all(
                # '*' so this works before research_requested_at exists (scripts/migrate_research_requested_at.sql).
                lambda: db.from_("automatisor_team_site")
                .select("*")
                .eq("team_id", tid)
                .order("created_at"),
                order_column="id",
            ),
        )
    except APIError as err:
        raise AppError(f"Failed to load team portfolio links: {err.message}") from err
    return {
        "accounts": [{"accountId": str(r["account_id"]), "created_at": r.get("created_at"), "id": r.get("id")} for r in accounts],
        "sites": [_site_link(r) for r in sites],
    }


def _site_link(r: dict) -> dict:
    link = {"siteId": str(r["site_id"]), "accountId": str(r.get("account_id")), "created_at": r.get("created_at"), "id": r.get("id")}
    # None = saved only (never requested); key left out = column not there yet.
    if "research_requested_at" in r:
        link["researchRequestedAt"] = r["research_requested_at"]
    return link


def count_solutions(solution_raw: Any) -> int:
    if not solution_raw:
        return 1
    if isinstance(solution_raw, dict):
        sol = solution_raw.get("solutions")
        return len(sol) if isinstance(sol, list) and sol else 1
    try:
        parsed = json.loads(solution_raw) if isinstance(solution_raw, str) else solution_raw
        if isinstance(parsed, dict) and parsed.get("solutions"):
            return len(parsed["solutions"])
    except (ValueError, TypeError):
        return 1
    return 1


async def get_team_plan_usage(db, team_id: str, solution_raw: Any = None) -> dict:
    """Billable portfolio usage. Seed demo ids are excluded."""
    seed = get_seed_portfolio_id_sets()
    try:
        account_links, site_links = await asyncio.gather(
            select_all(lambda: db.from_("automatisor_team_account").select("account_id").eq("team_id", team_id), order_column="id"),
            select_all(lambda: db.from_("automatisor_team_site").select("site_id").eq("team_id", team_id), order_column="id"),
        )
    except APIError as err:
        raise AppError(f"Failed to count team portfolio: {err.message}") from err
    return {
        "user_accounts": sum(1 for r in account_links if str(r.get("account_id")) not in seed["accountIds"]),
        "user_facilities": sum(1 for r in site_links if str(r.get("site_id")) not in seed["siteIds"]),
        "solutions": count_solutions(solution_raw),
    }


async def fetch_team_onboarding_complete(db, team_id: str) -> bool | None:
    """Setup-wizard completion. None when the column is missing (old schema)."""
    tid = str(team_id or "").strip()
    if not tid:
        raise AppError("No active team for onboarding state.")
    try:
        data = await maybe_one(db.from_("automatisor_team").select("onboarding_complete").eq("team_id", tid))
    except APIError as err:
        if re.search(r"onboarding_complete|column", err.message or "", re.I):
            return None
        raise AppError(f"Failed to load team onboarding state: {err.message}") from err
    if not data:
        raise AppError("Team not found.")
    return bool(data.get("onboarding_complete"))


async def _should_apply_processing_limits(db, team_id: str) -> bool:
    try:
        complete = await fetch_team_onboarding_complete(db, team_id)
    except AppError:
        return True
    return True if complete is None else bool(complete)


async def get_team_processing_eligibility(db, team_id: str, limits: dict | None) -> dict:
    apply_limits = await _should_apply_processing_limits(db, team_id)
    links = await load_team_portfolio_links(db, team_id)
    return build_processing_eligibility_from_links(limits=limits or {}, links=links, apply_limits=apply_limits)


# ---------- per-run cache ----------
# Research runs check plan limits for every account and site. Inside plan_cache_scope() the
# plan and eligibility are loaded once per team and reused for PLAN_CACHE_TTL_SECONDS, so a
# long run still notices a plan change or a removal. Outside a scope nothing is cached.

PLAN_CACHE_TTL_SECONDS = 30.0
_plan_cache: ContextVar[dict | None] = ContextVar("plan_cache", default=None)


@contextmanager
def plan_cache_scope():
    token = _plan_cache.set({}) if _plan_cache.get() is None else None
    try:
        yield
    finally:
        if token is not None:
            _plan_cache.reset(token)


async def _cached(key: tuple, load):
    cache = _plan_cache.get()
    if cache is None:
        return await load()
    hit = cache.get(key)
    now = time.monotonic()
    if hit and hit[0] > now:
        return copy.deepcopy(await asyncio.shield(hit[1]))
    task = asyncio.ensure_future(load())
    cache[key] = (now + PLAN_CACHE_TTL_SECONDS, task)
    try:
        return copy.deepcopy(await asyncio.shield(task))
    except BaseException:
        if cache.get(key, (0, None))[1] is task:
            cache.pop(key, None)
        raise


async def load_processing_eligibility(db, team_id: str, plan: dict | None = None) -> dict:
    if not team_id:
        raise AppError("teamId is required for processing eligibility")
    if plan is None:
        return await _cached(("eligibility", team_id), lambda: _load_processing_eligibility(db, team_id, None))
    return await _load_processing_eligibility(db, team_id, plan)


async def _load_processing_eligibility(db, team_id: str, plan: dict | None) -> dict:
    plan = plan or await load_team_plan_context(db, team_id)
    elig = await get_team_processing_eligibility(db, team_id, plan.get("limits"))
    return {"teamId": team_id, "planId": plan.get("planId"), "limits": plan.get("limits"), **elig}


# ---------- resolveTeamPlan.js ----------


async def load_team_plan_context(db, team_id: str) -> dict:
    """Merged plan entitlements + usage + FIFO slots for one team."""
    return await _cached(("plan", team_id), lambda: _load_team_plan_context(db, team_id))


async def _load_team_plan_context(db, team_id: str) -> dict:
    try:
        team = await one(
            db.from_("automatisor_team").select("team_id, plan_id, plan_overrides, trial_ends_at, solution").eq("team_id", team_id)
        )
    except APIError as err:
        raise AppError(f"Failed to load team plan: {err.message}") from err
    try:
        plan = await one(db.from_("plans").select("plan_id, name, entitlements").eq("plan_id", team.get("plan_id")))
    except APIError as err:
        raise AppError(f"Failed to load plan {team.get('plan_id')}: {err.message}") from err

    ent = merge_entitlements(plan.get("entitlements"), team.get("plan_overrides"))
    seed = get_seed_portfolio_id_sets()
    base_usage = await get_team_plan_usage(db, team_id, team.get("solution"))
    processing = await get_team_processing_eligibility(db, team_id, ent.get("limits") or {})
    return {
        "teamId": team_id,
        "planId": plan.get("plan_id"),
        "planName": plan.get("name"),
        "entitlements": ent,
        "limits": ent.get("limits") or {},
        "features": ent.get("features") or {},
        "support": ent.get("support"),
        "peopleDepartmentFilter": get_people_department_filter(ent),
        "usage": {**base_usage, **processing["usage"]},
        "seedPortfolio": {"accountIds": sorted(seed["accountIds"]), "siteIds": sorted(seed["siteIds"])},
        "trialEndsAt": team.get("trial_ends_at"),
        "trialStatus": get_trial_status(plan.get("plan_id"), team.get("trial_ends_at")),
        "processing": {
            "eligibleAccountIds": sorted(processing["eligibleAccountIds"]),
            "eligibleSiteIds": sorted(processing["eligibleSiteIds"]),
            "savedOnlySiteIds": sorted(processing.get("savedOnlySiteIds") or []),
            "savedOnlyAccountIds": sorted(processing.get("savedOnlyAccountIds") or []),
            "applyLimits": processing["applyLimits"],
        },
    }


@endpoint("plans")
async def get_team_plan_context(user: CurrentUser, team_id: str) -> dict:
    return await load_team_plan_context(user.db, team_id)


@endpoint("plans", name="get-team-processing-eligibility")
async def get_team_processing_eligibility_route(user: CurrentUser, team_id: str) -> dict:
    """Same as getTeamProcessingEligibility in the browser (sets returned as lists)."""
    plan = await load_team_plan_context(user.db, team_id)
    ctx = await load_processing_eligibility(user.db, team_id, plan)
    return {
        **ctx,
        "eligibleAccountIds": sorted(ctx["eligibleAccountIds"]),
        "eligibleSiteIds": sorted(ctx["eligibleSiteIds"]),
        "savedOnlySiteIds": sorted(ctx.get("savedOnlySiteIds") or []),
        "savedOnlyAccountIds": sorted(ctx.get("savedOnlyAccountIds") or []),
        "seed": {"accountIds": sorted(ctx["seed"]["accountIds"]), "siteIds": sorted(ctx["seed"]["siteIds"])},
    }


@endpoint("plans", name="get-team-plan-usage")
async def get_team_plan_usage_route(user: CurrentUser, team_id: str, solution_raw: Any = None) -> dict:
    return await get_team_plan_usage(user.db, team_id, solution_raw)


@endpoint("plans", name="load-team-portfolio-links")
async def load_team_portfolio_links_route(user: CurrentUser, team_id: str) -> dict:
    return await load_team_portfolio_links(user.db, team_id)


def has_integration(entitlements: dict | None, key: str) -> bool:
    return bool((((entitlements or {}).get("features") or {}).get("integrations") or {}).get(key))


def has_feature(entitlements: dict | None, key: str) -> bool:
    return bool(((entitlements or {}).get("features") or {}).get(key))


# ---------- assertPlan.js / idealFacilityProfiles.js ----------


def plan_limit_error(feature: str, used: int, limit: Any, plan: dict, message: str) -> AppError:
    # 403, not 402: the browser reads 402 as "OpenAI credits exhausted".
    return AppError(
        message,
        403,
        code="PLAN_LIMIT",
        extra={"feature": feature, "used": used, "limit": limit, "planId": plan.get("planId"), "planName": plan.get("planName")},
    )


async def assert_can_save_solution_count(db, team_id: str, count: int, plan: dict | None = None) -> dict:
    plan = plan or await load_team_plan_context(db, team_id)
    limit = (plan.get("limits") or {}).get("solutions")
    if not can_add_more(0, count, limit):
        label = "solution" if limit == 1 else "solutions"
        raise plan_limit_error(
            "solutions",
            count,
            limit,
            plan,
            f"Your {plan.get('planName')} plan allows {limit} {label}. You have {count}. Upgrade to add more.",
        )
    return plan


def is_onboarding_ideal_facility_profile(segment: dict | None) -> bool:
    return ((segment or {}).get("metadata") or {}).get("source") == ONBOARDING_IFP_SOURCE


def count_user_ideal_facility_profiles(segments: list[dict] | None) -> int:
    return sum(1 for s in segments or [] if not is_onboarding_ideal_facility_profile(s))


def ideal_facility_profile_limit(plan: dict | None) -> int | None:
    raw = ((plan or {}).get("limits") or {}).get(IDEAL_FACILITY_PROFILE_LIMIT_KEY)
    n = None if raw is None else _finite(raw)
    return None if n is None else int(n)


def ideal_facility_profile_limit_message(plan_name: str, limit: int) -> str:
    return f"Your {plan_name} includes {limit} ideal facility profiles besides the ones from setup."


async def assert_can_create_ideal_facility_profile(db, team_id: str, plan: dict | None = None) -> dict:
    from app.domain.icp import list_icp_segments_db

    plan = plan or await load_team_plan_context(db, team_id)
    limit = ideal_facility_profile_limit(plan)
    if limit is None:
        return plan
    used = count_user_ideal_facility_profiles(await list_icp_segments_db(db, plan.get("teamId") or team_id))
    if used >= limit:
        raise plan_limit_error(
            IDEAL_FACILITY_PROFILE_LIMIT_KEY, used, limit, plan, ideal_facility_profile_limit_message(plan.get("planName") or "plan", limit)
        )
    return plan


@endpoint("plans", name="assert-can-create-ideal-facility-profile")
async def assert_can_create_ideal_facility_profile_route(user: CurrentUser, team_id: str) -> dict:
    return await assert_can_create_ideal_facility_profile(user.db, team_id)


@endpoint("plans", name="assert-can-save-solution-count")
async def assert_can_save_solution_count_route(user: CurrentUser, team_id: str, count: int) -> dict:
    return await assert_can_save_solution_count(user.db, team_id, count)



# ---------- features/prospect/planCampaign.js ----------

CAMPAIGN_MULTI_ACCOUNT_PLAN_MESSAGE = "Upgrade your plan to add more accounts to a campaign."


def get_campaign_accounts_per_project_limit(plan: dict | None) -> float | None:
    raw = ((plan or {}).get("limits") or {}).get("campaign_accounts_per_project")
    if raw is not None:
        n = _finite(raw)
        if n is not None:
            return n
    if (plan or {}).get("planId") in ("trial", "starter"):
        return 1
    return None


def can_link_accounts_to_campaign(plan: dict | None, current_linked: int, add_count: int) -> bool:
    limit = get_campaign_accounts_per_project_limit(plan)
    return True if limit is None else can_add_more(current_linked, add_count, limit)


def assert_campaign_account_links_allowed(plan: dict | None, current_linked: int = 0, add_count: int = 0) -> None:
    limit = get_campaign_accounts_per_project_limit(plan)
    if limit is None:
        return
    add = int(add_count or 0)
    if add <= 0:
        return
    if add > 1 and limit == 1:
        raise AppError(CAMPAIGN_MULTI_ACCOUNT_PLAN_MESSAGE, 403, code="PLAN_LIMIT")
    if not can_link_accounts_to_campaign(plan, current_linked, add):
        raise AppError(CAMPAIGN_MULTI_ACCOUNT_PLAN_MESSAGE, 403, code="PLAN_LIMIT")
