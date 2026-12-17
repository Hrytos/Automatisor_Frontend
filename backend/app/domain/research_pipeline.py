"""Account and site research pipelines: signals, insights, Solution Fit, ICP matching.

Port of frontend/src/services/researchPipeline.js. These used to run in the browser tab
while a page was open; now they run in the backend as background work started by a
request. Locks and retry counters are per backend process.
"""

from __future__ import annotations

import asyncio
import logging
import re
from datetime import datetime, timezone
from typing import Any

from app.ai.openai_client import OpenAIError, is_openai_paused
from app.core.auth import CurrentUser
from app.core.db import APIError, maybe_one
from app.core.endpoint import endpoint
from app.core.jobs import report_progress
from app.core.pages import select_all, select_all_in
from app.domain.facilities import update_facility
from app.domain.fitment import classify_site_fitment, has_fitment_verdict
from app.domain.plans import (
    is_account_eligible_for_processing,
    is_facility_processing_eligible,
    is_site_eligible_for_processing,
    load_processing_eligibility,
    plan_cache_scope,
)
from app.domain.research_state import (
    account_signals_insights_need_work,
    has_account_context,
    has_site_context,
    site_signals_insights_need_work,
)
from app.domain.seed_portfolio import link_team_contacts_for_account
from app.domain.signals import run_account_signals_and_insights, run_site_signals_and_insights
from app.domain.team import get_solution, is_solution_ready
from app.domain.team_research import (
    ensure_team_account_research_row,
    find_research_row,
    get_team_account_research,
    has_account_signals,
    has_facility_signal_coverage,
    has_solution_fit_score,
    list_team_research,
    needs_account_signal_extraction,
    save_team_site_solution_fit,
)

log = logging.getLogger(__name__)

ICP_SITE_MATCH_CONCURRENCY = 1
ACCOUNT_PIPELINE_CONCURRENCY = 1
SITE_PIPELINE_CONCURRENCY = 3
FITMENT_MAX_ATTEMPTS = 3
ICP_MAX_ATTEMPTS = 3
RETRYABLE_ICP_SKIPS = {"scoring_failed", "account_not_found"}

_active_accounts: set[str] = set()
_active_sites: set[str] = set()
_account_batch_busy: set[str] = set()
_fitment_attempts: dict[str, int] = {}
_icp_attempts: dict[str, int] = {}


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def _site_key(team_id: str, account_id: str, site_id: str) -> str:
    return f"{team_id}:{account_id}:{site_id}"


def _bare_site_id(site_id: Any) -> str:
    raw = str(site_id or "").strip()
    i = raw.rfind(":")
    return raw[i + 1 :].strip() if i >= 0 else raw


async def map_with_concurrency(items: list, limit: int, fn) -> list:
    sem = asyncio.Semaphore(max(1, limit))

    async def run(item):
        async with sem:
            return await fn(item)

    return list(await asyncio.gather(*(run(i) for i in items or [])))


async def _team_still_has_site(db, team_id: str, account_id: str, site_id: str) -> bool:
    sid = _bare_site_id(site_id)
    if not team_id or not account_id or not sid:
        return False
    try:
        return bool(await maybe_one(db.from_("automatisor_team_site").select("id").eq("team_id", team_id).eq("account_id", account_id).eq("site_id", sid)))
    except APIError:
        return True


async def _team_still_has_account(db, team_id: str, account_id: str) -> bool:
    if not team_id or not account_id:
        return False
    try:
        return bool(await maybe_one(db.from_("automatisor_team_account").select("account_id").eq("team_id", team_id).eq("account_id", account_id)))
    except APIError:
        return True


_contact_links_in_flight: dict[tuple[str, str], asyncio.Task] = {}


async def _link_contacts(db, team_id: str, account_id: str) -> None:
    """Sites of the same account processed together share one contact check."""
    key = (team_id, account_id)
    task = _contact_links_in_flight.get(key)
    if task is None or task.done():
        task = asyncio.ensure_future(link_team_contacts_for_account(db, team_id, account_id))
        _contact_links_in_flight[key] = task
        task.add_done_callback(lambda t, k=key: _contact_links_in_flight.pop(k, None) if _contact_links_in_flight.get(k) is t else None)
    try:
        await asyncio.shield(task)
    except Exception as err:  # noqa: BLE001
        log.warning("[pipeline] Failed to link contacts after processing %s: %s", account_id, err)


def should_defer_icp_retry(skipped: Any) -> bool:
    return skipped in ("waiting_for_research", "no_segments")


def _icp_attempts_remaining(key: str) -> bool:
    attempts = _icp_attempts.get(key, 0) + 1
    _icp_attempts[key] = attempts
    return attempts < ICP_MAX_ATTEMPTS


async def _patch_site(user: CurrentUser, team_id: str, account_id: str, site_id: str, patch: dict) -> None:
    await update_facility(user, team_id, account_id, site_id, patch)


async def run_site_icp_matching(user: CurrentUser, team_id: str, account_id: str, site_id: str, address: str | None = None) -> dict:
    """Score a site against saved ICP segments and stamp icpScoredAt when the attempt completes."""
    from app.domain.icp_segments import match_site_against_existing_icp_segments

    ctx = await load_processing_eligibility(user.db, team_id)
    if ctx["applyLimits"] and not is_facility_processing_eligible(account_id, site_id, ctx):
        reason = "site_queued" if not is_site_eligible_for_processing(site_id, ctx) else "account_queued"
        try:
            await _patch_site(user, team_id, account_id, site_id, {"icpProcessing": False})
        except Exception:  # noqa: BLE001
            pass
        log.info("[pipeline] ICP skipped for site %s: %s", site_id, reason)
        return {"skipped": reason}
    await _patch_site(user, team_id, account_id, site_id, {"icpProcessing": True, "icpProcessingAt": _now()})
    key = _site_key(team_id, account_id, site_id)
    try:
        result = await match_site_against_existing_icp_segments(user, team_id, account_id, site_id, address=address)
        skipped = result.get("skipped")
        patch: dict = {"icpProcessing": False}
        defer = should_defer_icp_retry(skipped)
        if not defer and skipped in RETRYABLE_ICP_SKIPS:
            defer = _icp_attempts_remaining(key)
        if not defer:
            patch["icpScoredAt"] = _now()
            _icp_attempts.pop(key, None)
        await _patch_site(user, team_id, account_id, site_id, patch)
        if skipped == "scoring_failed":
            log.error("[pipeline] ICP scoring failed for site %s on %s segment(s)%s", site_id, len(result.get("failedSegments") or []),
                      " — giving up after retries (stamped)" if "icpScoredAt" in patch else " — will retry")
        elif skipped:
            log.info("[pipeline] ICP site %s: %s%s", site_id, skipped, " (stamped)" if "icpScoredAt" in patch else " (will retry)")
        return result
    except Exception:
        patch = {"icpProcessing": False}
        if not _icp_attempts_remaining(key):
            patch["icpScoredAt"] = _now()
            _icp_attempts.pop(key, None)
            log.exception("[pipeline] ICP matching failed for site %s — giving up after retries", site_id)
        try:
            await _patch_site(user, team_id, account_id, site_id, patch)
        except Exception:  # noqa: BLE001
            pass
        raise


def _row_site_id(row: dict) -> str:
    return str(row.get("siteId") or row.get("facilityKey") or "")


def _row_status(row: dict) -> str:
    return row.get("storedPreAssessmentStatus") or row.get("preAssessmentStatus") or ""


async def process_pending_icp_site_matches(user: CurrentUser, team_id: str, directory_rows: list | None) -> None:
    """ICP pass for research-ready sites that never got one."""
    ctx = await load_processing_eligibility(user.db, team_id)
    pending = [
        r
        for r in directory_rows or []
        if not r.get("planQueued")
        and r.get("researchReady")
        and not r.get("icpScoredAt")
        and not r.get("icpProcessing")
        and _row_status(r) == "done"
        and _row_site_id(r)
        and not (ctx["applyLimits"] and not is_facility_processing_eligible(r.get("accountId"), _row_site_id(r), ctx))
    ]

    async def run(r):
        try:
            await run_site_icp_matching(user, team_id, r["accountId"], _row_site_id(r), r.get("address"))
        except Exception:  # noqa: BLE001
            log.exception("[pipeline] Pending ICP site match failed")

    await map_with_concurrency(pending, ICP_SITE_MATCH_CONCURRENCY, run)


def _is_rate_limited(err: Exception) -> bool:
    return getattr(err, "status", None) == 429 or bool(re.search(r"rate limit|temporarily overloaded", str(err), re.I))


async def process_account_pipeline(user: CurrentUser, account_id: str, team_id: str, force: bool = False) -> dict:
    """Account signals + insights once the platform account context exists."""
    db = user.db
    if not account_id:
        return {"status": "invalid"}
    if is_openai_paused():
        return {"status": "rate_limited"}
    ctx = await load_processing_eligibility(db, team_id)
    if ctx["applyLimits"] and not is_account_eligible_for_processing(account_id, ctx):
        return {"status": "skipped", "reason": "processing_cap"}
    if not await _team_still_has_account(db, team_id, account_id):
        return {"status": "skipped", "reason": "removed"}
    lock = f"{team_id}:{account_id}"
    if lock in _active_accounts:
        return {"status": "in_progress"}
    row = await get_team_account_research(db, account_id, team_id)
    if not (row or {}).get("account_id"):
        if not await _team_still_has_account(db, team_id, account_id):
            return {"status": "skipped", "reason": "removed"}
        row = await ensure_team_account_research_row(db, account_id, team_id)
    if not row:
        return {"status": "no_row"}
    if not has_account_context(row):
        return {"status": "waiting_for_context"}
    await _link_contacts(db, team_id, account_id)
    if not force and not account_signals_insights_need_work(row):
        return {"status": "complete"}
    if not await is_solution_ready(user, team_id):
        return {"status": "waiting_for_solution"}
    _active_accounts.add(lock)
    try:
        if not await _team_still_has_account(db, team_id, account_id):
            return {"status": "skipped", "reason": "removed"}
        solution = await get_solution(user, team_id)
        result = await run_account_signals_and_insights(db, team_id, row, solution, force)
        if result["status"] == "waiting_for_solution":
            return result
        return {"status": "complete", "signalCount": result.get("signalCount"), "insightCount": result.get("insightCount")}
    except Exception as err:  # noqa: BLE001
        if _is_rate_limited(err):
            return {"status": "rate_limited"}
        log.exception("[pipeline] Account signal extraction failed")
        return {"status": "error", "message": str(err)}
    finally:
        _active_accounts.discard(lock)


async def process_site_pipeline(
    user: CurrentUser, account_id: str, site_id: str, team_id: str, address: str | None = None, force: bool = False, skip_icp: bool = False
) -> dict:
    """Site signals + insights, Solution Fit, then mark the facility done and run ICP."""
    db = user.db
    if not account_id or not site_id:
        return {"status": "invalid"}
    if is_openai_paused():
        return {"status": "rate_limited"}
    ctx = await load_processing_eligibility(db, team_id)
    if not is_facility_processing_eligible(account_id, site_id, ctx):
        return {"status": "skipped", "reason": "processing_cap"}
    if not await _team_still_has_site(db, team_id, account_id, site_id):
        return {"status": "skipped", "reason": "removed"}
    lock = _site_key(team_id, account_id, site_id)
    if lock in _active_sites:
        return {"status": "in_progress"}
    research = await list_team_research(db, account_id, team_id)
    row = find_research_row(research, site_id=site_id, address=address)
    if not row:
        return {"status": "no_row"}
    if not has_site_context(row):
        return {"status": "waiting_for_context"}
    await _link_contacts(db, team_id, account_id)

    async def mark_done_and_icp() -> None:
        await _patch_site(user, team_id, account_id, site_id, {"preAssessmentStatus": "done"})
        if not skip_icp:
            try:
                await run_site_icp_matching(user, team_id, account_id, site_id, address)
            except Exception:  # noqa: BLE001
                log.exception("[pipeline] ICP segment match for site failed")

    needs_signal_work = force or site_signals_insights_need_work(row)
    if needs_signal_work and not await is_solution_ready(user, team_id):
        # Research is finished; only signals, insights and Solution Fit wait for My Solution.
        await mark_done_and_icp()
        return {"status": "waiting_for_solution"}
    if not force and not site_signals_insights_need_work(row) and has_solution_fit_score(row):
        return {"status": "complete"}

    _active_sites.add(lock)
    try:
        if not await _team_still_has_site(db, team_id, account_id, site_id):
            return {"status": "skipped", "reason": "removed"}
        site_label = row.get("site_address") or address or f"Site {site_id}"
        if needs_signal_work and await is_solution_ready(user, team_id):
            solution = await get_solution(user, team_id)
            result = await run_site_signals_and_insights(db, team_id, row, solution, site_label, force, account_id=account_id, site_id=site_id)
            if result["status"] == "waiting_for_solution":
                return result
        if not has_account_signals(row) or force:
            acct = await process_account_pipeline(user, account_id, team_id, force=force)
            if acct["status"] not in ("complete", "in_progress"):
                return {"status": "waiting_for_account_signals"}
        if not await is_solution_ready(user, team_id):
            await mark_done_and_icp()
            return {"status": "waiting_for_solution"}
        refreshed = find_research_row(await list_team_research(db, account_id, team_id), site_id=site_id, address=address)
        if not has_facility_signal_coverage(refreshed):
            return {"status": "extraction_incomplete"}
        if not await _team_still_has_site(db, team_id, account_id, site_id):
            return {"status": "skipped", "reason": "removed"}
        classification = await classify_site_fitment(user, team_id, account_id, refreshed)
        if not classification:
            return {"status": "fitment_incomplete"}
        await save_team_site_solution_fit(db, team_id, account_id, site_id, classification["fitment"], classification["score"])
        await mark_done_and_icp()
        return {"status": "complete", "fitment": classification["fitment"], "score": classification["score"]}
    except Exception as err:  # noqa: BLE001
        log.exception("[pipeline] Site research pipeline failed")
        return {"status": "error", "message": str(err)}
    finally:
        _active_sites.discard(lock)


async def _run_account_pipelines(user: CurrentUser, team_id: str, account_ids: list) -> None:
    ids = list(dict.fromkeys(a for a in account_ids or [] if a))

    async def run(aid):
        try:
            return await process_account_pipeline(user, aid, team_id)
        except OpenAIError as err:
            if err.status == 429:
                return {"status": "rate_limited"}
            log.exception("[pipeline] Pending account pipeline failed")
        except Exception:  # noqa: BLE001
            log.exception("[pipeline] Pending account pipeline failed")

    await map_with_concurrency(ids, ACCOUNT_PIPELINE_CONCURRENCY, run)


async def process_pending_account_pipelines(user: CurrentUser, team_id: str, account_ids: list) -> None:
    if team_id in _account_batch_busy:
        return
    _account_batch_busy.add(team_id)
    try:
        await _run_account_pipelines(user, team_id, account_ids)
    finally:
        _account_batch_busy.discard(team_id)


async def process_all_pending_account_pipelines(user: CurrentUser, team_id: str) -> None:
    """Accounts with context but no signals yet."""
    if team_id in _account_batch_busy:
        return
    _account_batch_busy.add(team_id)
    try:
        db = user.db
        links = await select_all(lambda: db.from_("automatisor_team_account").select("account_id").eq("team_id", team_id), order_column="id")
        ids = [r["account_id"] for r in links if r.get("account_id")]
        if not ids:
            return
        ctx = await load_processing_eligibility(db, team_id)
        pending = []
        for aid in ids:
            if ctx["applyLimits"] and not is_account_eligible_for_processing(aid, ctx):
                continue
            row = await get_team_account_research(db, aid, team_id)
            if not (row or {}).get("account_id"):
                row = await ensure_team_account_research_row(db, aid, team_id)
            if needs_account_signal_extraction(row):
                pending.append(aid)
        await _run_account_pipelines(user, team_id, pending)
    finally:
        _account_batch_busy.discard(team_id)


async def reconcile_incomplete_done_sites(user: CurrentUser, team_id: str, directory_rows: list | None) -> None:
    """Done rows still missing research (or signals once My Solution exists) go back to running."""
    done = [r for r in directory_rows or [] if (r.get("storedPreAssessmentStatus") or "") == "done"]
    missing_research = [r for r in done if not r.get("researchReady")]
    missing_signals = [r for r in done if r.get("researchReady") and r.get("signalsReady") is False]
    candidates = [(r, "research") for r in missing_research if not r.get("planQueued")]
    if missing_signals and await is_solution_ready(user, team_id):
        candidates += [(r, "signals") for r in missing_signals if not r.get("planQueued")]
    if not candidates:
        return
    by_account: dict[str, list | None] = {}
    targets = []
    for r, kind in candidates:
        aid = r.get("accountId")
        if not aid:
            continue
        if aid not in by_account:
            try:
                by_account[aid] = await list_team_research(user.db, aid, team_id)
            except Exception:  # noqa: BLE001
                log.warning("[pipeline] Could not verify incomplete site, leaving it as done %s", aid)
                by_account[aid] = None
        fresh = by_account[aid]
        if fresh is None:
            continue
        sid = _row_site_id(r)
        fr = find_research_row(fresh, site_id=sid, address=r.get("address"))
        still = not (fr and has_site_context(fr) and has_account_context(fr)) if kind == "research" else bool(fr) and site_signals_insights_need_work(fr)
        if still:
            log.info("[pipeline] Resetting done site %s to running: %s incomplete", sid, kind)
            targets.append(r)

    async def reset(r):
        try:
            await _patch_site(user, team_id, r["accountId"], _row_site_id(r), {"preAssessmentStatus": "running"})
        except Exception:  # noqa: BLE001
            log.exception("[pipeline] Failed to reset incomplete done site")

    await asyncio.gather(*(reset(r) for r in targets))


async def process_running_site_pipelines(user: CurrentUser, team_id: str, directory_rows: list | None) -> None:
    if is_openai_paused():
        return
    ctx = await load_processing_eligibility(user.db, team_id)
    running = []
    for r in directory_rows or []:
        if r.get("planQueued"):
            continue
        if r.get("storedPreAssessmentStatus") != "running" and r.get("preAssessmentStatus") != "running":
            continue
        sid = _row_site_id(r)
        if sid and not is_facility_processing_eligible(r.get("accountId"), sid, ctx):
            continue
        running.append(r)
    if not running:
        return
    await process_pending_account_pipelines(user, team_id, [r.get("accountId") for r in running])

    async def run(r):
        try:
            sid = _row_site_id(r)
            result = await process_site_pipeline(user, r["accountId"], sid, team_id, address=r.get("address"))
            # Already finished before this pass (signals, insights and Solution Fit all saved) but
            # still marked running: mark it done, or the Facilities page keeps polling for it.
            # ICP scoring for it, if missing, is picked up by the "icp" pass.
            if result == {"status": "complete"}:
                await _patch_site(user, team_id, r["accountId"], sid, {"preAssessmentStatus": "done"})
        except Exception:  # noqa: BLE001
            log.exception("[pipeline] Running row failed")

    await map_with_concurrency(running, SITE_PIPELINE_CONCURRENCY, run)


def site_needs_fitment_backfill(row: dict | None) -> bool:
    if not row or _row_status(row) != "done" or not row.get("researchReady"):
        return False
    return not has_fitment_verdict(row.get("fitment"))


async def process_pending_fitment_sites(user: CurrentUser, team_id: str, directory_rows: list | None) -> None:
    ctx = await load_processing_eligibility(user.db, team_id)
    pending = []
    for r in directory_rows or []:
        sid = _row_site_id(r)
        if r.get("planQueued") or not site_needs_fitment_backfill(r) or not sid:
            continue
        if ctx["applyLimits"] and not is_facility_processing_eligible(r.get("accountId"), sid, ctx):
            continue
        if _fitment_attempts.get(_site_key(team_id, r.get("accountId"), sid), 0) >= FITMENT_MAX_ATTEMPTS:
            continue
        pending.append(r)

    async def run(r):
        sid = _row_site_id(r)
        key = _site_key(team_id, r["accountId"], sid)
        attempt = _fitment_attempts.get(key, 0) + 1
        _fitment_attempts[key] = attempt
        try:
            result = await process_site_pipeline(user, r["accountId"], sid, team_id, address=r.get("address"))
            if (result or {}).get("status") == "complete":
                _fitment_attempts.pop(key, None)
            elif attempt >= FITMENT_MAX_ATTEMPTS:
                log.warning("[pipeline] Fitment backfill for site %s gave up after %s attempts (last status: %s)", sid, attempt, (result or {}).get("status"))
        except Exception:  # noqa: BLE001
            log.exception("[pipeline] Pending fitment site pipeline failed")

    await map_with_concurrency(pending, SITE_PIPELINE_CONCURRENCY, run)


async def _site_address(db, site_id: str) -> str:
    try:
        s = await maybe_one(db.from_("account_sites").select("full_address, street, city, state, zip").eq("site_id", site_id)) or {}
    except APIError:
        s = {}
    return s.get("full_address") or ", ".join(str(s[k]) for k in ("street", "city", "state", "zip") if s.get(k))


async def regenerate_all_team_signals(user: CurrentUser, team_id: str, account_ids: list | None = None) -> dict:
    """Re-extract account + site signals for the team portfolio (force overwrite)."""
    db = user.db
    if not await is_solution_ready(user, team_id):
        return {"skipped": "incomplete_solution", "accountResults": [], "siteResults": []}
    solution = await get_solution(user, team_id)
    team_filter = lambda q: q.eq("team_id", team_id)  # noqa: E731
    if account_ids:
        account_links = await select_all_in(db, "automatisor_team_account", "account_id", "account_id", account_ids, order_column="id", filter=team_filter)
        site_links = await select_all_in(db, "automatisor_team_site", "account_id, site_id", "account_id", account_ids, order_column="id", filter=team_filter)
    else:
        account_links = await select_all(lambda: db.from_("automatisor_team_account").select("account_id").eq("team_id", team_id), order_column="id")
        site_links = await select_all(lambda: db.from_("automatisor_team_site").select("account_id, site_id").eq("team_id", team_id), order_column="id")
    ctx = await load_processing_eligibility(db, team_id)
    account_results = []
    for aid in [r["account_id"] for r in account_links if r.get("account_id")]:
        if ctx["applyLimits"] and not is_account_eligible_for_processing(aid, ctx):
            account_results.append({"accountId": aid, "status": "skipped", "reason": "processing_cap"})
            continue
        account_results.append({"accountId": aid, **(await process_account_pipeline(user, aid, team_id, force=True))})
    site_results = []
    for link in site_links:
        aid, sid = link.get("account_id"), link.get("site_id")
        if ctx["applyLimits"] and not is_site_eligible_for_processing(sid, ctx):
            site_results.append({"accountId": aid, "siteId": sid, "status": "skipped", "reason": "processing_cap"})
            continue
        address = await _site_address(db, sid)
        row = find_research_row(await list_team_research(db, aid, team_id), site_id=sid, address=address)
        if not has_site_context(row):
            site_results.append({"accountId": aid, "siteId": sid, "status": "waiting_for_context"})
            continue
        res = await run_site_signals_and_insights(db, team_id, row, solution, address or f"Site {sid}", True, account_id=aid, site_id=sid)
        site_results.append({"accountId": aid, "siteId": sid, "status": res["status"], "count": res.get("signalCount"), "insightCount": res.get("insightCount")})
    return {"accountResults": account_results, "siteResults": site_results}


async def regenerate_team_portfolio_after_solution_change(user: CurrentUser, team_id: str) -> dict:
    """Re-extract signals and re-score Solution Fit for the whole portfolio (ICP is skipped)."""
    db = user.db
    if not await is_solution_ready(user, team_id):
        return {"skipped": "incomplete_solution", "accountResults": [], "siteResults": []}
    account_links = await select_all(lambda: db.from_("automatisor_team_account").select("account_id").eq("team_id", team_id), order_column="id")
    ctx = await load_processing_eligibility(db, team_id)
    account_results = []
    ids = [r["account_id"] for r in account_links if r.get("account_id")]
    for i, aid in enumerate(ids):
        report_progress(phase="account", current=i + 1, total=len(ids), accountId=aid)
        if ctx["applyLimits"] and not is_account_eligible_for_processing(aid, ctx):
            account_results.append({"accountId": aid, "status": "skipped", "reason": "processing_cap"})
            continue
        account_results.append({"accountId": aid, **(await process_account_pipeline(user, aid, team_id, force=True))})
    site_links = await select_all(lambda: db.from_("automatisor_team_site").select("account_id, site_id").eq("team_id", team_id), order_column="id")
    site_results = []
    for i, link in enumerate(site_links):
        aid, sid = link.get("account_id"), link.get("site_id")
        if ctx["applyLimits"] and not is_site_eligible_for_processing(sid, ctx):
            site_results.append({"accountId": aid, "siteId": sid, "status": "skipped", "reason": "processing_cap"})
            continue
        address = await _site_address(db, sid)
        report_progress(phase="site", current=i + 1, total=len(site_links), accountId=aid, siteId=sid, address=address)
        site_results.append({"accountId": aid, "siteId": sid, **(await process_site_pipeline(user, aid, sid, team_id, address=address, force=True, skip_icp=True))})
    return {"accountResults": account_results, "siteResults": site_results}


# ---------- routes ----------
# The browser posts these with "__job": true for long runs and polls /jobs/{id}
# (see app/core/jobs.py), or awaits them directly for short ones.


@endpoint("research")
async def run_account_pipeline(user: CurrentUser, team_id: str, account_id: str, force: bool = False) -> dict:
    return await process_account_pipeline(user, account_id, team_id, force)


@endpoint("research")
async def run_site_pipeline(
    user: CurrentUser, team_id: str, account_id: str, site_id: str, address: str | None = None, force: bool = False, skip_icp: bool = False
) -> dict:
    return await process_site_pipeline(user, account_id, site_id, team_id, address, force, skip_icp)


@endpoint("research")
async def run_directory_jobs(user: CurrentUser, team_id: str, rows: list | None = None, jobs: list | None = None) -> dict:
    """Passes the Facilities/Accounts screens run while they poll.

    jobs: any of reconcile, running, fitment, icp (default: those four), fitmentRows, accounts.
    """
    wanted = set(jobs or ["reconcile", "running", "fitment", "icp"])
    with plan_cache_scope():
        return await _run_directory_jobs(user, team_id, rows, wanted)


async def _run_directory_jobs(user: CurrentUser, team_id: str, rows: list | None, wanted: set) -> dict:
    if "reconcile" in wanted:
        await reconcile_incomplete_done_sites(user, team_id, rows)
    if "running" in wanted:
        await process_running_site_pipelines(user, team_id, rows)
    if "fitment" in wanted:
        await process_pending_fitment_sites(user, team_id, rows)
    if "fitmentRows" in wanted:
        from app.domain.fitment import run_fitment_for_directory_rows

        await run_fitment_for_directory_rows(user, team_id, rows)
    if "icp" in wanted:
        await process_pending_icp_site_matches(user, team_id, rows)
    if "accounts" in wanted:
        await process_all_pending_account_pipelines(user, team_id)
    return {"status": "done"}


@endpoint("research")
async def run_pending_accounts(user: CurrentUser, team_id: str, account_ids: list | None = None) -> dict:
    with plan_cache_scope():
        if account_ids:
            await process_pending_account_pipelines(user, team_id, account_ids)
        else:
            await process_all_pending_account_pipelines(user, team_id)
    return {"status": "done"}


@endpoint("research")
async def regenerate_signals(user: CurrentUser, team_id: str, account_ids: list | None = None) -> dict:
    return await regenerate_all_team_signals(user, team_id, account_ids)


@endpoint("research")
async def regenerate_after_solution_change(user: CurrentUser, team_id: str) -> dict:
    """Progress (phase/current/total/accountId/siteId/address) is reported on the job."""
    return await regenerate_team_portfolio_after_solution_change(user, team_id)


@endpoint("research")
async def run_site_icp(user: CurrentUser, team_id: str, account_id: str, site_id: str, address: str | None = None) -> dict:
    return await run_site_icp_matching(user, team_id, account_id, site_id, address)


@endpoint("research", name="run-fitment-for-account")
async def run_fitment_for_account_route(user: CurrentUser, team_id: str, account_id: str) -> dict:
    from app.domain.fitment import run_fitment_for_account

    await run_fitment_for_account(user, team_id, account_id)
    return {"status": "done"}


# ---------- plans/backfillProcessing.js ----------

_backfill_running: set[str] = set()


async def backfill_queued_portfolio_processing(user: CurrentUser, team_id: str) -> dict:
    """After a plan upgrade or a removal frees a slot, start research for rows that just became eligible."""
    from app.domain.plans import load_team_portfolio_links

    if is_openai_paused():
        return {"skipped": "rate_limited"}
    if team_id in _backfill_running:
        return {"skipped": "in_progress"}
    _backfill_running.add(team_id)
    try:
        db = user.db
        ctx = await load_processing_eligibility(db, team_id)
        links = await load_team_portfolio_links(db, team_id)
        if not ctx["applyLimits"]:
            return {"skipped": "limits_not_applied"}
        from app.domain.plans import is_saved_only
        from app.domain.research_requests import start_site_research

        # A site saved from Discover (heart) was never requested: leave it alone. Likewise an
        # account whose sites here were all only saved.
        requested_accounts = {str(s["accountId"]) for s in links["sites"] if not is_saved_only(s)}
        saved_only_accounts = {
            str(s["accountId"]) for s in links["sites"] if is_saved_only(s) and str(s["accountId"]) not in requested_accounts
        }
        pending_accounts = []
        for link in links["accounts"]:
            aid = link["accountId"]
            if str(aid) in saved_only_accounts:
                continue
            if not is_account_eligible_for_processing(aid, ctx):
                continue
            row = await get_team_account_research(db, aid, team_id)
            if needs_account_signal_extraction(row) or not (has_account_signals(row) and _has_account_insights(row)):
                pending_accounts.append(aid)
        for aid in pending_accounts:
            try:
                await process_account_pipeline(user, aid, team_id)
            except Exception:  # noqa: BLE001
                log.exception("[plans] Backfill account pipeline failed %s", aid)
        site_ids = [s["siteId"] for s in links["sites"]]
        meta_by_site: dict[str, dict] = {}
        if site_ids:
            for r in await select_all_in(db, "account_sites", "site_id, full_address, street, city, state, zip, metadata", "site_id", site_ids, order_column="site_id"):
                meta_by_site[r["site_id"]] = r
        pending_sites = []
        for s in links["sites"]:
            sid, aid = s["siteId"], s["accountId"]
            if is_saved_only(s):
                continue
            if not is_facility_processing_eligible(aid, sid, ctx):
                continue
            site = meta_by_site.get(sid) or {}
            from app.domain.facilities import _meta

            meta = _meta(site.get("metadata"))
            status = meta.get("preAssessmentStatus") or ""
            if status in ("done", "running"):
                continue
            address = site.get("full_address") or ", ".join(str(site[k]) for k in ("street", "city", "state", "zip") if site.get(k))
            pending_sites.append((aid, sid, address, s.get("researchRequestedAt")))
        # A requested site that now has a slot (after an upgrade, or a site was removed) starts
        # like a fresh request: running, Slack, server run; the countdown counts from now. Before
        # request times are tracked (no researchRequestedAt), only the pipeline runs, as before.
        for aid, sid, address, requested_at in pending_sites:
            try:
                if requested_at:
                    await start_site_research(user, team_id, aid, sid, address)
                else:
                    await process_site_pipeline(user, aid, sid, team_id, address=address)
            except Exception:  # noqa: BLE001
                log.exception("[plans] Backfill site pipeline failed %s", sid)
        return {"accounts": len(pending_accounts), "sites": len(pending_sites)}
    finally:
        _backfill_running.discard(team_id)


def _has_account_insights(row: dict | None) -> bool:
    from app.domain.team_research import has_account_insights

    return has_account_insights(row)


@endpoint("research")
async def backfill_queued(user: CurrentUser, team_id: str) -> dict:
    return await backfill_queued_portfolio_processing(user, team_id)
