"""Called directly by HubSpot or a scheduler (no user JWT): the OAuth callback, the
"company created" webhook, and the sync-all catch-up.

Port of supabase/functions/hubspot-oauth-callback, hubspot-webhook and hubspot-sync-all.
Register in the HubSpot developer app: <PUBLIC_API_URL>/hubspot/oauth-callback (redirect URL)
and <PUBLIC_API_URL>/webhooks/hubspot (webhook target, subscription: Company created).
"""

from __future__ import annotations

import hmac
import json
import logging
import re
from datetime import datetime, timezone
from urllib.parse import urlencode

from fastapi import APIRouter, BackgroundTasks, Request
from fastapi.responses import JSONResponse, RedirectResponse

from app.core.config import get_settings
from app.core.db import APIError, maybe_one, rows, service_db
from app.domain.hubspot import (
    get_access_token,
    get_hubspot_company,
    ingest_hubspot_company,
    sync_all_teams,
)
from app.integrations.hubspot import exchange_code, verify_webhook_signature
from app.integrations.nylas import allowed_return_origin, app_url

log = logging.getLogger(__name__)
router = APIRouter(tags=["hubspot"])


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _redirect(base: str, params: dict) -> RedirectResponse:
    query = urlencode({k: v for k, v in params.items() if v})
    return RedirectResponse(f"{(base or app_url()).rstrip('/')}/integrations{'?' + query if query else ''}", status_code=302)


@router.get("/hubspot/oauth-callback")
async def hubspot_oauth_callback(request: Request):
    params = request.query_params
    state = params.get("state")
    admin = service_db()
    base = app_url()
    if state:
        try:
            row = await maybe_one(admin.from_("hubspot_oauth_state").select("return_url").eq("state", state))
        except APIError:
            row = None
        base = allowed_return_origin((row or {}).get("return_url")) or app_url()

    if params.get("error"):
        return _redirect(base, {"hubspot": "error", "reason": params.get("error_description") or params.get("error")})
    code = params.get("code")
    if not code or not state:
        return _redirect(base, {"hubspot": "error", "reason": "Missing authorization code."})

    try:
        # Use the state once so a repeated callback cannot reuse the same code.
        saved = await rows(admin.from_("hubspot_oauth_state").delete().eq("state", state).select("user_id, team_id, expires_at"))
        saved_row = saved[0] if saved else None
        expired = (
            not saved_row
            or datetime.fromisoformat(str(saved_row["expires_at"]).replace("Z", "+00:00")) < datetime.now(timezone.utc)
        )
        if expired:
            return _redirect(base, {"hubspot": "error", "reason": "This sign-in link expired. Click Connect again."})

        tokens = await exchange_code(code)
        # A new connection imports nothing until the user chooses in the Sync dialog.
        # A reconnect keeps the choice they made before.
        existing = await maybe_one(admin.from_("hubspot_connection").select("import_mode").eq("team_id", saved_row["team_id"]))
        try:
            await admin.from_("hubspot_connection").upsert(
                {
                    "import_mode": (existing or {}).get("import_mode") or "manual",
                    "team_id": saved_row["team_id"],
                    "hub_id": tokens["hubId"],
                    "hub_domain": tokens["hubDomain"],
                    "access_token": tokens["accessToken"],
                    "refresh_token": tokens["refreshToken"],
                    "expires_at": tokens["expiresAt"],
                    "status": "valid",
                    "connected_by": saved_row["user_id"],
                    "connected_at": _now(),
                    "updated_at": _now(),
                    "last_sync_error": None,
                },
                on_conflict="team_id",
                returning="minimal",
            ).execute()
        except APIError as err:
            return _redirect(base, {"hubspot": "error", "reason": err.message})
        return _redirect(base, {"hubspot": "connected"})
    except Exception as err:  # noqa: BLE001
        message = str(err) or "Could not connect HubSpot."
        log.error("[hubspot-oauth-callback] %s", message)
        return _redirect(base, {"hubspot": "error", "reason": message[:220]})


def _is_company_created(event: dict) -> bool:
    # Newer HubSpot apps may report "object.creation" with an objectType instead.
    kind = event.get("subscriptionType")
    if kind == "company.creation":
        return True
    return kind == "object.creation" and bool(
        re.search(r"company|0-2", str(event.get("objectTypeId") or event.get("objectType") or ""), re.I)
    )


async def _handle_events(events: list) -> None:
    admin = service_db()
    for event in events:
        if not isinstance(event, dict) or not _is_company_created(event):
            continue
        hub_id = str(event.get("portalId") or "")
        company_id = str(event.get("objectId") or "")
        if not hub_id or not company_id:
            continue
        connections = await rows(
            admin.from_("hubspot_connection")
            .select("team_id")
            .eq("hub_id", hub_id)
            .eq("status", "valid")
            .eq("import_mode", "auto")
        )
        for conn in connections:
            team_id = conn["team_id"]
            try:
                token = await get_access_token(team_id)
                if not token:
                    continue
                company = await get_hubspot_company(token, company_id)
                if company:
                    await ingest_hubspot_company(team_id, company)
            except Exception as err:  # noqa: BLE001
                log.error("[hubspot-webhook] %s %s %s", team_id, company_id, err)


@router.post("/webhooks/hubspot")
async def hubspot_webhook(request: Request, background: BackgroundTasks):
    """HubSpot posts a batch of events. Only "company created" matters: the company is added
    to every team connected to that HubSpot account (in auto import mode)."""
    raw = await request.body()
    ok = verify_webhook_signature(
        request.method,
        raw,
        request.headers.get("x-hubspot-signature-v3"),
        request.headers.get("x-hubspot-request-timestamp"),
    )
    if not ok:
        return JSONResponse({"error": "Invalid signature."}, status_code=401)
    try:
        events = json.loads(raw or b"[]")
    except ValueError:
        return JSONResponse({"error": "Bad payload."}, status_code=400)
    if isinstance(events, list):
        # Answer HubSpot at once; apply the events after the response.
        background.add_task(_handle_events, events)
    return JSONResponse({"ok": True})


@router.post("/hubspot/sync-all")
async def hubspot_sync_all(request: Request):
    """Catch-up for every connected team. The API also runs this every
    HUBSPOT_SYNC_INTERVAL_SECONDS. Authorized by the service role key or x-cron-secret
    (HUBSPOT_CRON_SECRET)."""
    s = get_settings()
    bearer = re.sub(r"^Bearer\s+", "", request.headers.get("authorization") or "", flags=re.I).strip()
    cron = (request.headers.get("x-cron-secret") or "").strip()
    ok_service = bool(s.supabase_service_role_key) and hmac.compare_digest(bearer.encode(), s.supabase_service_role_key.encode())
    ok_cron = bool(s.hubspot_cron_secret) and hmac.compare_digest(cron.encode(), s.hubspot_cron_secret.encode())
    if not ok_service and not ok_cron:
        return JSONResponse({"error": "Unauthorized."}, status_code=401)
    return JSONResponse({"results": await sync_all_teams()})
