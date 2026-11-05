"""Add accounts to the team portfolio and cohorts. Port of frontend/src/api/accounts.js."""

from __future__ import annotations

import logging

from app.core.auth import CurrentUser
from app.core.db import APIError, maybe_one, one, rows
from app.core.endpoint import endpoint
from app.core.errors import AppError
from app.core.pages import select_all
from app.core.tasks import spawn
from app.domain.domains import domain_match_key, resolve_account_company_name
from app.domain.plans import (
    assert_campaign_account_links_allowed,
    is_account_eligible_for_processing,
    load_processing_eligibility,
    load_team_plan_context,
)
from app.domain.research_requests import notify_request, trigger_run
from app.domain.seed_portfolio import link_team_contacts_for_account
from app.domain.team_research import ensure_team_account_research_row

log = logging.getLogger(__name__)


def _domain_to_store(stored, normalized: str) -> str | None:
    """Fill an empty domain, or replace another writing of the same host. Leave a different host alone."""
    if not normalized:
        return None
    current = domain_match_key(stored)
    incoming = domain_match_key(normalized)
    if not current or current == incoming:
        return incoming or normalized
    return None


async def _find_account_by_domain(db, domain: str) -> dict | None:
    """The existing account for this host, including www, a scheme, a port, or a trailing dot."""
    key = domain_match_key(domain)
    if not key:
        return None
    candidates = await select_all(
        lambda: db.from_("accounts").select("account_id, account_domain, company_name").ilike("account_domain", f"%{key}%"),
        order_column="account_id",
    )
    return next((row for row in candidates if domain_match_key(row.get("account_domain")) == key), None)


async def notify_research_request(user: CurrentUser, team_id: str, account_id: str, site_id: str | None = None) -> None:
    """Slack/Asana notice + sources run; failures never block the add (lib/researchNotify.js)."""
    spawn(trigger_run(user, team_id=team_id, account_id=account_id, site_id=site_id), "research-trigger")
    try:
        await notify_request(user, team_id=team_id, account_id=account_id, site_id=site_id)
    except Exception as err:  # noqa: BLE001
        log.warning("[research-notify] notification failed: %s", err)


async def start_account_pipeline_if_eligible(user: CurrentUser, team_id: str, account_id: str) -> None:
    from app.domain.research_pipeline import process_account_pipeline

    await ensure_team_account_research_row(user.db, account_id, team_id)
    ctx = await load_processing_eligibility(user.db, team_id)
    if not ctx["applyLimits"] or is_account_eligible_for_processing(account_id, ctx):
        spawn(process_account_pipeline(user, account_id, team_id), "account-pipeline")


@endpoint("accounts")
async def add_accounts(user: CurrentUser, team_id: str, accounts: list | None = None, project_id: str | None = None, notify: bool = True) -> list[dict]:
    """Add accounts (rows: [{name, domain}]) to the team portfolio, and to a cohort when projectId is set."""
    db = user.db
    created = []
    for r in accounts or []:
        domain = domain_match_key(r.get("domain")) or None
        name = resolve_account_company_name(r.get("name"), domain)
        if not name:
            continue
        account_id = stored_domain = stored_name = None
        if domain:
            match = await _find_account_by_domain(db, domain)
            if match:
                account_id, stored_domain, stored_name = match["account_id"], match.get("account_domain"), match.get("company_name")
        if not account_id and not domain:
            by_name = await rows(db.from_("accounts").select("account_id, account_domain, company_name").ilike("company_name", name).limit(1))
            if by_name:
                account_id, stored_domain, stored_name = by_name[0]["account_id"], by_name[0].get("account_domain"), by_name[0].get("company_name")
        if not account_id:
            inserted = await one(db.from_("accounts").insert({"company_name": name, "account_domain": domain}).select("account_id"))
            account_id = inserted["account_id"]
        else:
            patch = {}
            nxt = _domain_to_store(stored_domain, domain or "")
            if nxt and str(stored_domain or "").strip().lower() != nxt:
                patch["account_domain"] = nxt
            if domain and not str(stored_name or "").strip():
                patch["company_name"] = name
            if patch:
                await rows(db.from_("accounts").update(patch, returning="minimal").eq("account_id", account_id))

        existing_link = await maybe_one(
            db.from_("automatisor_team_account").select("account_id").eq("team_id", team_id).eq("account_id", account_id)
        )
        await db.from_("automatisor_team_account").upsert(
            {"team_id": team_id, "account_id": account_id}, on_conflict="team_id,account_id", returning="minimal"
        ).execute()
        if notify and not existing_link:
            await notify_research_request(user, team_id, account_id)
        try:
            await link_team_contacts_for_account(db, team_id, account_id)
        except Exception as err:  # noqa: BLE001
            log.warning("[accounts] Failed to link contacts for account %s: %s", account_id, err)
        if project_id:
            await db.from_("automatisor_project_account").upsert(
                {"project_id": project_id, "team_id": team_id, "account_id": account_id},
                on_conflict="project_id,account_id",
                returning="minimal",
            ).execute()
        created.append({"id": account_id, "account_name": name, "account_domain": domain})
        try:
            await start_account_pipeline_if_eligible(user, team_id, account_id)
        except Exception as err:  # noqa: BLE001
            log.warning("[accounts] Failed to start account research pipeline: %s", err)
    return created


@endpoint("accounts")
async def add_accounts_to_project(user: CurrentUser, team_id: str, project_id: str, account_ids: list | None = None) -> None:
    """Link existing team portfolio accounts into a cohort (plan cap per campaign applies)."""
    if not project_id or not account_ids:
        return None
    db = user.db
    unique = list(dict.fromkeys(str(a or "").strip() for a in account_ids if str(a or "").strip()))
    if not unique:
        return None
    try:
        existing_rows = await rows(db.from_("automatisor_project_account").select("account_id").eq("project_id", project_id))
    except APIError as err:
        raise AppError(f"Failed to check campaign accounts: {err.message}") from err
    existing = {r["account_id"] for r in existing_rows if r.get("account_id")}
    to_add = [a for a in unique if a not in existing]
    plan = await load_team_plan_context(db, team_id)
    if to_add:
        assert_campaign_account_links_allowed(plan, current_linked=len(existing), add_count=len(to_add))
    for aid in unique:
        await db.from_("automatisor_project_account").upsert(
            {"project_id": project_id, "team_id": team_id, "account_id": aid}, on_conflict="project_id,account_id", returning="minimal"
        ).execute()
    return None


@endpoint("accounts")
async def set_account_paused(user: CurrentUser, account_id: str, paused: bool = False) -> None:
    """Pause flag on accounts.metadata."""
    data = await maybe_one(user.db.from_("accounts").select("metadata").eq("account_id", account_id))
    meta = (data or {}).get("metadata")
    metadata = {**(meta if isinstance(meta, dict) else {}), "paused": bool(paused)}
    await rows(user.db.from_("accounts").update({"metadata": metadata}, returning="minimal").eq("account_id", account_id))
