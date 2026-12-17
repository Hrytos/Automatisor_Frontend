"""Solution Fit scoring for one facility. Port of frontend/src/services/fitment.js."""

from __future__ import annotations

import asyncio
import json
import logging
import math

from app.ai.openai_client import create_chat_completion, default_model, get_assistant_content
from app.ai.prompts import load_prompt
from app.core.jsutil import js_number, text
from app.domain.ask_context import get_ask_context
from app.domain.research_state import DEFAULT_SOLUTION_KEY, parse_solution_fit
from app.domain.team import get_solution, is_solution_ready
from app.domain.team_research import (
    find_research_row,
    get_account_level_signals_from_rows,
    get_facility_level_signal_rows_from_research,
    has_facility_signal_coverage,
    is_address_research_ready,
    list_team_research,
    save_team_site_solution_fit,
)

log = logging.getLogger(__name__)
FITMENT_SCORE_CONCURRENCY = 2
VALID_VERDICTS = ("Yes", "No", "Maybe")


def has_fitment_verdict(fitment) -> bool:
    return fitment in VALID_VERDICTS


def format_signal_block(signals: list | None) -> str:
    if not signals:
        return "(none)"
    blocks = []
    for s in signals:
        lines = [
            f"- {text(s.get('signal') or s.get('field'))}",
            f"  Description: {text(s.get('description'))}" if text(s.get("description")) else "",
            f"  Cost of not automating: {text(s.get('costOfNotAutomating'))}" if text(s.get("costOfNotAutomating")) else "",
            f"  Risk: {text(s.get('risk'))}" if text(s.get("risk")) else "",
            f"  Confidence: {text(s.get('confidence'))}" if text(s.get("confidence")) else "",
        ]
        blocks.append("\n".join(x for x in lines if x))
    return "\n\n".join(blocks)


def build_fitment_prompt(solution, site_label: str, context_data: dict, account_signals, facility_signals) -> str:
    from app.domain.research_fields import serialize_context_tier

    return (
        load_prompt("fitment/fitment.md")
        .replace("{{SOLUTION}}", text(solution) or "(no solution description provided — default to Maybe)")
        .replace("{{SITE_LABEL}}", site_label)
        .replace("{{ACCOUNT_SIGNALS}}", format_signal_block(account_signals))
        .replace("{{FACILITY_SIGNALS}}", format_signal_block(facility_signals))
        .replace("{{CONTEXT_HIGH}}", serialize_context_tier(context_data.get("high")))
        .replace("{{CONTEXT_ALL}}", serialize_context_tier(context_data.get("all")))
    )


async def classify_facility_fit(prompt: str) -> dict:
    payload = await create_chat_completion(
        {"model": default_model(), "response_format": {"type": "json_object"}, "messages": [{"role": "user", "content": prompt}]}
    )
    parsed = json.loads(get_assistant_content(payload))
    verdict = (parsed or {}).get("fitment") if isinstance(parsed, dict) else None
    raw = (parsed or {}).get("score") if isinstance(parsed, dict) else None
    raw_score = js_number(raw) if isinstance(raw, str) else raw
    if (
        verdict not in VALID_VERDICTS
        or not isinstance(raw_score, (int, float))
        or isinstance(raw_score, bool)
        or not math.isfinite(raw_score)
        or raw_score < 0
        or raw_score > 1
    ):
        raise ValueError("Invalid Solution Fit response")
    score = round(raw_score * 20) / 20
    return {"fitment": "Yes" if score >= 0.8 else "Maybe" if score >= 0.4 else "No", "score": score}


async def classify_site_fitment(user, team_id: str, account_id: str, research_row: dict | None) -> dict | None:
    """Classify one facility from its extracted signals + merged context."""
    if not await is_solution_ready(user, team_id):
        return None
    if not (research_row or {}).get("site_id") or not has_facility_signal_coverage(research_row):
        return None
    address = research_row.get("site_address") or ""
    site_label = f"Site: {address}" if address else f"Site {research_row['site_id']}"
    solution = await get_solution(user, team_id)
    context = await get_ask_context(user.db, team_id, account_id, address or research_row["site_id"])
    opts = {"solution_key": DEFAULT_SOLUTION_KEY}
    account_signals = get_account_level_signals_from_rows([research_row], **opts)
    facility_signals = [
        s for s in get_facility_level_signal_rows_from_research([research_row], **opts) if str(s.get("siteId")) == str(research_row["site_id"])
    ]
    try:
        return await classify_facility_fit(build_fitment_prompt(solution, site_label, context, account_signals, facility_signals))
    except Exception as err:
        log.error("[fitment] OpenAI error: %s", err)
        raise


async def run_fitment_for_account(user, team_id: str, account_id: str) -> None:
    """Classify facilities with a completed pipeline that still lack a scored verdict."""
    if not await is_solution_ready(user, team_id):
        return
    research = await list_team_research(user.db, account_id, team_id)
    facilities = [r for r in research if r.get("site_id")]
    if not facilities:
        return
    sem = asyncio.Semaphore(FITMENT_SCORE_CONCURRENCY)

    async def one(fac: dict):
        async with sem:
            address, site_id = fac.get("site_address") or "", fac["site_id"]
            row = find_research_row(research, site_id=site_id, address=address)
            if not is_address_research_ready(research, address, site_id) or not has_facility_signal_coverage(row):
                return None
            current = parse_solution_fit(fac.get("solution_fit"))
            if has_fitment_verdict(current["fitment"]) and current["score"] is not None:
                return None
            try:
                result = await classify_site_fitment(user, team_id, account_id, row)
            except Exception:  # noqa: BLE001
                log.exception("[fitment] Failed to classify facility %s", address or site_id)
                return None
            return (site_id, result) if result else None

    for found in await asyncio.gather(*(one(f) for f in facilities)):
        if found:
            site_id, result = found
            await save_team_site_solution_fit(user.db, team_id, account_id, site_id, result["fitment"], result["score"])


async def run_fitment_for_directory_rows(user, team_id: str, directory_rows: list | None) -> None:
    if not await is_solution_ready(user, team_id):
        return
    account_ids = list(
        dict.fromkeys(
            r.get("accountId")
            for r in directory_rows or []
            if r.get("researchReady") and (not has_fitment_verdict(r.get("fitment")) or r.get("solutionFitScore") is None) and r.get("accountId")
        )
    )
    for aid in account_ids:
        await run_fitment_for_account(user, team_id, aid)
