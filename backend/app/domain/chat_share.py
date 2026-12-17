"""Share an Ask chat with teammates or invite people. Port of supabase/functions/share-ask-chat,
_shared/chatShareEmail.ts, and frontend/src/api/teamMembers.js."""

from __future__ import annotations

import logging
import re
from urllib.parse import quote

from app.core.auth import CurrentUser
from app.core.config import get_settings
from app.core.db import APIError, rpc, service_db
from app.core.endpoint import endpoint
from app.core.errors import AppError
from app.core.safe import safe_maybe_one
from app.core.super_admin import is_super_admin
from app.integrations.email import escape_html, send_email

log = logging.getLogger(__name__)

SHARE_MESSAGE_LIMIT = 1000


def first_name_of(full_name: str | None) -> str:
    """'dana smith' -> 'Dana'. An email address or empty name returns ''."""
    name = str(full_name or "").strip()
    if not name or "@" in name:
        return ""
    first = name.split()[0]
    return first[:1].upper() + first[1:]


def _clean(value, limit: int) -> str:
    return re.sub(r"\s+", " ", str(value or "")).strip()[:limit]


async def send_chat_share_email(
    to_email: str,
    cc_email: str,
    actor_name: str,
    company_name: str,
    chat_title: str,
    message: str,
    detail: dict | None,
    url: str,
) -> None:
    """Share email for a teammate and for someone invited onto the team. The link target
    differs; the copy does not. The sender is copied, and Reply-To is that same address."""
    first = first_name_of(actor_name) or "A teammate"
    company = _clean(company_name, 120)
    note = str(message or "").strip()[:SHARE_MESSAGE_LIMIT]
    d = detail or {}
    account_name = _clean(d.get("accountName"), 120)
    address = _clean(d.get("address"), 180)
    try:
        more = max(0, int(float(d.get("more") or 0)))
    except (TypeError, ValueError):
        more = 0
    topic = _clean(d.get("topic"), 80) or _clean(chat_title, 160)
    place = ", ".join(x for x in (account_name, address) if x)
    facility = f"{place}{f' + {more} more' if more > 0 else ''}" if place else ""
    link_text = "Join the plan"
    signoff = f"{first}, {company}" if company else first
    s = get_settings()
    app_url = s.app_url.rstrip("/")
    logo_url = s.email_logo_url or f"{app_url}/automatisor-logo.png"

    def p(inner: str, style: str = "") -> str:
        return f'<p style="margin:0 0 12px;{style}">{inner}</p>'

    def row(label: str, value: str) -> str:
        return p(f"<strong>{escape_html(label)}:</strong> {escape_html(value)}", "margin-bottom:4px;")

    html = f"""<div>
  {p(escape_html(note).replace(chr(10), '<br>'), 'margin-bottom:16px;') if note else ''}
  {p(f'<strong>{escape_html(first)}</strong> shared with you:', 'margin-bottom:6px;')}
  {row('Facility', facility) if facility else ''}
  {row('Topic', topic) if topic else ''}
  <p style="margin:18px 0 6px;">
    <a href="{escape_html(url)}" style="background:#F25C19;color:#ffffff;text-decoration:none;font-weight:bold;font-size:14px;padding:10px 20px;border-radius:6px;display:inline-block;">{link_text}</a>
  </p>
  {p(escape_html(signoff), 'margin-top:16px;')}
  <p style="margin:20px 0 4px;font-size:12px;color:#777;">Shared on Automatisor, an Agentic Facility Acquisition Channel for Material Handling Solution Providers</p>
  <p style="margin:0 0 10px;font-size:12px;color:#777;">Visit <a href="https://automatisor.com" style="color:#777;">Automatisor.com</a> to learn more</p>
  <img src="{escape_html(logo_url)}" alt="Automatisor" height="32" style="height:32px;width:auto;border:0;display:block;" />
</div>"""
    lines = [
        note,
        "" if note else None,
        f"{first} shared with you:",
        f"Facility: {facility}" if facility else None,
        f"Topic: {topic}" if topic else None,
        "",
        f"{link_text}: {url}",
        "",
        signoff,
        "",
        "Shared on Automatisor, an Agentic Facility Acquisition Channel for Material Handling Solution Providers",
        "Visit Automatisor.com to learn more",
    ]
    text = "\n".join(line for line in lines if line is not None)
    await send_email(
        to_email, f"{first} on Automatisor invited you to help automate a site", text, html, cc=cc_email or None, reply_to=cc_email
    )


@endpoint("chat-share")
async def share(
    user: CurrentUser,
    session_id: str = "",
    emails: list | None = None,
    ask_context: dict | None = None,
    message: str = "",
    detail: dict | None = None,
) -> dict:
    """Grant teammates access, invite outsiders, notify and email them (was share-ask-chat)."""
    sid = str(session_id or "").strip()
    addrs = [str(e or "") for e in emails] if isinstance(emails, list) else []
    if not sid or not addrs:
        raise AppError("sessionId and emails are required.")
    ctx = ask_context if isinstance(ask_context, dict) else None
    try:
        prepared = await rpc(user.db, "prepare_chat_shares", {"p_session_id": sid, "p_emails": addrs, "p_ask_context": ctx})
    except APIError as err:
        raise AppError(err.message or "Could not share this chat.") from err
    prepared = prepared if isinstance(prepared, dict) else {}

    admin = service_db()
    app_url = get_settings().app_url.rstrip("/")
    chat_title = str(prepared.get("chat_title") or "Ask chat")
    actor_name = str(prepared.get("actor_name") or "A teammate")
    actor_user_id = prepared.get("actor_user_id") or None
    team_id = prepared.get("team_id") or None
    open_path = f"/qualify?chat={sid}"
    open_url = f"{app_url}{open_path}"
    note = str(message or "").strip()[:SHARE_MESSAGE_LIMIT]
    det = (
        {
            "accountName": str(detail.get("accountName") or ""),
            "address": str(detail.get("address") or ""),
            "more": detail.get("more") or 0,
            "topic": str(detail.get("topic") or ""),
        }
        if isinstance(detail, dict)
        else None
    )

    company_name = ""
    if team_id:
        team_row, _ = await safe_maybe_one(admin.from_("automatisor_team").select("org_id").eq("team_id", team_id))
        if (team_row or {}).get("org_id"):
            org_row, _ = await safe_maybe_one(admin.from_("automatisor_org").select("company_name").eq("org_id", team_row["org_id"]))
            company_name = str((org_row or {}).get("company_name") or "")

    results = []
    for row in prepared.get("results") or []:
        email = str((row or {}).get("email") or "")
        status = str((row or {}).get("status") or "")
        if status == "granted" and row.get("user_id") and team_id:
            note_err = ""
            try:
                await rpc(
                    admin,
                    "create_notification",
                    {
                        "p_recipient_user_id": row["user_id"],
                        "p_team_id": team_id,
                        "p_actor_user_id": actor_user_id,
                        "p_kind": "chat.shared",
                        "p_title": "You were invited to a chat",
                        "p_body": f"{actor_name} invited you to “{chat_title}”",
                        "p_href": open_path,
                        "p_payload": {"session_id": sid},
                    },
                )
            except APIError as err:
                note_err = err.message or ""
            email_err = ""
            try:
                await send_chat_share_email(email, user.email or "", actor_name, company_name, chat_title, note, det, open_url)
            except Exception as err:  # noqa: BLE001
                email_err = str(err) or "Email send failed."
            results.append(
                {
                    "email": email,
                    "status": "granted_email_failed" if email_err else "granted",
                    "emailError": email_err,
                    "notificationError": note_err,
                }
            )
            continue
        if status == "invited" and row.get("token"):
            signup_url = f"{app_url}/signup?invite={quote(str(row['token']), safe='')}"
            try:
                await send_chat_share_email(
                    email, user.email or "", actor_name, company_name, chat_title, note, det, signup_url
                )
                results.append({"email": email, "status": "invited"})
            except Exception as err:  # noqa: BLE001
                results.append({"email": email, "status": "invited_email_failed", "emailError": str(err) or "Email send failed."})
            continue
        results.append({"email": email, "status": status})
    return {"ok": True, "results": results}


@endpoint("chat-share")
async def list_candidates(user: CurrentUser, session_id: str | None = None) -> list[dict]:
    """Teammates on the chat's team (excluding you) to pick from when sharing."""
    if not session_id:
        return []
    try:
        data = await rpc(user.db, "list_chat_share_candidates", {"p_session_id": session_id})
    except APIError as err:
        log.warning("[teamMembers] could not load teammates: %s", err.message)
        return []
    return [
        {"userId": r.get("user_id"), "name": str(r.get("full_name") or "").strip(), "email": str(r["email"]).strip().lower()}
        for r in data or []
        if r and r.get("email") and not is_super_admin(r.get("user_id"))
    ]
