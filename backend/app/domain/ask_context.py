"""Research context packs fed into prompts. Port of frontend/src/api/askContext.js."""

from __future__ import annotations

import logging

from app.core.db import maybe_one
from app.domain.research_fields import SCOPE_LABEL, serialize_context_tier, unpack_context_column
from app.domain.research_state import is_non_empty_object
from app.domain.team_research import get_account_level_context_from_rows, get_site_level_context_from_rows, list_team_research

log = logging.getLogger(__name__)
MESSAGING_SCOPES = ["account", "oconomowoc", "indianapolis"]


def _merge_tier(packs: list[dict], tier: str) -> str:
    return "\n\n".join(f"### {SCOPE_LABEL.get(p['scope'], p['scope'])}\n{serialize_context_tier(p['pack'][tier])}" for p in packs)


def _merge_account_and_site(items: list, scope: str) -> dict:
    scoped = str(scope or "").strip()
    account_raw = get_account_level_context_from_rows(items)
    site_raw = get_site_level_context_from_rows(items, scoped)
    account_pack = unpack_context_column(account_raw if is_non_empty_object(account_raw) else {})
    site_pack = unpack_context_column(site_raw if is_non_empty_object(site_raw) else {})
    if not is_non_empty_object(account_raw) and not is_non_empty_object(site_raw):
        return unpack_context_column({})
    if not is_non_empty_object(account_raw):
        return site_pack
    if not is_non_empty_object(site_raw):
        return account_pack
    label = SCOPE_LABEL.get(scoped, scoped)
    packs = [{"scope": "account", "pack": account_pack}, {"scope": label, "pack": site_pack}]
    return {"high": _merge_tier(packs, "high"), "all": _merge_tier(packs, "all"), "preSerialized": True}


def _site_context_or_empty(items: list, scope: str) -> dict:
    if not is_non_empty_object(get_site_level_context_from_rows(items, scope)):
        return unpack_context_column({})
    return _merge_account_and_site(items, scope)


async def team_still_has_account(db, team_id: str, account_id: str) -> bool:
    aid = str(account_id or "").strip()
    if not aid:
        return False
    return bool(await maybe_one(db.from_("automatisor_team_account").select("account_id").eq("team_id", team_id).eq("account_id", aid)))


async def get_ask_context(db, team_id: str, account_id: str, scope) -> dict:
    """{high, all} context for account | oconomowoc | indianapolis | messaging | site address | site_id."""
    if not await team_still_has_account(db, team_id, account_id):
        return unpack_context_column({})
    items = await list_team_research(db, account_id, team_id)
    if scope is None or (isinstance(scope, str) and not scope.strip()):
        log.warning("[askContext] No context scope given; using account-level context.")
        return unpack_context_column(get_account_level_context_from_rows(items) or {})
    if scope == "messaging":
        packs = []
        for s in MESSAGING_SCOPES:
            raw = get_account_level_context_from_rows(items) if s == "account" else get_site_level_context_from_rows(items, s)
            packs.append({"scope": s, "pack": unpack_context_column(raw if is_non_empty_object(raw) else {})})
        return {"high": _merge_tier(packs, "high"), "all": _merge_tier(packs, "all"), "preSerialized": True}
    if scope == "account":
        return unpack_context_column(get_account_level_context_from_rows(items) or {})
    if scope in ("oconomowoc", "indianapolis"):
        return _site_context_or_empty(items, scope)
    if isinstance(scope, str) and scope.strip():
        return _site_context_or_empty(items, scope.strip())
    raise ValueError(f'Unknown context scope: "{scope}". Expected account | oconomowoc | indianapolis | messaging | site address | site_id.')
