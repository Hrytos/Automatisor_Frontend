"""Small lookups for the Ask drawer's context card. Port of the queries in
frontend/src/api/chatContext.js (the card text itself is still built in the browser)."""

from __future__ import annotations

import re

from app.core.auth import CurrentUser
from app.core.db import APIError, maybe_one, rows
from app.core.endpoint import endpoint
from app.domain.team_research import address_from_site

ID_RE = re.compile(r"^[0-9a-f-]{32,36}$", re.I)


def _looks_like_id(value) -> bool:
    return bool(ID_RE.match(str(value or "").strip()))


@endpoint("lookups")
async def account_name(user: CurrentUser, account_id: str = "") -> str:
    aid = str(account_id or "").strip()
    if not _looks_like_id(aid):
        return ""
    try:
        data = await maybe_one(user.db.from_("accounts").select("company_name").eq("account_id", aid))
    except APIError:
        return ""
    return str((data or {}).get("company_name") or "").strip()


@endpoint("lookups")
async def site_addresses(user: CurrentUser, site_ids: list | None = None) -> dict[str, str]:
    ids = list(dict.fromkeys(str(s or "").strip() for s in site_ids or [] if _looks_like_id(s)))
    if not ids:
        return {}
    try:
        data = await rows(user.db.from_("account_sites").select("site_id, full_address, street, city, state, zip").in_("site_id", ids))
    except APIError:
        return {}
    out = {}
    for r in data:
        address = address_from_site(r)
        if address:
            out[r["site_id"]] = address
    return out


@endpoint("lookups")
async def portfolio_summary(user: CurrentUser, team_id: str, limit: int = 3) -> dict:
    """Total team facility count and the first few addresses."""
    try:
        res = await user.db.from_("automatisor_team_site").select("site_id", count="exact").eq("team_id", team_id).order("id").limit(limit).execute()
    except APIError:
        return {"total": 0, "addresses": []}
    site_ids = [r["site_id"] for r in res.data or []]
    by_id = await site_addresses(user, site_ids)
    return {"total": res.count if isinstance(res.count, int) else len(site_ids), "addresses": [by_id[i] for i in site_ids if by_id.get(i)]}
