"""Pure helpers for research rows.

Ports of frontend/src/lib/{facilityResearchState,solutionKeyedData,dedupeInsights,
signalsPairState}.js and utils/addresses.js. The browser keeps its copies for display.
"""

from __future__ import annotations

import json
import math
import re
from typing import Any

SOLUTION_FIT_LABELS = {"Yes", "No", "Maybe"}
DEFAULT_SOLUTION_KEY = "1"


# ---------- facilityResearchState.js ----------


def as_object(value: Any) -> dict | None:
    if isinstance(value, str):
        try:
            parsed = json.loads(value)
        except ValueError:
            return None
        return parsed if isinstance(parsed, dict) else None
    return value if isinstance(value, dict) else None


def is_non_empty_object(value: Any) -> bool:
    obj = as_object(value)
    return bool(obj)


def _num(value: Any) -> float | None:
    if isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        return float(value) if math.isfinite(value) else None
    if isinstance(value, str):
        try:
            n = float(value.strip()) if value.strip() else 0.0
        except ValueError:
            return None
        return n if math.isfinite(n) else None
    return None


def parse_solution_fit(raw: Any) -> dict:
    """Normalize the JSON stored in automatisor_team_site_data.solution_fit."""
    value = raw
    if isinstance(value, str):
        trimmed = value.strip()
        if trimmed in SOLUTION_FIT_LABELS:
            return {"fitment": trimmed, "score": None}
        try:
            value = json.loads(trimmed)
        except ValueError:
            return {"fitment": None, "score": None}
    if not isinstance(value, dict):
        return {"fitment": None, "score": None}
    fitment = value.get("fitment") if value.get("fitment") in SOLUTION_FIT_LABELS else None
    raw_score = value.get("score")
    score = _num(raw_score) if isinstance(raw_score, (str, int, float)) and not isinstance(raw_score, bool) else None
    if score is not None and not (0 <= score <= 1):
        score = None
    if score is not None and float(score).is_integer() and isinstance(raw_score, int):
        score = int(score)
    return {"fitment": fitment, "score": score}


def has_fitment_verdict(fitment: Any) -> bool:
    return fitment in SOLUTION_FIT_LABELS


def has_account_context(row: dict | None) -> bool:
    return is_non_empty_object((row or {}).get("account_level_context"))


def has_site_context(row: dict | None) -> bool:
    if not (row or {}).get("site_id"):
        return False
    return is_non_empty_object(row.get("site_level_context"))


def is_facility_pipeline_complete(row: dict | None) -> bool:
    if not (row or {}).get("site_id"):
        return False
    return has_site_context(row) and has_account_context(row)


def _first(nested: Any) -> Any:
    if isinstance(nested, list):
        return nested[0] if nested else None
    return nested


def _coalesce(*values: Any) -> Any:
    """JavaScript `a ?? b ?? c`."""
    for v in values:
        if v is not None:
            return v
    return None


def flatten_account_research_nested(row: dict | None) -> dict:
    if not row:
        return {}
    base = _first(row.get("automatisor_account_research")) or {}
    return {
        "account_level_context": _coalesce(base.get("account_level_context"), row.get("account_level_context"), {}),
        "account_report": _coalesce(base.get("account_report"), row.get("account_report"), {}),
        "account_level_signals": _coalesce(row.get("account_level_signals"), {}),
        "account_level_insights": _coalesce(row.get("account_level_insights"), {}),
    }


def merge_team_site_research_row(row: dict | None, account_research: dict | None = None) -> dict | None:
    if not (row or {}).get("site_id"):
        return None
    acc = account_research or {}
    base = _first(row.get("automatisor_site_research")) or {}
    return {
        "site_id": row["site_id"],
        "account_id": row.get("account_id"),
        "facility_level_signals": row.get("facility_level_signals"),
        "facility_level_insights": row.get("facility_level_insights"),
        "solution_fit": row.get("solution_fit"),
        "site_level_context": _coalesce(base.get("site_level_context"), row.get("site_level_context"), {}),
        "site_report": _coalesce(base.get("site_report"), row.get("site_report"), {}),
        "account_level_context": _coalesce(acc.get("account_level_context"), {}),
        "account_report": _coalesce(acc.get("account_report"), {}),
        "account_level_signals": _coalesce(acc.get("account_level_signals"), {}),
        "account_level_insights": _coalesce(acc.get("account_level_insights"), {}),
    }


def build_team_site_research_by_site_id(research_rows: list | None, account_research_by_account_id: dict) -> dict:
    return {
        r.get("site_id"): merge_team_site_research_row(r, account_research_by_account_id.get(r.get("account_id")) or {})
        for r in research_rows or []
    }


def _has_saved_site_research(row: dict | None) -> bool:
    if not (row or {}).get("site_id"):
        return False
    return is_non_empty_object(row.get("site_level_context")) or is_non_empty_object(row.get("site_report"))


def _has_saved_account_research(row: dict | None) -> bool:
    return is_non_empty_object((row or {}).get("account_level_context")) or is_non_empty_object((row or {}).get("account_report"))


def is_research_ready_to_view(row: dict | None, platform_fitment: Any = None) -> bool:
    team_fit = parse_solution_fit((row or {}).get("solution_fit"))["fitment"]
    has_fit = has_fitment_verdict(team_fit) or has_fitment_verdict(platform_fitment)
    if is_facility_pipeline_complete(row):
        return True
    if has_site_context(row) and (has_fit or has_account_context(row)):
        return True
    if not row and has_fit:
        return True
    return _has_saved_site_research(row) and (_has_saved_account_research(row) or has_fit)


def resolve_pre_assessment_status(stored_status: Any, row: dict | None, platform_fitment: Any = None) -> str:
    stored = stored_status or ""
    if stored in ("done", "running"):
        return "done" if is_research_ready_to_view(row, platform_fitment) else "running"
    return stored


# ---------- solutionKeyedData.js ----------


def solution_key_string(key: Any) -> str:
    if key is None or key == "":
        return DEFAULT_SOLUTION_KEY
    if isinstance(key, bool):
        return "true" if key else "false"
    if isinstance(key, float) and key.is_integer():
        return str(int(key))
    return str(key)


def normalize_solution_keyed_list(raw: Any, nested_key: str | None = None) -> dict:
    """Legacy array -> {"1": [...]}."""
    if isinstance(raw, list):
        return {DEFAULT_SOLUTION_KEY: raw} if raw else {}
    if not isinstance(raw, dict):
        return {}
    if isinstance(nested_key, str) and isinstance(raw.get(nested_key), list):
        lst = raw[nested_key]
        return {DEFAULT_SOLUTION_KEY: lst} if lst else {}
    out: dict = {}
    for key, value in raw.items():
        if isinstance(value, list) and value:
            out[solution_key_string(key)] = value
    return out


def solution_keyed_list_has_items(raw: Any, nested_key: Any = None) -> bool:
    # Callers in the JS passed `{ nestedKey }` here, which JavaScript ignored; a dict is ignored the same way.
    key = nested_key if isinstance(nested_key, str) else None
    return any(len(items) > 0 for items in normalize_solution_keyed_list(raw, key).values())


def _collect(map_: dict, keys: list[str], labels: dict | None, multi_key_labels: bool = False) -> list:
    out = []
    for key in keys:
        label = (labels or {}).get(key) or f"Solution {key}"
        for item in map_.get(key) or []:
            entry = {**item} if isinstance(item, dict) else {}
            entry["solutionKey"] = key
            show = label if multi_key_labels else (label if len(keys) > 1 else None)
            if show is not None:
                entry["solutionLabel"] = show
            else:
                entry.pop("solutionLabel", None)
            out.append(entry)
    return out


def flatten_solution_keyed_list(
    raw: Any, solution_key: Any = None, solution_keys: list | None = None, nested_key: str | None = None, solution_labels: dict | None = None
) -> list:
    map_ = normalize_solution_keyed_list(raw, nested_key)
    stored = [solution_key_string(k) for k in map_.keys()]
    if solution_key:
        keys = [solution_key_string(solution_key)]
    elif solution_keys:
        keys = [solution_key_string(k) for k in solution_keys]
    else:
        keys = stored
    out = _collect(map_, keys, solution_labels)
    if not out and not solution_key and stored:
        out = _collect(map_, stored, solution_labels, multi_key_labels=True)
    return out


def to_solution_keyed_list(items: Any, solution_key: Any = DEFAULT_SOLUTION_KEY) -> dict:
    lst = items if isinstance(items, list) else []
    return {solution_key_string(solution_key): lst} if lst else {}


# ---------- dedupeInsights.js ----------

CONFIDENCE_RANK = {"High": 0, "Medium": 1, "Low": 2}


def _norm_text(value: Any) -> str:
    return ("" if value is None else str(value)).strip().lower()


def dedupe_insight_rows(rows: list | None) -> list:
    """Collapse duplicate insight rows; keep best confidence and richest description."""
    found: dict[str, dict] = {}
    for row in rows or []:
        field = _norm_text(row.get("field"))
        if not field:
            continue
        value = _norm_text(row.get("value"))
        site_id = str(row.get("siteId") or "").strip()
        facility = _norm_text(row.get("facility"))
        key = f"site:{site_id}|{field}|{value}" if site_id else f"fac:{facility}|{field}|{value}"
        existing = found.get(key)
        if existing is None:
            found[key] = row
            continue
        er = CONFIDENCE_RANK.get(existing.get("confidence"), 9)
        rr = CONFIDENCE_RANK.get(row.get("confidence"), 9)
        ed = len(str(existing.get("description") or "").strip())
        rd = len(str(row.get("description") or "").strip())
        if rr < er or (rr == er and rd > ed):
            found[key] = {**row, "key": existing.get("key") if existing.get("key") is not None else row.get("key")}
    return list(found.values())


# ---------- signalsPairState.js ----------


def is_non_empty_list(value: Any) -> bool:
    if solution_keyed_list_has_items(value, {"nestedKey": "signals"}):
        return True
    if solution_keyed_list_has_items(value, {"nestedKey": "insights"}):
        return True
    return len(value) > 0 if isinstance(value, list) else False


def legacy_signals_without_evidence(signals: list | None) -> bool:
    if not signals:
        return False
    return not any(len(r.get("evidenceFields") or r.get("evidence_fields") or []) > 0 for r in signals)


def stored_account_signals(row: dict | None) -> list:
    return flatten_solution_keyed_list((row or {}).get("account_level_signals"), nested_key="signals")


def stored_site_signals(row: dict | None) -> list:
    return flatten_solution_keyed_list((row or {}).get("facility_level_signals"), nested_key="signals")


def account_signals_insights_need_work(row: dict | None, force: bool = False) -> bool:
    if force:
        return True
    if not is_non_empty_list((row or {}).get("account_level_signals")):
        return True
    if not is_non_empty_list((row or {}).get("account_level_insights")):
        return True
    return legacy_signals_without_evidence(stored_account_signals(row))


def site_signals_insights_need_work(row: dict | None, force: bool = False) -> bool:
    if force:
        return True
    if not is_non_empty_list((row or {}).get("facility_level_signals")):
        return True
    if not is_non_empty_list((row or {}).get("facility_level_insights")):
        return True
    return legacy_signals_without_evidence(stored_site_signals(row))


# ---------- utils/addresses.js ----------


def normalize_address(address: Any) -> str:
    value = str(address or "").lower()
    value = re.sub(r",?\s*united states$", "", value, flags=re.I)
    return re.sub(r"\s+", " ", value).strip()


def addresses_match(a: Any, b: Any) -> bool:
    na, nb = normalize_address(a), normalize_address(b)
    if not na or not nb:
        return False
    return na == nb or na.startswith(nb) or nb.startswith(na)
