"""Team portfolio reads for Accounts, Facilities, People, and Prospect cohorts.

Port of the queries in frontend/src/api/portfolio.js. Each `*_bundle` runs the same
selects the browser ran and returns the raw rows; the browser keeps turning them into
table rows (pure code in api/portfolio.js and lib/portfolioCellState.js).
"""

from __future__ import annotations

import asyncio
import logging
import re

from app.core.auth import CurrentUser
from app.core.db import APIError, maybe_one, one, rows
from app.core.endpoint import endpoint
from app.core.errors import AppError
from app.core.pages import select_all, select_all_in
from app.domain.seed_portfolio import sync_team_account_contacts
from app.domain.team import is_solution_ready

log = logging.getLogger(__name__)

ACCOUNT_RESEARCH_SELECT = """
  account_id,
  account_level_signals,
  account_level_insights,
  automatisor_account_research ( account_level_context, account_report )
"""
# Portfolio tables only: skips the embedded site reports (large JSONB) that caused DB
# statement timeouts.
SITE_DATA_PORTFOLIO_LIST_SELECT = """
  account_id,
  site_id,
  facility_level_signals,
  facility_level_insights,
  solution_fit
"""
SITE_RESEARCH_SELECT = SITE_DATA_PORTFOLIO_LIST_SELECT
FACILITY_RESEARCH_SELECT = SITE_DATA_PORTFOLIO_LIST_SELECT
SITE_COLUMNS_META = "site_id, account_id, full_address, street, city, state, zip, country, metadata"
SITE_COLUMNS = "site_id, account_id, full_address, street, city, state, zip, country"


def _is_retriable(err: Exception) -> bool:
    msg = str(getattr(err, "message", None) or err).lower()
    return any(s in msg for s in ("failed to fetch", "network", "quic", "timeout"))


async def load_team_account_research_rows(db, team_id: str, account_ids: list, attempts: int = 3) -> list[dict]:
    if not account_ids:
        return []
    for attempt in range(attempts):
        try:
            return await select_all_in(
                db, "automatisor_team_account_data", ACCOUNT_RESEARCH_SELECT, "account_id", account_ids,
                order_column="id", filter=lambda q: q.eq("team_id", team_id),
            )
        except Exception as err:  # noqa: BLE001
            if not _is_retriable(err) or attempt == attempts - 1:
                log.warning("[portfolio] account research load failed %s", err)
                return []
            await asyncio.sleep(0.3 * (attempt + 1))
    return []


async def load_research_rows(db, account_ids: list, team_id: str) -> dict:
    """Raw account + site research rows for the browser's loadResearchByPlatformAccountIds."""
    if not account_ids:
        return {"accountRows": [], "siteRows": []}

    async def site_rows():
        try:
            return await select_all_in(
                db, "automatisor_team_site_data", SITE_RESEARCH_SELECT, "account_id", account_ids,
                order_column="id", filter=lambda q: q.eq("team_id", team_id),
            )
        except APIError as err:
            log.warning("[portfolio] site research load failed %s", err.message)
            return []

    account_rows, sites = await asyncio.gather(load_team_account_research_rows(db, team_id, account_ids), site_rows())
    return {"accountRows": account_rows, "siteRows": sites}


@endpoint("portfolio")
async def research_rows(user: CurrentUser, team_id: str, account_ids: list) -> dict:
    return await load_research_rows(user.db, account_ids or [], team_id)


@endpoint("portfolio")
async def team_accounts_bundle(user: CurrentUser, team_id: str) -> dict:
    """Everything listTeamAccounts reads, as raw rows."""
    db = user.db
    try:
        await sync_team_account_contacts(user, team_id)
    except Exception as err:  # noqa: BLE001
        log.warning("[accounts] Failed to sync contacts for existing accounts %s", err)
    solution_ready = await is_solution_ready(user, team_id)
    try:
        links = await select_all(
            lambda: db.from_("automatisor_team_account").select("account_id, created_at").eq("team_id", team_id).order("created_at"),
            order_column="id",
        )
    except APIError as err:
        raise AppError(f"Failed to load team accounts: {err.message}") from err
    account_ids = [r["account_id"] for r in links]
    out = {"solutionReady": solution_ready, "links": links}
    if not account_ids:
        return out
    team_filter = lambda q: q.eq("team_id", team_id)  # noqa: E731
    accounts, research, site_links, catalog_sites, contact_links = await asyncio.gather(
        select_all_in(db, "accounts", "account_id, company_name, account_domain, industry, metadata", "account_id", account_ids, order_column="account_id"),
        load_research_rows(db, account_ids, team_id),
        select_all_in(db, "automatisor_team_site", "site_id, account_id", "account_id", account_ids, order_column="id", filter=team_filter),
        select_all_in(db, "account_sites", "account_id", "account_id", account_ids, order_column="site_id"),
        select_all_in(db, "automatisor_team_contact", "account_id, department", "account_id", account_ids, order_column="id", filter=team_filter),
    )
    site_ids = [r["site_id"] for r in site_links]
    site_meta: list[dict] = []
    if site_ids:
        try:
            site_meta = await select_all_in(db, "account_sites", "site_id, metadata", "site_id", site_ids, order_column="site_id")
        except APIError as err:
            if not re.search("metadata", err.message or "", re.I):
                raise AppError(err.message) from err
    return {
        **out,
        "accounts": accounts,
        "research": research,
        "siteLinks": site_links,
        "catalogSiteRows": catalog_sites,
        "contactLinks": contact_links,
        "siteMetaRows": site_meta,
    }


@endpoint("portfolio")
async def project_accounts_bundle(user: CurrentUser, project_id: str, team_id: str) -> dict:
    """Raw rows for listProjectAccounts (the team account rows come from team_accounts_bundle)."""
    db = user.db
    try:
        links = await select_all(
            lambda: db.from_("automatisor_project_account").select("account_id, created_at").eq("project_id", project_id).order("created_at"),
            order_column="id",
        )
    except APIError as err:
        raise AppError(f"Failed to load project accounts: {err.message}") from err
    account_ids = [r["account_id"] for r in links]
    if not account_ids:
        return {"links": links}
    try:
        people_links, project_sites, team_contacts, research = await asyncio.gather(
            select_all(lambda: db.from_("automatisor_project_contact").select("account_id").eq("project_id", project_id), order_column="id"),
            select_all(lambda: db.from_("automatisor_project_site").select("account_id, site_id").eq("project_id", project_id), order_column="id"),
            select_all_in(
                db, "automatisor_team_contact", "account_id, department, metadata", "account_id", account_ids,
                order_column="id", filter=lambda q: q.eq("team_id", team_id),
            ),
            load_research_rows(db, account_ids, team_id),
        )
    except APIError as err:
        raise AppError(f"Failed to load project portfolio: {err.message}") from err
    cohort_site_ids = list(dict.fromkeys(r["site_id"] for r in project_sites if r.get("site_id")))
    address_rows: list[dict] = []
    if cohort_site_ids:
        try:
            address_rows = await select_all_in(
                db, "account_sites", "site_id, full_address, street, city, state, zip", "site_id", cohort_site_ids, order_column="site_id"
            )
        except APIError as err:
            log.warning("[portfolio] cohort site address load failed %s", err.message)
    return {
        "links": links,
        "peopleLinks": people_links,
        "projectSites": project_sites,
        "teamContacts": team_contacts,
        "research": research,
        "siteAddressRows": address_rows,
    }


async def _sites_with_meta_fallback(build_meta, build_plain):
    try:
        return await build_meta()
    except APIError as err:
        if not re.search("metadata", err.message or "", re.I):
            raise AppError(err.message) from err
        return await build_plain()


@endpoint("portfolio")
async def account_site_catalog_bundle(user: CurrentUser, account_id: str, team_id: str) -> dict:
    """Raw rows for listAccountSiteCatalog (all platform sites for one account)."""
    db = user.db
    aid = str(account_id or "").strip()
    if not aid:
        return {"sites": []}
    solution_ready = await is_solution_ready(user, team_id)
    sites = await _sites_with_meta_fallback(
        lambda: select_all(lambda: db.from_("account_sites").select(SITE_COLUMNS_META).eq("account_id", aid).order("site_id"), order_column="site_id"),
        lambda: select_all(lambda: db.from_("account_sites").select(SITE_COLUMNS).eq("account_id", aid).order("site_id"), order_column="site_id"),
    )
    if not sites:
        return {"sites": [], "solutionReady": solution_ready}
    site_ids = [s["site_id"] for s in sites]
    account_research = None
    try:
        account_research = await maybe_one(
            db.from_("automatisor_team_account_data")
            .select(
                """
        account_id,
        account_level_signals,
        automatisor_account_research ( account_level_context, account_report )
      """
            )
            .eq("team_id", team_id)
            .eq("account_id", aid)
        )
    except APIError as err:
        log.warning("[portfolio] catalog account research load failed %s", err.message)
    # '*' so this still works before research_requested_at exists.
    team_links = await select_all_in(
        db, "automatisor_team_site", "*", "site_id", site_ids,
        order_column="id", filter=lambda q: q.eq("team_id", team_id).eq("account_id", aid),
    )
    research: list[dict] = []
    try:
        research = await select_all_in(
            db, "automatisor_team_site_data", FACILITY_RESEARCH_SELECT, "site_id", site_ids,
            order_column="id", filter=lambda q: q.eq("team_id", team_id).eq("account_id", aid),
        )
    except APIError as err:
        log.warning("[portfolio] catalog site research load failed %s", err.message)
    return {
        "solutionReady": solution_ready,
        "sites": sites,
        "accountResearchRow": account_research,
        "teamLinks": team_links,
        "researchRows": research,
    }


@endpoint("portfolio")
async def team_facilities_bundle(user: CurrentUser, team_id: str, account_id: str | None = None) -> dict:
    """Raw rows for listTeamFacilities."""
    db = user.db
    solution_ready = await is_solution_ready(user, team_id)

    def build_links():
        # '*' so this still works before research_requested_at exists.
        q = db.from_("automatisor_team_site").select("*").eq("team_id", team_id).order("created_at")
        return q.eq("account_id", account_id) if account_id else q

    try:
        links = await select_all(build_links, order_column="id")
    except APIError as err:
        raise AppError(f"Failed to load team sites: {err.message}") from err
    if not links:
        return {"solutionReady": solution_ready, "links": []}
    site_ids = [r["site_id"] for r in links]
    account_ids = list(dict.fromkeys(r["account_id"] for r in links))

    async def load(cols: str):
        return await asyncio.gather(
            select_all_in(db, "account_sites", cols, "site_id", site_ids, order_column="site_id"),
            select_all_in(db, "accounts", "account_id, company_name, account_domain", "account_id", account_ids, order_column="account_id"),
        )

    sites, accounts = await _sites_with_meta_fallback(lambda: load(SITE_COLUMNS_META), lambda: load(SITE_COLUMNS))
    account_research = await load_team_account_research_rows(db, team_id, account_ids)
    research: list[dict] = []
    try:
        research = await select_all_in(
            db, "automatisor_team_site_data", FACILITY_RESEARCH_SELECT, "site_id", site_ids,
            order_column="id", filter=lambda q: q.eq("team_id", team_id),
        )
    except APIError as err:
        log.warning("[portfolio] site research load failed %s", err.message)
    return {
        "solutionReady": solution_ready,
        "links": links,
        "sites": sites,
        "accounts": accounts,
        "accountResearchRows": account_research,
        "researchRows": research,
    }


def _outreach_email(link: dict) -> str:
    meta = link.get("metadata") if isinstance(link.get("metadata"), dict) else {}
    value = link.get("outreach_email")
    if value is None:
        value = meta.get("outreach_email")
    if value is None:
        value = meta.get("outreachEmail")
    return str(value or "").strip()


@endpoint("portfolio")
async def team_people_bundle(user: CurrentUser, team_id: str, account_id: str | None = None) -> dict:
    """Raw rows for listTeamPeople. account_id loads one account only."""
    db = user.db
    try:
        await sync_team_account_contacts(user, team_id)
    except Exception as err:  # noqa: BLE001
        log.warning("[people] Failed to sync contacts for existing accounts %s", err)

    def build(cols: str):
        def q():
            query = db.from_("automatisor_team_contact").select(cols).eq("team_id", team_id)
            if account_id:
                query = query.eq("account_id", account_id)
            return query.order("created_at")

        return q

    try:
        links = await select_all(build("id, contact_id, account_id, department, seniority, metadata, outreach_email, created_at"), order_column="id")
    except APIError as err:
        # Before scripts/migrate_team_contact_outreach_email.sql: no outreach_email column.
        if "outreach_email" not in (err.message or ""):
            raise AppError(f"Failed to load team contacts: {err.message}") from err
        links = await select_all(build("id, contact_id, account_id, department, seniority, metadata, created_at"), order_column="id")
    if not links:
        return {"links": []}
    contact_ids = [r["contact_id"] for r in links]
    account_ids = list(dict.fromkeys(r["account_id"] for r in links))
    try:
        contacts, accounts = await asyncio.gather(
            select_all_in(db, "contacts", "id, account_id, full_name, job_title, location, linkedin_url, email", "id", contact_ids, order_column="id"),
            select_all_in(db, "accounts", "account_id, company_name, account_domain", "account_id", account_ids, order_column="account_id"),
        )
    except APIError as err:
        raise AppError(err.message) from err

    # A team that saved its own outreach email for a person: the shared contacts row must not
    # keep an email (another team would see it). Clear it, as the browser used to.
    by_id = {c["id"]: c for c in contacts}
    to_clear = list(
        dict.fromkeys(
            by_id[link["contact_id"]]["id"]
            for link in links
            if _outreach_email(link) and (by_id.get(link["contact_id"]) or {}).get("email")
        )
    )
    if to_clear:
        try:
            await rows(db.from_("contacts").update({"email": None}, returning="minimal").in_("id", to_clear))
            for cid in to_clear:
                by_id[cid]["email"] = None
        except APIError as err:
            log.warning("[people] Could not clear master contact email %s", err.message)
    return {"links": links, "contacts": contacts, "accounts": accounts}


@endpoint("portfolio")
async def update_team_person_fields(user: CurrentUser, team_contact_id: str, patch: dict | None = None) -> None:
    patch = patch or {}
    allowed = {k: patch[k] for k in ("department", "seniority") if k in patch}
    if not allowed:
        return None
    await rows(user.db.from_("automatisor_team_contact").update(allowed, returning="minimal").eq("id", team_contact_id))


@endpoint("portfolio")
async def update_team_person_metadata(user: CurrentUser, team_contact_id: str, patch: dict | None = None) -> None:
    data = await one(user.db.from_("automatisor_team_contact").select("metadata").eq("id", team_contact_id))
    metadata = {**(data.get("metadata") or {}), **(patch or {})}
    for key in ("outreach_email", "outreachEmail"):
        if metadata.get(key) is None:
            metadata.pop(key, None)
    saved = await rows(user.db.from_("automatisor_team_contact").update({"metadata": metadata}).eq("id", team_contact_id).select("id"))
    if not saved:
        raise AppError("Could not save person email — check team permissions.")
