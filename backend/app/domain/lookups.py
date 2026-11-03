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
async def account_names(user: CurrentUser, account_ids: list | None = None) -> dict[str, str]:
    """Company names by account id; ids with no name are left out."""
    ids = list(dict.fromkeys(str(a or "").strip() for a in account_ids or [] if _looks_like_id(a)))
    if not ids:
        return {}
    try:
        data = await rows(user.db.from_("accounts").select("account_id, company_name").in_("account_id", ids))
    except APIError:
        return {}
    return {r["account_id"]: name for r in data if (name := str(r.get("company_name") or "").strip())}


@endpoint("lookups")
async def sites(user: CurrentUser, site_ids: list | None = None) -> dict[str, dict]:
    """Address and owning account per site id, so each address line can name its account."""
    ids = list(dict.fromkeys(str(s or "").strip() for s in site_ids or [] if _looks_like_id(s)))
    if not ids:
        return {}
    try:
        data = await rows(user.db.from_("account_sites").select("site_id, account_id, full_address, street, city, state, zip").in_("site_id", ids))
    except APIError:
        return {}
    out = {}
    for r in data:
        address = address_from_site(r)
        if address:
            out[r["site_id"]] = {"address": address, "accountId": str(r.get("account_id") or "").strip()}
    return out


def format_address_line(account_name, address) -> str:
    """Address line with its account, e.g. "Acme · 1 Main St", or whichever part exists."""
    name, place = str(account_name or "").strip(), str(address or "").strip()
    if name and place:
        return f"{name} · {place}"
    return place or name


@endpoint("lookups")
async def portfolio_summary(user: CurrentUser, team_id: str, limit: int = 3) -> dict:
    """Total team facility count and the first few addresses, each with its account name."""
    try:
        res = await user.db.from_("automatisor_team_site").select("site_id", count="exact").eq("team_id", team_id).order("id").limit(limit).execute()
    except APIError:
        return {"total": 0, "addresses": []}
    site_ids = [r["site_id"] for r in res.data or []]
    by_id = await sites(user, site_ids)
    found = [by_id[i] for i in site_ids if by_id.get(i)]
    names = await account_names(user, [f["accountId"] for f in found])
    addresses = [line for f in found if (line := format_address_line(names.get(f["accountId"]), f["address"]))]
    return {"total": res.count if isinstance(res.count, int) else len(site_ids), "addresses": addresses}
