"""Slack Web API and request signing."""

from __future__ import annotations

import hashlib
import hmac
import time

from app.core.config import get_settings
from app.core.db import http_client


async def slack_api(method: str, body: dict, token: str | None = None) -> dict:
    tok = (token or get_settings().slack_bot_token or "").strip()
    if not tok:
        raise RuntimeError("SLACK_BOT_TOKEN is not configured.")
    res = await http_client().post(
        f"https://slack.com/api/{method}",
        headers={"Authorization": f"Bearer {tok}", "Content-Type": "application/json; charset=utf-8"},
        json=body,
    )
    data = res.json()
    if not data.get("ok"):
        raise RuntimeError(data.get("error") or f"Slack {method} failed")
    return data


def verify_slack_signature(raw_body: bytes, timestamp: str | None, signature: str | None, max_age_seconds: int = 300) -> bool:
    secret = (get_settings().slack_signing_secret or "").strip()
    if not secret or not timestamp or not signature:
        return False
    try:
        ts = int(timestamp)
    except ValueError:
        return False
    if abs(time.time() - ts) > max_age_seconds:
        return False
    base = f"v0:{timestamp}:".encode() + raw_body
    expected = "v0=" + hmac.new(secret.encode(), base, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, signature)
