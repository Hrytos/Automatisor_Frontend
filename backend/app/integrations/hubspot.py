"""HubSpot HTTP: OAuth, the CRM companies API, and the webhook signature.

Port of the HTTP half of supabase/functions/_shared/hubspot.ts. In the HubSpot developer app,
register <PUBLIC_API_URL>/hubspot/oauth-callback as the redirect URL and
<PUBLIC_API_URL>/webhooks/hubspot as the webhook target (subscription: Company created).
"""

from __future__ import annotations

import asyncio
import base64
import hashlib
import hmac
import secrets
import time
from datetime import datetime, timedelta, timezone
from urllib.parse import quote, urlencode

from app.core.config import get_settings
from app.core.db import http_client
from app.integrations.nylas import public_api_base

API = "https://api.hubapi.com"
HUBSPOT_SCOPES = ["crm.objects.companies.read", "crm.objects.companies.write"]
ADDRESS_PROPS = "name,domain,address,city,state,zip,country"


class HubspotError(Exception):
    def __init__(self, message: str, status: int = 0, category: str = ""):
        super().__init__(message)
        self.status = status
        self.category = category


def client_id() -> str:
    return get_settings().hubspot_client_id


def _client_secret() -> str:
    return get_settings().hubspot_client_secret


def oauth_redirect_uri() -> str:
    return f"{public_api_base()}/hubspot/oauth-callback"


def webhook_uri() -> str:
    return f"{public_api_base()}/webhooks/hubspot"


def random_state() -> str:
    return secrets.token_hex(24)


def build_auth_url(state: str) -> str:
    if not client_id():
        raise HubspotError("HUBSPOT_CLIENT_ID is not set on the API.")
    query = urlencode(
        {"client_id": client_id(), "redirect_uri": oauth_redirect_uri(), "scope": " ".join(HUBSPOT_SCOPES), "state": state},
        quote_via=quote,
    )
    return f"https://app.hubspot.com/oauth/authorize?{query}"


def _expires_at(tokens: dict) -> str:
    seconds = float(tokens.get("expires_in") or 0) or 1800
    return (datetime.now(timezone.utc) + timedelta(seconds=seconds)).isoformat()


async def _token_request(params: dict) -> dict:
    res = await http_client().post(
        f"{API}/oauth/v1/token",
        data={"client_id": client_id(), "client_secret": _client_secret(), **params},
        headers={"Accept": "application/json"},
    )
    try:
        payload = res.json()
    except ValueError:
        payload = {}
    if res.status_code >= 400:
        payload = payload if isinstance(payload, dict) else {}
        raise HubspotError(
            payload.get("message") or f"HubSpot token request failed ({res.status_code}).",
            res.status_code,
            payload.get("status") or payload.get("error") or "",
        )
    return payload


async def exchange_code(code: str) -> dict:
    if not client_id() or not _client_secret():
        raise HubspotError("HUBSPOT_CLIENT_ID and HUBSPOT_CLIENT_SECRET must be set on the API.")
    tokens = await _token_request({"grant_type": "authorization_code", "redirect_uri": oauth_redirect_uri(), "code": code})
    info_res = await http_client().get(f"{API}/oauth/v1/access-tokens/{quote(str(tokens.get('access_token') or ''), safe='')}")
    try:
        info = info_res.json()
    except ValueError:
        info = {}
    if info_res.status_code >= 400 or not isinstance(info, dict) or not info.get("hub_id"):
        raise HubspotError("Could not read the HubSpot account for this connection.")
    return {
        "accessToken": tokens.get("access_token"),
        "refreshToken": tokens.get("refresh_token"),
        "expiresAt": _expires_at(tokens),
        "hubId": str(info["hub_id"]),
        "hubDomain": info.get("hub_domain") or None,
    }


async def refresh_tokens(refresh_token: str) -> dict:
    tokens = await _token_request({"grant_type": "refresh_token", "refresh_token": refresh_token})
    return {"accessToken": tokens.get("access_token"), "refreshToken": tokens.get("refresh_token"), "expiresAt": _expires_at(tokens)}


async def hs(token: str, path: str, method: str = "GET", body: dict | None = None):
    """One HubSpot API call. Waits and retries on 429 (up to 4 tries)."""
    headers = {"Authorization": f"Bearer {token}", "Accept": "application/json"}
    for _ in range(4):
        res = await http_client().request(method, f"{API}{path}", headers=headers, json=body)
        if res.status_code == 429:
            try:
                wait = float(res.headers.get("Retry-After") or 0) or 2
            except ValueError:
                wait = 2
            await asyncio.sleep(min(wait, 10))
            continue
        try:
            payload = res.json()
        except ValueError:
            payload = None
        if res.status_code >= 400:
            message = payload.get("message") if isinstance(payload, dict) else None
            raise HubspotError(message or f"HubSpot request failed ({res.status_code}).", res.status_code)
        return payload
    raise HubspotError("HubSpot rate limit reached. Try again shortly.")


def verify_webhook_signature(method: str, raw_body: bytes, signature: str | None, timestamp: str | None) -> bool:
    """HubSpot signature v3: base64 HMAC-SHA256 of method + URI + body + timestamp."""
    secret = _client_secret()
    if not secret or not signature or not timestamp:
        return False
    try:
        if abs(time.time() * 1000 - float(timestamp)) > 5 * 60 * 1000:
            return False
    except ValueError:
        return False
    data = f"{method}{webhook_uri()}".encode() + raw_body + timestamp.encode()
    expected = base64.b64encode(hmac.new(secret.encode(), data, hashlib.sha256).digest()).decode()
    return hmac.compare_digest(expected, signature)
