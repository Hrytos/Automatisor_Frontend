"""Qualify: clarify criteria, settle conflicts, rank team facilities.

Port of the model-calling parts of frontend/src/services/icpPipeline.js and
lib/icpFlatten.js. The browser keeps the pure helpers (answer collection, logging shape,
UI rows) and passes the corpus back on each step, as before.
"""

from __future__ import annotations

import asyncio
import json
import re
from typing import Any

from app.ai.openai_client import create_chat_completion, default_model, get_assistant_content
from app.ai.prompts import load_prompt
from app.core.auth import CurrentUser
from app.core.endpoint import endpoint
from app.core.jobs import report_progress
from app.core.jsutil import js_number, js_str
from app.domain.icp_segments import list_accounts_for_icp_matching
from app.domain.team_research import list_team_research_site_map

FREE_TEXT_OPTION = {"label": "Something else — type your own answer", "freeText": True}
HIGH_AT = 0.8
MEDIUM_AT = 0.4
CHUNK_SIZE = 15
RANK_CONCURRENCY = 2


def fill(template: str, values: dict) -> str:
    out = template
    for key, value in values.items():
        out = out.replace("{{" + key + "}}", value)
    return out


async def complete_json(prompt: str) -> Any:
    payload = await create_chat_completion(
        {"model": default_model(), "response_format": {"type": "json_object"}, "messages": [{"role": "user", "content": prompt}]}
    )
    content = get_assistant_content(payload)
    try:
        return json.loads(content)
    except ValueError as err:
        raise ValueError(f"Model returned non-JSON: {js_str(content)[:200]}") from err


# ---------- lib/icpFlatten.js ----------


def _join(*parts) -> str:
    return " › ".join(js_str(p) for p in parts if p)


def _push(out: list, fact: dict) -> None:
    value = "" if fact.get("value") is None else js_str(fact["value"]).strip()
    if not value:
        return
    out.append(
        {
            "section": fact.get("section") or "",
            "path": fact.get("path") or "",
            "label": fact.get("label") or "",
            "value": value,
            "description": ("" if fact.get("description") is None else js_str(fact["description"])).strip(),
        }
    )


def _flatten_item(out: list, item: dict, ctx: dict) -> None:
    label = _join(ctx.get("label"), item.get("title") or item.get("id"))
    item_id = ctx.get("itemId") or item.get("id") or ""
    sid = ctx.get("sectionId")
    kind = item.get("table_type")
    if kind == "group":
        for t in item.get("tables") or []:
            _flatten_item(out, t, {**ctx, "label": label, "itemId": item_id})
    elif kind == "operational_snapshot":
        for op in item.get("operations") or []:
            op_label = _join(label, op.get("operation"))
            op_key = re.sub(r"^_|_$", "", re.sub(r"[^a-z0-9]+", "_", js_str(op.get("operation") or "").lower()))
            for f in op.get("fields") or []:
                _push(out, {"section": op_label, "path": f"{sid}.{item_id}.{op_key}.{f.get('field') or ''}", "label": f.get("label") or f.get("field"),
                            "value": f.get("value"), "description": f.get("description")})
    elif kind == "records":
        columns = item.get("columns") or []
        for record in item.get("records") or []:
            cells = record.get("cells") or {}
            first = (columns[0] if columns else {}).get("field")
            fc = cells.get(first) if first else None
            row_name = fc["value"] if fc and fc.get("value") else f"Row {js_str(record['row']) if record.get('row') is not None else ''}"
            row_label = _join(label, js_str(row_name)[:80])
            for col in columns:
                cell = cells.get(col.get("field"))
                if not cell:
                    continue
                _push(out, {"section": row_label, "path": f"{sid}.{item_id}.{col.get('field')}", "label": cell.get("label") or col.get("label") or col.get("field"),
                            "value": cell.get("value"), "description": cell.get("description")})
    else:
        for row in item.get("rows") or []:
            _push(out, {"section": label, "path": f"{sid}.{item_id}.{row.get('field') or ''}", "label": row.get("label") or row.get("field"),
                        "value": row.get("value"), "description": row.get("description")})
        for t in item.get("tables") or []:
            _flatten_item(out, t, {**ctx, "label": label, "itemId": item_id})


def flatten_tier(tier: Any) -> list[dict]:
    if not isinstance(tier, dict):
        return []
    out: list = []
    for section in tier.get("sections") or []:
        sid = section.get("section_id") or ""
        for item in section.get("items") or []:
            _flatten_item(out, item, {"sectionId": sid, "label": section.get("section_title") or sid or "", "itemId": item.get("id")})
    return out


def flatten_context_column(raw: Any) -> list[dict]:
    col = raw if isinstance(raw, dict) else {}
    high = flatten_tier(col["high"] if col.get("high") is not None else col.get("report_context_high", {}))
    all_ = flatten_tier(col["all"] if col.get("all") is not None else col.get("report_context_all", {}))
    seen, out = set(), []
    for tier, facts in (("high", high), ("all", all_)):
        for f in facts:
            key = f"{f['path']}|{f['value']}"
            if key in seen:
                continue
            seen.add(key)
            out.append({**f, "tier": tier})
    return out


# ---------- corpus ----------


def _facts_from(column: Any) -> list[dict]:
    return [
        {"section": f["section"], "label": f["label"], "text": f["description"].strip()}
        for f in flatten_context_column(column)
        if (f.get("description") or "").strip()
    ]


def _render_block(unit: dict, header: str, tag: str) -> str:
    return "\n".join([header, *(f"  {tag} | {f['section']} | {f['label']}: {f['text']}" for f in unit.get("facts") or [])])


def render_account(account: dict) -> str:
    blocks = [_render_block(account, f"ACCOUNT-LEVEL RESEARCH: {account.get('name')}", f"[ACCOUNT {account.get('name')}]")]
    for s in account.get("sites") or []:
        label = s.get("address") or s.get("siteId")
        blocks.append(_render_block(s, f"SITE-LEVEL RESEARCH: {label}", f"[SITE {label}]"))
    return "\n\n".join(blocks)


def render_corpus(data: dict) -> str:
    return "\n\n".join(render_account(a) for a in data.get("accounts") or [])


async def load_team_corpus_db(user: CurrentUser, team_id: str) -> dict:
    portfolio, by_site = await asyncio.gather(list_accounts_for_icp_matching(user, team_id), list_team_research_site_map(user.db, team_id))
    accounts, sites = [], []
    for account in portfolio:
        account_facts: list = []
        account_sites: list = []
        for fac in account.get("facilities") or []:
            sid = str(fac.get("key") or "").strip()
            research = by_site.get(sid) if sid else None
            if not research:
                continue
            if not account_facts:
                account_facts.extend(_facts_from(research.get("account_level_context")))
            site_facts = _facts_from(research.get("site_level_context"))
            if not site_facts:
                continue
            site = {"siteId": sid, "accountId": account["id"], "address": research.get("site_address") or fac.get("address") or "",
                    "accountName": account.get("name"), "facts": site_facts, "account": account}
            account_sites.append(site)
            sites.append(site)
        if account_sites:
            accounts.append({"accountId": account["id"], "name": account.get("name"), "facts": account_facts, "sites": account_sites, "portfolio": account})
    return {"accounts": accounts, "sites": sites}


def normalize_questions(raw: Any) -> list[dict]:
    qs = raw.get("questions") if isinstance(raw, dict) and isinstance(raw.get("questions"), list) else []
    out = []
    for i, q in enumerate(qs[:4]):
        q = q if isinstance(q, dict) else {}
        options = [{"label": js_str(o["label"]).strip()} for o in (q.get("options") or [])[:4] if isinstance(o, dict) and o.get("label")]
        question = {
            "id": q.get("id") or f"q{i + 1}",
            "question": js_str(q.get("question") or "").strip(),
            "grounding": js_str(q.get("grounding") or "").strip(),
            "options": [*options, dict(FREE_TEXT_OPTION)],
        }
        if question["question"] and len(question["options"]) > 1:
            out.append(question)
    return out


def render_clarifications(answers: list | None) -> str:
    return "\n\n".join(f"Q: {a.get('question')}\nA: {a.get('answer')}" for a in answers or [])


async def find_ambiguity_db(criteria: str, data: dict) -> dict:
    raw = await complete_json(
        fill(load_prompt("icp/ambiguity.md"), {
            "CRITERIA": str(criteria or "").strip(),
            "CORPUS": render_corpus(data),
            "SITE_COUNT": str(len(data.get("sites") or [])),
            "ACCOUNT_COUNT": str(len(data.get("accounts") or [])),
        })
    )
    questions = normalize_questions(raw)
    return {
        "ambiguous": isinstance(raw, dict) and raw.get("ambiguous") is True and len(questions) > 0,
        "reading": js_str((raw or {}).get("reading") or "").strip() if isinstance(raw, dict) else "",
        "questions": questions,
        "sites": len(data.get("sites") or []),
        "accounts": len(data.get("accounts") or []),
    }


SHARED_WORDS = set(
    "the and or of to in on for at by is are be that this it with as from only any all both when which must may not no yes but its can does each "
    "even has have site sites answer answers qualify qualifies qualifying qualified evidence level report reports account criteria criterion".split()
)


def _distinctive_words(value: Any) -> list[str]:
    words = re.findall(r"[a-z0-9]+", js_str(value or "").lower())
    return [w for w in dict.fromkeys(words) if len(w) > 2 and w not in SHARED_WORDS]


def _implicated_by(answer_text: Any, explanation: str) -> bool:
    words = _distinctive_words(answer_text)
    if len(words) < 2:
        return True
    hay = f" {js_str(explanation or '').lower()} "
    hits = sum(1 for w in words if w in hay)
    return hits >= 2 and hits / len(words) >= 0.4


def _normalize_colliding(raw: Any, count: int) -> list[int]:
    nums = []
    for n in raw if isinstance(raw, list) else []:
        v = js_number(n)
        if v == v and float(v).is_integer() and 1 <= v <= count:
            nums.append(int(v) - 1)
    return sorted(set(nums))


async def find_answer_conflicts_db(criteria: str, answers: list | None) -> dict:
    if not answers:
        return {"conflict": False, "why": "", "collidingIndexes": [], "questions": []}
    try:
        raw = await complete_json(fill(load_prompt("icp/conflicts.md"), {"CRITERIA": str(criteria or "").strip(), "QA": render_clarifications(answers)}))
        questions = normalize_questions(raw)[:1]
        claimed = _normalize_colliding((raw or {}).get("colliding_answer_numbers") if isinstance(raw, dict) else None, len(answers))
        why = js_str((raw or {}).get("why") or "").strip() if isinstance(raw, dict) else ""
        explanation = f"{why} {(questions[0].get('grounding') if questions else '') or ''}"
        verified = [i for i in claimed if _implicated_by((answers[i] if i < len(answers) else {}).get("answer"), explanation)]
        colliding = verified if len(verified) >= 2 else claimed
        conflict = isinstance(raw, dict) and raw.get("conflict") is True and len(questions) > 0 and len(colliding) >= 2
        return {"conflict": conflict, "why": why, "collidingIndexes": colliding if conflict else [], "questions": questions if conflict else []}
    except Exception as err:  # noqa: BLE001
        import logging

        logging.getLogger(__name__).error("[icp] conflict check failed: %s", err)
        return {"conflict": False, "why": "", "collidingIndexes": [], "questions": [], "failed": True}


async def synthesize_criteria_db(criteria: str, answers: list | None) -> dict:
    t = str(criteria or "").strip()
    if not answers:
        return {"resolved": t, "assumptions": []}
    try:
        raw = await complete_json(fill(load_prompt("icp/synthesize.md"), {"CRITERIA": t, "QA": render_clarifications(answers)}))
        raw = raw if isinstance(raw, dict) else {}
        assumptions = [js_str(x).strip() for x in raw.get("assumptions") or [] if js_str(x).strip()] if isinstance(raw.get("assumptions"), list) else []
        return {"resolved": js_str(raw.get("resolved") or "").strip() or t, "assumptions": assumptions}
    except Exception as err:  # noqa: BLE001
        import logging

        logging.getLogger(__name__).error("[icp] synthesize fallback: %s", err)
        return {"resolved": t, "assumptions": [], "failed": True}


# ---------- ranking ----------


def band_for(score: float) -> str:
    return "High" if score >= HIGH_AT else "Medium" if score >= MEDIUM_AT else "Low"


def _read_score(raw: Any) -> float | None:
    if isinstance(raw, str) and not raw.strip():
        return None
    n = js_number(raw) if isinstance(raw, str) else raw
    if not isinstance(n, (int, float)) or isinstance(n, bool) or n != n or n in (float("inf"), float("-inf")) or n < 0 or n > 1:
        return None
    return round(n * 20) / 20


def _match_site(sites: list, label: Any) -> dict | None:
    wanted = js_str(label or "").lower().strip()
    if not wanted:
        return None
    for s in sites:
        if (s.get("address") or "").lower().strip() == wanted:
            return s
    for s in sites:
        addr = (s.get("address") or "").lower()
        if addr and (wanted in addr or addr in wanted):
            return s
    return None


def _to_rank_row(entry: dict, site: dict) -> dict | None:
    evidence = js_str((entry or {}).get("evidence") or "").strip()
    if "?" in evidence:
        return None
    score = _read_score((entry or {}).get("score"))
    if score is None:
        return None
    return {"siteId": site["siteId"], "accountName": site.get("accountName"), "address": site.get("address"), "score": score,
            "confidence": band_for(score), "evidence": evidence, "account": site.get("account")}


def _unranked(site: dict, reason: str) -> dict:
    return {"siteId": site["siteId"], "accountName": site.get("accountName"), "address": site.get("address"), "score": None,
            "confidence": "Unranked", "evidence": reason, "unranked": True, "account": site.get("account")}


def _locality_key(site: dict) -> str:
    parts = [p.strip() for p in js_str(site.get("address") or "").lower().split(",")]
    street = parts[0] if parts else ""
    city = parts[1] if len(parts) > 1 else ""
    state = re.sub(r"\s*\d{5}(-\d{4})?\s*$", "", parts[2] if len(parts) > 2 else "").strip()
    street_name = re.sub(r"^(n|s|e|w|ne|nw|se|sw)\.?\s+", "", re.sub(r"^\d+\s*", "", street))
    return f"{state}|{city}|{street_name}|{street}"


def _locality_groups(sites: list) -> list[list]:
    groups: dict[str, list] = {}
    for s in sites:
        groups.setdefault("|".join(_locality_key(s).split("|")[:3]), []).append(s)
    return sorted(groups.values(), key=lambda g: -len(g))


def _batches(accounts: list) -> list[dict]:
    out = []
    for account in accounts:
        if len(account["sites"]) <= CHUNK_SIZE:
            out.append({"account": account, "sites": account["sites"]})
            continue
        current: list = []

        def flush():
            nonlocal current
            if current:
                out.append({"account": account, "sites": current})
            current = []

        for group in _locality_groups(account["sites"]):
            for i in range(0, len(group), CHUNK_SIZE):
                chunk = group[i : i + CHUNK_SIZE]
                if current and len(current) + len(chunk) > CHUNK_SIZE:
                    flush()
                current.extend(chunk)
                if len(current) >= CHUNK_SIZE:
                    flush()
        flush()
    return sorted(out, key=lambda b: -len(b["sites"]))


async def _rank_once(account: dict, sites: list, resolved: str) -> dict:
    prompt = fill(load_prompt("icp/rank.md"), {
        "CRITERIA": resolved,
        "ACCOUNT_NAME": js_str(account.get("name")),
        "SITE_COUNT": str(len(sites)),
        "ACCOUNT": render_account({**account, "sites": sites}),
    })
    try:
        raw = await complete_json(prompt)
        entries = raw.get("sites") if isinstance(raw, dict) and isinstance(raw.get("sites"), list) else []
    except Exception as err:  # noqa: BLE001
        return {"failed": str(err), "rows": [], "missing": sites}
    seen, rows_ = set(), []
    for entry in entries:
        site = _match_site(sites, (entry or {}).get("site") if isinstance(entry, dict) else None)
        if not site or site["siteId"] in seen:
            continue
        row = _to_rank_row(entry, site)
        if not row:
            continue
        seen.add(site["siteId"])
        rows_.append(row)
    return {"failed": None, "rows": rows_, "missing": [s for s in sites if s["siteId"] not in seen]}


async def _rank_chunk(account: dict, sites: list, resolved: str) -> list:
    out: list = []
    outstanding = sites
    for _ in range(2):
        result = await _rank_once(account, outstanding, resolved)
        if result["failed"]:
            return [*out, *(_unranked(s, result["failed"]) for s in outstanding)]
        out.extend(result["rows"])
        outstanding = result["missing"]
        if not outstanding:
            return out
    sem = asyncio.Semaphore(RANK_CONCURRENCY)

    async def solo(site):
        async with sem:
            r = await _rank_once(account, [site], resolved)
            if r["failed"]:
                return _unranked(site, r["failed"])
            if r["rows"]:
                return r["rows"][0]
            return _unranked(site, "No usable answer, even when this site was the only one asked about.")

    return [*out, *(await asyncio.gather(*(solo(s) for s in outstanding)))]


async def rank_by_account_db(resolved: str, data: dict) -> dict:
    units = _batches(data.get("accounts") or [])
    done = 0
    sem = asyncio.Semaphore(RANK_CONCURRENCY)

    async def run(unit):
        nonlocal done
        async with sem:
            primary = unit["sites"][0] if unit["sites"] else {}
            report_progress(done=done, total=len(units), account=unit["account"].get("name"), address=primary.get("address") or "", sites=len(unit["sites"]))
            rows_ = await _rank_chunk(unit["account"], unit["sites"], resolved)
            done += 1
            return rows_

    results = [r for chunk in await asyncio.gather(*(run(u) for u in units)) for r in chunk]

    def key(r):
        if r["score"] is None:
            return (True, 0, 0)
        return (False, -r["score"], -len(r.get("evidence") or ""))

    results.sort(key=key)
    return {"results": results, "missing": sum(1 for r in results if r.get("unranked"))}


# ---------- routes ----------


@endpoint("icp-pipeline")
async def load_corpus(user: CurrentUser, team_id: str) -> dict:
    return await load_team_corpus_db(user, team_id)


@endpoint("icp-pipeline")
async def find_ambiguity(user: CurrentUser, criteria: str = "", data: dict | None = None, team_id: str | None = None) -> dict:
    corpus = data if isinstance(data, dict) else await load_team_corpus_db(user, team_id or "")
    return await find_ambiguity_db(criteria, corpus)


@endpoint("icp-pipeline")
async def find_answer_conflicts(user: CurrentUser, criteria: str = "", answers: list | None = None) -> dict:
    return await find_answer_conflicts_db(criteria, answers)


@endpoint("icp-pipeline")
async def synthesize_criteria(user: CurrentUser, criteria: str = "", answers: list | None = None) -> dict:
    return await synthesize_criteria_db(criteria, answers)


@endpoint("icp-pipeline")
async def rank_by_account(user: CurrentUser, resolved: str = "", data: dict | None = None, team_id: str | None = None) -> dict:
    """Progress {done,total,account,address,sites} is reported on the job."""
    corpus = data if isinstance(data, dict) else await load_team_corpus_db(user, team_id or "")
    return await rank_by_account_db(resolved, corpus)
