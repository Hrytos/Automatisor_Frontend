"""Campaign messaging and email sequences (model calls). Port of the generation logic in
frontend/src/services/openaiGenerate.js.

The browser still gathers inputs (signals, people, cohort campaign row) through the data
APIs and saves the results; prompts and OpenAI calls run here.
"""

from __future__ import annotations

import asyncio
import json
import math
import re
from typing import Any

from app.ai.openai_client import REASONING_MODELS, create_chat_completion, default_model, get_assistant_content
from app.ai.prompts import load_prompt
from app.core.auth import CurrentUser
from app.core.endpoint import endpoint
from app.core.errors import AppError
from app.core.jsutil import js_json, js_number, js_str

DEPARTMENTS = ["Fulfillment", "Distribution", "C-Suite"]
SENIORITIES = ["C-Suite", "Functional Leadership", "Mid-level Management", "Execution"]
ACCOUNT_MESSAGING_KEY = "Account"
EMAIL_SIGNATURE = "Best Regards,\n[Your Name]"


async def chat_json(system: str, user_text: str, model: str | None = None, fast: bool = False) -> Any:
    """`fast`: low reasoning effort on reasoning models (sequence writing)."""
    model = model or default_model()
    body: dict = {"model": model}
    if not REASONING_MODELS.match(model):
        body["temperature"] = 0.4
    elif fast:
        body["reasoning_effort"] = "low"
    body["response_format"] = {"type": "json_object"}
    body["messages"] = [{"role": "system", "content": system}, {"role": "user", "content": user_text}]
    content = get_assistant_content(await create_chat_completion(body))
    if not content:
        raise AppError("OpenAI returned an empty response", 502)
    try:
        return json.loads(content)
    except ValueError as err:
        raise AppError("OpenAI returned invalid JSON", 502) from err


def _s(value, default: str = "") -> str:
    return js_str(value if value not in (None, "") else default).strip() if value not in (None, "") else default


def normalize_relevant_signal(row: dict) -> dict:
    return {
        "signal": js_str(row.get("signal") or "").strip(),
        "scope": "Site" if row.get("scope") == "Site" or row.get("facility") else "Account",
        "risk": js_str(row.get("risk") or "Medium").strip(),
        "description": js_str(row.get("description") or "").strip(),
        "costOfNotAutomating": js_str(row.get("costOfNotAutomating") or "").strip(),
        "confidence": js_str(row.get("confidence") or "Medium").strip(),
    }


def _signals(block: dict) -> list[dict]:
    lst = block.get("relevantSignals") if isinstance(block.get("relevantSignals"), list) else []
    return [s for s in (normalize_relevant_signal(r if isinstance(r, dict) else {}) for r in lst) if s["signal"] and s["description"]]


def normalize_messaging(raw: Any) -> dict:
    raw = raw if isinstance(raw, dict) else {}
    out = {}
    for dept in DEPARTMENTS:
        block = raw.get(dept) or (raw.get("departments") or {}).get(dept) or {}
        strategy = js_str(block.get("strategy") or "").strip()
        sigs = _signals(block)
        if not strategy or not sigs:
            raise AppError(f"Messaging incomplete for {dept}", 502)
        out[dept] = {"relevantSignals": sigs, "strategy": strategy}
    return out


def normalize_account_messaging(raw: Any) -> dict:
    raw = raw if isinstance(raw, dict) else {}
    block = raw[ACCOUNT_MESSAGING_KEY] if isinstance(raw.get(ACCOUNT_MESSAGING_KEY), dict) else raw
    strategy = js_str(block.get("strategy") or "").strip()
    sigs = _signals(block)
    if not strategy or not sigs:
        raise AppError("Account messaging incomplete", 502)
    return {ACCOUNT_MESSAGING_KEY: {"relevantSignals": sigs, "strategy": strategy}}


def ensure_first_name_merge_field(body: Any) -> str:
    """1:1 merge-field greeting plus one fixed closing signature."""
    t = js_str(body or "").strip()
    if not t:
        return f"Hi {{{{first_name}}}},\n\n{EMAIL_SIGNATURE}"
    t = re.sub(r"^(hi|hello|dear|hey)\s+(?!\{\{first_name\}\})[^,\n]+,", "Hi {{first_name}},", t, count=1, flags=re.I)
    if not re.search(r"\{\{\s*first_name\s*\}\}", t, re.I):
        t = f"Hi {{{{first_name}}}},\n\n{t}"
    else:
        t = re.sub(r"\{\{\s*first_name\s*\}\}", "{{first_name}}", t, flags=re.I)
    t = re.sub(r"\n*best\s*regards,?\s*\n\s*\[your name\]\s*$", "", t, flags=re.I)
    t = re.sub(r"\n*(best\s*regards|kind\s*regards|regards|sincerely|thanks|thank you|cheers)[,!]?\s*(\n[^\n]*){0,2}\s*$", "", t, flags=re.I).rstrip()
    return f"{t}\n\n{EMAIL_SIGNATURE}"


def coerce_sequence_steps(raw: Any) -> list | None:
    value = raw
    if isinstance(value, str):
        try:
            value = json.loads(value)
        except ValueError:
            return None
    if isinstance(value, list):
        return value or None
    if not isinstance(value, dict):
        return None
    for key in ("steps", "sequence", "emails", "nodes", "touchpoints"):
        if isinstance(value.get(key), list) and value[key]:
            return value[key]
    entries = [(k, v) for k, v in value.items() if isinstance(v, dict)]
    if not entries:
        return None
    if not all(v.get("type") in ("email", "wait") or v.get("subject") is not None or v.get("body") is not None or v.get("days") is not None for _, v in entries):
        return None

    def num(k):
        m = re.search(r"(\d+)", str(k))
        return int(m.group(1)) if m else 0

    entries.sort(key=lambda kv: (num(kv[0]), 1 if re.search("wait", kv[0], re.I) else 0))
    return [{"key": k, **v} for k, v in entries]


def has_usable_sequence(campaign: dict | None) -> bool:
    return coerce_sequence_steps((campaign or {}).get("sequence")) is not None


def normalize_sequence_selection(raw: Any) -> dict:
    r = raw if isinstance(raw, dict) else {}
    mn, mx = js_number(r.get("min")), js_number(r.get("max"))
    lo = int(math.floor(mn + 0.5)) if r.get("min") is not None and math.isfinite(mn) else 3
    hi = int(math.floor(mx + 0.5)) if r.get("max") is not None and math.isfinite(mx) else 5
    lo, hi = min(10, max(3, lo)), min(10, max(3, hi))
    return {"min": lo, "max": max(hi, lo)}


def _email_count(steps: list) -> int:
    return sum(1 for n in steps or [] if n.get("type") == "email")


def try_normalize_sequence(nodes: Any, prefix: str, selection: Any = None) -> list | None:
    sel = normalize_sequence_selection(selection or {"min": 3, "max": 5})
    steps = coerce_sequence_steps(nodes)
    if not steps:
        return None
    out = []
    for i, node in enumerate(steps):
        node = node if isinstance(node, dict) else {}
        if node.get("type") == "wait":
            days = js_number(node.get("days"))
            days = days if math.isfinite(days) and days else 2  # Number(days) || 2
            days = max(1, days)
            out.append({"key": node.get("key") or f"wait-{prefix}-{i}", "type": "wait", "days": int(days) if float(days).is_integer() else days})
        else:
            out.append({
                "key": node.get("key") or f"email-{prefix}-{i}",
                "type": "email",
                "subject": js_str(node.get("subject") or "Follow up").strip(),
                "body": ensure_first_name_merge_field(node.get("body") or f"Hi {{{{first_name}}}},\n\n{EMAIL_SIGNATURE}"),
            })
    if not any(n["type"] == "email" for n in out):
        return None
    while out and out[-1]["type"] == "wait":
        out.pop()
    email_idx = [i for i, n in enumerate(out) if n["type"] == "email"]
    if len(email_idx) > sel["max"]:
        out = out[: email_idx[sel["max"] - 1] + 1]
        while out and out[-1]["type"] == "wait":
            out.pop()
    count = _email_count(out)
    if count < sel["min"] or count > sel["max"]:
        return None
    return out


def normalize_sequence(nodes: Any, prefix: str, selection: Any = None) -> list:
    sel = normalize_sequence_selection(selection or {"min": 3, "max": 5})
    out = try_normalize_sequence(nodes, prefix, sel)
    if not out:
        raise AppError(f"Sequence for {prefix} is missing or outside {sel['min']}-{sel['max']} emails. Try Create Campaign again.", 502)
    return out


def sequence_fits_selection(campaign: dict | None, selection: dict) -> bool:
    return has_usable_sequence(campaign) and try_normalize_sequence(campaign["sequence"], "fit-check", selection) is not None


def extract_campaign_list(parsed: Any) -> list:
    if isinstance(parsed, dict) and isinstance(parsed.get("campaigns"), list):
        return parsed["campaigns"]
    if isinstance(parsed, list):
        return parsed
    if isinstance(parsed, dict) and parsed:
        values = list(parsed.values())
        keys = list(parsed.keys())
        if all(isinstance(v, dict) and (v.get("sequence") or v.get("seniority")) for v in values):
            return [{**v, "seniority": v.get("seniority") or keys[i]} for i, v in enumerate(values)]
    return []


def _compact(s) -> str:
    return re.sub(r"[^a-z0-9]", "", js_str(s or "").lower())


def seniority_matches(campaign: dict, seniority: str) -> bool:
    target = _compact(seniority)
    if not target:
        return False
    return js_str(campaign.get("seniority") or "") == seniority or _compact(campaign.get("seniority")) == target or target in _compact(campaign.get("name"))


def find_campaign_for_seniority(lst: list, seniority: str, selection: dict | None = None) -> dict | None:
    matches = [c for c in lst or [] if isinstance(c, dict) and seniority_matches(c, seniority)]
    if selection:
        return next((c for c in matches if sequence_fits_selection(c, selection)), None) or next((c for c in matches if has_usable_sequence(c)), None) or (matches[0] if matches else None)
    return next((c for c in matches if has_usable_sequence(c)), None) or (matches[0] if matches else None)


def _account_count_rule(sel: dict, force: int | None) -> str:
    if force is not None:
        return f'CRITICAL: The sequence MUST contain exactly {force} email steps (type "email"). Wait steps do not count. The goal outcome must be explicit in every email. Use plain business punctuation.'
    return (
        f'CRITICAL: The sequence MUST contain between {sel["min"]} and {sel["max"]} email steps inclusive (type "email" only; waits do not count). '
        "Choose the count from how many distinct, grounded angles the messagingStrategy and relevantSignals support for this account. "
        "The goal outcome must be explicit in every email. Use plain business punctuation."
    )


def _extract_account_sequence(parsed: Any) -> list | None:
    if isinstance(parsed, dict) and isinstance(parsed.get("sequence"), list) and parsed["sequence"]:
        return parsed["sequence"]
    first = next((c for c in extract_campaign_list(parsed) if has_usable_sequence(c)), None)
    return coerce_sequence_steps(first["sequence"]) if first else None


async def generate_account_level_sequence(account_name, seller_name, goal, messaging: dict, selection: dict, force: int | None = None) -> list:
    sel = normalize_sequence_selection(selection)
    parsed = await chat_json(
        load_prompt("messaging/create-campaign-account.md"),
        js_json({
            "buyer": account_name,
            "seller": js_str(seller_name or "").strip() or "Your company",
            "goal": goal,
            "sequence_selection": sel,
            "messagingStrategy": messaging.get("strategy"),
            "relevantSignals": messaging.get("relevantSignals"),
            "mergeFieldRule": "Every email body must start with Hi {{first_name}}, — never use real names; each send is 1:1. Do not reference job title, department, or seniority.",
            "note": _account_count_rule(sel, force),
        }),
        fast=True,
    )
    raw = _extract_account_sequence(parsed)
    if not raw:
        raise AppError("OpenAI did not return an account-level sequence", 502)
    return raw


def _dept_count_rule(sel: dict, force: int | None) -> str:
    tail = (
        " The goal outcome must be explicit in every email, not just the final one; do not replace it with generic stand-ins like conversation, chat, "
        "discussion, review, or set that up. Use plain business punctuation: avoid em dashes, en dashes, and ellipses; use commas, full stops, colons, "
        "or parentheses instead."
    )
    if force is not None:
        return f'CRITICAL: Each sequence MUST contain exactly {force} email steps (type "email"). Wait steps do not count. Do not return fewer than {force}.{tail}'
    return (
        f'CRITICAL: Each sequence MUST contain between {sel["min"]} and {sel["max"]} email steps inclusive (type "email" only; waits do not count). '
        f"Choose the count for THIS department from how many distinct, grounded angles its messagingStrategy and relevantSignals support — do not pad to "
        f"reach {sel['max']}, do not stop at {sel['min']} if there is more to say, and do not force every seniority to the same length.{tail}"
    )


async def generate_sequences_for_department(account_name, seller_name, goal, department, messaging, seniorities, recipients_by_seniority, selection, force=None) -> list:
    sel = normalize_sequence_selection(selection)
    recipient_context = [
        {
            "seniority": r["seniority"],
            "recipientCount": len(r["recipients"]),
            "sampleDesignations": list(dict.fromkeys(p.get("designation") for p in r["recipients"] if p.get("designation")))[:5],
        }
        for r in recipients_by_seniority
        if r["seniority"] in seniorities
    ]
    parsed = await chat_json(
        load_prompt("messaging/create-campaign.md"),
        js_json({
            "buyer": account_name,
            "seller": js_str(seller_name or "").strip() or "Your company",
            "goal": goal,
            "sequence_selection": sel,
            "department": department,
            "messagingStrategy": messaging.get("strategy"),
            "relevantSignals": messaging.get("relevantSignals"),
            "seniorities": seniorities,
            "recipientContext": recipient_context,
            "requiredSeniorities": seniorities,
            "mergeFieldRule": (
                "Every email body must start with Hi {{first_name}}, — never use real names; each send is 1:1. Never address the recipient by job title "
                "(sampleDesignations are tone-only). No meta lines about the email sequence."
            ),
            "note": f"Return exactly {len(seniorities)} campaign object(s). seniority must be one of: {' | '.join(seniorities)}. {_dept_count_rule(sel, force)}",
        }),
        fast=True,
    )
    return extract_campaign_list(parsed)


async def ensure_in_range_sequences_for_department(account_name, seller_name, goal, department, messaging, recipients_by_seniority, selection) -> dict:
    sel = normalize_sequence_selection(selection)
    target = int(math.floor((sel["min"] + sel["max"]) / 2 + 0.5))
    lst = await generate_sequences_for_department(account_name, seller_name, goal, department, messaging, SENIORITIES, recipients_by_seniority, sel)
    # One repair pass only, and only for seniorities the first batch missed (all at once).
    missing = [s for s in SENIORITIES if not sequence_fits_selection(find_campaign_for_seniority(lst, s, sel), sel)]
    if missing:
        repairs = await asyncio.gather(
            *(
                generate_sequences_for_department(account_name, seller_name, goal, department, messaging, [seniority], recipients_by_seniority, sel, target)
                for seniority in missing
            )
        )
        lst = [*(c for batch in repairs for c in batch), *lst]
    out = {}
    for seniority in SENIORITIES:
        match = find_campaign_for_seniority(lst, seniority, sel)
        if not sequence_fits_selection(match, sel):
            raise AppError(f"Could not generate a {sel['min']}-{sel['max']} email sequence for {department} / {seniority} after retries. Try Create Campaign again.", 502)
        out[seniority] = normalize_sequence(match["sequence"], f"{department}::{seniority}", sel)
    return out


async def ensure_account_level_sequence(account_name, seller_name, goal, messaging, selection) -> list:
    sel = normalize_sequence_selection(selection)
    target = int(math.floor((sel["min"] + sel["max"]) / 2 + 0.5))
    # First try, then one repair asking for the mid-range count.
    for force in (None, target):
        raw = await generate_account_level_sequence(account_name, seller_name, goal, messaging, sel, force)
        normalized = try_normalize_sequence(raw, ACCOUNT_MESSAGING_KEY, sel)
        if normalized:
            return normalized
    raise AppError(f"Could not generate a {sel['min']}-{sel['max']} email account campaign after retries. Try Create Campaign again.", 502)


def is_account_level_messaging_content(content: Any) -> bool:
    block = content.get(ACCOUNT_MESSAGING_KEY) if isinstance(content, dict) else None
    if not isinstance(block, dict):
        return False
    return bool(js_str(block.get("strategy") or "").strip() and isinstance(block.get("relevantSignals"), list) and block["relevantSignals"])


def resolve_messaging_department_block(content: Any, department: str) -> dict | None:
    if is_account_level_messaging_content(content):
        return content[ACCOUNT_MESSAGING_KEY]
    block = (content or {}).get(department) if isinstance(content, dict) else None
    return block if isinstance(block, dict) else None


def _now() -> str:
    from datetime import datetime, timezone

    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


# ---------- routes ----------


@endpoint("campaign-ai")
async def formulate_messaging(
    user: CurrentUser, account_name: str = "", goal: str = "", account_signals: list | None = None, facility_signals: list | None = None, by_department: bool = False
) -> dict:
    """Messaging strategy + relevant signals (per department, or one account-level block)."""
    g = js_str(goal or "").strip()
    if not g:
        raise AppError("Add a campaign goal before formulating messaging")
    if by_department:
        parsed = await chat_json(
            load_prompt("messaging/formulate-messaging.md").replace("{{DEPARTMENTS}}", ", ".join(DEPARTMENTS), 1),
            js_json({"account": account_name, "goal": g, "accountLevelSignals": account_signals or [], "facilityLevelSignals": facility_signals or [], "departments": DEPARTMENTS}),
        )
        return normalize_messaging(parsed)
    parsed = await chat_json(
        load_prompt("messaging/formulate-messaging-account.md"),
        js_json({"account": account_name, "goal": g, "accountLevelSignals": account_signals or [], "facilityLevelSignals": facility_signals or []}),
    )
    return normalize_account_messaging(parsed)


@endpoint("campaign-ai")
async def create_sequences(
    user: CurrentUser,
    account_name: str = "",
    goal: str = "",
    seller_name: str = "",
    messaging: dict | None = None,
    people: list | None = None,
    sequence_selection: dict | None = None,
    account_level: bool = True,
    existing_sequence: Any = None,
) -> dict:
    """Email sequences for every department x seniority (or one account-level sequence). Returns {campaigns, bundle, pairs}."""
    sel = normalize_sequence_selection(sequence_selection)
    messaging = messaging if isinstance(messaging, dict) else {}
    people = people or []
    campaigns: list = []
    if account_level:
        block = messaging.get(ACCOUNT_MESSAGING_KEY) or {}
        if not block.get("strategy") or not isinstance(block.get("relevantSignals"), list) or not block["relevantSignals"]:
            raise AppError("Formulate messaging before creating campaigns")
        recipients = [{"name": p.get("name"), "designation": p.get("designation")} for p in people if p.get("isTarget")]
        if not recipients:
            raise AppError("Add targeted people to this cohort before creating campaigns")
        sequence = await ensure_account_level_sequence(account_name, seller_name, goal, block, sel)
        campaigns.append({
            "key": f"{ACCOUNT_MESSAGING_KEY}::{ACCOUNT_MESSAGING_KEY}",
            "name": "Account",
            "department": ACCOUNT_MESSAGING_KEY,
            "seniority": ACCOUNT_MESSAGING_KEY,
            "status": "ready",
            "strategy": block["strategy"],
            "sequence": sequence,
            "totalDays": sum(n.get("days") or 0 for n in sequence if n["type"] == "wait"),
            "emailCount": _email_count(sequence),
            "recipients": recipients,
            "recipientCount": len(recipients),
            "createdAt": _now(),
        })
        return {"campaigns": campaigns, "bundle": {"default": sequence, "campaigns": campaigns}, "pairs": 1}

    for dept in DEPARTMENTS:
        if not (messaging.get(dept) or {}).get("strategy") or not isinstance((messaging.get(dept) or {}).get("relevantSignals"), list):
            raise AppError("Formulate messaging for all departments before creating campaigns")
    async def department_campaigns(dept: str) -> list[dict]:
        dm = resolve_messaging_department_block(messaging, dept)
        if not (dm or {}).get("strategy"):
            return []
        by_sen = [
            {
                "seniority": s,
                "recipients": [
                    {"name": p.get("name"), "designation": p.get("designation")}
                    for p in people
                    if p.get("isTarget") and p.get("department") == dept and p.get("seniority") == s
                ],
            }
            for s in SENIORITIES
        ]
        sequences = await ensure_in_range_sequences_for_department(account_name, seller_name, goal, dept, dm, by_sen, sel)
        out = []
        for s in SENIORITIES:
            seq = sequences[s]
            count = _email_count(seq)
            if count < sel["min"] or count > sel["max"]:
                raise AppError(f"Sequence for {dept} / {s} has {count} emails; expected {sel['min']}-{sel['max']}", 502)
            recipients = next((r["recipients"] for r in by_sen if r["seniority"] == s), [])
            out.append({
                "key": f"{dept}::{s}",
                "name": f"{dept} · {s}",
                "department": dept,
                "seniority": s,
                "status": "ready",
                "strategy": dm["strategy"],
                "sequence": seq,
                "totalDays": sum(n.get("days") or 0 for n in seq if n["type"] == "wait"),
                "emailCount": count,
                "recipients": recipients,
                "recipientCount": len(recipients),
                "createdAt": _now(),
            })
        return out

    # Every department at once.
    for batch in await asyncio.gather(*(department_campaigns(d) for d in DEPARTMENTS)):
        campaigns.extend(batch)
    default = existing_sequence["default"] if isinstance(existing_sequence, dict) and isinstance(existing_sequence.get("default"), list) else (campaigns[0]["sequence"] if campaigns else [])
    return {"campaigns": campaigns, "bundle": {"default": default, "campaigns": campaigns}, "pairs": len(DEPARTMENTS) * len(SENIORITIES)}
