"""Discover map: save a site (heart) or deep-research it. Port of the data parts of
frontend/src/api/discoveryPortfolio.js. Adding the site itself goes through
facilities.add_facility_for_customer; requesting research through
research_requests.request_site_research.
"""

from __future__ import annotations

import logging

from app.core.auth import CurrentUser
from app.core.db import APIError, maybe_one
from app.core.endpoint import endpoint
from app.core.errors import AppError
from app.core.pages import select_all
from app.domain.seed_portfolio import link_team_contacts_for_account
from app.domain.team_research import ensure_team_account_research_row

log = logging.getLogger(__name__)


@endpoint("discovery-portfolio")
async def link_account_to_team(user: CurrentUser, team_id: str, account_id: str) -> None:
    """Put an existing account on the team's account list. Starts no research: no Slack
    request and no account pipeline. Deep research and the Request button start it."""
    db = user.db
    try:
        await db.from_("automatisor_team_account").upsert(
            {"team_id": team_id, "account_id": account_id}, on_conflict="team_id,account_id", returning="minimal"
        ).execute()
    except APIError as err:
        raise AppError(err.message) from err
    try:
        await link_team_contacts_for_account(db, team_id, account_id)
    except Exception as err:  # noqa: BLE001
        log.warning("[discovery] Failed to link contacts for account %s: %s", account_id, err)
    try:
        # Only creates the empty research row the Accounts page expects.
        await ensure_team_account_research_row(db, account_id, team_id)
    except Exception as err:  # noqa: BLE001
        log.warning("[discovery] Failed to prepare account research row: %s", err)
    return None


@endpoint("discovery-portfolio")
async def portfolio_added_at(user: CurrentUser, team_id: str, site_id: str) -> str | None:
    try:
        row = await maybe_one(user.db.from_("automatisor_team_site").select("created_at").eq("team_id", team_id).eq("site_id", site_id))
    except APIError:
        return None
    return (row or {}).get("created_at")


@endpoint("discovery-portfolio")
async def list_team_saved_sites(user: CurrentUser, team_id: str) -> list[dict]:
    """The team's site links. '*' keeps this working before research_requested_at exists."""
    db = user.db
    found = await select_all(lambda: db.from_("automatisor_team_site").select("*").eq("team_id", team_id), order_column="id")
    return [
        {
            "site_id": r.get("site_id"),
            "created_at": r.get("created_at"),
            **({"research_requested_at": r["research_requested_at"]} if "research_requested_at" in r else {}),
            "research_started_at": r.get("research_started_at"),
        }
        for r in found
    ]
