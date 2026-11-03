"""Super-admin org picker and seller name. Port of frontend/src/api/workspace.js."""

from __future__ import annotations

from app.core.auth import CurrentUser
from app.core.db import APIError, maybe_one, rows, rpc
from app.core.endpoint import endpoint
from app.core.errors import AppError
from app.domain.users import load_current_user

SELLER_FALLBACK = "Your company"


@endpoint("workspace")
async def list_orgs_for_super_admin(user: CurrentUser) -> list[dict]:
    return await rows(
        user.db.from_("automatisor_org").select("org_id, company_name, company_domain").order("company_name")
    )


def person_label(u: dict | None) -> str:
    full = str((u or {}).get("full_name") or "").strip()
    if full:
        return full
    parts = [str((u or {}).get(k) or "").strip() for k in ("first_name", "last_name")]
    parts = [p for p in parts if p]
    if parts:
        return " ".join(parts)
    return str((u or {}).get("email") or "").strip()


@endpoint("workspace")
async def list_teams_for_org(user: CurrentUser, org_id: str) -> list[dict]:
    """Teams for one org, with the earliest member as the person who created the team."""
    db = user.db
    try:
        rpc_rows = await rpc(db, "list_org_teams_with_creators", {"p_org_id": org_id})
        if isinstance(rpc_rows, list):
            return [
                {
                    "team_id": r.get("team_id"),
                    "name": r.get("name"),
                    "created_by": r.get("created_by") or None,
                    "members": [m for m in (r.get("members") or []) if m] if isinstance(r.get("members"), list) else [],
                }
                for r in rpc_rows
            ]
    except APIError as err:
        msg = err.message or ""
        if "Could not find the function" not in msg and "schema cache" not in msg:
            raise

    teams = await rows(
        db.from_("automatisor_team").select("team_id, name, created_at").eq("org_id", org_id).order("created_at")
    )
    if not teams:
        return []
    team_ids = [t["team_id"] for t in teams]
    members = await rows(
        db.from_("automatisor_team_member")
        .select("team_id, user_id, created_at")
        .in_("team_id", team_ids)
        .order("created_at")
    )
    earliest: dict[str, dict] = {}
    for m in members:
        earliest.setdefault(m["team_id"], m)
    user_ids = list(dict.fromkeys(m["user_id"] for m in members if m.get("user_id")))
    users_by_id: dict[str, dict] = {}
    if user_ids:
        for u in await rows(
            db.from_("automatisor_user").select("user_id, full_name, first_name, last_name, email").in_("user_id", user_ids)
        ):
            users_by_id[u["user_id"]] = u
    members_by_team: dict[str, list[str]] = {}
    for m in members:
        label = person_label(users_by_id.get(m.get("user_id")))
        lst = members_by_team.setdefault(m["team_id"], [])
        if label:
            lst.append(label)
    out = []
    for t in teams:
        m = earliest.get(t["team_id"])
        created_by = person_label(users_by_id.get(m["user_id"]) if m else None)
        out.append(
            {
                "team_id": t["team_id"],
                "name": t["name"],
                "created_by": created_by or None,
                "members": members_by_team.get(t["team_id"], []),
            }
        )
    return out


async def _org_company_name(user: CurrentUser, org_id: str | None) -> str:
    oid = str(org_id or "").strip()
    if not oid:
        return ""
    try:
        row = await maybe_one(user.db.from_("automatisor_org").select("company_name").eq("org_id", oid))
    except APIError as err:
        raise AppError(f"Failed to load organization: {err.message}") from err
    return str((row or {}).get("company_name") or "").strip()


@endpoint("workspace")
async def get_org_company_name_for_active_team(
    user: CurrentUser, team_id: str, workspace_org_name: str | None = None
) -> str:
    """Seller display name for campaigns and messaging: the org behind the active team."""
    try:
        team_row = await maybe_one(user.db.from_("automatisor_team").select("org_id").eq("team_id", team_id))
    except APIError as err:
        raise AppError(f"Failed to load team: {err.message}") from err
    name = await _org_company_name(user, (team_row or {}).get("org_id"))
    if name:
        return name
    from_workspace = str(workspace_org_name or "").strip()
    if from_workspace:
        return from_workspace
    abm = await load_current_user(user)
    name = await _org_company_name(user, (abm or {}).get("org_id"))
    return name or SELLER_FALLBACK


@endpoint("workspace")
async def get_profile_labels(user: CurrentUser, org_id: str | None = None, team_id: str | None = None) -> dict:
    """Org and team names for the Profile page (errors become blanks, as before)."""
    org = team = None
    if org_id:
        try:
            org = await maybe_one(user.db.from_("automatisor_org").select("company_name, company_domain").eq("org_id", org_id))
        except APIError:
            org = None
    if team_id:
        try:
            team = await maybe_one(user.db.from_("automatisor_team").select("name").eq("team_id", team_id))
        except APIError:
            team = None
    return {"org": org, "team": team}
