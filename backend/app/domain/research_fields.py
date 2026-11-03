"""Research context -> prompt text, and the evidence-field pool signals cite.

Port of frontend/src/utils/contextSerialize.js, lib/researchFieldPool.js,
lib/signalNormalize.js, and lib/signalEvidenceValidate.js.
"""

from __future__ import annotations

from typing import Any, Iterator

from app.core.jsutil import js_json, js_str, text, title_words, truthy

DESCRIPTION_LIMIT = 400
FACILITY_SIZE_LABEL = "Facility size (sqft)"
SIZE_LABELS = {"sqft", "building size", "building size sqft", "building size (square footage)", "facility size", "facility size (sqft)"}
OPERATION_LABELS = {
    "inventory_staging": "Inventory Staging",
    "palletization": "Palletization",
    "picking": "Picking",
    "putaway": "Putaway",
    "replenishment": "Replenishment",
    "returns_handling": "Returns Handling",
    "storage": "Storage",
    "packing": "Packing",
    "trailer_loading_unloading": "Trailer Loading Unloading",
    "trailer_staging": "Trailer Staging",
}
SCOPE_LABEL = {
    "account": "Account level",
    "oconomowoc": "Site: Oconomowoc (1100 Valley Rd)",
    "indianapolis": "Site: Indianapolis (7551 W Morris St)",
    "messaging": "Account + Oconomowoc + Indianapolis",
}


# ---------- contextSerialize.js ----------


def _join_label(*parts) -> str:
    return " › ".join(js_str(p) for p in parts if p)


def _push_fact(results: list, section: str, label: Any, value: Any, description: Any) -> None:
    if value is None:
        return
    t = js_str(value).strip()
    if not t:
        return
    results.append({"section": section, "label": js_str(label) if label else "", "value": t, "description": js_str(description).strip() if description else ""})


def _flatten_item(results: list, item: dict, parent: str) -> None:
    label = _join_label(parent, item.get("title") or item.get("id"))
    kind = item.get("table_type")
    if kind == "group":
        for table in item.get("tables") or []:
            _flatten_item(results, table, label)
    elif kind == "operational_snapshot":
        for op in item.get("operations") or []:
            op_label = _join_label(label, op.get("operation"))
            for f in op.get("fields") or []:
                _push_fact(results, op_label, f.get("label") or f.get("field"), f.get("value"), f.get("description"))
    elif kind == "records":
        columns = item.get("columns") or []
        for record in item.get("records") or []:
            cells = record.get("cells") or {}
            first = (columns[0] if columns else {}).get("field")
            first_cell = cells.get(first) if first else None
            row_name = first_cell["value"] if first_cell and first_cell.get("value") else f"Row {js_str(record['row']) if record.get('row') is not None else ''}"
            row_label = _join_label(label, js_str(row_name)[:80])
            for col in columns:
                cell = cells.get(col.get("field"))
                if not cell:
                    continue
                _push_fact(results, row_label, cell.get("label") or col.get("label") or col.get("field"), cell.get("value"), cell.get("description"))
    else:
        for row in item.get("rows") or []:
            _push_fact(results, label, row.get("label") or row.get("field"), row.get("value"), row.get("description"))
        for table in item.get("tables") or []:
            _flatten_item(results, table, label)


def flatten_context_tier(tier: Any) -> list[dict]:
    if not isinstance(tier, dict):
        return []
    results: list = []
    for section in tier.get("sections") or []:
        section_label = section.get("section_title") or section.get("section_id") or ""
        for item in section.get("items") or []:
            _flatten_item(results, item, section_label)
    return results


def serialize_context_tier(tier: Any) -> str:
    """One line per fact: `[Section › Sub] Label: Value — Description`."""
    if isinstance(tier, str):
        return tier if tier.strip() else "(no data)"
    if not tier or (isinstance(tier, dict) and not tier):
        return "(no data)"
    facts = flatten_context_tier(tier)
    if not facts:
        return js_json(tier)
    return "\n".join(
        f"[{f['section']}] {f['label']}: {f['value']}" + (f" — {f['description'][:DESCRIPTION_LIMIT]}" if f["description"] else "") for f in facts
    )


def facility_address_to_scope(address: Any) -> str | None:
    if not address:
        return None
    lower = js_str(address).lower()
    if "indianapolis" in lower or "morris" in lower:
        return "indianapolis"
    if "oconomowoc" in lower or "valley rd" in lower:
        return "oconomowoc"
    return None


def is_poc_facility_address(address: Any) -> bool:
    return facility_address_to_scope(address) is not None


def unpack_context_column(raw: Any) -> dict:
    v = raw if isinstance(raw, dict) else {}
    high = v.get("high") if v.get("high") is not None else v.get("report_context_high")
    all_ = v.get("all") if v.get("all") is not None else v.get("report_context_all")
    return {"high": high if high is not None else {}, "all": all_ if all_ is not None else {}}


# ---------- researchFieldPool.js ----------


def _normalize_label(label: Any) -> str:
    value = text(label)
    lower = value.lower()
    if lower in SIZE_LABELS or "square footage" in lower:
        return FACILITY_SIZE_LABEL
    return value


def _report_label(path: str) -> str:
    parts = path.split(".")
    leaf = parts[-1]
    if leaf in ("nature", "automation") and len(parts) > 1:
        op = parts[-2]
        label = OPERATION_LABELS.get(op) or title_words(op.replace("_", " "))
        return f"{label} — {'Nature Of Operation' if leaf == 'nature' else 'Automation'}"
    return title_words(leaf.replace("_", " "))


def _walk_report(value: Any, path: str = "") -> Iterator[tuple[str, dict]]:
    if isinstance(value, list):
        for i, v in enumerate(value):
            yield from _walk_report(v, f"{path}[{i}]")
        return
    if not isinstance(value, dict):
        return
    if isinstance(value.get("value"), dict):
        yield path, value
    for key, child in value.items():
        if key in ("value", "description", "scopes"):
            continue
        yield from _walk_report(child, f"{path}.{key}" if path else key)


def _add_field(pool: dict, label: Any, tier: str, value: Any, description: Any) -> None:
    nl = _normalize_label(label)
    nv, nd = text(value), text(description)
    if not nv and not nd:
        return
    pool[f"{nl.lower()}::{tier}"] = {"label": nl, "value": nv, "description": nd, "tier": tier}


def build_research_field_pool(report: Any, context: Any, scope: str) -> dict:
    pool: dict = {}
    for path, node in _walk_report(report):
        values = (node.get("value") or {}).get(scope) if isinstance(node.get("value"), dict) else None
        descs = (node.get("description") or {}).get(scope) if isinstance(node.get("description"), dict) else None
        if not truthy(values) and not truthy(descs):
            continue
        for tier in ("high", "all"):
            _add_field(pool, _report_label(path), tier, (values or {}).get(tier) if isinstance(values, dict) else None, (descs or {}).get(tier) if isinstance(descs, dict) else None)
    src = context if isinstance(context, dict) else {}
    for tier in ("high", "all"):
        tier_data = src.get(tier) if truthy(src.get(tier)) else src.get(f"report_context_{tier}")
        for fact in flatten_context_tier(tier_data):
            _add_field(pool, fact.get("label") or fact.get("field"), tier, fact.get("value"), fact.get("description"))
    return pool


def get_research_field(pool: dict, label: Any, tier: str) -> dict | None:
    return pool.get(f"{_normalize_label(label).lower()}::{'high' if tier == 'high' else 'all'}")


# ---------- signalNormalize.js ----------

MAX_SIGNAL_COUNT = 6
TARGET_SIGNAL_COUNT = MAX_SIGNAL_COUNT
_VALID = ("High", "Medium", "Low")


def normalize_signal_row(raw: Any) -> dict:
    r = raw if isinstance(raw, dict) else {}
    ev = r.get("evidenceFields") or r.get("evidence_fields")
    ev_list = list(dict.fromkeys(t for t in (text(x) for x in ev) if t)) if isinstance(ev, list) else []
    return {
        "signal": text(r.get("signal") or r.get("field")),
        "description": text(r.get("description")),
        "costOfNotAutomating": text(r.get("costOfNotAutomating") or r.get("cost_of_not_automating")),
        "risk": r.get("risk") if r.get("risk") in _VALID else "Medium",
        "confidence": r.get("confidence") if r.get("confidence") in _VALID else "Medium",
        "evidenceFields": ev_list,
    }


def normalize_extracted_signals(parsed: Any) -> list[dict]:
    """Keep up to 6 evidence-backed signals; drop empty, placeholder, or duplicate titles."""
    import re

    lst = parsed.get("signals") if isinstance(parsed, dict) and isinstance(parsed.get("signals"), list) else []
    seen, out = set(), []
    for raw in lst:
        if len(out) >= MAX_SIGNAL_COUNT:
            break
        row = normalize_signal_row(raw)
        if not row["signal"] or re.match(r"^signal\s+\d+$", row["signal"], re.I):
            continue
        if not row["description"] or not row["evidenceFields"]:
            continue
        key = row["signal"].lower()
        if key in seen:
            continue
        seen.add(key)
        out.append(row)
    return out


# ---------- signalEvidenceValidate.js ----------


def _resolve_evidence_field(pool: dict, requested_label: str, tier: str) -> dict | None:
    exact = get_research_field(pool, requested_label, tier)
    if exact:
        return exact
    prefixed = get_research_field(pool, requested_label.split(":", 1)[0].strip(), tier)
    if prefixed:
        return prefixed
    requested = requested_label.lower()
    for field in pool.values():
        if field["tier"] != tier:
            continue
        if field["label"].lower() == requested or field["value"].lower() in requested or field["description"].lower() in requested:
            return field
    return None


def validate_evidence_fields(signals: list[dict], report: Any = None, context: Any = None, scope: str = "account") -> list[dict]:
    pool = build_research_field_pool(report, context, scope)
    out = []
    for sig in signals:
        labels = sig.get("evidenceFields") or []
        if not labels:
            continue
        preferred = "high" if sig.get("confidence") == "High" else "all"
        fallback = "all" if preferred == "high" else "high"
        fields = [f for f in (_resolve_evidence_field(pool, lbl, preferred) or _resolve_evidence_field(pool, lbl, fallback) for lbl in labels) if f]
        if not fields:
            continue
        used_high = any(f["tier"] == "high" for f in fields)
        out.append({**sig, "confidence": "High" if used_high and preferred == "high" else "Medium", "evidenceFields": [f["label"] for f in fields]})
    return out
