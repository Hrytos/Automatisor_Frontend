"""Emails for inbox rows marked email_status = 'pending': research.site_ready (the report-ready
bell) and campaign.reply_received (marked for the sender by the reply handler). Port of supabase/functions/send-notification-emails and _shared/reportReadyEmail.ts.

Safe to run often and in parallel: each row is claimed (pending -> sending) before it is sent.
"""

from __future__ import annotations

import logging
import re
from datetime import datetime, timedelta, timezone

from app.core.config import get_settings
from app.core.db import APIError, maybe_one, rows, service_db
from app.integrations.email import escape_html, send_email

log = logging.getLogger(__name__)

EMAIL_KINDS = ["research.site_ready", "campaign.reply_received"]
# Per kind: the button text, and a line under the bell text.
EMAIL_COPY = {
    "research.site_ready": {"linkText": "View research", "extraLine": ""},
    "campaign.reply_received": {
        "linkText": "Open conversation",
        "extraLine": "Automatisor drafts your reply when you open the conversation. Review it, edit it, or ask Automatisor to change it, then send.",
        # payload.draft_ready: the server already wrote the draft.
        "extraLineDrafted": "Automatisor has drafted a reply for you. Review it, edit it, or ask Automatisor to change it, then send.",
    },
}
BATCH = 25
MAX_ATTEMPTS = 3
# Rows older than this are not mailed (for example, if sending was off for days).
MAX_AGE_HOURS = 48
# A row stuck in 'sending' this long (crash mid-send) is tried again.
STALE_SENDING_MINUTES = 10


def _first_name(full_name) -> str:
    name = str(full_name or "").strip()
    if not name or "@" in name:
        return ""
    first = name.split()[0]
    return first[:1].upper() + first[1:]


def _no_auto_link(escaped: str) -> str:
    """An invisible joiner between digits stops mail apps from turning addresses into map links."""
    return re.sub(r"(\d)(?=\d)", r"\1&zwnj;", escaped)


async def send_report_ready_email(
    to_email: str,
    recipient_name: str,
    title: str,
    body: str,
    href: str,
    link_text: str = "View research",
    extra_line: str = "",
    subject: str = "",
) -> None:
    s = get_settings()
    app_url = s.app_url.rstrip("/")
    logo_url = s.email_logo_url or f"{app_url}/automatisor-logo.png"
    path = href if str(href or "").startswith("/") and not str(href).startswith("//") else "/"
    url = f"{app_url}{path}"
    first = _first_name(recipient_name)
    greeting = f"Hi {first}," if first else "Hi,"
    link_text = link_text or "View research"

    def p(inner: str, style: str = "") -> str:
        return f'<p style="margin:0 0 12px;{style}">{inner}</p>'

    html = f"""<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<meta name="format-detection" content="telephone=no,address=no,date=no,email=no">
<meta name="x-apple-disable-message-reformatting">
</head>
<body>
<div>
  {p(escape_html(greeting))}
  {p(_no_auto_link(escape_html(body))) if body else ''}
  {p(escape_html(extra_line)) if extra_line else ''}
  <p style="margin:18px 0 6px;">
    <a href="{escape_html(url)}" style="background:#F25C19;color:#ffffff;text-decoration:none;font-weight:bold;font-size:14px;padding:10px 20px;border-radius:6px;display:inline-block;">{link_text}</a>
  </p>
  <p style="margin:20px 0 10px;font-size:12px;color:#777;">Visit <a href="https://automatisor.com" style="color:#777;">Automatisor.com</a> to learn more</p>
  <img src="{escape_html(logo_url)}" alt="Automatisor" height="32" style="height:32px;width:auto;border:0;display:block;" />
</div>
</body>
</html>"""
    text = "\n".join(line for line in [greeting, "", body or None, extra_line or None, "", f"{link_text}: {url}"] if line is not None)
    await send_email(to_email, subject or title, text, html)


async def _set_status(notification_id: str, fields: dict) -> None:
    try:
        await rows(service_db().from_("automatisor_notification").update(fields, returning="minimal").eq("notification_id", notification_id))
    except APIError as err:
        log.error("[send-notification-emails] status update %s %s", notification_id, err.message)


async def send_pending_notification_emails() -> dict:
    admin = service_db()
    now = datetime.now(timezone.utc)
    oldest = (now - timedelta(hours=MAX_AGE_HOURS)).isoformat()
    stale = (now - timedelta(minutes=STALE_SENDING_MINUTES)).isoformat()
    await rows(
        admin.from_("automatisor_notification")
        .update({"email_status": "skipped", "email_error": "Too old to email."}, returning="minimal")
        .eq("email_status", "pending")
        .lt("created_at", oldest)
    )
    await rows(admin.from_("automatisor_notification").update({"email_status": "pending"}, returning="minimal").eq("email_status", "sending").lt("email_sent_at", stale))
    pending = await rows(
        admin.from_("automatisor_notification")
        .select("notification_id, recipient_user_id, kind, title, body, href, payload, email_attempts")
        .eq("email_status", "pending")
        .in_("kind", EMAIL_KINDS)
        .gte("created_at", oldest)
        .order("created_at")
        .limit(BATCH)
    )
    result = {"sent": 0, "failed": 0, "skipped": 0}
    for row in pending:
        attempts = int(row.get("email_attempts") or 0) + 1
        claimed = await rows(
            admin.from_("automatisor_notification")
            .update({"email_status": "sending", "email_attempts": attempts, "email_sent_at": datetime.now(timezone.utc).isoformat()})
            .eq("notification_id", row["notification_id"])
            .eq("email_status", "pending")
            .select("notification_id")
        )
        if not claimed:
            continue
        user = await maybe_one(admin.from_("automatisor_user").select("email, full_name, first_name, access_enabled").eq("user_id", row["recipient_user_id"]))
        email = str((user or {}).get("email") or "").strip()
        if "@" not in email or (user or {}).get("access_enabled") is False:
            await _set_status(
                row["notification_id"],
                {"email_status": "skipped", "email_sent_at": None, "email_error": "No email address." if "@" not in email else "User access is off."},
            )
            result["skipped"] += 1
            continue
        try:
            copy = EMAIL_COPY.get(row.get("kind")) or {}
            payload = row.get("payload") if isinstance(row.get("payload"), dict) else {}
            await send_report_ready_email(
                email,
                user.get("full_name") or user.get("first_name") or "",
                row.get("title") or "",
                row.get("body") or "",
                row.get("href") or "",
                link_text=copy.get("linkText") or "View research",
                extra_line=(payload.get("draft_ready") and copy.get("extraLineDrafted")) or copy.get("extraLine") or "",
                # A reply email names who replied in the subject line.
                subject=row.get("body") if row.get("kind") == "campaign.reply_received" and row.get("body") else row.get("title") or "",
            )
            await _set_status(row["notification_id"], {"email_status": "sent", "email_sent_at": datetime.now(timezone.utc).isoformat(), "email_error": None})
            result["sent"] += 1
        except Exception as err:  # noqa: BLE001
            message = str(err)[:500]
            await _set_status(
                row["notification_id"],
                {"email_status": "failed" if attempts >= MAX_ATTEMPTS else "pending", "email_sent_at": None, "email_error": message},
            )
            log.error("[send-notification-emails] send failed %s %s", row["notification_id"], message)
            result["failed"] += 1
    return result
