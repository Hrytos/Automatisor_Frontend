"""Market Watch (news feed) data. Port of the reads in src/api/newsFeed.js.

The browser still shapes the rows (category labels, duplicate merge, local-story links),
because that code is shared with the page's display. This module only reads.
"""

from __future__ import annotations

import asyncio
import re

from app.core.auth import CurrentUser
from app.core.db import APIError, rows
from app.core.endpoint import endpoint
from app.core.errors import AppError
from app.core.pages import select_all, select_all_in
from app.domain.users import load_current_user

# The site's map position (metadata.gps_coordinates) comes as `gps`, for the "Near you" distance.
SITE_COLUMNS = "site_id, account_id, full_address, city, state, zip, is_archived, gps:metadata->gps_coordinates"
ARTICLE_COLUMNS = (
    "article_id, article_url, title, summary, published_date, account_id, site_id, company_name, street, city, state, zip, duplicates"
)


async def _team_ids(db, team_id: str) -> tuple[list[dict], list[dict]]:
    return await asyncio.gather(
        select_all(lambda: db.from_("automatisor_team_account").select("account_id").eq("team_id", team_id), order_column="id"),
        select_all(lambda: db.from_("automatisor_team_site").select("site_id, account_id").eq("team_id", team_id), order_column="id"),
    )


@endpoint("news-feed")
async def team_lists(user: CurrentUser, team_id: str) -> dict:
    """The team's account and site ids (Market Watch reloads when these change)."""
    accounts, sites = await _team_ids(user.db, team_id)
    return {"accountIds": [r["account_id"] for r in accounts], "siteIds": [r["site_id"] for r in sites]}


async def _load_articles(db) -> list[dict]:
    """Finished articles (Visited = true), with image_url when that column exists."""

    async def read(columns: str):
        return await select_all(lambda: db.from_("automatisor_global_articles").select(columns).eq("Visited", True), order_column="article_id")

    try:
        return await read(f"{ARTICLE_COLUMNS}, image_url")
    except APIError as err:
        if not re.search(r"image_url", err.message or ""):
            raise
        return await read(ARTICLE_COLUMNS)


@endpoint("news-feed")
async def bundle(user: CurrentUser, team_id: str) -> dict:
    """Every row loadNewsFeed needs, in one call."""
    db = user.db
    try:
        specs = await rows(db.from_("automatisor_category_spec").select("*"))
    except APIError as err:
        raise AppError(f"Failed to load categories: {err.message}") from err
    category_rows, articles, (team_accounts, team_sites), me = await asyncio.gather(
        select_all(lambda: db.from_("automatisor_article_categories").select("*"), order_column="article_category_id"),
        _load_articles(db),
        _team_ids(db, team_id),
        load_current_user(user),
    )
    account_ids = list(dict.fromkeys(r["account_id"] for r in articles if r.get("account_id")))
    team_account_ids = list(dict.fromkeys(r["account_id"] for r in team_accounts if r.get("account_id")))
    account_rows, site_rows, team_account_rows = await asyncio.gather(
        select_all_in(db, "accounts", "account_id, company_name, account_domain", "account_id", account_ids, order_column="account_id"),
        select_all_in(db, "account_sites", SITE_COLUMNS, "account_id", account_ids, order_column="site_id"),
        select_all_in(db, "accounts", "account_id, company_name, account_domain", "account_id", team_account_ids, order_column="account_id"),
    )
    return {
        "specs": specs,
        "categoryRows": category_rows,
        "articles": articles,
        "accountRows": account_rows,
        "siteRows": site_rows,
        "teamAccounts": team_accounts,
        "teamSites": team_sites,
        # Used to link local stories to accounts the team has since added.
        "teamAccountRows": team_account_rows,
        "userZip": str((me or {}).get("zip_code") or "").strip(),
    }


@endpoint("news-feed")
async def sites_for_accounts(user: CurrentUser, account_ids: list | None = None) -> list[dict]:
    ids = list(dict.fromkeys(str(a) for a in account_ids or [] if a))
    if not ids:
        return []
    return await select_all_in(user.db, "account_sites", SITE_COLUMNS, "account_id", ids, order_column="site_id")
