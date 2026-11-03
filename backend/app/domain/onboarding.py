"""Setup wizard model steps: vendor offerings (1), fit profile (2), ICP recommendations (3).

Port of frontend/src/services/onboarding/{responses,research,fit,icpRecommend,util}.js.
Steps 3-4 ranking uses the Qualify pipeline (app/domain/icp_pipeline.py).
"""

from __future__ import annotations

import asyncio
import json
import re
import time
from functools import lru_cache
from pathlib import Path
from urllib.parse import urlparse

from app.ai.openai_client import OpenAIError, create_chat_completion, create_response, default_model, get_assistant_content
from app.ai.prompts import load_prompt
from app.core.auth import CurrentUser
from app.core.endpoint import endpoint
from app.core.errors import AppError
from app.core.jsutil import js_str
from app.core.jobs import report_progress

RETRYABLE = {429, 500, 502, 503, 504}
AXES = {"operation", "scale", "trigger", "vertical", "workflow"}
MAX_ICP_SEGMENTS = 3
LINE_SOURCE = {"published", "derived"}


@lru_cache
def schemas() -> dict:
    return json.loads((Path(__file__).resolve().parent.parent / "data" / "onboarding_schemas.json").read_text())


# ---------- util.js ----------


def host_of(value) -> str:
    raw = js_str(value or "").strip().lower()
    if not raw:
        return ""
    try:
        parsed = urlparse(raw if "://" in raw else f"https://{raw}")
        if parsed.hostname:
            return re.sub(r"^www\.", "", parsed.hostname)
    except ValueError:
        pass
    return re.sub(r"^www\.", "", re.sub(r"^https?://", "", raw)).split("/")[0]


def fill_prompt(template: str, values: dict) -> str:
    out = template
    for k, v in values.items():
        out = out.replace("{{" + k + "}}", v)
    return out


def clean_offering_text(value) -> str:
    t = re.sub(r"\s*\(\[[^\]]*\]\([^)]*\)(?:,\s*\[[^\]]*\]\([^)]*\))*\)", "", js_str(value or ""))
    return re.sub(r"[ \t]{2,}", " ", t).strip()


def clean_line(value) -> str:
    t = clean_offering_text(value).replace("\r\n", "\n")
    return re.sub(r"^[-•]\s*", "", re.sub(r"\s+", " ", t)).strip()


def as_text(items) -> str:
    out = []
    for r in items or []:
        v = js_str((r.get("line") if isinstance(r, dict) else None) or r or "").strip()
        if v:
            out.append(v)
    return "\n".join(out)


def citation_lines(citations) -> str:
    lst = citations if isinstance(citations, list) else []
    if not lst:
        return "(none)"
    return "\n".join(f"- {c}" if isinstance(c, str) else f"- {(c or {}).get('url') or c}" for c in lst)


def proof_lines(points) -> str:
    if not isinstance(points, list) or not points:
        return "(none)"
    out = []
    for p in points:
        customer = js_str(p.get("customer") or "").strip() or "Unknown customer"
        result = js_str(p.get("result") or "").strip() or "no result recorded"
        url = js_str(p.get("url") or "").strip()
        out.append(f"- {customer}: {result}{f' ({url})' if url else ''}")
    return "\n".join(out)


def sibling_lines(siblings, exclude_name) -> str:
    names = [js_str(n or "").strip() for n in siblings or []]
    names = [n for n in names if n and n != exclude_name]
    return "\n".join(f"- {n}" for n in names) if names else "(none)"


# ---------- responses.js ----------


def _collect_text(payload: dict) -> str:
    if isinstance(payload.get("output_text"), str) and payload["output_text"]:
        return payload["output_text"]
    parts = []
    for item in payload.get("output") or []:
        if item.get("type") == "message":
            for part in item.get("content") or []:
                parts.append(part.get("text") or "")
    return "".join(parts)


def _count_searches(payload: dict) -> int:
    return sum(1 for item in payload.get("output") or [] if item.get("type") == "web_search_call")


async def research_json(prompt: str, schema: dict | None = None, max_searches: int = 8, retries: int = 1) -> dict:
    """OpenAI Responses API with web_search."""
    model = default_model()
    body: dict = {"model": model, "input": prompt, "tools": [{"type": "web_search"}], "max_tool_calls": max_searches}
    if schema:
        body["text"] = {"format": {"type": "json_schema", "name": "research", "strict": True, "schema": schema}}
    last: Exception | None = None
    for attempt in range(retries + 1):
        try:
            payload = await create_response(body)
            raw = _collect_text(payload)
            if not raw:
                raise AppError("Model returned an empty response", 502)
            data = raw
            if schema:
                try:
                    data = json.loads(raw)
                except ValueError as err:
                    raise AppError(f"Model returned non-JSON: {raw[:200]}", 502) from err
            return {"data": data, "searches": _count_searches(payload), "model": model}
        except (OpenAIError, AppError) as err:
            last = err
            status = getattr(err, "status", None) or getattr(err, "status_code", None)
            if status not in RETRYABLE or attempt >= retries:
                raise
            await asyncio.sleep(1.5 * 2**attempt)
    raise last or AppError("Research failed", 502)


# ---------- research.js (step 1) ----------


def _normalize_offering(o: dict) -> dict:
    return {
        **o,
        "name": clean_offering_text(o.get("name")),
        "description": clean_offering_text(o.get("description")),
        "why": clean_offering_text(o.get("why")),
        "citations": [js_str(u or "").strip() for u in o.get("citations") or [] if js_str(u or "").strip()],
        "proof_points": [
            {"customer": clean_offering_text(p.get("customer")), "result": clean_offering_text(p.get("result")), "url": js_str(p.get("url") or "").strip()}
            for p in o.get("proof_points") or []
        ],
    }


@endpoint("onboarding")
async def research_vendor(user: CurrentUser, domain: str = "", company_name: str = "") -> dict:
    """Step 1: find the vendor's offerings with web search."""
    host = host_of(domain)
    if not host:
        raise AppError("Enter a domain first.")
    report_progress(phase="researching", detail="searching vendor offerings…")
    started = time.time()
    prompt = fill_prompt(load_prompt("onboarding/find-offerings.md"), {"VENDOR_NAME": js_str(company_name or "").strip() or host, "VENDOR_DOMAIN": host})
    res = await research_json(prompt, schemas()["OFFERINGS_SCHEMA"], 8, 1)
    data = res["data"] if isinstance(res["data"], dict) else {}
    offerings = [o for o in (_normalize_offering(o) for o in data.get("offerings") or []) if o["name"]]
    return {
        "domain": host,
        "vendor": js_str(company_name or "").strip(),
        "mode": "agent",
        "offerings": offerings,
        "stats": {"searches": res["searches"], "returned": len(offerings)},
        "error": None if offerings else (clean_offering_text(data.get("note")) or "No offerings found"),
        "note": clean_offering_text(data.get("note")),
        "elapsedMs": int((time.time() - started) * 1000),
        "model": res["model"],
    }


# ---------- fit.js (step 2) ----------


def _normalize_criteria(items) -> list[dict]:
    out = []
    for r in items or []:
        row = {
            "line": clean_line(r.get("line")),
            "source": r.get("source") if r.get("source") in LINE_SOURCE else "derived",
            "why": clean_offering_text(r.get("why")),
            "url": js_str(r.get("url") or "").strip(),
        }
        if row["line"]:
            out.append(row)
    return out


@endpoint("onboarding")
async def build_fit_profile(user: CurrentUser, domain: str = "", vendor: str = "", offering: dict | None = None, siblings: list | None = None) -> dict:
    """Step 2: good-fit / bad-fit lines for one offering."""
    offering = offering or {}
    host = host_of(domain or offering.get("source_url") or vendor)
    if not host:
        raise AppError("Enter a domain first.")
    if not offering.get("name") and not offering.get("title"):
        raise AppError("Pick an offering first.")
    name = js_str(offering.get("name") or offering.get("title") or "").strip()
    report_progress(phase="researching", detail=f"fit profile for {name}")
    started = time.time()
    prompt = fill_prompt(
        load_prompt("onboarding/fit-profile.md"),
        {
            "VENDOR_NAME": js_str(vendor or "").strip() or host,
            "VENDOR_DOMAIN": host,
            "OFFERING_NAME": name,
            "SOURCE_URL": js_str(offering.get("source_url") or "").strip(),
            "OFFERING_DESCRIPTION": js_str(offering.get("description") or "").strip() or "(none)",
            "EXISTING_CITATIONS": citation_lines(offering.get("citations")),
            "EXISTING_PROOF_POINTS": proof_lines(offering.get("proof_points")),
            "SIBLING_OFFERINGS": sibling_lines(siblings, name),
        },
    )
    res = await research_json(prompt, schemas()["FIT_SCHEMA"], 6, 1)
    data = res["data"] if isinstance(res["data"], dict) else {}
    good, bad = _normalize_criteria(data.get("goodFit")), _normalize_criteria(data.get("badFit"))
    return {
        "domain": host,
        "vendor": js_str(vendor or "").strip(),
        "mode": "agent",
        "name": clean_offering_text(data.get("name")) or name,
        "description": js_str(offering.get("description") or "").strip(),
        "source_url": js_str(offering.get("source_url") or "").strip(),
        "goodFit": good,
        "badFit": bad,
        "goodFitText": as_text(good),
        "badFitText": as_text(bad),
        "stats": {"searches": res["searches"], "goodFit": len(good), "badFit": len(bad)},
        "error": None if good or bad else (clean_offering_text(data.get("note")) or "No fit lines returned"),
        "note": clean_offering_text(data.get("note")),
        "elapsedMs": int((time.time() - started) * 1000),
        "model": res["model"],
    }


# ---------- icpRecommend.js (step 3) ----------


def _clean(value) -> str:
    return re.sub(r"\s+", " ", js_str(value or "")).strip()


def _block(value, fallback: str = "(none)") -> str:
    v = js_str(value or "").strip()
    return v or fallback


def _proof_block(profile: dict) -> str:
    points = profile.get("proof_points") or profile.get("proofPoints") or []
    if not isinstance(points, list) or not points:
        return "(none)"
    return "\n".join(
        f"- {js_str(p.get('customer') or '').strip() or 'Unknown customer'}: {js_str(p.get('result') or '').strip() or 'no result recorded'}" for p in points
    )


def _normalize_segments(items) -> list[dict]:
    out = []
    for i, r in enumerate(items or []):
        rank = r.get("rank")
        row = {
            "rank": rank if isinstance(rank, int) and not isinstance(rank, bool) and rank > 0 else i + 1,
            "name": _clean(r.get("name")),
            "axis": r.get("axis") if r.get("axis") in AXES else "operation",
            "criteria": _clean(r.get("criteria")),
            "why": _clean(r.get("why")),
        }
        if row["name"] and row["criteria"]:
            out.append(row)
    out.sort(key=lambda r: r["rank"])
    return [{**r, "rank": i + 1} for i, r in enumerate(out[:MAX_ICP_SEGMENTS])]


@endpoint("onboarding")
async def recommend_icp_from_profile(user: CurrentUser, fit_profile: dict | None = None) -> dict:
    """Step 3: up to three ideal facility profiles from the fit profile (one model call)."""
    fp = fit_profile or {}
    report_progress(phase="researching", detail=f"Ideal facility profiles for {js_str(fp.get('name') or 'offering').strip()}")
    prompt = fill_prompt(
        load_prompt("onboarding/icp-recommendations.md"),
        {
            "VENDOR_NAME": fp.get("vendor") or fp.get("domain") or "",
            "VENDOR_DOMAIN": fp.get("domain") or "",
            "OFFERING_NAME": fp.get("name") or "",
            "OFFERING_DESCRIPTION": _block(fp.get("description")),
            "GOOD_FIT": _block(fp.get("goodFitText")),
            "BAD_FIT": _block(fp.get("badFitText")),
            "PROOF_POINTS": _proof_block(fp),
        },
    )
    payload = await create_chat_completion(
        {"model": default_model(), "response_format": {"type": "json_object"}, "messages": [{"role": "user", "content": prompt}]}
    )
    content = get_assistant_content(payload)
    try:
        data = json.loads(content)
    except ValueError as err:
        raise AppError(f"Model returned non-JSON: {js_str(content)[:200]}", 502) from err
    data = data if isinstance(data, dict) else {}
    segments = _normalize_segments(data.get("segments"))
    if not segments:
        return {"error": _clean(data.get("note")) or "No ideal facility profiles returned", "segments": [], "note": _clean(data.get("note"))}
    return {"segments": segments, "note": _clean(data.get("note")), "name": _clean(data.get("name")) or fp.get("name") or ""}
