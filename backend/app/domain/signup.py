"""Signup side effects: Slack card, team provisioning, approval, approval emails.

Port of supabase/functions/{send-request-received-email,provision-signup-team,
approve-signup-request,send-approval-email,refresh-signup-slack-card} and
_shared/{approveSignupCore,provisionSignupTeam,teamInviteFulfill,slackSignup,
approvalEmail,signupConfirmEmail}.ts. All of this used the service role before and still does.
"""

from __future__ import annotations

import json
import logging

import re
from datetime import datetime, timezone

from app.core.auth import CurrentUser
from app.core.config import get_settings
from app.core.db import APIError, db_for, maybe_one, one, rows, rpc, service_db
from app.core.endpoint import endpoint
from app.core.errors import AppError
from app.core.super_admin import is_super_admin
from app.domain.domains import normalize_company_domain
from app.domain.plans import parse_ts
from app.domain.seed_portfolio import rollback_new_team, seed_team_portfolio
from app.integrations.email import escape_html, send_email
from app.integrations.slack import slack_api
from app.domain.users import USER_SELECT as USER_ROW_SELECT, find_users_by_email
from app.integrations.supabase_auth import create_set_password_link, create_signup_confirm_link, with_set_password_param

log = logging.getLogger(__name__)

USER_SELECT = (
    "user_id, org_id, email, full_name, first_name, last_name, user_verified, access_enabled, "
    "email_verified, email_verified_at, created_at, signup_policies_ack"
)
SIGNUP_APPROVE_ACTION_ID = "signup_approve"


def _now() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


# ---------- Slack signup card (slackSignup.ts) ----------


def is_slack_signup_configured() -> bool:
    s = get_settings()
    return bool(s.slack_bot_token.strip() and s.slack_signup_channel_id.strip())


def _escape_mrkdwn(value: str) -> str:
    return value.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


def _footnote(status: str, user: dict, approved_by: str | None) -> str:
    if status == "pending":
        if user.get("email_verified"):
            return "*Status:* Pending app approval · Email verified: yes"
        return "*Status:* Pending · Confirm email sent"
    if status == "approving":
        return "*Status:* Approving…"
    if status == "failed":
        return "*Status:* Approval failed — approve from *Users* in the app"
    approved = f"*Status:* App access enabled{f' by {approved_by}' if approved_by else ''}"
    return f"{approved} · Email verified: {'yes' if user.get('email_verified') else 'no'}"


def signup_blocks(user: dict, org: dict | None, status: str, approved_by: str | None = None) -> list:
    name = user.get("full_name") or " ".join(x for x in (user.get("first_name"), user.get("last_name")) if x) or "—"
    org = org or {}
    blocks: list = [
        {"type": "header", "text": {"type": "plain_text", "text": "New Automatisor signup", "emoji": True}},
        {
            "type": "section",
            "fields": [
                {"type": "mrkdwn", "text": f"*Name:*\n{_escape_mrkdwn(str(name))}"},
                {"type": "mrkdwn", "text": f"*Email:*\n{_escape_mrkdwn(str(user.get('email') or '—'))}"},
                {"type": "mrkdwn", "text": f"*Organization:*\n{_escape_mrkdwn(str(org.get('company_name') or '—'))}"},
                {"type": "mrkdwn", "text": f"*Domain:*\n{_escape_mrkdwn(str(org.get('company_domain') or '—'))}"},
            ],
        },
        {"type": "context", "elements": [{"type": "mrkdwn", "text": _footnote(status, user, approved_by)}]},
    ]
    if status == "pending":
        blocks.append(
            {
                "type": "actions",
                "block_id": "signup_actions",
                "elements": [
                    {
                        "type": "button",
                        "action_id": SIGNUP_APPROVE_ACTION_ID,
                        "text": {"type": "plain_text", "text": "Approve", "emoji": True},
                        "style": "primary",
                        "value": str(user.get("user_id")),
                    }
                ],
            }
        )
    return blocks


async def load_signup_card_context(user_id: str) -> tuple[dict | None, dict | None]:
    admin = service_db()
    try:
        user = await one(
            admin.from_("automatisor_user")
            .select(
                "user_id, org_id, email, full_name, first_name, last_name, access_enabled, email_verified, "
                "user_verified, slack_signup_channel_id, slack_signup_message_ts"
            )
            .eq("user_id", user_id)
        )
    except APIError:
        return None, None
    org = None
    if user.get("org_id"):
        try:
            org = await maybe_one(
                admin.from_("automatisor_org").select("org_id, company_name, company_domain").eq("org_id", user["org_id"])
            )
        except APIError:
            org = None
    return user, org


async def _chat_update_signup_card(user_id: str, status: str, approved_by: str | None = None, channel_ts: dict | None = None) -> dict:
    if not is_slack_signup_configured():
        return {"skipped": True, "reason": "slack_not_configured"}
    user, org = await load_signup_card_context(user_id)
    if not user:
        return {"skipped": True, "reason": "user_not_found"}
    channel = (channel_ts or {}).get("channel") or user.get("slack_signup_channel_id")
    ts = (channel_ts or {}).get("ts") or user.get("slack_signup_message_ts")
    if not channel or not ts:
        return {"skipped": True, "reason": "no_slack_message"}
    fallback = {
        "approving": f"Approving: {user.get('email')}",
        "failed": f"Approval failed: {user.get('email')}",
        "approved": f"Approved: {user.get('email')}",
    }.get(status, f"Signup: {user.get('email')}")
    try:
        await slack_api("chat.update", {"channel": channel, "ts": ts, "text": fallback, "blocks": signup_blocks(user, org, status, approved_by)})
        return {"ok": True}
    except Exception as err:  # noqa: BLE001 - Slack failures never block signup
        log.warning("[slack] chat.update failed: %s", err)
        return {"skipped": True, "reason": "update_failed"}


async def post_signup_slack_notification(user_id: str) -> dict:
    """Post the signup card once and remember channel + ts on automatisor_user."""
    if not is_slack_signup_configured():
        return {"skipped": True, "reason": "slack_not_configured"}
    user, org = await load_signup_card_context(user_id)
    if not user:
        raise AppError("User not found for Slack notification.")
    if user.get("access_enabled"):
        return {"skipped": True, "reason": "already_approved"}
    if user.get("slack_signup_message_ts"):
        return {"skipped": True, "reason": "already_posted"}
    post = await slack_api(
        "chat.postMessage",
        {
            "channel": get_settings().slack_signup_channel_id.strip(),
            "text": f"New signup: {user.get('email')}",
            "blocks": signup_blocks(user, org, "pending"),
        },
    )
    try:
        await rows(
            service_db()
            .from_("automatisor_user")
            .update({"slack_signup_channel_id": post.get("channel"), "slack_signup_message_ts": post.get("ts"), "updated_at": _now()}, returning="minimal")
            .eq("user_id", user_id)
        )
    except APIError as err:
        log.warning("[slack] Failed to save message ts: %s", err.message)
    return {"ok": True, "channel": post.get("channel"), "ts": post.get("ts")}


async def update_signup_slack_approving(user_id: str, channel_ts: dict | None = None) -> dict:
    return await _chat_update_signup_card(user_id, "approving", None, channel_ts)


async def update_signup_slack_failed(user_id: str) -> dict:
    return await _chat_update_signup_card(user_id, "failed")


async def update_signup_slack_approved(user_id: str, approved_by: str | None = None) -> dict:
    return await _chat_update_signup_card(user_id, "approved", approved_by)


async def refresh_signup_slack_card_for(user_id: str) -> dict:
    user, _ = await load_signup_card_context(user_id)
    if not (user or {}).get("access_enabled"):
        return {"skipped": True, "reason": "not_approved"}
    return await _chat_update_signup_card(user_id, "approved")


# ---------- emails (approvalEmail.ts, signupConfirmEmail.ts) ----------


def _allowed_redirect(requested: str) -> bool:
    return requested.startswith("http://localhost:") or requested.startswith("https://app.automatisor.com")


def resolve_app_login_url(redirect_to: str | None) -> str:
    from urllib.parse import parse_qsl, urlencode, urlparse, urlunparse

    app_url = get_settings().app_url
    requested = str(redirect_to or "").strip()
    if _allowed_redirect(requested):
        try:
            parsed = urlparse(requested)
            query = [(k, v) for k, v in parse_qsl(parsed.query, keep_blank_values=True) if k != "setPassword"]
            return urlunparse(parsed._replace(path=parsed.path or "/", query=urlencode(query)))
        except ValueError:
            return app_url
    return app_url


async def send_access_enabled_email_for_user(user_id: str, redirect_to: str | None = None) -> None:
    """Self-serve signup (password at signup): link to sign-in, not set-password."""
    try:
        target = await one(
            service_db()
            .from_("automatisor_user")
            .select("user_id, email, first_name, full_name, access_enabled, email_verified, signup_policies_ack")
            .eq("user_id", user_id)
        )
    except APIError as err:
        raise AppError("User not found.") from err
    if not target.get("access_enabled"):
        raise AppError("User is not approved yet.")
    if not (target.get("signup_policies_ack") or target.get("email_verified")):
        raise AppError("Use the set-password approval email for legacy signups without a password.")
    login_url = resolve_app_login_url(redirect_to)
    name = target.get("first_name") or target.get("full_name") or "there"
    hint = (
        ""
        if target.get("email_verified")
        else " If you have not confirmed your email yet, use the confirmation link from your inbox first, then sign in."
    )
    await send_email(
        target["email"],
        "Your Automatisor access is ready",
        "\n".join(
            [
                f"Hi {name},",
                "",
                f"Your Automatisor account has been approved. Sign in with the email and password you used when you signed up:{hint}",
                "",
                login_url,
                "",
                "— Automatisor",
            ]
        ),
        f"""<p>Hi {escape_html(name)},</p>
<p>Your Automatisor account has been approved. Sign in with the email and password you used when you signed up.{escape_html(hint)}</p>
<p><a href="{escape_html(login_url)}">Open Automatisor</a></p>
<p>— Automatisor</p>""",
    )


def _resolved_set_password_redirect(redirect_to: str | None) -> str:
    requested = str(redirect_to or "").strip()
    return with_set_password_param(requested if _allowed_redirect(requested) else get_settings().app_url)


async def send_approval_email_for_user(user_id: str, redirect_to: str | None = None) -> None:
    """Legacy signups without a password: email a set-password link."""
    try:
        target = await one(
            service_db().from_("automatisor_user").select("user_id, email, first_name, full_name, access_enabled").eq("user_id", user_id)
        )
    except APIError as err:
        raise AppError("User not found.") from err
    if not target.get("access_enabled"):
        raise AppError("User is not approved yet.")
    url = await create_set_password_link(target["email"], _resolved_set_password_redirect(redirect_to), get_settings().app_url)
    name = target.get("first_name") or target.get("full_name") or "there"
    await send_email(
        target["email"],
        "Your Automatisor access is ready",
        "\n".join(
            [
                f"Hi {name},",
                "",
                "Your Automatisor access is ready. Choose a password with this link, then sign in.",
                "",
                url,
                "",
                "— Automatisor",
            ]
        ),
        f"""<p>Hi {escape_html(name)},</p>
<p>Your Automatisor access is ready. Choose a password, then sign in.</p>
<p><a href="{escape_html(url)}">Set your password</a></p>
<p>— Automatisor</p>""",
    )


async def send_signup_confirm_email_for_user(email: str, redirect_to: str | None = None) -> dict:
    """Confirm-email + set-password link for a pending signup."""
    normalized = str(email or "").strip().lower()
    if not normalized:
        raise AppError("Email is required.")
    try:
        target = await maybe_one(
            service_db()
            .from_("automatisor_user")
            .select("user_id, email, first_name, full_name, access_enabled, email_verified")
            .ilike("email", normalized)
            .order("created_at")
            .limit(1)
        )
    except APIError:
        target = None
    if not target:
        raise AppError("User not found.")
    if target.get("access_enabled"):
        return {"skipped": True, "reason": "already_approved", "userId": target["user_id"]}
    if target.get("email_verified"):
        return {"skipped": True, "reason": "already_confirmed", "userId": target["user_id"]}
    url = await create_signup_confirm_link(target["email"], _resolved_set_password_redirect(redirect_to), get_settings().app_url)
    name = target.get("first_name") or target.get("full_name") or "there"
    await send_email(
        target["email"],
        "Confirm your email for Automatisor",
        "\n".join(
            [
                f"Hi {name},",
                "",
                "Thanks for signing up for Automatisor. Confirm your email and choose a password with this link:",
                "",
                url,
                "",
                "After that you can complete setup while your account is reviewed for full access.",
                "",
                "— Automatisor",
            ]
        ),
        f"""<p>Hi {escape_html(name)},</p>
<p>Thanks for signing up for Automatisor. Confirm your email and choose a password:</p>
<p><a href="{escape_html(url)}">Confirm email and set password</a></p>
<p>After that you can complete setup while your account is reviewed for full access.</p>
<p>— Automatisor</p>""",
    )
    return {"skipped": False, "userId": target["user_id"]}


# ---------- provisioning (provisionSignupTeam.ts, teamInviteFulfill.ts) ----------


async def user_has_team(user_id: str) -> bool:
    try:
        data = await rows(service_db().from_("automatisor_team_member").select("team_id").eq("user_id", user_id).limit(1))
    except APIError as err:
        raise AppError(f"Failed to check existing team: {err.message}") from err
    return bool(data and data[0].get("team_id"))


async def fulfill_pending_team_invite_for_email(email: str) -> bool:
    normalized = str(email or "").strip().lower()
    if not normalized:
        return False
    try:
        data = await rpc(service_db(), "fulfill_pending_team_invite_for_email", {"p_email": normalized})
    except APIError as err:
        raise AppError(err.message or "Failed to fulfill team invite.") from err
    return bool(isinstance(data, dict) and data.get("team_id"))


async def _claim_signup_team(user: dict) -> dict:
    try:
        data = await rpc(service_db(), "claim_signup_team", {"p_user_id": user["user_id"], "p_org_id": user["org_id"]})
    except APIError as err:
        raise AppError(f"Failed to claim signup team: {err.message}. Run scripts/migrate_signup_team_claim.sql in Supabase.") from err
    claim = data if isinstance(data, dict) else None
    if not (claim or {}).get("team_id"):
        raise AppError("Signup team claim did not return a team.")
    return {"teamId": str(claim["team_id"]), "created": bool(claim.get("created"))}


async def provision_signup_team_for_user(user_id: str) -> dict:
    """Idempotent: one Default team per user. Does not change access_enabled."""
    uid = str(user_id or "").strip()
    if not uid:
        raise AppError("userId is required.")
    admin = service_db()
    try:
        user = await one(admin.from_("automatisor_user").select("user_id, org_id, email, email_verified, access_enabled").eq("user_id", uid))
    except APIError as err:
        raise AppError("User not found.") from err
    if not user.get("org_id"):
        raise AppError("User has no organization.")
    if await user_has_team(uid):
        return {"user": user, "teamProvisioned": False, "alreadyHadTeam": True}
    claim = await _claim_signup_team(user)
    if not claim["created"]:
        return {"user": user, "teamProvisioned": False, "alreadyHadTeam": True}
    try:
        await seed_team_portfolio(admin, claim["teamId"])
    except Exception as err:
        try:
            await rollback_new_team(admin, claim["teamId"], uid)
        except Exception as rb:  # noqa: BLE001
            log.warning("[provision] Rollback after seed error: %s", rb)
        raise AppError(str(err) or "Failed to seed the default portfolio.") from err
    return {"user": user, "teamProvisioned": True, "alreadyHadTeam": False}


# ---------- approval (approveSignupCore.ts) ----------


def is_legacy_password_signup(user: dict) -> bool:
    if user.get("email_verified"):
        return False
    return not user.get("signup_policies_ack")


async def approve_signup_request_core(
    user_id: str,
    redirect_to: str | None = None,
    approved_by_label: str | None = None,
    resend_email_if_already_approved: bool = False,
) -> dict:
    """Enable app access. Legacy signups also get a team and a set-password email here."""
    uid = str(user_id or "").strip()
    if not uid:
        raise AppError("userId is required.")
    admin = service_db()
    try:
        user = await one(admin.from_("automatisor_user").select(USER_SELECT).eq("user_id", uid))
    except APIError as err:
        raise AppError(f"Failed to load user: {err.message}") from err

    if user.get("access_enabled"):
        if resend_email_if_already_approved:
            try:
                if is_legacy_password_signup(user):
                    await send_approval_email_for_user(uid, redirect_to)
                else:
                    await send_access_enabled_email_for_user(uid, redirect_to)
            except Exception as err:  # noqa: BLE001
                return {"user": user, "alreadyApproved": True, "emailWarning": str(err) or "Failed to send email."}
        await update_signup_slack_approved(uid, approved_by_label)
        return {"user": user, "alreadyApproved": True}

    try:
        claimed_rows = await rows(
            admin.from_("automatisor_user")
            .update({"access_enabled": True, "updated_at": _now()})
            .eq("user_id", uid)
            .eq("access_enabled", False)
            .select(USER_SELECT)
        )
    except APIError as err:
        raise AppError(f"Failed to enable access: {err.message}") from err
    claimed = claimed_rows[0] if claimed_rows else None

    if not claimed:
        try:
            again = await one(admin.from_("automatisor_user").select(USER_SELECT).eq("user_id", uid))
        except APIError as err:
            raise AppError(f"Failed to load user: {err.message}") from err
        await update_signup_slack_approved(uid, approved_by_label)
        return {"user": again, "alreadyApproved": True}

    legacy = is_legacy_password_signup(claimed)
    try:
        if not await user_has_team(uid):
            invite_email = str(claimed.get("email") or "").strip().lower()
            if not await fulfill_pending_team_invite_for_email(invite_email):
                await provision_signup_team_for_user(uid)
    except Exception as err:
        try:
            await rows(
                admin.from_("automatisor_user")
                .update({"access_enabled": False, "updated_at": _now()}, returning="minimal")
                .eq("user_id", uid)
                .eq("access_enabled", True)
            )
        except APIError:
            pass
        await update_signup_slack_failed(uid)
        raise AppError(str(err) or "Failed to seed the default portfolio.") from err

    await update_signup_slack_approved(uid, approved_by_label)
    try:
        if legacy:
            await send_approval_email_for_user(uid, redirect_to)
        else:
            await send_access_enabled_email_for_user(uid, redirect_to)
    except Exception as err:  # noqa: BLE001
        return {"user": claimed, "alreadyApproved": False, "emailWarning": str(err) or "Failed to send approval email."}
    return {"user": claimed, "alreadyApproved": False}


# ---------- caller helpers ----------


async def _caller_row(user: CurrentUser) -> dict | None:
    try:
        return await maybe_one(
            service_db().from_("automatisor_user").select("user_id, email").ilike("email", user.email or "").limit(1)
        )
    except APIError:
        return None


async def _require_super_admin_row(user: CurrentUser, message: str) -> dict:
    row = await _caller_row(user)
    if not row or not is_super_admin(row.get("user_id")):
        raise AppError(message, 403)
    return row


# ---------- routes (one per old edge function) ----------


@endpoint("signup", auth=False)
async def notify(user: CurrentUser | None, email: str | None = None) -> dict:
    """Post the Slack signup card (was send-request-received-email). Signed-in callers use their own email."""
    normalized = str((user.email if user else None) or email or "").strip().lower()
    if not normalized:
        return {"ok": True}
    try:
        row = await maybe_one(
            service_db()
            .from_("automatisor_user")
            .select("user_id, email, access_enabled, slack_signup_message_ts")
            .ilike("email", normalized)
            .order("created_at")
            .limit(1)
        )
    except APIError:
        row = None
    if not row or row.get("access_enabled"):
        return {"ok": True}
    warning = ""
    try:
        await post_signup_slack_notification(row["user_id"])
    except Exception as err:  # noqa: BLE001
        warning = str(err) or "Slack notification failed."
        log.warning("[signup/notify] Slack: %s", warning)
    return {"ok": True, **({"slackWarning": warning} if warning else {})}


@endpoint("signup")
async def provision_team(user: CurrentUser, invite_token: str | None = None) -> dict:
    """Create the caller's Default team and seed it, or join an invited team (was provision-signup-team)."""
    email = str(user.email or "").strip().lower()
    if not email:
        raise AppError("Not signed in.", 401)
    admin = service_db()
    try:
        row = await maybe_one(
            admin.from_("automatisor_user").select("user_id, email_verified").ilike("email", email).order("created_at").limit(1)
        )
    except APIError:
        row = None
    if not row:
        raise AppError("No Automatisor account for this login.", 404)
    if not row.get("email_verified"):
        raise AppError("Confirm your email before workspace setup.", 403)
    token = str(invite_token or "").strip()
    if token:
        try:
            await rpc(admin, "redeem_team_invite", {"p_token": token, "p_email": email})
        except APIError as err:
            raise AppError(err.message or "Failed to join invited team.") from err
        return {"ok": True, "teamProvisioned": False, "alreadyHadTeam": False, "teamInviteRedeemed": True}
    if await fulfill_pending_team_invite_for_email(email):
        return {"ok": True, "teamProvisioned": False, "alreadyHadTeam": False, "teamInviteRedeemed": True}
    result = await provision_signup_team_for_user(row["user_id"])
    return {"ok": True, "teamProvisioned": result["teamProvisioned"], "alreadyHadTeam": result["alreadyHadTeam"]}


@endpoint("signup")
async def approve(user: CurrentUser, user_id: str = "", redirect_to: str | None = None) -> dict:
    """Super admin approves a signup (was approve-signup-request)."""
    caller = await _require_super_admin_row(user, "Not allowed to approve signups.")
    uid = str(user_id or "").strip()
    if not uid:
        raise AppError("userId is required.")
    result = await approve_signup_request_core(
        uid, redirect_to=str(redirect_to or "").strip() or None, approved_by_label=caller.get("email") or "Automatisor admin"
    )
    return {
        "ok": True,
        "user": result["user"],
        "alreadyApproved": bool(result.get("alreadyApproved")),
        **({"emailWarning": result["emailWarning"]} if result.get("emailWarning") else {}),
    }


@endpoint("signup")
async def approval_email(user: CurrentUser, user_id: str = "", redirect_to: str | None = None) -> dict:
    """Resend the approval email (was send-approval-email)."""
    await _require_super_admin_row(user, "Not allowed to send approval email.")
    uid = str(user_id or "").strip()
    if not uid:
        raise AppError("userId is required.")
    try:
        target = await one(
            service_db().from_("automatisor_user").select("email_verified, access_enabled, signup_policies_ack").eq("user_id", uid)
        )
    except APIError as err:
        raise AppError("User not found.", 404) from err
    if not target.get("access_enabled"):
        raise AppError("User is not approved yet.")
    redirect = str(redirect_to or "").strip() or None
    if is_legacy_password_signup(target):
        await send_approval_email_for_user(uid, redirect)
    else:
        await send_access_enabled_email_for_user(uid, redirect)
    return {"ok": True}


@endpoint("signup")
async def refresh_slack_card(user: CurrentUser, user_id: str | None = None) -> dict:
    """Update the caller's Slack signup card (was refresh-signup-slack-card)."""
    if not is_slack_signup_configured():
        # Nothing to update, so skip the admin lookup (runs on every app load).
        return {"ok": True, "skipped": True, "reason": "slack_not_configured"}
    row = await _caller_row(user)
    if not row:
        raise AppError("Automatisor user not found.", 404)
    uid = str(user_id or "").strip() or row["user_id"]
    if uid != row["user_id"]:
        raise AppError("Not allowed to refresh another user's signup card.", 403)
    return {"ok": True, **(await refresh_signup_slack_card_for(uid))}




# ---------- browser-side signup data (frontend/src/api/signup.js) ----------

@endpoint("signup", auth=False)
async def find_org_by_domain(user: CurrentUser | None, domain: str = "") -> dict | None:
    normalized = normalize_company_domain(domain)
    if not normalized:
        return None
    db = db_for(user)
    try:
        data = await rpc(db, "find_org_by_domain", {"p_domain": normalized})
        if not data or data == "null":
            return None
        if isinstance(data, dict) and data.get("org_id"):
            return data
    except APIError as err:
        log.warning("[signup] find_org_by_domain RPC failed: %s", err.message)
    try:
        found = await rows(db.from_("automatisor_org").select("org_id, company_name, company_domain").eq("company_domain", normalized).limit(1))
    except APIError as err:
        raise AppError(f"Failed to look up organization: {err.message}") from err
    return found[0] if found else None


@endpoint("signup", auth=False)
async def submit_request(
    user: CurrentUser | None,
    email: str = "",
    first_name: str = "",
    last_name: str = "",
    company_name: str = "",
    company_domain: str = "",
    invite_token: str | None = None,
) -> dict:
    """Create the automatisor_user row after Auth sign-up. Does not create a team."""
    db = db_for(user)
    normalized_email = str(email or "").strip().lower()
    domain = normalize_company_domain(company_domain)
    token = str(invite_token or "").strip() or None
    try:
        data = await rpc(
            db,
            "submit_signup_request",
            {
                "p_email": normalized_email,
                "p_first_name": str(first_name or "").strip(),
                "p_last_name": str(last_name or "").strip(),
                "p_company_name": str(company_name or "").strip(),
                "p_company_domain": domain,
                "p_invite_token": token,
            },
        )
        if isinstance(data, dict) and data.get("user_id"):
            try:
                found = await find_users_by_email(user, normalized_email)
            except AppError:
                found = []
            return {"user": found[0] if found else None, "org": None, "joinedExistingOrg": bool(data.get("joined_existing_org"))}
    except APIError as err:
        log.warning("[signup] submit_signup_request RPC failed: %s", err.message)

    existing = await find_users_by_email(user, normalized_email)
    if existing:
        return {"user": existing[0], "org": None, "joinedExistingOrg": True}

    org = await find_org_by_domain(user, domain)
    joined = bool(org)
    if not org:
        try:
            org = await one(
                db.from_("automatisor_org")
                .insert({"company_name": str(company_name or "").strip(), "company_domain": domain})
                .select("org_id, company_name, company_domain")
            )
        except APIError as err:
            raise AppError(f"Failed to create organization: {err.message}") from err
    first, last = str(first_name or "").strip(), str(last_name or "").strip()
    try:
        created = await one(
            db.from_("automatisor_user")
            .insert(
                {
                    "org_id": org["org_id"],
                    "email": normalized_email,
                    "first_name": first,
                    "last_name": last,
                    "full_name": " ".join(x for x in (first, last) if x),
                    "user_verified": False,
                    "access_enabled": False,
                    "email_verified": False,
                }
            )
            .select(USER_ROW_SELECT)
        )
    except APIError as err:
        again = await find_users_by_email(user, normalized_email)
        if again:
            return {"user": again[0], "org": org, "joinedExistingOrg": joined}
        raise AppError(f"Failed to create user: {err.message}") from err
    return {"user": created, "org": org, "joinedExistingOrg": joined}


def _sort_signup_rows(items: list[dict]) -> list[dict]:
    def key(r):
        ts = parse_ts(r.get("created_at"))
        return (bool(r.get("access_enabled")), -(ts.timestamp() if ts else 0))

    return sorted(items, key=key)


@endpoint("signup")
async def list_requests(user: CurrentUser) -> list[dict]:
    """Every signup for the super-admin Users page (pending first, newest first)."""
    db = user.db
    try:
        data = await rpc(db, "list_users_for_super_admin")
        parsed = data if isinstance(data, list) else None
        if isinstance(data, str):
            try:
                loaded = json.loads(data)
                parsed = loaded if isinstance(loaded, list) else None
            except ValueError:
                parsed = None
        if parsed is not None:
            return _sort_signup_rows(parsed)
    except APIError as err:
        if err.message and not re.search(r"Could not find the function|schema cache|Forbidden|PGRST202", err.message, re.I):
            raise AppError(f"Failed to load users: {err.message}") from err
        log.warning("[signup] list_users_for_super_admin unavailable; using limited fallback: %s", err.message)
    try:
        users = await rows(
            db.from_("automatisor_user")
            .select("user_id, org_id, email, full_name, first_name, last_name, access_enabled, email_verified, created_at")
            .order("created_at", desc=True)
        )
    except APIError as err:
        raise AppError(f"Failed to load users: {err.message}") from err
    org_ids = list(dict.fromkeys(u["org_id"] for u in users if u.get("org_id")))
    orgs: list[dict] = []
    if org_ids:
        try:
            orgs = await rows(db.from_("automatisor_org").select("org_id, company_name, company_domain").in_("org_id", org_ids))
        except APIError as err:
            raise AppError(f"Failed to load organizations: {err.message}") from err
    by_id = {o["org_id"]: o for o in orgs}
    return _sort_signup_rows([{**u, "org": by_id.get(u.get("org_id"))} for u in users])


@endpoint("signup", auth=False)
async def preview_team_invite(user: CurrentUser | None, token: str = "") -> dict | None:
    trimmed = str(token or "").strip()
    if not trimmed:
        return None
    try:
        data = await rpc(db_for(user), "preview_team_invite", {"p_token": trimmed})
    except APIError as err:
        if re.search(r"Could not find the function|schema cache", err.message or "", re.I):
            raise AppError("Team invite is not available yet. Run migrate_automatisor_team_invite.sql.") from err
        raise AppError(err.message or "Failed to preview invite.") from err
    return data if isinstance(data, dict) else None
