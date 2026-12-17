"""Nylas v3 API: requests, hosted OAuth, webhook signatures, app setup.

Port of supabase/functions/_shared/nylas.ts and nylasHttp.ts.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import re
import secrets
from urllib.parse import urlencode, urlparse

from app.core.config import get_settings
from app.core.db import http_client

GOOGLE_SCOPES = [
    "openid",
    "https://www.googleapis.com/auth/userinfo.email",
    "https://www.googleapis.com/auth/gmail.send",
    "https://www.googleapis.com/auth/gmail.readonly",
]
MICROSOFT_SCOPES = ["User.Read", "Mail.Read", "Mail.Send", "offline_access"]

WEBHOOK_TRIGGERS = [
    "message.created",
    "message.updated",
    "thread.replied",
    "message.opened",
    "message.link_clicked",
    "message.bounce_detected",
    "message.send_success",
    "message.send_failed",
    "grant.expired",
    "grant.updated",
]

GMAIL_SCOPE_NOTE = (
    "Gmail read access uses gmail.readonly, a restricted scope. Submit the Google OAuth app for verification, "
    "or use the Nylas Google Shared App, before production users connect Gmail."
)


class NylasError(Exception):
    def __init__(self, message: str, status: int = 0, retry_after: float = 0, payload=None):
        super().__init__(message)
        self.message = message
        self.status = status
        self.retry_after = retry_after
        self.payload = payload


def api_uri() -> str:
    return (get_settings().nylas_api_uri or "https://api.us.nylas.com").rstrip("/")


def app_url() -> str:
    return (get_settings().app_url or "https://app.automatisor.com").rstrip("/")


def public_api_base() -> str:
    return (get_settings().public_api_url or "").rstrip("/")


def oauth_redirect_uri() -> str:
    return f"{public_api_base()}/nylas/oauth-callback"


def webhook_url() -> str:
    return f"{public_api_base()}/webhooks/nylas"


def scopes_for_provider(provider: str) -> list[str]:
    return MICROSOFT_SCOPES if provider == "microsoft" else GOOGLE_SCOPES


def allowed_return_origin(value) -> str:
    """Where to send the browser after OAuth: production, APP_URL, or a local dev server."""
    raw = str(value or "").strip()
    if not raw:
        return ""
    try:
        parsed = urlparse(raw)
    except ValueError:
        return ""
    if not parsed.scheme or not parsed.netloc:
        return ""
    origin = f"{parsed.scheme}://{parsed.netloc}"
    app = urlparse(app_url())
    app_origin = f"{app.scheme}://{app.netloc}" if app.scheme and app.netloc else ""
    if origin == "https://app.automatisor.com" or (app_origin and origin == app_origin):
        return origin
    if re.match(r"^http://(localhost|127\.0\.0\.1)(:\d+)?$", origin):
        return origin
    return ""


async def nylas_fetch(path: str, method: str = "GET", body=None, headers: dict | None = None):
    key = get_settings().nylas_api_key
    if not key:
        raise NylasError("NYLAS_API_KEY is not set on the backend.")
    res = await http_client().request(
        method,
        f"{api_uri()}{path}",
        headers={
            "Authorization": f"Bearer {key}",
            "Accept": "application/json",
            **({"Content-Type": "application/json"} if body is not None else {}),
            **(headers or {}),
        },
        content=json.dumps(body) if body is not None else None,
    )
    text = res.text
    try:
        payload = json.loads(text) if text else None
    except ValueError:
        payload = {"raw": text}
    if res.status_code >= 400:
        err = (payload or {}).get("error") if isinstance(payload, dict) else None
        detail = ""
        if isinstance(err, dict):
            detail = err.get("message") or err.get("error") or err.get("type") or ""
        elif isinstance(err, str):
            detail = err
        if not detail and isinstance(payload, dict):
            detail = payload.get("message") or ""
        message = f"{detail} (Nylas HTTP {res.status_code})" if detail else f"Nylas request failed ({res.status_code})"
        try:
            retry_after = float(res.headers.get("Retry-After") or 0)
        except ValueError:
            retry_after = 0
        raise NylasError(message, res.status_code, retry_after, payload)
    return payload


def random_state() -> str:
    return base64.urlsafe_b64encode(secrets.token_bytes(24)).decode().rstrip("=")


def build_hosted_auth_url(provider: str, state: str, login_hint: str = "") -> str:
    """Hosted OAuth for a server-side token exchange (API key as client_secret). No PKCE."""
    client_id = get_settings().nylas_client_id
    if not client_id:
        raise NylasError("NYLAS_CLIENT_ID is not set on the backend.")
    params = {
        "client_id": client_id,
        "redirect_uri": oauth_redirect_uri(),
        "response_type": "code",
        "access_type": "offline",
        "provider": provider,
        "state": state,
        "scope": " ".join(scopes_for_provider(provider)),
    }
    if login_hint:
        params["login_hint"] = login_hint
    return f"{api_uri()}/v3/connect/auth?{urlencode(params)}"


async def exchange_auth_code(code: str) -> dict:
    s = get_settings()
    payload = await nylas_fetch(
        "/v3/connect/token",
        method="POST",
        body={
            "client_id": s.nylas_client_id,
            "client_secret": s.nylas_api_key,
            "grant_type": "authorization_code",
            "code": code,
            "redirect_uri": oauth_redirect_uri(),
        },
    )
    payload = payload or {}
    data = payload.get("data") or {}
    grant_id = payload.get("grant_id") or data.get("grant_id")
    if not grant_id:
        raise NylasError("Nylas did not return a grant id.")
    return {
        "grantId": grant_id,
        "email": payload.get("email") or data.get("email") or "",
        "provider": payload.get("provider") or data.get("provider") or "",
    }


def verify_signature(raw_body: bytes, signature: str | None) -> bool:
    secret = get_settings().nylas_webhook_secret
    if not secret or not signature:
        return False
    expected = hmac.new(secret.encode(), raw_body, hashlib.sha256).hexdigest()
    received = re.sub(r"^sha256=", "", str(signature).strip(), flags=re.I).lower()
    return hmac.compare_digest(expected, received)


# ---------- app setup (callback URI, connectors, webhook) ----------


def _list_of(payload) -> list:
    rows = (payload or {}).get("data") if isinstance(payload, dict) else payload
    return rows if isinstance(rows, list) else []


async def _ensure_redirect_uri(warnings: list[str]) -> None:
    url = oauth_redirect_uri()
    if not url.startswith("http"):
        warnings.append("PUBLIC_API_URL is missing, so the OAuth callback could not be registered.")
        return
    try:
        rows = _list_of(await nylas_fetch("/v3/applications/redirect-uris"))
        if any(r.get("url") == url or r.get("redirect_uri") == url for r in rows if isinstance(r, dict)):
            return
        await nylas_fetch("/v3/applications/redirect-uris", method="POST", body={"url": url, "platform": "web"})
    except NylasError as err:
        warnings.append(
            f"Could not register the callback URI automatically ({err.message}). Add {url} under Hosted Authentication → Callback URIs."
        )


async def _ensure_connector(provider: str, settings: dict | None, scope: list[str], warnings: list[str]) -> bool:
    try:
        rows = _list_of(await nylas_fetch("/v3/connectors"))
    except NylasError as err:
        warnings.append(f"Could not list connectors: {err.message}")
        return False
    if any(isinstance(r, dict) and r.get("provider") == provider for r in rows):
        return True
    if not settings:
        warnings.append(
            "Google connector is missing. Set NYLAS_GOOGLE_CLIENT_ID and NYLAS_GOOGLE_CLIENT_SECRET, or create the connector in the Nylas dashboard."
            if provider == "google"
            else "Microsoft connector is missing. Set NYLAS_MICROSOFT_CLIENT_ID and NYLAS_MICROSOFT_CLIENT_SECRET, or create the connector in the Nylas dashboard."
        )
        return False
    try:
        await nylas_fetch("/v3/connectors", method="POST", body={"provider": provider, "settings": settings, "scope": scope})
        return True
    except NylasError as err:
        warnings.append(f"Could not create the {provider} connector: {err.message}")
        return False


async def _ensure_webhook(warnings: list[str]) -> str | None:
    destination = webhook_url()
    if not destination.startswith("http"):
        warnings.append("PUBLIC_API_URL is missing, so the webhook could not be registered.")
        return None
    s = get_settings()
    try:
        rows = _list_of(await nylas_fetch("/v3/webhooks"))
        if any(isinstance(r, dict) and r.get("webhook_url") == destination for r in rows):
            if not s.nylas_webhook_secret:
                warnings.append("Webhook already exists. Set NYLAS_WEBHOOK_SECRET to the secret from when it was created.")
            return None
        created = await nylas_fetch(
            "/v3/webhooks",
            method="POST",
            body={"trigger_types": WEBHOOK_TRIGGERS, "webhook_url": destination, "description": "Automatisor campaign mailbox"},
        )
        created = created or {}
        secret = (created.get("data") or {}).get("webhook_secret") or created.get("webhook_secret")
        if secret and not s.nylas_webhook_secret:
            warnings.append("Copy webhookSecret into the NYLAS_WEBHOOK_SECRET backend setting. It is only returned once.")
        return secret
    except NylasError as err:
        warnings.append(f"Could not create the webhook: {err.message}")
        return None


async def ensure_nylas_resources() -> dict:
    """Create the callback URI, provider connectors and webhook when secrets are present."""
    s = get_settings()
    warnings: list[str] = []
    if not s.nylas_api_key:
        warnings.append("NYLAS_API_KEY is not set.")
    if not s.nylas_client_id:
        warnings.append("NYLAS_CLIENT_ID is not set.")
    warnings.append(GMAIL_SCOPE_NOTE)
    if not s.nylas_api_key or not s.nylas_client_id:
        return {"ok": False, "warnings": warnings, "webhookSecret": None}
    await _ensure_redirect_uri(warnings)
    google = (
        {"client_id": s.nylas_google_client_id, "client_secret": s.nylas_google_client_secret}
        if s.nylas_google_client_id and s.nylas_google_client_secret
        else None
    )
    await _ensure_connector("google", google, GOOGLE_SCOPES, warnings)
    # Microsoft is coming soon. Skip its connector (and its warnings) until it is switched on.
    if s.nylas_microsoft_enabled:
        ms = (
            {"client_id": s.nylas_microsoft_client_id, "client_secret": s.nylas_microsoft_client_secret, "tenant": "common"}
            if s.nylas_microsoft_client_id and s.nylas_microsoft_client_secret
            else None
        )
        await _ensure_connector("microsoft", ms, MICROSOFT_SCOPES, warnings)
    webhook_secret = await _ensure_webhook(warnings)
    blocking = [w for w in warnings if not w.startswith("Gmail read access")]
    return {"ok": not blocking, "warnings": warnings, "webhookSecret": webhook_secret}
