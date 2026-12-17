"""Signal extraction and insights. Port of frontend/src/services/{signalExtraction,
insightExtraction,signalsInsightsRun}.js."""

from __future__ import annotations

import json

from app.ai.openai_client import create_chat_completion, default_model, get_assistant_content
from app.ai.prompts import load_prompt
from app.core.jsutil import text
from app.domain.research_fields import (
    build_research_field_pool,
    get_research_field,
    normalize_extracted_signals,
    serialize_context_tier,
    unpack_context_column,
    validate_evidence_fields,
)
from app.domain.research_state import (
    DEFAULT_SOLUTION_KEY,
    account_signals_insights_need_work,
    legacy_signals_without_evidence,
    site_signals_insights_need_work,
    stored_account_signals,
    stored_site_signals,
    to_solution_keyed_list,
)
from app.domain.team_research import save_team_account_signals_and_insights, save_team_site_signals_and_insights


def format_research_field_catalog(report, context, scope: str) -> str:
    labels = {f["label"] for f in build_research_field_pool(report, context, scope).values() if f.get("label")}
    if not labels:
        return "(no indexed fields — use exact [Section] Label strings from context above)"
    return "\n".join(f"- {label}" for label in sorted(labels, key=lambda s: (s.lower(), s)))


async def _call_extraction_prompt(prompt: str) -> list[dict]:
    payload = await create_chat_completion(
        {"model": default_model(), "response_format": {"type": "json_object"}, "messages": [{"role": "user", "content": prompt}]}
    )
    return normalize_extracted_signals(json.loads(get_assistant_content(payload)))


def _fill(template: str, solution, context, field_catalog) -> str:
    pack = unpack_context_column(context)
    return (
        template.replace("{{SOLUTION}}", text(solution) or "(no solution provided)")
        .replace("{{CONTEXT_HIGH}}", serialize_context_tier(pack["high"]))
        .replace("{{CONTEXT_ALL}}", serialize_context_tier(pack["all"]))
        .replace("{{FIELD_CATALOG}}", text(field_catalog) or "(use exact Label strings from context lines above)")
    )


async def extract_account_signals(solution, account_context, account_report, field_catalog: str = "") -> list[dict]:
    prompt = _fill(load_prompt("signals/extract-account.md"), solution, account_context, field_catalog)
    return validate_evidence_fields(await _call_extraction_prompt(prompt), account_report, account_context, "account")


async def extract_site_signals(solution, site_context, site_report, site_label, field_catalog: str = "") -> list[dict]:
    template = load_prompt("signals/extract-site.md").replace("{{SITE_LABEL}}", text(site_label) or "Site")
    prompt = _fill(template, solution, site_context, field_catalog)
    validated = validate_evidence_fields(await _call_extraction_prompt(prompt), site_report, site_context, "site")
    label = text(site_label)
    return [{**r, **({"facility": label} if label else {})} for r in validated]


def build_insights(signals: list | None, report=None, context=None, scope: str = "account", facility: str | None = None) -> list[dict]:
    """Insights come only from the evidence fields signals named, resolved again against the scoped data."""
    pool = build_research_field_pool(report, context, scope)
    insights, seen_value = [], set()
    for sig in signals or []:
        name = str((sig or {}).get("signal") or "").strip()
        if not name:
            continue
        tier = "high" if str(sig.get("confidence") or "").lower().startswith("high") else "all"
        seen_in_signal: set[str] = set()
        for label in sig.get("evidenceFields") or []:
            field = get_research_field(pool, label, tier) or get_research_field(pool, label, "all" if tier == "high" else "high")
            if not field or field["label"].lower() in seen_in_signal:
                continue
            seen_in_signal.add(field["label"].lower())
            key = f"{field['label'].lower()}|{str(field['value'] if field['value'] is not None else '').strip().lower()}"
            if key in seen_value:
                continue
            seen_value.add(key)
            insight = {
                "key": f"{name}::{field['label']}",
                "field": field["label"],
                "value": field["value"],
                "description": field["description"],
                "signal": name,
                "confidence": "High" if tier == "high" else "Medium",
            }
            if facility:
                insight["facility"] = facility
            insights.append(insight)
    return insights


async def run_account_signals_and_insights(db, team_id: str, account_row: dict, solution, force: bool = False, solution_key=DEFAULT_SOLUTION_KEY) -> dict:
    account_id = (account_row or {}).get("account_id")
    if not account_id:
        return {"status": "invalid"}
    existing = stored_account_signals(account_row)
    if not account_signals_insights_need_work(account_row, force):
        return {"status": "complete", "signalCount": len(existing), "skipped": True}
    must_extract = force or not existing or legacy_signals_without_evidence(existing)
    if must_extract and not solution:
        return {"status": "waiting_for_solution"}
    signals = (
        await extract_account_signals(
            solution,
            account_row.get("account_level_context"),
            account_row.get("account_report"),
            format_research_field_catalog(account_row.get("account_report"), account_row.get("account_level_context"), "account"),
        )
        if must_extract
        else existing
    )
    insights = build_insights(signals, account_row.get("account_report"), account_row.get("account_level_context"), "account")
    await save_team_account_signals_and_insights(
        db, team_id, account_id, to_solution_keyed_list(signals, solution_key), to_solution_keyed_list(insights, solution_key)
    )
    return {"status": "complete", "signalCount": len(signals), "insightCount": len(insights)}


async def run_site_signals_and_insights(
    db, team_id: str, research_row: dict, solution, site_label=None, force: bool = False, solution_key=DEFAULT_SOLUTION_KEY, account_id=None, site_id=None
) -> dict:
    aid = account_id or (research_row or {}).get("account_id")
    sid = site_id or (research_row or {}).get("site_id")
    if not aid or not sid:
        return {"status": "invalid"}
    existing = stored_site_signals(research_row)
    if not site_signals_insights_need_work(research_row, force):
        return {"status": "complete", "signalCount": len(existing), "skipped": True}
    must_extract = force or not existing or legacy_signals_without_evidence(existing)
    if must_extract and not solution:
        return {"status": "waiting_for_solution"}
    label = text(site_label) or research_row.get("site_address") or f"Site {sid}"
    if must_extract:
        signals = await extract_site_signals(
            solution,
            research_row.get("site_level_context"),
            research_row.get("site_report"),
            label,
            format_research_field_catalog(research_row.get("site_report"), research_row.get("site_level_context"), "site"),
        )
    else:
        signals = [{**r, "facility": r.get("facility") or label} for r in existing]
    insights = build_insights(signals, research_row.get("site_report"), research_row.get("site_level_context"), "site", label)
    await save_team_site_signals_and_insights(
        db, team_id, aid, sid, to_solution_keyed_list(signals, solution_key), to_solution_keyed_list(insights, solution_key)
    )
    return {"status": "complete", "signalCount": len(signals), "insightCount": len(insights)}
