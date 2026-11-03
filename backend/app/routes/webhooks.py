"""Slack interactivity (the Approve button on signup cards). Slack calls this directly, no JWT.

Port of supabase/functions/slack-signup-interactivity.
"""

import json
import logging
from urllib.parse import parse_qs

from fastapi import APIRouter, BackgroundTasks, Request
from fastapi.responses import JSONResponse, PlainTextResponse

from app.core.config import get_settings
from app.core.super_admin import parse_slack_approver_ids
from app.domain.signup import (
    SIGNUP_APPROVE_ACTION_ID,
    approve_signup_request_core,
    load_signup_card_context,
    signup_blocks,
    update_signup_slack_approving,
    update_signup_slack_failed,
)
from app.integrations.slack import verify_slack_signature

log = logging.getLogger(__name__)
router = APIRouter(prefix="/webhooks", tags=["webhooks"])


def _ack(text: str = "", ephemeral: bool = False) -> JSONResponse:
    body = ({"response_type": "ephemeral", "text": text} if ephemeral else {"text": text}) if text else {}
    return JSONResponse(body)


def _replace_blocks(blocks: list) -> JSONResponse:
    return JSONResponse({"replace_original": True, "blocks": blocks})


async def _approve_in_background(user_id: str, channel_ts: dict | None, approved_by: str) -> None:
    try:
        if channel_ts:
            await update_signup_slack_approving(user_id, channel_ts)
        result = await approve_signup_request_core(user_id, redirect_to=get_settings().app_url, approved_by_label=approved_by)
        if result.get("emailWarning"):
            log.warning("[slack] email: %s", result["emailWarning"])
    except Exception:  # noqa: BLE001
        log.exception("[slack] background approve failed")
        try:
            await update_signup_slack_failed(user_id)
        except Exception:  # noqa: BLE001
            log.exception("[slack] failed to update Slack card")


@router.post("/slack")
async def slack_interactivity(request: Request, background: BackgroundTasks):
    if not get_settings().slack_signing_secret.strip():
        return _ack("SLACK_SIGNING_SECRET is not configured.", True)
    raw = await request.body()
    if not verify_slack_signature(
        raw, request.headers.get("x-slack-request-timestamp"), request.headers.get("x-slack-signature")
    ):
        return PlainTextResponse("Invalid signature", status_code=401)

    payload_raw = (parse_qs(raw.decode("utf-8")).get("payload") or [""])[0]
    if not payload_raw:
        return PlainTextResponse("Missing payload", status_code=400)
    try:
        payload = json.loads(payload_raw)
        if payload.get("type") == "url_verification":
            return JSONResponse({"challenge": payload.get("challenge")})
        if payload.get("type") != "block_actions":
            return _ack()
        action = next((a for a in payload.get("actions") or [] if a.get("action_id") == SIGNUP_APPROVE_ACTION_ID), None)
        if not action:
            return _ack()

        slack_user = payload.get("user") or {}
        slack_user_id = slack_user.get("id") or ""
        slack_user_name = slack_user.get("username") or slack_user.get("name") or slack_user_id
        allow = parse_slack_approver_ids(get_settings().slack_approver_user_ids)
        if allow and slack_user_id not in allow:
            return _ack("You are not allowed to approve signups.", True)

        user_id = str(action.get("value") or "").strip()
        if not user_id:
            return _ack("Missing user id on this action.", True)

        channel = (payload.get("channel") or {}).get("id") or (payload.get("message") or {}).get("channel") or (
            payload.get("container") or {}
        ).get("channel_id")
        ts = (payload.get("message") or {}).get("ts") or (payload.get("container") or {}).get("message_ts")
        channel_ts = {"channel": str(channel), "ts": str(ts)} if channel and ts else None

        user, org = await load_signup_card_context(user_id)
        if not user:
            return _ack("User not found.", True)
        if user.get("access_enabled"):
            return _replace_blocks(signup_blocks(user, org, "approved"))

        background.add_task(_approve_in_background, user_id, channel_ts, f"@{slack_user_name}")
        return _replace_blocks(signup_blocks(user, org, "approving"))
    except Exception as err:  # noqa: BLE001
        log.exception("[slack] interactivity failed")
        return _ack(str(err) or "Approval failed.", True)
