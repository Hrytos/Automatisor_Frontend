"""Seed a new team with the demo portfolio. Port of supabase/functions/_shared/seedTeamPortfolio.ts.

Runs with the service-role client (signup provisioning), or the caller's client when the
browser used to seed its own team (frontend/src/lib/seedTeamPortfolio.js).
"""

from __future__ import annotations

import asyncio
import logging
import re

from postgrest import AsyncPostgrestClient

from app.core.auth import CurrentUser
from app.core.db import APIError, maybe_one, one, rows
from app.core.endpoint import endpoint
from app.core.pages import select_all, select_all_in
from app.domain.plans import default_portfolio

log = logging.getLogger(__name__)

UUID_RE = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$", re.I)
DEFAULT_DEPARTMENT = "Others"
DEFAULT_SENIORITY = "Execution"
DEFAULT_CONTACT_META = {"isTarget": False, "cohorts": 0}


def read_dept_sen_from_contact(contact: dict) -> dict:
    meta = contact.get("metadata") if isinstance(contact.get("metadata"), dict) else {}
    dept = str(contact.get("department") or meta.get("department") or DEFAULT_DEPARTMENT).strip() or DEFAULT_DEPARTMENT
    sen = str(contact.get("seniority") or meta.get("seniority") or DEFAULT_SENIORITY).strip() or DEFAULT_SENIORITY
    return {"department": dept, "seniority": sen}


def assert_uuid(value, label: str) -> str:
    v = str(value or "").strip()
    if not UUID_RE.match(v):
        raise ValueError(f"Invalid {label}: {value}")
    return v


def normalize_portfolio_config(config: dict) -> list[dict]:
    accounts = config.get("accounts") if isinstance(config.get("accounts"), list) else []
    if not accounts:
        raise ValueError("Default portfolio config has no accounts.")
    out = []
    for i, entry in enumerate(accounts):
        account_id = assert_uuid((entry or {}).get("accountId"), f"accounts[{i}].accountId")
        site_ids = [
            assert_uuid(s, f"accounts[{i}].siteIds[{j}]")
            for j, s in enumerate((entry or {}).get("siteIds") if isinstance((entry or {}).get("siteIds"), list) else [])
        ]
        if not site_ids:
            raise ValueError(f"Default portfolio account {account_id} has no siteIds.")
        out.append({"accountId": account_id, "siteIds": site_ids})
    return out


def get_default_approval_portfolio() -> list[dict]:
    return normalize_portfolio_config(default_portfolio())


async def _ensure_team_account(db: AsyncPostgrestClient, team_id: str, account_id: str) -> None:
    try:
        exists = await maybe_one(
            db.from_("automatisor_team_account").select("id").eq("team_id", team_id).eq("account_id", account_id)
        )
    except APIError as err:
        raise RuntimeError(f"Failed to check team account: {err.message}") from err
    if exists:
        return
    try:
        await db.from_("automatisor_team_account").insert({"team_id": team_id, "account_id": account_id}, returning="minimal").execute()
    except APIError as err:
        raise RuntimeError(f"Failed to link account {account_id}: {err.message}") from err


def _is_duplicate(err: APIError) -> bool:
    return err.code == "23505" or bool(re.search(r"duplicate key", f"{err.code or ''} {err.message or ''}", re.I))


async def link_team_contacts_for_account(db: AsyncPostgrestClient, team_id: str, account_id: str) -> None:
    try:
        contacts = await select_all(
            lambda: db.from_("contacts").select("id, account_id, department, seniority, metadata").eq("account_id", account_id),
            order_column="id",
        )
        if not contacts:
            return
        # Only this account's links, not the team's whole contact list. A link stored under another
        # account just means one extra upsert, which the conflict rule ignores.
        existing = await select_all(
            lambda: db.from_("automatisor_team_contact").select("contact_id").eq("team_id", team_id).eq("account_id", account_id),
            order_column="id",
        )
    except APIError as err:
        raise RuntimeError(f"Failed to load contacts for {account_id}: {err.message}") from err
    await _link_missing_contacts(db, team_id, account_id, contacts, {r.get("contact_id") for r in existing})


async def _link_missing_contacts(db: AsyncPostgrestClient, team_id: str, account_id: str, contacts: list[dict], linked: set) -> None:
    """Attach each of the account's contacts that the team does not have yet. `linked` is updated in place."""
    for contact in contacts:
        if contact["id"] in linked:
            continue
        ds = read_dept_sen_from_contact(contact)
        try:
            await db.from_("automatisor_team_contact").upsert(
                {
                    "team_id": team_id,
                    "account_id": account_id,
                    "contact_id": contact["id"],
                    "department": ds["department"],
                    "seniority": ds["seniority"],
                    "metadata": DEFAULT_CONTACT_META,
                },
                on_conflict="team_id,contact_id",
                ignore_duplicates=True,
                returning="minimal",
            ).execute()
        except APIError as err:
            detail = str(err.message or "")
            if _is_duplicate(err):
                linked.add(contact["id"])
                continue
            if re.search(r"522|timed out|timeout|cloudflare", detail, re.I):
                log.warning("[seed] Skipping contact %s for %s after upstream timeout: %s", contact["id"], account_id, detail[:120])
                continue
            raise RuntimeError(f"Failed to link contact {contact['id']} for {account_id}: {err.message}") from err
        linked.add(contact["id"])


async def _ensure_team_site(db: AsyncPostgrestClient, team_id: str, account_id: str, site_id: str) -> None:
    try:
        exists = await maybe_one(db.from_("automatisor_team_site").select("id").eq("team_id", team_id).eq("site_id", site_id))
    except APIError as err:
        raise RuntimeError(f"Failed to check team site: {err.message}") from err
    if exists:
        return
    try:
        await db.from_("automatisor_team_site").insert(
            {"team_id": team_id, "account_id": account_id, "site_id": site_id}, returning="minimal"
        ).execute()
    except APIError as err:
        raise RuntimeError(f"Failed to link site {site_id}: {err.message}") from err


async def ensure_research_rows(db: AsyncPostgrestClient, team_id: str, account_id: str, site_id: str) -> None:
    try:
        acct_research = await maybe_one(db.from_("automatisor_account_research").select("id").eq("account_id", account_id))
    except APIError as err:
        raise RuntimeError(f"Failed to load account research: {err.message}") from err
    if not acct_research:
        try:
            acct_research = await one(db.from_("automatisor_account_research").insert({"account_id": account_id}).select("id"))
        except APIError as err:
            raise RuntimeError(f"Failed to create account research: {err.message}") from err

    try:
        acct_data = await maybe_one(
            db.from_("automatisor_team_account_data").select("id, account_research_id").eq("team_id", team_id).eq("account_id", account_id)
        )
    except APIError as err:
        raise RuntimeError(f"Failed to load team account data: {err.message}") from err
    try:
        if not acct_data:
            await db.from_("automatisor_team_account_data").insert(
                {
                    "team_id": team_id,
                    "account_id": account_id,
                    "account_research_id": acct_research["id"],
                    "account_level_signals": {},
                    "account_level_insights": {},
                },
                returning="minimal",
            ).execute()
        elif not acct_data.get("account_research_id"):
            await rows(
                db.from_("automatisor_team_account_data").update({"account_research_id": acct_research["id"]}, returning="minimal").eq("id", acct_data["id"])
            )
    except APIError as err:
        raise RuntimeError(f"Failed to create team account data: {err.message}") from err

    try:
        site_research = await maybe_one(db.from_("automatisor_site_research").select("id").eq("site_id", site_id))
    except APIError as err:
        raise RuntimeError(f"Failed to load site research: {err.message}") from err
    if not site_research:
        try:
            site_research = await one(
                db.from_("automatisor_site_research").insert({"site_id": site_id, "account_id": account_id}).select("id")
            )
        except APIError as err:
            raise RuntimeError(f"Failed to create site research: {err.message}") from err

    try:
        site_data = await maybe_one(
            db.from_("automatisor_team_site_data").select("id, site_research_id").eq("team_id", team_id).eq("site_id", site_id)
        )
    except APIError as err:
        raise RuntimeError(f"Failed to load team site data: {err.message}") from err
    try:
        if not site_data:
            await db.from_("automatisor_team_site_data").insert(
                {
                    "team_id": team_id,
                    "site_id": site_id,
                    "account_id": account_id,
                    "site_research_id": site_research["id"],
                    "facility_level_signals": {},
                    "facility_level_insights": {},
                    "solution_fit": None,
                },
                returning="minimal",
            ).execute()
        elif not site_data.get("site_research_id"):
            await rows(
                db.from_("automatisor_team_site_data").update({"site_research_id": site_research["id"]}, returning="minimal").eq("id", site_data["id"])
            )
    except APIError as err:
        raise RuntimeError(f"Failed to create team site data: {err.message}") from err


async def seed_team_portfolio(db: AsyncPostgrestClient, team_id: str, portfolio: list[dict] | None = None) -> None:
    tid = assert_uuid(team_id, "teamId")
    entries = normalize_portfolio_config({"accounts": portfolio if portfolio is not None else get_default_approval_portfolio()})
    for entry in entries:
        account_id, site_ids = entry["accountId"], entry["siteIds"]
        try:
            account = await maybe_one(db.from_("accounts").select("account_id").eq("account_id", account_id))
        except APIError as err:
            raise RuntimeError(f"Failed to look up account {account_id}: {err.message}") from err
        if not account:
            raise RuntimeError(f"Platform account not found: {account_id}")
        await _ensure_team_account(db, tid, account_id)
        await link_team_contacts_for_account(db, tid, account_id)
        try:
            sites = await select_all(
                lambda: db.from_("account_sites").select("site_id, account_id").eq("account_id", account_id).in_("site_id", site_ids),
                order_column="site_id",
            )
        except APIError as err:
            raise RuntimeError(f"Failed to look up sites for {account_id}: {err.message}") from err
        found = {r.get("site_id") for r in sites}
        missing = [s for s in site_ids if s not in found]
        if missing:
            raise RuntimeError(f"Sites not on account {account_id}: {', '.join(missing)}")
        for site_id in site_ids:
            await _ensure_team_site(db, tid, account_id, site_id)
            await ensure_research_rows(db, tid, account_id, site_id)


async def rollback_new_team(db: AsyncPostgrestClient, team_id: str, user_id: str | None) -> None:
    """Best effort, like the edge function: each delete runs even if an earlier one failed."""
    tid = str(team_id or "").strip()
    if not tid:
        return

    async def run(q) -> None:
        try:
            await q.execute()
        except APIError as err:
            log.warning("[seed] rollback step failed: %s", err.message)

    for table in (
        "automatisor_team_site_data",
        "automatisor_team_account_data",
        "automatisor_team_contact",
        "automatisor_team_site",
        "automatisor_team_account",
    ):
        await run(db.from_(table).delete(returning="minimal").eq("team_id", tid))
    q = db.from_("automatisor_team_member").delete(returning="minimal").eq("team_id", tid)
    if user_id:
        q = q.eq("user_id", user_id)
    await run(q)
    await run(db.from_("automatisor_team").delete(returning="minimal").eq("team_id", tid))


# ---------- routes used by the portfolio screens (frontend/src/lib/seedTeamPortfolio.js) ----------


_contact_sync_by_team: dict[str, asyncio.Task] = {}


@endpoint("portfolio")
async def link_team_contacts(user: CurrentUser, team_id: str, account_id: str) -> None:
    """Attach the platform contacts of one account to the team."""
    await link_team_contacts_for_account(user.db, team_id, account_id)


async def sync_team_account_contacts_db(db: AsyncPostgrestClient, team_id: str) -> None:
    try:
        data = await select_all(lambda: db.from_("automatisor_team_account").select("account_id").eq("team_id", team_id), order_column="id")
    except APIError as err:
        raise RuntimeError(f"Failed to load team accounts for contact sync: {err.message}") from err
    account_ids = [r["account_id"] for r in data if r.get("account_id")]
    if not account_ids:
        return
    # One read of the team's contact links and one batched read of every account's contacts,
    # instead of both reads per account. Linking itself is unchanged.
    try:
        contacts, existing = await asyncio.gather(
            select_all_in(db, "contacts", "id, account_id, department, seniority, metadata", "account_id", account_ids, order_column="id"),
            select_all(lambda: db.from_("automatisor_team_contact").select("contact_id").eq("team_id", team_id), order_column="id"),
        )
    except APIError as err:
        raise RuntimeError(f"Failed to load contacts for team {team_id}: {err.message}") from err
    linked = {r.get("contact_id") for r in existing}
    by_account: dict[str, list[dict]] = {}
    for c in contacts:
        by_account.setdefault(c.get("account_id"), []).append(c)
    for aid in dict.fromkeys(account_ids):
        missing = [c for c in by_account.get(aid, []) if c["id"] not in linked]
        if missing:
            await _link_missing_contacts(db, team_id, aid, missing, linked)


@endpoint("portfolio")
async def sync_team_account_contacts(user: CurrentUser, team_id: str) -> None:
    """One pass over accounts already on the team; concurrent calls for a team share one run."""
    tid = str(team_id or "").strip()
    if not tid:
        return None
    task = _contact_sync_by_team.get(tid)
    if task is None or task.done():
        task = asyncio.create_task(sync_team_account_contacts_db(user.db, tid))
        _contact_sync_by_team[tid] = task
        task.add_done_callback(lambda t, tid=tid: _contact_sync_by_team.pop(tid, None) if _contact_sync_by_team.get(tid) is t else None)
    await asyncio.shield(task)
    return None
