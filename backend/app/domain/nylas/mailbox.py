"""Connect, check and disconnect the user's sending mailbox. Port of the nylas-mailbox edge function."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone

from app.core.auth import CurrentUser
from app.core.config import get_settings
from app.core.db import maybe_one, rows, service_db
from app.core.endpoint import endpoint
from app.core.errors import AppError
from app.domain.nylas.campaign import acting_user_id
from app.integrations.nylas import allowed_return_origin, app_url, build_hosted_auth_url, ensure_nylas_resources, random_state


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


@endpoint("mailbox")
async def setup(user: CurrentUser) -> dict:
    """Register the callback URI, connectors and webhook in Nylas (returns warnings)."""
    return await ensure_nylas_resources()


@endpoint("mailbox")
async def status(user: CurrentUser, team_id: str = "") -> dict:
    uid = await acting_user_id(user)
    data = await maybe_one(
        service_db().from_("nylas_mailbox").select("email, provider, status, display_name, connected_at").eq("user_id", uid)
    )
    return {"mailbox": data or None}


@endpoint("mailbox")
async def disconnect(user: CurrentUser) -> dict:
    uid = await acting_user_id(user)
    admin = service_db()
    updated = await rows(
        admin.from_("nylas_mailbox").update({"status": "disconnected", "updated_at": _now()}).eq("user_id", uid).select("id")
    )
    if updated:
        await rows(
            admin.from_("campaign_enrollment")
            .update({"status": "paused", "pause_reason": "disconnected", "updated_at": _now()}, returning="minimal")
            .eq("mailbox_id", updated[0]["id"])
            .eq("status", "active")
        )
    return {"ok": True}


@endpoint("mailbox")
async def start(user: CurrentUser, team_id: str = "", provider: str = "google", return_url: str = "") -> dict:
    """Start Nylas hosted sign-in. Returns the URL to open."""
    prov = "microsoft" if provider == "microsoft" else "google"
    # Microsoft is coming soon. Turn it on with NYLAS_MICROSOFT_ENABLED=true.
    if prov == "microsoft" and not get_settings().nylas_microsoft_enabled:
        raise AppError("Microsoft Outlook is coming soon.")
    uid = await acting_user_id(user)
    admin = service_db()
    memberships = await rows(admin.from_("automatisor_team_member").select("team_id").eq("user_id", uid))
    own_team = next((r["team_id"] for r in memberships if r.get("team_id") == team_id), None) or (
        memberships[0]["team_id"] if memberships else None
    )
    if not own_team:
        raise AppError("You are not a member of a team.", 403)
    resources = await ensure_nylas_resources()
    state = random_state()
    await rows(admin.from_("nylas_oauth_state").delete(returning="minimal").lt("expires_at", _now()))
    await rows(
        admin.from_("nylas_oauth_state").insert(
            {
                "state": state,
                "user_id": uid,
                "team_id": own_team,
                "code_verifier": "",
                "provider": prov,
                "return_url": allowed_return_origin(return_url) or app_url(),
                "expires_at": (datetime.now(timezone.utc) + timedelta(minutes=15)).isoformat(),
            },
            returning="minimal",
        )
    )
    url = build_hosted_auth_url(prov, state, user.email or "")
    return {"url": url, "warnings": resources["warnings"], "webhookSecret": resources["webhookSecret"]}
