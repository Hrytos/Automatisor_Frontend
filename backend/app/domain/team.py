"""Team-level settings: setup completion, notes, solution profile.

Port of frontend/src/lib/teamOnboarding.js, api/notes.js, api/solution.js, api/onboarding.js.
"""

from __future__ import annotations

import json
import re
import time
from datetime import datetime, timezone
from typing import Any

from app.core.auth import CurrentUser
from app.core.db import APIError, maybe_one, one, rows, rpc
from app.core.endpoint import endpoint
from app.core.errors import AppError
from app.domain.plans import assert_can_save_solution_count, fetch_team_onboarding_complete
from app.domain.users import require_abm_user


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


# ---------- teamOnboarding.js ----------


@endpoint("team", name="fetch-team-onboarding-complete")
async def fetch_team_onboarding_complete_route(user: CurrentUser, team_id: str) -> bool | None:
    return await fetch_team_onboarding_complete(user.db, team_id)


@endpoint("team")
async def mark_team_onboarding_complete(user: CurrentUser, team_id: str) -> None:
    tid = str(team_id or "").strip()
    if not tid:
        raise AppError("No active team to complete onboarding.")
    try:
        await rpc(user.db, "complete_team_onboarding", {"p_team_id": tid})
        return None
    except APIError as err:
        if not re.search(r"Could not find the function|schema cache", err.message or "", re.I):
            raise AppError(f"Failed to complete team onboarding: {err.message}") from err
    try:
        await rows(user.db.from_("automatisor_team").update({"onboarding_complete": True}, returning="minimal").eq("team_id", tid))
    except APIError as err:
        raise AppError(f"Failed to complete team onboarding: {err.message}") from err
    return None


# ---------- notes.js ----------


def _as_notes(raw: Any) -> list:
    if isinstance(raw, list):
        return raw
    if isinstance(raw, str) and raw.strip():
        try:
            parsed = json.loads(raw)
        except ValueError:
            return []
        return parsed if isinstance(parsed, list) else []
    return []


async def _load_team_notes(user: CurrentUser, team_id: str) -> list:
    try:
        data = await one(user.db.from_("automatisor_team").select("note").eq("team_id", team_id))
    except APIError as err:
        raise AppError(f"Failed to load notes: {err.message}") from err
    return _as_notes((data or {}).get("note"))


async def _persist_notes(user: CurrentUser, team_id: str, notes: list) -> None:
    await rows(user.db.from_("automatisor_team").update({"note": notes, "updated_at": now_iso()}, returning="minimal").eq("team_id", team_id))


@endpoint("notes")
async def list_notes(user: CurrentUser, team_id: str, account_id: str | None = None) -> list:
    """Per-account notes stored on automatisor_team.note (jsonb array)."""
    if not account_id:
        return []
    return [n for n in await _load_team_notes(user, team_id) if n.get("accountId") == account_id]


@endpoint("notes")
async def create_note(user: CurrentUser, team_id: str, account_id: str, title: str | None = None, text: str | None = None) -> dict:
    notes = await _load_team_notes(user, team_id)
    note = {
        "key": str(int(time.time() * 1000)),
        "accountId": account_id,
        "title": title or "Untitled note",
        "date": now_iso(),
        "text": text or "",
    }
    await _persist_notes(user, team_id, [note, *notes])
    return note


@endpoint("notes")
async def update_note(user: CurrentUser, team_id: str, account_id: str, note_key: str, patch: dict | None = None) -> None:
    notes = await _load_team_notes(user, team_id)
    await _persist_notes(
        user,
        team_id,
        [{**n, **(patch or {})} if n.get("key") == note_key and n.get("accountId") == account_id else n for n in notes],
    )


@endpoint("notes")
async def delete_note(user: CurrentUser, team_id: str, account_id: str, note_key: str) -> None:
    notes = await _load_team_notes(user, team_id)
    await _persist_notes(user, team_id, [n for n in notes if not (n.get("key") == note_key and n.get("accountId") == account_id)])


@endpoint("notes")
async def delete_account_notes(user: CurrentUser, team_id: str, account_id: str | None = None) -> None:
    if not account_id:
        return None
    notes = await _load_team_notes(user, team_id)
    await _persist_notes(user, team_id, [n for n in notes if n.get("accountId") != account_id])


# ---------- solution.js ----------

DEFAULT_SOLUTIONS = [{"key": 1, "name": "", "description": "", "goodFit": "", "badFit": ""}]


def _text(value: Any) -> str:
    if value is None:
        return ""
    return value.strip() if isinstance(value, str) else str(value).strip()


def _js_str(value: Any) -> str:
    """String(value) as JavaScript would print it for plain JSON values."""
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, (dict, list)):
        return "[object Object]" if isinstance(value, dict) else ",".join(_js_str(v) for v in value)
    return "" if value is None else str(value)


def parse_solution_payload(raw: Any) -> dict:
    if not raw:
        return {"solutions": [dict(s) for s in DEFAULT_SOLUTIONS]}
    if isinstance(raw, dict):
        sols = raw.get("solutions")
        if isinstance(sols, list) and sols:
            return {
                "solutions": [
                    {
                        "key": s.get("key") if s.get("key") is not None else i + 1,
                        "name": s.get("name") if s.get("name") is not None else "",
                        "description": s.get("description") if s.get("description") is not None else "",
                        "goodFit": s.get("goodFit") if s.get("goodFit") is not None else "",
                        "badFit": s.get("badFit") if s.get("badFit") is not None else "",
                    }
                    for i, s in enumerate(sols)
                ]
            }
    text = _js_str(raw).strip()
    if not text:
        return {"solutions": [dict(s) for s in DEFAULT_SOLUTIONS]}
    try:
        parsed = json.loads(text)
    except ValueError:
        return {"solutions": [{"key": 1, "name": "", "description": text, "goodFit": "", "badFit": ""}]}
    return parse_solution_payload(parsed)


def format_solution_for_prompt(raw: Any) -> str:
    sols = parse_solution_payload(raw)["solutions"]
    parts = []
    for index, s in enumerate(sols):
        fallback = f"Solution {index + 1}" if len(sols) > 1 else "Solution"
        label = _text(s.get("name")) or fallback
        blocks = []
        if _text(s.get("description")):
            blocks.append(_text(s.get("description")))
        if _text(s.get("goodFit")):
            blocks.append(f"Good fit: {_text(s.get('goodFit'))}")
        if _text(s.get("badFit")):
            blocks.append(f"Bad fit: {_text(s.get('badFit'))}")
        if blocks:
            parts.append(f"{label}\n" + "\n".join(blocks))
    return "\n\n".join(parts).strip()


def is_solution_usable(solution: dict | None) -> bool:
    s = solution or {}
    return bool(_text(s.get("description")) and _text(s.get("goodFit")) and _text(s.get("badFit")))


def has_usable_solution(solutions: list | None) -> bool:
    return any(is_solution_usable(s) for s in solutions or [])


async def load_solution_row(db, team_id: str) -> dict:
    try:
        data = await one(db.from_("automatisor_team").select("solution, updated_at").eq("team_id", team_id))
    except APIError as err:
        raise AppError(f"Failed to load solution: {err.message}") from err
    return {"teamId": team_id, "solution": (data or {}).get("solution"), "updatedAt": (data or {}).get("updated_at")}


@endpoint("solution")
async def get_solution(user: CurrentUser, team_id: str) -> str:
    """Seller solution text for prompts (team-level, not per account)."""
    return format_solution_for_prompt((await load_solution_row(user.db, team_id))["solution"])


@endpoint("solution")
async def get_team_solutions(user: CurrentUser, team_id: str) -> dict:
    row = await load_solution_row(user.db, team_id)
    return {**parse_solution_payload(row["solution"]), "updatedAt": row["updatedAt"]}


@endpoint("solution")
async def is_solution_ready(user: CurrentUser, team_id: str) -> bool:
    row = await load_solution_row(user.db, team_id)
    return has_usable_solution(parse_solution_payload(row["solution"])["solutions"])


async def update_solution_db(db, team_id: str, solution: Any) -> str:
    value = parse_solution_payload(solution) if isinstance(solution, str) else (solution if solution is not None else {"solutions": DEFAULT_SOLUTIONS})
    updated_at = now_iso()
    try:
        data = await rows(
            db.from_("automatisor_team").update({"solution": value, "updated_at": updated_at}).eq("team_id", team_id).select("updated_at")
        )
    except APIError as err:
        raise AppError(f"Failed to update solution: {err.message}") from err
    if len(data) != 1:
        raise AppError("Failed to update solution: team not found")
    return data[0].get("updated_at") or updated_at


@endpoint("solution")
async def update_solution(user: CurrentUser, team_id: str, solution: Any = None) -> str:
    return await update_solution_db(user.db, team_id, solution)


@endpoint("solution")
async def save_team_solutions(user: CurrentUser, team_id: str, solutions: list | None = None) -> str:
    sols = solutions if isinstance(solutions, list) else []
    await assert_can_save_solution_count(user.db, team_id, len(sols) or 1)
    return await update_solution_db(user.db, team_id, {"solutions": sols if sols else DEFAULT_SOLUTIONS})


# ---------- onboarding.js ----------


async def get_onboarding_vendor_domain_db(db, team_id: str) -> dict:
    try:
        team_row = await maybe_one(db.from_("automatisor_team").select("org_id").eq("team_id", team_id))
    except APIError as err:
        raise AppError(f"Failed to load team: {err.message}") from err
    org_id = (team_row or {}).get("org_id")
    if not org_id:
        raise AppError("No organization for the active team.")
    try:
        data = await maybe_one(db.from_("automatisor_org").select("company_domain, company_name").eq("org_id", org_id))
    except APIError as err:
        raise AppError(f"Failed to load organization: {err.message}") from err
    domain = str((data or {}).get("company_domain") or "").strip()
    if not domain:
        raise AppError("Organization has no company domain.")
    return {"domain": domain, "companyName": (data or {}).get("company_name") or ""}


@endpoint("onboarding")
async def get_onboarding_vendor_domain(user: CurrentUser, team_id: str) -> dict:
    return await get_onboarding_vendor_domain_db(user.db, team_id)


@endpoint("onboarding")
async def get_onboarding_context(user: CurrentUser, team_id: str) -> dict:
    """Session context passed into onboarding services (research, ICP, Qualify)."""
    abm = await require_abm_user(user)
    vendor = await get_onboarding_vendor_domain_db(user.db, team_id)
    full = abm.get("full_name") or ""
    return {
        "userId": abm.get("user_id"),
        "orgId": abm.get("org_id"),
        "teamId": team_id,
        "vendorDomain": vendor["domain"],
        "companyName": vendor["companyName"],
        "firstName": abm.get("first_name") or (full.split(" ")[0] if full else ""),
    }


@endpoint("team")
async def is_member(user: CurrentUser, team_id: str = "") -> bool:
    """Whether the signed-in user belongs to this team (not when impersonating another org)."""
    if not str(team_id or "").strip():
        return False
    abm = await require_abm_user(user)
    row = await maybe_one(user.db.from_("automatisor_team_member").select("team_id").eq("user_id", abm["user_id"]).eq("team_id", team_id))
    return bool((row or {}).get("team_id"))
