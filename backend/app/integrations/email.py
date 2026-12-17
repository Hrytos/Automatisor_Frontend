"""Outbound email through Amazon SES SMTP (ported from the edge functions' nodemailer setup)."""

from __future__ import annotations

import asyncio
import smtplib
from email.message import EmailMessage
from email.utils import formataddr

from app.core.config import get_settings


def escape_html(value: str) -> str:
    """Same characters as the edge functions' escapeHtml."""
    return value.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace('"', "&quot;")


def _send_sync(to: str, subject: str, text: str, html: str, from_header: str, cc: str | None, reply_to: str | None = None) -> None:
    s = get_settings()
    msg = EmailMessage()
    msg["From"] = from_header
    msg["To"] = to
    if cc:
        msg["Cc"] = cc
    if reply_to:
        msg["Reply-To"] = reply_to
    msg["Subject"] = subject
    msg.set_content(text)
    msg.add_alternative(html, subtype="html")
    with smtplib.SMTP(s.ses_smtp_host, s.ses_smtp_port, timeout=30) as smtp:
        smtp.starttls()
        smtp.login(s.ses_smtp_user, s.ses_smtp_password)
        smtp.send_message(msg)


async def send_email(to: str, subject: str, text: str, html: str, cc: str | None = None, reply_to: str | None = None) -> None:
    s = get_settings()
    if not s.ses_smtp_user or not s.ses_smtp_password:
        raise RuntimeError("SES_SMTP_USER and SES_SMTP_PASSWORD must be set.")
    from_header = formataddr((s.ses_from_name, s.ses_from_email))
    # The sender of a share is copied, unless they are also the recipient.
    if cc and cc.strip().lower() == to.strip().lower():
        cc = None
    reply = str(reply_to or "").strip()
    await asyncio.to_thread(_send_sync, to, subject, text, html, from_header, cc, reply if "@" in reply else None)
