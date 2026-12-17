"""Score facilities against ideal facility profiles. Port of frontend/src/services/icpSegments.js
(plus listAccountsForIcpMatching from api/icp.js and lib/icpEvidence.js)."""

from __future__ import annotations

import asyncio
import json
import logging
import math

from app.ai.openai_client import create_chat_completion, default_model, get_assistant_content
from app.ai.prompts import load_prompt
from app.core.auth import CurrentUser
from app.core.endpoint import endpoint
from app.core.errors import AppError
from app.core.jsutil import js_json, js_number
from app.core.pages import select_all, select_all_in
from app.domain.domains import logo_url_for_domain, resolve_account_logo
from app.domain.icp import (
    VALID_FITMENT,
    create_icp_segment_db,
    get_icp_segment_or_none_db,
    icp_match_score,
    icp_match_site_id,
    list_icp_segments_db,
    normalize_fitment,
    to_stored_icp_match,
    update_icp_segment_matches_db,
)
from app.domain.plans import filter_people_for_plan, load_team_plan_context
from app.domain.research_fields import flatten_context_tier, serialize_context_tier, unpack_context_column
from app.domain.team_research import find_research_row, is_icp_eligible, list_team_research, list_team_research_site_map

log = logging.getLogger(__name__)
ICP_SCORE_CONCURRENCY = 2
ICP_NO_MATCH = "None"
ICP_SIGNAL_CONFIDENCES = {"High", "Medium"}


# ---------- lib/icpEvidence.js ----------

unpack_icp_context_column = unpack_context_column


def _tier_has_content(tier) -> bool:
    if isinstance(tier, str):
        return bool(tier.strip()) and tier.strip() != "(no data)"
    if not isinstance(tier, dict):
        return False
    return len(flatten_context_tier(tier)) > 0


def has_icp_scoring_evidence(account_context=None, site_context=None) -> bool:
    a, s = unpack_context_column(account_context or {}), unpack_context_column(site_context or {})
    return any(_tier_has_content(t) for t in (a["high"], a["all"], s["high"], s["all"]))


def filter_icp_signals(signals) -> list:
    return [s for s in signals if (s or {}).get("confidence") in ICP_SIGNAL_CONFIDENCES] if isinstance(signals, list) else []


def format_icp_signal_titles(signals, max_count: int = 6) -> str:
    filtered = filter_icp_signals(signals)
    if not filtered:
        return "(none)"
    titles = [str(s.get("signal") or s.get("field") or "").strip() for s in filtered[:max_count]]
    return "\n".join(t for t in titles if t) or "(none)"


# ---------- accounts for matching (api/icp.js listAccountsForIcpMatching) ----------


async def list_accounts_for_icp_matching(user: CurrentUser, team_id: str) -> list[dict]:
    """Team accounts with their portfolio facilities and plan-visible people."""
    db = user.db
    links = await select_all(lambda: db.from_("automatisor_team_account").select("account_id, created_at").eq("team_id", team_id).order("created_at"), order_column="id")
    account_ids = [r["account_id"] for r in links]
    if not account_ids:
        return []
    team_filter = lambda q: q.eq("team_id", team_id)  # noqa: E731
    accounts, sites, contacts, plan = await asyncio.gather(
        select_all_in(db, "accounts", "account_id, company_name, account_domain", "account_id", account_ids, order_column="account_id"),
        select_all(lambda: db.from_("automatisor_team_site").select("site_id, account_id, created_at").eq("team_id", team_id).order("created_at"), order_column="id"),
        select_all_in(db, "automatisor_team_contact", "id, contact_id, account_id, department, metadata", "account_id", account_ids, order_column="id", filter=team_filter),
        load_team_plan_context(db, team_id),
    )
    people_rows = []
    for c in contacts:
        meta = c.get("metadata") if isinstance(c.get("metadata"), dict) else {}
        people_rows.append({"accountId": c.get("account_id"), "department": c.get("department") or meta.get("department") or "Others", "contactId": c.get("contact_id"), "isTarget": bool(meta.get("isTarget"))})
    people = filter_people_for_plan(people_rows, plan)
    by_id = {a["account_id"]: a for a in accounts}
    out = []
    for aid in account_ids:
        acc = by_id.get(aid)
        if not acc:
            continue
        facilities = [{"key": s["site_id"], "inCohort": False} for s in sites if s.get("account_id") == aid]
        acc_people = [p for p in people if p["accountId"] == aid]
        domain = acc.get("account_domain")
        out.append(
            {
                "id": aid,
                "name": acc.get("company_name"),
                "domain": domain,
                "logo": resolve_account_logo(None, domain) or logo_url_for_domain(domain),
                "facilities": facilities,
                "peopleTotal": len(acc_people),
                "peopleActive": sum(1 for p in acc_people if p["isTarget"]),
            }
        )
    return out


# ---------- scoring ----------


def facility_label(address, site_id) -> str:
    addr = str(address or "").strip()
    return addr or (f"Site {site_id}" if site_id else "(unknown facility)")


def build_icp_prompt(criteria: str, account_name: str, label: str, account_context: dict, site_context: dict) -> str:
    return (
        load_prompt("icp/segment.md")
        .replace("{{CRITERIA}}", criteria or "(no criteria provided)")
        .replace("{{ACCOUNT_NAME}}", account_name or "(unknown account)")
        .replace("{{ACCOUNT_CONTEXT_HIGH}}", serialize_context_tier(account_context["high"]) or "(none)")
        .replace("{{ACCOUNT_CONTEXT_ALL}}", serialize_context_tier(account_context["all"]) or "(none)")
        .replace("{{FACILITY_LABEL}}", label or "(unknown facility)")
        .replace("{{SITE_CONTEXT_HIGH}}", serialize_context_tier(site_context["high"]) or "(none)")
        .replace("{{SITE_CONTEXT_ALL}}", serialize_context_tier(site_context["all"]) or "(none)")
    )


async def classify_icp_fitment(criteria: str, account_name: str, label: str, account_context: dict, site_context: dict) -> dict | None:
    payload = await create_chat_completion(
        {
            "model": default_model(),
            "response_format": {"type": "json_object"},
            "messages": [{"role": "user", "content": build_icp_prompt(criteria, account_name, label, account_context, site_context)}],
        }
    )
    parsed = json.loads(get_assistant_content(payload))
    verdict = parsed.get("fitment") if isinstance(parsed, dict) else None
    if verdict == ICP_NO_MATCH:
        return None
    if verdict not in VALID_FITMENT:
        log.warning("[icp] Unexpected model output — skipping site")
        return None
    raw = parsed.get("score")
    raw_score = js_number(raw) if isinstance(raw, str) else raw
    if isinstance(raw_score, (int, float)) and not isinstance(raw_score, bool) and math.isfinite(raw_score) and 0 <= raw_score <= 1:
        score = round(raw_score * 20) / 20
    else:
        score = icp_match_score({"fitment": verdict})
    return {"fitment": "High" if score >= 0.8 else "Medium" if score >= 0.4 else "Low", "score": score}


def aggregate_fitment(matches: list | None) -> str:
    if not matches:
        return "Low"
    if any(m.get("fitment") == "High" for m in matches):
        return "High"
    if any(m.get("fitment") == "Medium" for m in matches):
        return "Medium"
    return "Low"


def build_icp_candidate(research_row: dict | None, account: dict | None, site_id) -> dict | None:
    if not research_row or not account or not site_id or not is_icp_eligible(research_row):
        return None
    ac = unpack_context_column(research_row.get("account_level_context"))
    sc = unpack_context_column(research_row.get("site_level_context"))
    if not has_icp_scoring_evidence(ac, sc):
        return None
    return {"account": account, "siteId": str(site_id), "address": research_row.get("site_address") or "", "accountContext": ac, "siteContext": sc}


def _logo(account: dict) -> str | None:
    return account.get("logo") or logo_url_for_domain(account.get("domain"))


def to_stored_match_row(account: dict, site_id: str, address: str, label: str, fitment: str, score) -> dict:
    return {
        "account_id": account["id"],
        "account_name": account.get("name"),
        "account_logo": _logo(account),
        "site_id": site_id,
        "facility_address": address or label,
        "fitment": normalize_fitment(fitment),
        "score": score,
        "people_active": account.get("peopleActive") or 0,
        "people_total": account.get("peopleTotal") or 0,
        "account_facilities_total": len(account.get("facilities") or []),
    }


def to_ui_match_row(account: dict, site_id: str, address: str, label: str, fitment: str, score) -> dict:
    stored = to_stored_match_row(account, site_id, address, label, fitment, score)
    return {
        "key": f"{account['id']}:{site_id}",
        **stored,
        "facility": address or label,
        "account": {"name": account.get("name"), "logo": _logo(account)},
        "peopleActive": stored["people_active"],
        "peopleTotal": stored["people_total"],
    }


async def score_icp_candidate(criteria: str, candidate: dict | None) -> dict | None:
    trimmed = str(criteria or "").strip()
    if not trimmed or not candidate:
        return None
    label = facility_label(candidate["address"], candidate["siteId"])
    try:
        c = await classify_icp_fitment(trimmed, candidate["account"].get("name"), label, candidate["accountContext"], candidate["siteContext"])
    except Exception as err:  # noqa: BLE001
        log.error("[icp] Failed to score site %s: %s", candidate["siteId"], err)
        return {"error": str(err) or "AI scoring failed"}
    if not c:
        return None
    return to_ui_match_row(candidate["account"], candidate["siteId"], candidate["address"], label, c["fitment"], c["score"])


_segment_locks: dict[str, asyncio.Lock] = {}


def _segment_lock(team_id: str) -> asyncio.Lock:
    """Several site pipelines rewrite a segment's whole `matches` array; serialise the writes."""
    return _segment_locks.setdefault(team_id, asyncio.Lock())


def upsert_site_in_matches(existing: list | None, site_id, stored_row: dict | None) -> list:
    sid = str(site_id)
    nxt = list(existing or [])
    idx = next((i for i, m in enumerate(nxt) if icp_match_site_id(m) == sid), -1)
    if stored_row:
        if idx >= 0:
            nxt[idx] = stored_row
        else:
            nxt.append(stored_row)
    elif idx >= 0:
        nxt.pop(idx)
    return nxt


async def match_site_against_existing_icp_segments(user: CurrentUser, team_id: str, account_id: str, site_id: str, address: str | None = None) -> dict:
    """Score one site against every saved segment and upsert/remove its match."""
    sid = str(site_id or "").strip()
    if not account_id or not sid:
        return {"updated": [], "skipped": "invalid"}
    db = user.db
    segments = await list_icp_segments_db(db, team_id)
    if not segments:
        return {"updated": [], "skipped": "no_segments"}
    accounts, research = await asyncio.gather(list_accounts_for_icp_matching(user, team_id), list_team_research(db, account_id, team_id))
    account = next((a for a in accounts if a["id"] == account_id), None)
    if not account:
        return {"updated": [], "skipped": "account_not_found"}
    row = find_research_row(research, site_id=sid, address=address)
    if not is_icp_eligible(row):
        return {"updated": [], "skipped": "waiting_for_research"}
    candidate = build_icp_candidate(row, account, sid)
    if not candidate:
        return {"updated": [], "skipped": "insufficient_evidence"}
    updated, failed = [], []
    label = facility_label(candidate["address"], sid)
    for segment in segments:
        criteria = str(segment.get("criteria") or "").strip()
        if not criteria:
            continue
        scored = await score_icp_candidate(criteria, candidate)
        if scored and scored.get("error"):
            log.warning("[icp] Segment %s scoring failed for site %s: %s", segment["icpId"], sid, scored["error"])
            failed.append(segment["icpId"])
            continue
        stored = to_stored_match_row(account, sid, candidate["address"], label, scored["fitment"], scored["score"]) if scored else None
        async with _segment_lock(team_id):
            fresh = await get_icp_segment_or_none_db(db, segment["icpId"])
            if not fresh:
                continue
            nxt = upsert_site_in_matches(fresh.get("matches"), sid, stored)
            if js_json(nxt) == js_json(fresh.get("matches") or []):
                continue
            result = await update_icp_segment_matches_db(db, team_id, fresh["icpId"], nxt, aggregate_fitment(nxt), fresh.get("metadata"))
            updated.append(
                {
                    "icpId": fresh["icpId"],
                    "segment": fresh.get("segment"),
                    "fitment": (stored or {}).get("fitment"),
                    "action": ("upserted" if stored else "removed") if result else "deleted",
                }
            )
    if failed:
        return {"updated": updated, "failedSegments": failed, "skipped": "scoring_failed"}
    return {"updated": updated}


async def find_icp_matches_db(user: CurrentUser, team_id: str, criteria: str) -> dict:
    trimmed = str(criteria or "").strip()
    if not trimmed:
        raise AppError("Describe profile criteria before matching")
    accounts, by_site = await asyncio.gather(list_accounts_for_icp_matching(user, team_id), list_team_research_site_map(user.db, team_id))
    candidates = []
    for account in accounts:
        for fac in account.get("facilities") or []:
            sid = str(fac.get("key") or "").strip()
            c = build_icp_candidate(by_site.get(sid), account, sid) if sid else None
            if c:
                candidates.append(c)
    sem = asyncio.Semaphore(ICP_SCORE_CONCURRENCY)

    async def run(c):
        async with sem:
            return await score_icp_candidate(trimmed, c)

    scored = await asyncio.gather(*(run(c) for c in candidates))
    failures = [r for r in scored if r and r.get("error")]
    matches = [r for r in scored if r and not r.get("error")]
    if failures and not matches:
        raise AppError(failures[0].get("error") or "AI scoring unavailable. The OpenAI proxy returned errors — wait a moment and try again.", 502)
    if failures:
        log.warning("[icp] %s of %s facilities could not be scored", len(failures), len(scored))
    rank = {"High": 0, "Medium": 1, "Low": 2}
    ordered = sorted(matches, key=lambda r: rank.get(r.get("fitment"), 3))
    return {"matches": ordered, "scoringFailures": len(failures) if failures else 0}


async def save_or_update_icp_segment_by_criteria_db(
    db, team_id: str, segment_name=None, criteria=None, matches=None, source=None, criteria_display=None
) -> dict | None:
    final_criteria = str(criteria or "").strip()
    final_name = str(segment_name or final_criteria).strip()
    if not final_criteria:
        raise AppError("Profile criteria is required")
    rows_ = [to_stored_icp_match(m) for m in matches or []]
    existing = await list_icp_segments_db(db, team_id)
    prior = next((r for r in existing if (r.get("criteria") or "").strip().lower() == final_criteria.lower()), None)
    if not rows_:
        if prior:
            await update_icp_segment_matches_db(db, team_id, prior["icpId"], [])
        return None
    fitment = aggregate_fitment(rows_)
    if prior:
        if criteria_display is not None:
            return await update_icp_segment_matches_db(db, team_id, prior["icpId"], rows_, fitment, criteria_display=criteria_display)
        return await update_icp_segment_matches_db(db, team_id, prior["icpId"], rows_, fitment)
    return await create_icp_segment_db(db, team_id, final_name, final_criteria, fitment, rows_, source, criteria_display=criteria_display)


# ---------- routes ----------


@endpoint("icp")
async def list_accounts_for_matching(user: CurrentUser, team_id: str) -> list[dict]:
    return await list_accounts_for_icp_matching(user, team_id)


@endpoint("icp")
async def find_matches(user: CurrentUser, team_id: str, criteria: str = "") -> dict:
    """Score every research-ready team facility against free-text criteria."""
    return await find_icp_matches_db(user, team_id, criteria)


@endpoint("icp")
async def match_site(user: CurrentUser, team_id: str, account_id: str, site_id: str, address: str | None = None) -> dict:
    return await match_site_against_existing_icp_segments(user, team_id, account_id, site_id, address)


@endpoint("icp")
async def save_segment(
    user: CurrentUser, team_id: str, segment_name: str = "", criteria: str = "", matches: list | None = None, criteria_display: dict | None = None
) -> dict:
    rows_ = [to_stored_icp_match(m) for m in matches or []]
    if not rows_:
        raise AppError("At least one facility match is required to save an ideal facility profile")
    return await create_icp_segment_db(user.db, team_id, segment_name, criteria, aggregate_fitment(rows_), rows_, criteria_display=criteria_display)


@endpoint("icp")
async def save_or_update_by_criteria(
    user: CurrentUser,
    team_id: str,
    segment_name: str | None = None,
    criteria: str | None = None,
    matches: list | None = None,
    source: str | None = None,
    criteria_display: dict | None = None,
) -> dict | None:
    return await save_or_update_icp_segment_by_criteria_db(user.db, team_id, segment_name, criteria, matches, source, criteria_display)
