"""Called directly by Nylas or the database (no user JWT): the Nylas webhook, the OAuth
callback, the "send due campaign emails" job, and the report-ready notification emails.

Port of supabase/functions/nylas-webhook, nylas-oauth-callback and nylas-send-due.
After go-live, register in Nylas: <PUBLIC_API_URL>/nylas/oauth-callback (Hosted auth →
Callback URIs) and <PUBLIC_API_URL>/webhooks/nylas (Webhooks).
"""

from __future__ import annotations

import hmac
import json
import logging
import re
from datetime import datetime, timezone
from urllib.parse import urlencode

from fastapi import APIRouter, BackgroundTasks, Request
from fastapi.responses import JSONResponse, PlainTextResponse, RedirectResponse

from app.core.config import get_settings
from app.core.db import APIError, maybe_one, rows, service_db
from app.domain.nylas.campaign import handle_nylas_notification, send_due_steps
from app.integrations.nylas import allowed_return_origin, app_url, exchange_auth_code, verify_signature

log = logging.getLogger(__name__)
router = APIRouter(tags=["nylas"])


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


# ---------- webhook ----------


async def _handle(payload: dict) -> None:
    try:
        await handle_nylas_notification(payload)
    except Exception:  # noqa: BLE001
        log.exception("[nylas-webhook] event failed")


@router.get("/webhooks/nylas")
async def nylas_webhook_challenge(challenge: str = ""):
    return PlainTextResponse(challenge or "ok")


@router.post("/webhooks/nylas")
async def nylas_webhook(request: Request, background: BackgroundTasks):
    raw = await request.body()
    if not raw:
        return PlainTextResponse("ok")
    try:
        payload = json.loads(raw)
    except ValueError:
        return PlainTextResponse("Invalid JSON", status_code=400)
    if isinstance(payload, dict) and payload.get("challenge"):
        return PlainTextResponse(str(payload["challenge"]))
    if not verify_signature(raw, request.headers.get("x-nylas-signature")):
        return PlainTextResponse("Invalid signature", status_code=401)
    # Answer Nylas at once; apply the event after the response.
    background.add_task(_handle, payload if isinstance(payload, dict) else {})
    return PlainTextResponse("ok")


# ---------- OAuth callback ----------


def _redirect(base: str, params: dict) -> RedirectResponse:
    query = urlencode({k: v for k, v in params.items() if v})
    return RedirectResponse(f"{(base or app_url()).rstrip('/')}/integrations{'?' + query if query else ''}", status_code=302)


async def _return_base(state: str | None) -> str:
    if not state:
        return app_url()
    try:
        row = await maybe_one(service_db().from_("nylas_oauth_state").select("return_url").eq("state", state))
    except APIError:
        row = None
    return allowed_return_origin((row or {}).get("return_url")) or app_url()


@router.get("/nylas/oauth-callback")
async def nylas_oauth_callback(request: Request):
    params = request.query_params
    state = params.get("state")
    base = await _return_base(state)
    if params.get("error"):
        return _redirect(base, {"mailbox": "error", "reason": params.get("error_description") or params.get("error")})
    code = params.get("code")
    if not code or not state:
        return _redirect(base, {"mailbox": "error", "reason": "Missing authorization code."})
    admin = service_db()
    try:
        pending = await maybe_one(admin.from_("nylas_oauth_state").select("expires_at").eq("state", state))
        if pending and datetime.fromisoformat(str(pending["expires_at"]).replace("Z", "+00:00")) < datetime.now(timezone.utc):
            await rows(admin.from_("nylas_oauth_state").delete(returning="minimal").eq("state", state))
            return _redirect(base, {"mailbox": "error", "reason": "This sign-in link expired. Try again."})
        # Consume state once so a double callback cannot exchange the same code twice.
        saved = await rows(admin.from_("nylas_oauth_state").delete().eq("state", state).select("user_id, team_id, provider"))
        if not saved:
            return _redirect(base, {"mailbox": "error", "reason": "This sign-in link expired or was already used. Click Connect again."})
        saved_row = saved[0]
        exchanged = await exchange_auth_code(code)
        try:
            mailbox = await rows(
                admin.from_("nylas_mailbox")
                .upsert(
                    {
                        "user_id": saved_row["user_id"],
                        "team_id": saved_row["team_id"],
                        "grant_id": exchanged["grantId"],
                        "email": exchanged.get("email") or "",
                        "provider": exchanged.get("provider") or saved_row.get("provider"),
                        "status": "valid",
                        "connected_at": _now(),
                        "updated_at": _now(),
                    },
                    on_conflict="user_id",
                )
                .select("id")
            )
        except APIError as err:
            return _redirect(base, {"mailbox": "error", "reason": err.message})
        if mailbox:
            await rows(
                admin.from_("campaign_enrollment")
                .update({"status": "active", "pause_reason": None, "updated_at": _now()}, returning="minimal")
                .eq("mailbox_id", mailbox[0]["id"])
                .eq("status", "paused")
                .in_("pause_reason", ["grant_expired", "disconnected"])
            )
        return _redirect(base, {"mailbox": "connected"})
    except Exception as err:  # noqa: BLE001
        message = str(err) or "Could not connect the mailbox."
        if re.search(r"invalid_grant", message, re.I):
            message = (
                "OAuth code was rejected (invalid_grant). Add the backend callback URI in Nylas Hosted auth, "
                "then click Connect once and finish within a few minutes."
            )
        log.error("[nylas-oauth-callback] %s", message)
        return _redirect(base, {"mailbox": "error", "reason": message[:220]})


# ---------- scheduled send ----------


def _secret_keys() -> list[str]:
    s = get_settings()
    keys = [v.strip() for v in (s.supabase_service_role_key, s.supabase_secret_key, s.nylas_cron_secret) if v and v.strip()]
    if s.supabase_secret_keys:
        try:
            named = json.loads(s.supabase_secret_keys)
        except ValueError:
            named = None  # Named secret keys are optional. A bad value must not open the route.
        if isinstance(named, dict):
            keys += [v.strip() for v in named.values() if isinstance(v, str) and v.strip()]
    return keys


def _bearer_of(request: Request) -> str:
    return re.sub(r"^Bearer\s+", "", request.headers.get("authorization") or "", flags=re.I).strip()


def _key_kind(value: str) -> str:
    if not value:
        return "missing"
    if value.startswith("sb_secret_"):
        return "secret"
    if value.startswith("sb_publishable_"):
        return "publishable"
    return "jwt" if value.startswith("eyJ") else "other"


async def _is_signed_service_role(bearer: str) -> bool:
    """The cron may send the legacy service_role JWT, which is not always equal to the
    configured key. Auth checks the signature: a real service_role key has no user id, so
    Auth answers "missing sub claim"; a forged token fails the signature check instead."""
    import jwt as pyjwt

    from app.core.db import http_client

    s = get_settings()
    try:
        payload = pyjwt.decode(bearer, options={"verify_signature": False})
    except pyjwt.PyJWTError:
        return False
    if payload.get("role") != "service_role":
        return False
    ref = (re.match(r"https?://([^.]+)\.", s.supabase_url or "") or [None, ""])[1]
    if ref and payload.get("ref") and payload["ref"] != ref:
        return False
    if payload.get("exp") and float(payload["exp"]) < datetime.now(timezone.utc).timestamp():
        return False
    if s.supabase_jwt_secret:
        try:
            pyjwt.decode(bearer, s.supabase_jwt_secret, algorithms=["HS256"], options={"verify_aud": False})
            return True
        except pyjwt.PyJWTError:
            return False
    if not s.supabase_url or not s.supabase_anon_key:
        return False
    res = await http_client().get(
        f"{s.supabase_url.rstrip('/')}/auth/v1/user",
        headers={"Authorization": f"Bearer {bearer}", "apikey": s.supabase_anon_key.strip()},
    )
    return "missing sub claim" in res.text and not re.search(r"signature is invalid", res.text, re.I)


async def _authorized(request: Request) -> bool:
    """Accepts the project secret key on the apikey header (what the Supabase Cron form
    sends), Authorization: Bearer <service role key>, or x-cron-secret: <NYLAS_CRON_SECRET>.
    A publishable key is rejected."""
    accepted = _secret_keys()
    presented = [
        v
        for v in (_bearer_of(request), (request.headers.get("apikey") or "").strip(), (request.headers.get("x-cron-secret") or "").strip())
        if v
    ]
    if any(hmac.compare_digest(p.encode(), a.encode()) for p in presented for a in accepted):
        return True
    bearer = _bearer_of(request)
    return bool(bearer) and await _is_signed_service_role(bearer)


@router.post("/notifications/send-emails")
async def notification_emails(request: Request):
    """Called by the database when a site report turns ready (was send-notification-emails).
    Authorized by x-cron-secret (checked against the vault with check_notify_cron_secret)
    or the service role key."""
    from app.core.db import rpc
    from app.domain.notification_emails import send_pending_notification_emails

    s = get_settings()
    auth = request.headers.get("authorization") or ""
    ok = bool(s.supabase_service_role_key and auth == f"Bearer {s.supabase_service_role_key}")
    header = request.headers.get("x-cron-secret") or ""
    if not ok and header:
        try:
            ok = (await rpc(service_db(), "check_notify_cron_secret", {"p_secret": header})) is True
        except APIError as err:
            log.error("[send-notification-emails] secret check %s", err.message)
    if not ok:
        return JSONResponse({"error": "Not authorized."}, status_code=401)
    try:
        return JSONResponse({"ok": True, **await send_pending_notification_emails()})
    except Exception as err:  # noqa: BLE001
        log.exception("[send-notification-emails] failed")
        return JSONResponse({"error": str(err) or "Notification email run failed."}, status_code=500)


@router.post("/nylas/send-due")
async def nylas_send_due(request: Request):
    if not await _authorized(request):
        log.warning(
            "[nylas-send-due] rejected authorization=%s apikey=%s cron=%s",
            _key_kind(_bearer_of(request)),
            _key_kind((request.headers.get("apikey") or "").strip()),
            "present" if request.headers.get("x-cron-secret") else "missing",
        )
        return JSONResponse({"error": "Not authorized."}, status_code=401)
    try:
        return JSONResponse({"ok": True, **await send_due_steps(limit=25)})
    except Exception as err:  # noqa: BLE001
        log.exception("[nylas-send-due] failed")
        return JSONResponse({"error": str(err) or "Send queue failed."}, status_code=500)
