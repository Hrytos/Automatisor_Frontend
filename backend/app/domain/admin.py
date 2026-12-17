"""Super-admin workspace provisioning and team invites.

Port of supabase/functions/{super-admin-provision-team,super-admin-team-invite} and
_shared/teamInviteEmail.ts.
"""

from __future__ import annotations

import logging
from urllib.parse import quote

from app.core.auth import CurrentUser
from app.core.config import get_settings
from app.core.db import APIError, maybe_one, rpc, service_db
from app.core.endpoint import endpoint
from app.core.errors import AppError
from app.core.super_admin import assert_super_admin
from app.domain.seed_portfolio import rollback_new_team, seed_team_portfolio
from app.integrations.email import escape_html, send_email

log = logging.getLogger(__name__)


@endpoint("admin")
async def provision_team(user: CurrentUser, company_domain: str = "", company_name: str = "", team_name: str = "Default") -> dict:
    """Find or create an org and its team; seed the demo portfolio when the team is new."""
    await assert_super_admin(user.id, user.email)
    domain = str(company_domain or "").strip()
    name = str(company_name or "").strip()
    team = str(team_name or "Default").strip() or "Default"
    if not domain:
        raise AppError("Company domain is required.")
    try:
        result = await rpc(
            user.db,
            "super_admin_provision_org_team",
            {"p_company_domain": domain, "p_company_name": name or None, "p_team_name": team},
        )
    except APIError as err:
        raise AppError(err.message or "Failed to provision organization.", 500) from err
    if not isinstance(result, dict) or not result.get("team_id") or not result.get("org_id"):
        raise AppError("Provision did not return a workspace.", 500)

    seeded = False
    if result.get("team_created"):
        admin = service_db()
        try:
            await seed_team_portfolio(admin, str(result["team_id"]))
            seeded = True
        except Exception as err:
            try:
                await rollback_new_team(admin, str(result["team_id"]), None)
            except Exception as rb:  # noqa: BLE001
                log.warning("[admin/provision-team] Rollback after seed error: %s", rb)
            raise AppError(str(err), 500) from err
    return {
        "ok": True,
        "org_id": result.get("org_id"),
        "company_name": result.get("company_name"),
        "company_domain": result.get("company_domain"),
        "team_id": result.get("team_id"),
        "team_name": result.get("team_name"),
        "org_created": bool(result.get("org_created")),
        "team_created": bool(result.get("team_created")),
        "portfolio_seeded": seeded,
    }


async def send_team_invite_email(to_email: str, signup_url: str, team_name: str, org_name: str, existing_user: bool = False) -> None:
    team_label = team_name or "your team"
    org_label = org_name or "your organization"
    if existing_user:
        html = (
            f"<p>You have been added to <strong>{escape_html(org_label)}</strong> on Automatisor as an admin for team "
            f"<strong>{escape_html(team_label)}</strong>.</p>\n"
            f'    <p><a href="{escape_html(signup_url)}">Sign in to switch to this team</a>. You already have an account, '
            "so there is no signup. The link expires in 14 days.</p>\n"
            "    <p>If you did not expect this invite, you can ignore this email.</p>"
        )
        text = f"You have been added to {org_label} on Automatisor (team: {team_label}). Sign in to switch to this team: {signup_url}"
    else:
        html = (
            f"<p>You have been invited to join <strong>{escape_html(org_label)}</strong> on Automatisor as an admin for team "
            f"<strong>{escape_html(team_label)}</strong>.</p>\n"
            f'    <p><a href="{escape_html(signup_url)}">Complete signup</a> using this email address. The link expires in 14 days.</p>\n'
            "    <p>If you did not expect this invite, you can ignore this email.</p>"
        )
        text = f"You have been invited to join {org_label} on Automatisor (team: {team_label}). Complete signup: {signup_url}"
    await send_email(to_email, f"You're invited to {team_label} on Automatisor", text, html)


async def send_invite_accepted_email(to_email: str, joiner_name: str, joiner_email: str, team_name: str) -> None:
    """Tell the inviter that the person they invited has signed in and joined."""
    from app.core.config import get_settings

    team_label = team_name or "your team"
    who = f"{joiner_name} ({joiner_email})" if joiner_name and joiner_name.lower() != joiner_email.lower() else joiner_email
    app_url = get_settings().app_url.rstrip("/")
    html = (
        f"<p><strong>{escape_html(who)}</strong> signed in and joined <strong>{escape_html(team_label)}</strong> on Automatisor.</p>\n"
        f'    <p><a href="{escape_html(app_url)}">Open Automatisor</a> to see the notification.</p>'
    )
    text = f"{who} signed in and joined {team_label} on Automatisor. Open Automatisor: {app_url}"
    await send_email(to_email, f"{who} joined {team_label} on Automatisor", text, html)


@endpoint("admin")
async def team_invite(user: CurrentUser, team_id: str = "", email: str = "") -> dict:
    """Invite someone as admin of a team and email them the link."""
    await assert_super_admin(user.id, user.email)
    tid = str(team_id or "").strip()
    addr = str(email or "").strip().lower()
    if not tid or not addr:
        raise AppError("teamId and email are required.")
    try:
        upserted = await rpc(user.db, "super_admin_upsert_team_invite", {"p_team_id": tid, "p_email": addr})
    except APIError as err:
        raise AppError(err.message or "Failed to create invite.", 500) from err
    token = str(upserted.get("token") or "") if isinstance(upserted, dict) else ""
    if not token:
        raise AppError("Invite token was not returned.", 500)

    admin = service_db()
    team = await maybe_one(admin.from_("automatisor_team").select("name, org_id").eq("team_id", tid))
    org_name = ""
    if (team or {}).get("org_id"):
        org = await maybe_one(admin.from_("automatisor_org").select("company_name").eq("org_id", team["org_id"]))
        org_name = str((org or {}).get("company_name") or "")
    app_url = get_settings().app_url.rstrip("/")
    signup_url = f"{app_url}/signup?invite={quote(token, safe='')}"
    existing = await maybe_one(admin.from_("automatisor_user").select("user_id").ilike("email", addr).limit(1))
    try:
        await send_team_invite_email(addr, signup_url, str((team or {}).get("name") or ""), org_name, bool((existing or {}).get("user_id")))
    except Exception as err:
        raise AppError(f"{err} Set SES_SMTP_USER and SES_SMTP_PASSWORD on the backend (same as approval email).", 500) from err
    return {"ok": True, "email": addr, "team_id": tid}
