"""Campaign rows and cohort context. Port of the queries in frontend/src/api/campaigns.js.

The browser keeps shaping rows for display (mapCampaignRow, summaries); these functions
load and write automatisor_campaign and are shared with the campaign builder.
"""

from __future__ import annotations

import asyncio

from app.core.auth import CurrentUser
from app.core.db import APIError, maybe_one, one, rows
from app.core.endpoint import endpoint
from app.core.errors import AppError
from app.core.super_admin import is_super_admin

TEAM_AVATAR_COLORS = ["#fa8c16", "#4C6FFF", "#13c2c2", "#eb2f96", "#722ed1", "#52c41a"]
CAMPAIGN_SELECT = (
    "campaign_id, project_id, team_id, name, status, goal, messaging_content, campaign_sequence, sequence_selection, "
    "engagement_heatmap, tags, started_on, latest_update, metadata"
)
INSERT_COLUMNS = {
    "project_id", "team_id", "name", "status", "goal", "messaging_content", "campaign_sequence",
    "sequence_selection", "metadata", "started_on", "latest_update",
}
UPDATE_COLUMNS = {
    "goal", "messaging_content", "campaign_sequence", "sequence_selection", "status", "started_on", "metadata", "latest_update", "name",
}


def _display_name(u: dict | None) -> str:
    u = u or {}
    return u.get("full_name") or " ".join(x for x in (u.get("first_name"), u.get("last_name")) if x) or u.get("email") or "Member"


async def load_team_members(db, team_id: str | None) -> dict:
    if not team_id:
        return {"teamName": "", "team": []}

    async def team_row():
        try:
            return await maybe_one(db.from_("automatisor_team").select("name").eq("team_id", team_id))
        except APIError:
            return None

    async def members():
        try:
            return await rows(db.from_("automatisor_team_member").select("user_id").eq("team_id", team_id)), None
        except APIError as err:
            return [], err

    team, (mems, mem_err) = await asyncio.gather(team_row(), members())
    if mem_err or not mems:
        name = (team or {}).get("name") or ""
        return {
            "teamName": name,
            "team": [{"name": name, "label": name[:1].upper(), "background": "#fa8c16", "color": "#fff"}] if name else [],
        }
    user_ids = [m["user_id"] for m in mems if m.get("user_id")]
    try:
        users = await rows(db.from_("automatisor_user").select("user_id, full_name, first_name, last_name, email").in_("user_id", user_ids))
    except APIError:
        users = []
    visible = [u for u in users if not is_super_admin(u.get("user_id"))]
    team_list = []
    for i, u in enumerate(visible):
        name = _display_name(u)
        team_list.append(
            {"userId": u["user_id"], "name": name, "label": name[:1].upper(), "background": TEAM_AVATAR_COLORS[i % len(TEAM_AVATAR_COLORS)], "color": "#fff"}
        )
    team_name = (team or {}).get("name") or ""
    if not str(team_name).strip() and team_list:
        team_name = ", ".join(m["name"] for m in team_list if m["name"])
    return {"teamName": team_name, "team": team_list}


@endpoint("campaigns")
async def get_team_members_for_team(user: CurrentUser, team_id: str | None = None) -> dict:
    return await load_team_members(user.db, team_id)


async def load_project_context(db, project_id: str | None) -> dict:
    project = None
    if project_id:
        try:
            project = await maybe_one(db.from_("automatisor_project").select("name, created_at, team_id, owner_name").eq("project_id", project_id))
        except APIError:
            project = None
    p = project or {}
    project_name = p.get("name") or ""
    team_id = p.get("team_id")
    members = await load_team_members(db, team_id)
    team_name = members["teamName"]
    if not str(team_name).strip():
        owner = str(p.get("owner_name") or "").strip()
        if owner and owner != "—":
            team_name = owner
    return {
        "projectId": project_id,
        "projectName": project_name,
        "teamId": team_id,
        "teamName": team_name,
        "team": members["team"],
        "startedOn": str(p["created_at"])[:10] if p.get("created_at") else None,
        "latestUpdate": f'Cohort "{project_name}" created' if project_name else "Cohort created",
    }


@endpoint("campaigns")
async def project_context(user: CurrentUser, project_id: str | None = None) -> dict:
    """Cohort header fields: project name, team members, start date."""
    return await load_project_context(user.db, project_id)


async def fetch_campaign_rows(db, project_id: str) -> list[dict]:
    try:
        return await rows(db.from_("automatisor_campaign").select(CAMPAIGN_SELECT).eq("project_id", project_id).order("created_at"))
    except APIError as err:
        raise AppError(f"Failed to load campaigns: {err.message}") from err


@endpoint("campaigns")
async def list_rows(user: CurrentUser, project_id: str) -> list[dict]:
    """Raw automatisor_campaign rows for a cohort, oldest first."""
    return await fetch_campaign_rows(user.db, project_id)


async def insert_campaign_row(db, values: dict, error_label: str = "Failed to create campaign") -> dict:
    payload = {k: v for k, v in values.items() if k in INSERT_COLUMNS}
    try:
        return await one(db.from_("automatisor_campaign").insert(payload).select(CAMPAIGN_SELECT))
    except APIError as err:
        raise AppError(f"{error_label}: {err.message}") from err


@endpoint("campaigns")
async def insert_row(user: CurrentUser, values: dict, error_label: str = "Failed to create campaign") -> dict:
    """Create one campaign row (per-account shell or archived shell)."""
    return await insert_campaign_row(user.db, values or {}, error_label)


async def update_campaign_row(db, campaign_id: str, patch: dict) -> None:
    payload = {k: v for k, v in (patch or {}).items() if k in UPDATE_COLUMNS}
    try:
        await rows(db.from_("automatisor_campaign").update(payload, returning="minimal").eq("campaign_id", campaign_id))
    except APIError as err:
        raise AppError(f"Failed to update campaign: {err.message}") from err


@endpoint("campaigns")
async def update_row(user: CurrentUser, campaign_id: str, patch: dict) -> None:
    await update_campaign_row(user.db, campaign_id, patch)


# ---------- live campaigns (Nylas sends) ----------

CAMPAIGN_STATUS_LAUNCHED = "Launched"


def campaign_context_account_id(row: dict | None) -> str:
    """metadata.builder.contextAccountId (getCampaignContextAccountId in lib/campaignBuilderState.js)."""
    meta = (row or {}).get("metadata")
    builder = meta.get("builder") if isinstance(meta, dict) else None
    return str((builder or {}).get("contextAccountId") or "").strip() if isinstance(builder, dict) else ""


async def stop_live_campaign_sends_if_needed(
    user: CurrentUser, team_id: str, campaign_id: str | None, status: str, project_id: str, account_id: str
) -> None:
    """Stop queued Nylas sends when a live (Launched) campaign is archived or removed."""
    if not campaign_id or not project_id or not account_id:
        return
    if str(status or "") != CAMPAIGN_STATUS_LAUNCHED:
        return
    from app.domain.nylas.campaign import stop_campaign

    await stop_campaign(user, team_id=team_id, project_id=project_id, account_id=account_id)
