"""Campaign email: launch, enroll, stop, thread, reply, the send queue and Nylas webhook events.

Port of supabase/functions/_shared/nylasCampaign.ts and the nylas-campaign edge function.
All table access uses the service client, as the edge function did; every action first
checks that the caller is on the team.
"""

from __future__ import annotations

import html as html_lib
import json
import logging
import re
import uuid
from datetime import datetime, timedelta, timezone

from app.core.auth import CurrentUser
from app.core.config import get_settings
from app.core.db import APIError, maybe_one, one, rows, service_db
from app.core.endpoint import endpoint
from app.core.errors import AppError
from app.domain.campaign_notifications import (
    notify_campaign_launched,
    notify_campaign_recipients_added,
    notify_campaign_reply_received,
)
from app.integrations.nylas import NylasError, nylas_fetch

log = logging.getLogger(__name__)

ACCOUNT_KEY = "Account"
EMAIL_RE = re.compile(r"^[^\s@]+@[^\s@]+\.[^\s@]+$")
UUID_RE = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$", re.I)

# Messages that are the user's to fix (400). Anything else is a server error (500).
USER_ERROR_RE = re.compile(
    r"not a member|not available|Connect a mailbox|before launching|archived|Target at least|Add an email|No email steps|"
    r"not found|only the person|closed|Reconnect|Write a reply|has not been sent|already been sent|cannot be edited|"
    r"Subject is required|Body is required|Invalid step index|No enrollments",
    re.I,
)


class CampaignMailError(Exception):
    def __init__(self, message: str, missing_emails: list[str] | None = None):
        super().__init__(message)
        self.message = message
        self.missing_emails = missing_emails


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _new_key() -> str:
    return str(uuid.uuid4())


def _escape(value) -> str:
    return str(value or "").replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


def plain_to_html(text) -> str:
    return _escape(text).replace("\n", "<br>")


def _send_tracking(enrollment_id: str) -> dict:
    if not get_settings().nylas_send_tracking:
        return {}
    return {"tracking_options": {"opens": True, "links": True, "thread_replies": True, "label": enrollment_id}}


# ---------- reply text clean-up ----------

_QUOTED_HTML = re.compile(
    r'<div[^>]+class="[^"]*gmail_(?:quote|attr)|<blockquote|<div[^>]+id="(?:appendonsend|divRplyFwdMsg)"|<hr[^>]+id="stopSpelling"',
    re.I,
)
_QUOTED_TEXT = [
    re.compile(r"\n?[ \t]*On [^\n]{0,200}(?:\n[^\n]{0,200})?[ \t]*wrote:[\s\S]*$"),
    re.compile(r"\n?[ \t]*-{2,}\s*Original Message\s*-{2,}[\s\S]*$", re.I),
    re.compile(r"\n?[ \t]*From:[^\n]+\n[ \t]*Sent:[\s\S]*$"),
    re.compile(r"\n[ \t]*>[\s\S]*$"),
]


def _cut_quoted_html(source: str) -> str:
    m = _QUOTED_HTML.search(source)
    return source[: m.start()] if m else source


def _cut_quoted_text(text: str) -> str:
    for rx in _QUOTED_TEXT:
        text = rx.sub("", text)
    return text


def html_to_text(value, strip_quote: bool = True) -> str:
    """Email HTML to plain text, without the quoted earlier mail."""
    source = str(value or "")
    body = _cut_quoted_html(source) if strip_quote else source
    body = re.sub(r"<br\s*/?>", "\n", body, flags=re.I)
    body = re.sub(r"</(p|div)>", "\n", body, flags=re.I)
    body = re.sub(r"<[^>]+>", "", body)
    text = html_lib.unescape(body).replace("\xa0", " ")
    cleaned = re.sub(r"\n{3,}", "\n\n", _cut_quoted_text(text) if strip_quote else text).strip()
    # A message that is only quoted text would become empty. Keep the full text then.
    if strip_quote and not cleaned and source.strip():
        return html_to_text(source, strip_quote=False)
    return cleaned


# ---------- sequences ----------


def _first_name(full_name) -> str:
    parts = str(full_name or "").strip().split()
    return parts[0] if parts else "there"


def _fill_template(text, recipient_name: str, sender_name: str) -> str:
    return (
        str(text or "")
        .replace("{{first_name}}", _first_name(recipient_name))
        .replace("[Your Name]", sender_name or "there")
        .replace("{{sender_name}}", sender_name or "there")
    )


def pick_sequence(raw, department: str, seniority: str) -> list:
    if isinstance(raw, list):
        return raw
    if not isinstance(raw, dict):
        return []
    campaigns = raw.get("campaigns") if isinstance(raw.get("campaigns"), list) else []
    for row in campaigns:
        if isinstance(row, dict) and row.get("department") == department and row.get("seniority") == seniority and isinstance(row.get("sequence"), list):
            return row["sequence"]
    if len(campaigns) == 1 and isinstance((campaigns[0] or {}).get("sequence"), list):
        return campaigns[0]["sequence"]
    for row in campaigns:
        if isinstance(row, dict) and row.get("department") == ACCOUNT_KEY and isinstance(row.get("sequence"), list):
            return row["sequence"]
    for key in ("default", "sequence", "campaign_sequence"):
        if isinstance(raw.get(key), list):
            return raw[key]
    return []


def build_email_steps(sequence: list, recipient_name: str, sender_name: str, start_at: datetime | None = None) -> list[dict]:
    cursor = start_at or datetime.now(timezone.utc)
    steps: list[dict] = []
    for node in sequence or []:
        if not isinstance(node, dict):
            continue
        if node.get("type") == "wait":
            try:
                days = float(node.get("days") or 0)
            except (TypeError, ValueError):
                days = 0
            cursor += timedelta(days=max(0.0, days))
            continue
        if node.get("type") != "email":
            continue
        steps.append(
            {
                "stepKey": str(node.get("key") or f"email-{len(steps) + 1}"),
                "stepIndex": len(steps),
                "subject": _fill_template(node.get("subject"), recipient_name, sender_name),
                "body": _fill_template(node.get("body"), recipient_name, sender_name),
                "dueAt": cursor.isoformat(),
            }
        )
    return steps


def _context_account_id(metadata) -> str:
    builder = metadata.get("builder") if isinstance(metadata, dict) else None
    return str(builder.get("contextAccountId")) if isinstance(builder, dict) and builder.get("contextAccountId") else ""


def _is_launched(status) -> bool:
    return str(status or "").lower() == "launched"


# ---------- who is calling ----------


async def acting_user_id(user: CurrentUser) -> str:
    """automatisor_team_member.user_id matches automatisor_user, not always the auth id."""
    admin = service_db()
    auth_id = str(user.id or "").strip()
    if auth_id:
        member = await rows(admin.from_("automatisor_team_member").select("user_id").eq("user_id", auth_id).limit(1))
        if member:
            return auth_id
    email = str(user.email or "").strip().lower()
    if not email:
        return auth_id
    row = await rows(admin.from_("automatisor_user").select("user_id").ilike("email", email).order("created_at").limit(1))
    return str((row[0] if row else {}).get("user_id") or auth_id)


async def assert_team_member(user_id: str, team_id: str) -> None:
    data = await rows(
        service_db().from_("automatisor_team_member").select("team_id").eq("user_id", user_id).eq("team_id", team_id).limit(1)
    )
    if not data:
        raise CampaignMailError("You are not a member of this team.")


async def _team_allows_email(team_id: str) -> bool:
    admin = service_db()
    team = await one(admin.from_("automatisor_team").select("plan_id, plan_overrides").eq("team_id", team_id))
    plan = await one(admin.from_("plans").select("entitlements").eq("plan_id", team.get("plan_id")))
    base = (((plan.get("entitlements") or {}).get("features") or {}).get("integrations") or {}).get("email_automation")
    override_root = ((team.get("plan_overrides") or {}).get("features") or {}).get("integrations") or {}
    override = override_root.get("email_automation", None) if isinstance(override_root, dict) else None
    return bool(base if override is None else override)


async def _sender_name(email: str, mailbox: dict | None) -> str:
    try:
        data = await rows(service_db().from_("automatisor_user").select("first_name, last_name").ilike("email", email or "").limit(1))
    except APIError:
        data = []
    row = data[0] if data else {}
    name = " ".join(x for x in (row.get("first_name"), row.get("last_name")) if x).strip()
    if name:
        return name
    if (mailbox or {}).get("display_name"):
        return mailbox["display_name"]
    local = str((mailbox or {}).get("email") or email or "").split("@")[0]
    return local or "there"


async def _find_campaign(team_id: str, project_id: str, account_id: str) -> dict | None:
    data = await rows(
        service_db()
        .from_("automatisor_campaign")
        .select("campaign_id, team_id, project_id, status, campaign_sequence, metadata")
        .eq("project_id", project_id)
        .eq("team_id", team_id)
    )
    for row in data:
        if _context_account_id(row.get("metadata")) == str(account_id):
            return row
    if len(data) == 1 and not _context_account_id(data[0].get("metadata")):
        return data[0]
    return None


def _outreach_email_for_send(link: dict, contact: dict) -> str:
    column = str(link.get("outreach_email") or "").strip()
    meta = link.get("metadata") if isinstance(link.get("metadata"), dict) else {}
    from_meta = str(meta.get("outreach_email") or meta.get("outreachEmail") or "").strip()
    return (column or from_meta or str(contact.get("email") or "").strip()).lower()


async def _user_mailbox(user_id: str) -> dict | None:
    return await maybe_one(service_db().from_("nylas_mailbox").select("*").eq("user_id", user_id))


# ---------- outreach email ----------


async def save_outreach_email(user_id: str, team_id: str, team_contact_id: str, email: str) -> dict:
    await assert_team_member(user_id, team_id)
    tcid = str(team_contact_id or "").strip()
    if not tcid:
        raise CampaignMailError("teamContactId is required.")
    normalized = str(email or "").strip().lower()
    admin = service_db()
    link = await maybe_one(
        admin.from_("automatisor_team_contact").select("id, team_id, contact_id, metadata, outreach_email").eq("id", tcid)
    )
    if not link or str(link.get("team_id")) != str(team_id):
        raise CampaignMailError("Team contact not found.")
    meta = dict(link.get("metadata") or {}) if isinstance(link.get("metadata"), dict) else {}
    meta.pop("outreachEmail", None)
    if normalized:
        meta["outreach_email"] = normalized
    else:
        meta.pop("outreach_email", None)
    try:
        await rows(admin.from_("automatisor_team_contact").update({"metadata": meta, "outreach_email": normalized or None}, returning="minimal").eq("id", tcid))
    except APIError as err:
        if not re.search(r"outreach_email", err.message or "", re.I):
            raise
        await rows(admin.from_("automatisor_team_contact").update({"metadata": meta}, returning="minimal").eq("id", tcid))
    if link.get("contact_id"):
        await rows(admin.from_("contacts").update({"email": None}, returning="minimal").eq("id", link["contact_id"]))
    return {"ok": True, "email": normalized}


async def save_outreach_email_action(user: CurrentUser, team_id: str, team_contact_id: str, email: str) -> dict:
    """Used by people.py when a person's email is edited."""
    try:
        return await save_outreach_email(await acting_user_id(user), team_id, team_contact_id, email)
    except CampaignMailError as err:
        raise AppError(err.message) from err


# ---------- people and steps ----------


async def _targeted_people(team_id: str, project_id: str, account_id: str) -> list[dict]:
    admin = service_db()
    links = await rows(
        admin.from_("automatisor_project_contact")
        .select("team_contact_id")
        .eq("project_id", project_id)
        .eq("team_id", team_id)
        .eq("account_id", account_id)
    )
    ids = [r["team_contact_id"] for r in links if r.get("team_contact_id")]
    if not ids:
        return []
    team_links = await rows(
        admin.from_("automatisor_team_contact").select("id, contact_id, department, seniority, metadata, outreach_email").in_("id", ids)
    )
    contact_ids = [r["contact_id"] for r in team_links if r.get("contact_id")]
    if not contact_ids:
        return []
    contacts = await rows(admin.from_("contacts").select("id, full_name, email").in_("id", contact_ids))
    by_id = {c["id"]: c for c in contacts}
    out = []
    for link in team_links:
        contact = by_id.get(link.get("contact_id"))
        if not contact:
            continue
        out.append(
            {
                "contactId": contact["id"],
                "name": contact.get("full_name") or "",
                "email": _outreach_email_for_send(link, contact),
                "department": link.get("department") or "Others",
                "seniority": link.get("seniority") or "Execution",
            }
        )
    return out


async def _cancel_pending_steps(enrollment_id: str) -> None:
    await rows(
        service_db()
        .from_("campaign_send_step")
        .update({"status": "cancelled", "updated_at": _now()}, returning="minimal")
        .eq("enrollment_id", enrollment_id)
        .in_("status", ["pending", "sending"])
        .is_("nylas_message_id", "null")
    )


def _messages(enrollment: dict | None) -> list[dict]:
    m = (enrollment or {}).get("messages")
    return m if isinstance(m, list) else []


def _cancel_reason(enrollment: dict) -> str:
    status = str(enrollment.get("status") or "")
    messages = _messages(enrollment)
    if status == "bounced" or enrollment.get("bounce_reason"):
        return "bounce"
    if status == "stopped":
        return "campaign_stopped"
    if status == "failed":
        return "send_failed"
    if status == "replied" or enrollment.get("replied_at"):
        return "inbound_reply"
    if any(r.get("source") == "manual" and r.get("direction") == "outbound" for r in messages):
        return "manual_reply"
    if any(r.get("source") == "reply" and r.get("direction") == "inbound" for r in messages):
        return "inbound_reply"
    if enrollment.get("pause_reason") == "grant_expired":
        return "mailbox_paused"
    if status == "completed":
        return "closed_early"
    return "unknown"


def _sequence_snapshot(step_rows: list[dict], enrollment: dict) -> dict:
    ordered = sorted(step_rows or [], key=lambda s: int(s.get("step_index") or 0))
    total = len(ordered)
    sent = sum(1 for s in ordered if s.get("status") == "sent")
    pending = sum(1 for s in ordered if s.get("status") in ("pending", "sending"))
    cancelled = sum(1 for s in ordered if s.get("status") == "cancelled")
    nxt = next((s for s in ordered if s.get("status") in ("pending", "sending")), None)
    state = "idle"
    if nxt:
        state = "scheduled"
    elif total > 0 and sent >= total:
        state = "complete"
    elif pending == 0 and cancelled > 0:
        state = "cancelled"
    elif str(enrollment.get("status") or "") == "failed":
        state = "failed"
    return {
        "total": total,
        "sentCount": sent,
        "cancelledCount": cancelled,
        "pendingCount": pending,
        "state": state,
        "cancelReason": _cancel_reason(enrollment) if state == "cancelled" else None,
        "nextStep": (
            {
                "stepIndex": nxt.get("step_index"),
                "stepNumber": int(nxt.get("step_index") or 0) + 1,
                "subject": nxt.get("subject") or "",
                "dueAt": nxt.get("due_at"),
                "status": nxt.get("status"),
            }
            if nxt
            else None
        ),
    }


async def _store_thread_message(enrollment: dict, row: dict) -> bool:
    """Add one message to the thread. Returns True when it was new, False when already stored."""
    messages = _messages(enrollment)
    if row.get("nylasMessageId") and any(m.get("nylas_message_id") == row["nylasMessageId"] for m in messages):
        return False
    entry = {
        "id": _new_key(),
        "nylas_message_id": row.get("nylasMessageId") or None,
        "direction": row.get("direction"),
        "from_email": row.get("fromEmail") or None,
        "from_name": row.get("fromName") or None,
        "subject": row.get("subject") or "",
        "body": row.get("body") or "",
        "occurred_at": row.get("occurredAt") or _now(),
        "source": row.get("source") or "reply",
    }
    if row.get("stepIndex") is not None:
        entry["step_index"] = row["stepIndex"]
    nxt = [*messages, entry]
    query = service_db().from_("campaign_enrollment").update({"messages": nxt, "updated_at": _now()}).eq("id", enrollment["id"])
    # Several Nylas events can deliver the same message at once. Only one write may add it.
    if row.get("nylasMessageId"):
        query = query.filter("messages", "not.cs", json.dumps([{"nylas_message_id": row["nylasMessageId"]}]))
    written = await rows(query.select("id"))
    if row.get("nylasMessageId") and not written:
        return False
    enrollment["messages"] = nxt
    return True


def _addresses(value) -> list[dict]:
    items = value if isinstance(value, list) else ([value] if value else [])
    out = []
    for e in items:
        if not isinstance(e, dict):
            continue
        email = str(e.get("email") or "").strip().lower()
        if email:
            out.append({"email": email, "name": str(e.get("name") or "").strip()})
    return out


async def _post_send(mailbox: dict, step: dict, enrollment: dict, idempotency_key: str):
    reply_to = enrollment.get("root_message_id") if int(step.get("step_index") or 0) > 0 else None
    body = {
        "subject": step.get("subject"),
        "body": plain_to_html(step.get("body")),
        "to": [{"name": enrollment.get("recipient_name") or enrollment.get("recipient_email"), "email": enrollment.get("recipient_email")}],
        **({"reply_to_message_id": reply_to} if reply_to else {}),
        **_send_tracking(enrollment["id"]),
    }
    return await nylas_fetch(
        f"/v3/grants/{mailbox['grant_id']}/messages/send", method="POST", headers={"Idempotency-Key": idempotency_key}, body=body
    )


async def send_one_step(step: dict, enrollment: dict, mailbox: dict) -> dict:
    admin = service_db()
    payload = None
    send_error: NylasError | None = None
    key = step.get("idempotency_key") or _new_key()
    try:
        payload = await _post_send(mailbox, step, enrollment, key)
    except NylasError as err:
        send_error = err
        if err.status == 409 and re.search(r"idempotency", err.message, re.I):
            key = _new_key()
            await rows(admin.from_("campaign_send_step").update({"idempotency_key": key, "updated_at": _now()}, returning="minimal").eq("id", step["id"]))
            step["idempotency_key"] = key
            try:
                payload = await _post_send(mailbox, step, enrollment, key)
                send_error = None
            except NylasError as retry_err:
                send_error = retry_err

    if not payload:
        err = send_error or NylasError("Send failed.")
        if err.status == 429:
            wait = err.retry_after if err.retry_after > 0 else 60
            due = (datetime.now(timezone.utc) + timedelta(seconds=wait)).isoformat()
            await rows(
                admin.from_("campaign_send_step")
                .update({"status": "pending", "due_at": due, "last_error": err.message, "updated_at": _now()}, returning="minimal")
                .eq("id", step["id"])
            )
            return {"ok": False, "throttled": True}
        await rows(
            admin.from_("campaign_send_step")
            .update({"status": "failed", "last_error": err.message, "idempotency_key": _new_key(), "updated_at": _now()}, returning="minimal")
            .eq("id", step["id"])
        )
        await _cancel_pending_steps(enrollment["id"])
        await rows(
            admin.from_("campaign_enrollment").update({"status": "failed", "updated_at": _now()}, returning="minimal").eq("id", enrollment["id"]).eq("status", "active")
        )
        return {"ok": False, "error": err.message}

    message = (payload.get("data") if isinstance(payload, dict) else None) or payload or {}
    message_id = message.get("id")
    thread_id = message.get("thread_id") or enrollment.get("thread_id")
    await rows(
        admin.from_("campaign_send_step")
        .update({"status": "sent", "nylas_message_id": message_id, "sent_at": _now(), "last_error": None, "updated_at": _now()}, returning="minimal")
        .eq("id", step["id"])
    )
    await rows(
        admin.from_("campaign_enrollment")
        .update({"thread_id": thread_id, "root_message_id": enrollment.get("root_message_id") or message_id, "updated_at": _now()}, returning="minimal")
        .eq("id", enrollment["id"])
    )
    enrollment["thread_id"] = thread_id
    enrollment["root_message_id"] = enrollment.get("root_message_id") or message_id
    await _store_thread_message(
        enrollment,
        {
            "nylasMessageId": message_id,
            "direction": "outbound",
            "fromEmail": mailbox.get("email"),
            "fromName": mailbox.get("display_name"),
            "subject": step.get("subject"),
            "body": step.get("body"),
            "source": "sequence",
            "stepIndex": step.get("step_index"),
        },
    )
    statuses = await rows(admin.from_("campaign_send_step").select("status").eq("enrollment_id", enrollment["id"]))
    total = len(statuses)
    sent = sum(1 for r in statuses if r.get("status") == "sent")
    pending = sum(1 for r in statuses if r.get("status") in ("pending", "sending"))
    if pending == 0 and total > 0 and sent >= total:
        await rows(
            admin.from_("campaign_enrollment").update({"status": "completed", "updated_at": _now()}, returning="minimal").eq("id", enrollment["id"]).eq("status", "active")
        )
    return {"ok": True, "messageId": message_id, "threadId": thread_id}


async def send_due_steps(mailbox_id: str | None = None, limit: int = 25) -> dict:
    """Send every claimed step that is due (the scheduled job, and right after launch)."""
    admin = service_db()
    stale = (datetime.now(timezone.utc) - timedelta(minutes=10)).isoformat()
    await rows(
        admin.from_("campaign_send_step")
        .update({"status": "pending", "updated_at": _now()}, returning="minimal")
        .eq("status", "sending")
        .is_("nylas_message_id", "null")
        .lt("updated_at", stale)
    )
    res = await admin.rpc("claim_due_campaign_steps", {"p_limit": limit}).execute()
    steps = res.data or []
    if not steps:
        return {"sent": 0, "waiting": 0, "failed": 0}

    enrollment_ids = list(dict.fromkeys(s["enrollment_id"] for s in steps))
    enrollments = await rows(admin.from_("campaign_enrollment").select("*").in_("id", enrollment_ids))
    enrollment_by_id = {e["id"]: e for e in enrollments}
    campaign_ids = list(dict.fromkeys(e["campaign_id"] for e in enrollments if e.get("campaign_id")))
    archived: set = set()
    if campaign_ids:
        camp_rows = await rows(admin.from_("automatisor_campaign").select("campaign_id, status").in_("campaign_id", campaign_ids))
        archived = {r["campaign_id"] for r in camp_rows if str(r.get("status")) == "Archived"}
    mailbox_ids = list(dict.fromkeys(e["mailbox_id"] for e in enrollments if e.get("mailbox_id")))
    mailboxes = await rows(admin.from_("nylas_mailbox").select("*").in_("id", mailbox_ids)) if mailbox_ids else []
    mailbox_by_id = {m["id"]: m for m in mailboxes}

    sent = failed = waiting = 0
    last_error = ""
    paused_grants: set = set()

    async def release(step_id: str) -> None:
        nonlocal waiting
        await rows(
            admin.from_("campaign_send_step").update({"status": "pending", "updated_at": _now()}, returning="minimal").eq("id", step_id).eq("status", "sending")
        )
        waiting += 1

    for step in steps:
        enrollment = enrollment_by_id.get(step["enrollment_id"])
        mailbox = mailbox_by_id.get(enrollment.get("mailbox_id")) if enrollment else None
        if enrollment and enrollment.get("campaign_id") in archived:
            await rows(
                admin.from_("campaign_send_step").update({"status": "cancelled", "updated_at": _now()}, returning="minimal").eq("id", step["id"]).in_("status", ["pending", "sending"])
            )
            await _cancel_pending_steps(enrollment["id"])
            await rows(
                admin.from_("campaign_enrollment")
                .update({"status": "stopped", "pause_reason": None, "updated_at": _now()}, returning="minimal")
                .eq("id", enrollment["id"])
                .eq("status", "active")
            )
            continue
        if not enrollment or not mailbox or mailbox.get("status") != "valid":
            await release(step["id"])
            continue
        if mailbox_id and mailbox["id"] != mailbox_id:
            await release(step["id"])
            continue
        if mailbox.get("grant_id") in paused_grants:
            await release(step["id"])
            continue
        result = await send_one_step(step, enrollment, mailbox)
        if result.get("ok"):
            sent += 1
        elif result.get("throttled"):
            paused_grants.add(mailbox.get("grant_id"))
            waiting += 1
        else:
            failed += 1
            if result.get("error"):
                last_error = result["error"]
    return {"sent": sent, "waiting": waiting, "failed": failed, "lastError": last_error or None}


async def _insert_enrollment_with_steps(
    team_id: str, project_id: str, account_id: str, campaign_id: str, mailbox: dict, sender_user_id: str, person: dict, steps: list[dict]
) -> str:
    admin = service_db()
    enrollment = await one(
        admin.from_("campaign_enrollment")
        .insert(
            {
                "team_id": team_id,
                "project_id": project_id,
                "account_id": account_id,
                "campaign_id": campaign_id,
                "contact_id": person["contactId"],
                "mailbox_id": mailbox["id"],
                "sender_user_id": sender_user_id,
                "recipient_email": person["email"],
                "recipient_name": person["name"],
                "status": "active",
            }
        )
        .select("id")
    )
    step_rows = [
        {
            "enrollment_id": enrollment["id"],
            "step_key": s["stepKey"],
            "step_index": s["stepIndex"],
            "subject": s["subject"],
            "body": s["body"],
            "due_at": s["dueAt"],
            "status": "pending",
            "idempotency_key": _new_key(),
        }
        for s in steps
    ]
    try:
        await rows(admin.from_("campaign_send_step").insert(step_rows, returning="minimal"))
    except APIError:
        await rows(admin.from_("campaign_enrollment").delete(returning="minimal").eq("id", enrollment["id"]))
        raise
    return enrollment["id"]


async def _delete_enrollments(ids: list[str]) -> None:
    if ids:
        await rows(service_db().from_("campaign_enrollment").delete(returning="minimal").in_("id", ids))


async def _enroll_missing_targets(user_id: str, email: str, team_id: str, project_id: str, account_id: str, campaign: dict, mailbox: dict) -> dict:
    """Targeted people who are not yet enrolled on this campaign."""
    people = await _targeted_people(team_id, project_id, account_id)
    existing = await rows(service_db().from_("campaign_enrollment").select("contact_id").eq("campaign_id", campaign["campaign_id"]))
    enrolled = {str(r.get("contact_id")) for r in existing}
    newcomers = [p for p in people if str(p["contactId"]) not in enrolled]
    if not newcomers:
        return {"enrolled": 0, "enrolledContactIds": []}
    ready = [p for p in newcomers if EMAIL_RE.match(p["email"])]
    missing = [p["name"] or "Unnamed person" for p in newcomers if not EMAIL_RE.match(p["email"])]
    if not ready:
        if missing:
            raise CampaignMailError(f"Add an email before enrolling: {', '.join(missing)}", missing)
        return {"enrolled": 0, "enrolledContactIds": [], "skippedNoEmail": []}

    sender = await _sender_name(email, mailbox)
    created: list[str] = []
    contact_ids: list[str] = []
    names: list[str] = []
    try:
        for person in ready:
            steps = build_email_steps(pick_sequence(campaign.get("campaign_sequence"), person["department"], person["seniority"]), person["name"], sender)
            if not steps:
                raise CampaignMailError(f"No email steps for {person['name']}. Create the sequence first.")
            created.append(
                await _insert_enrollment_with_steps(team_id, project_id, account_id, campaign["campaign_id"], mailbox, user_id, person, steps)
            )
            contact_ids.append(str(person["contactId"]))
            names.append(person["name"] or "")
    except Exception:
        await _delete_enrollments(created)
        raise
    return {"enrolled": len(contact_ids), "enrolledContactIds": contact_ids, "enrolledNames": names, "skippedNoEmail": missing}


async def _mark_launched(campaign_id: str) -> None:
    now = datetime.now(timezone.utc)
    await rows(
        service_db()
        .from_("automatisor_campaign")
        .update({"status": "Launched", "started_on": now.date().isoformat(), "latest_update": f"Campaign launched · {now.isoformat()}"}, returning="minimal")
        .eq("campaign_id", campaign_id)
    )


async def _requeue_failed_steps(campaign_id: str) -> None:
    admin = service_db()
    ids = [r["id"] for r in await rows(admin.from_("campaign_enrollment").select("id").eq("campaign_id", campaign_id))]
    if not ids:
        return
    failed_steps = await rows(
        admin.from_("campaign_send_step").select("id").in_("enrollment_id", ids).eq("status", "failed").is_("nylas_message_id", "null")
    )
    for row in failed_steps:
        await rows(
            admin.from_("campaign_send_step")
            .update({"status": "pending", "due_at": _now(), "last_error": None, "idempotency_key": _new_key(), "updated_at": _now()}, returning="minimal")
            .eq("id", row["id"])
        )
    await rows(admin.from_("campaign_enrollment").update({"status": "active", "updated_at": _now()}, returning="minimal").in_("id", ids).eq("status", "failed"))


async def _safe_notify(coro, label: str) -> None:
    try:
        await coro
    except Exception:  # noqa: BLE001
        log.exception("[%s] notify failed", label)


async def _valid_mailbox_or_raise(user_id: str, message: str) -> dict:
    mailbox = await _user_mailbox(user_id)
    if not mailbox or mailbox.get("status") != "valid":
        raise CampaignMailError(message)
    return mailbox


async def enroll_new_targets(user_id: str, email: str, team_id: str, project_id: str, account_id: str) -> dict:
    await assert_team_member(user_id, team_id)
    if not await _team_allows_email(team_id):
        raise CampaignMailError("Email automation is not available on this plan.")
    mailbox = await _valid_mailbox_or_raise(user_id, "Reconnect the mailbox in Integrations before enrolling recipients.")
    campaign = await _find_campaign(team_id, project_id, account_id)
    if not (campaign or {}).get("campaign_id"):
        raise CampaignMailError("Campaign not found.")
    if not _is_launched(campaign.get("status")):
        raise CampaignMailError("Enroll new recipients after the campaign is launched.")
    added = await _enroll_missing_targets(user_id, email, team_id, project_id, account_id, campaign, mailbox)
    if not added["enrolled"]:
        return {"enrolled": 0, "sent": 0, "waiting": 0, "failed": 0, "lastError": None}
    delivery = await send_due_steps(mailbox_id=mailbox["id"], limit=15)
    await _safe_notify(
        notify_campaign_recipients_added(team_id, user_id, project_id, account_id, added["enrolled"], added.get("enrolledNames") or []),
        "enrollNewTargets",
    )
    return {**added, **delivery}


async def launch_campaign(user_id: str, email: str, team_id: str, project_id: str, account_id: str) -> dict:
    await assert_team_member(user_id, team_id)
    if not await _team_allows_email(team_id):
        raise CampaignMailError("Email automation is not available on this plan.")
    mailbox = await _valid_mailbox_or_raise(user_id, "Connect a mailbox in Integrations before launching.")
    campaign = await _find_campaign(team_id, project_id, account_id)
    if not (campaign or {}).get("campaign_id"):
        raise CampaignMailError("Create the campaign sequence before launching.")
    if str(campaign.get("status")) == "Archived":
        raise CampaignMailError("This campaign is archived.")

    admin = service_db()
    res = await admin.from_("campaign_enrollment").select("id", count="exact", head=True).eq("campaign_id", campaign["campaign_id"]).execute()
    existing_count = int(res.count or 0)
    if existing_count > 0:
        await _requeue_failed_steps(campaign["campaign_id"])
        added = await _enroll_missing_targets(user_id, email, team_id, project_id, account_id, campaign, mailbox)
        delivery = await send_due_steps(mailbox_id=mailbox["id"], limit=15)
        if not _is_launched(campaign.get("status")):
            await _mark_launched(campaign["campaign_id"])
            await _safe_notify(
                notify_campaign_launched(team_id, user_id, project_id, account_id, existing_count or added.get("enrolled") or 0), "launchCampaign"
            )
        elif added.get("enrolled", 0) > 0:
            await _safe_notify(
                notify_campaign_recipients_added(team_id, user_id, project_id, account_id, added["enrolled"], added.get("enrolledNames") or []),
                "launchCampaign",
            )
        return {"alreadyQueued": True, "campaignId": campaign["campaign_id"], **added, **delivery}

    people = await _targeted_people(team_id, project_id, account_id)
    if not people:
        raise CampaignMailError("Target at least one person before launching.")
    missing = [p["name"] or "Unnamed person" for p in people if not EMAIL_RE.match(p["email"])]
    if missing:
        raise CampaignMailError(f"Add an email before launch: {', '.join(missing)}", missing)

    sender = await _sender_name(email, mailbox)
    plan = []
    for person in people:
        steps = build_email_steps(pick_sequence(campaign.get("campaign_sequence"), person["department"], person["seniority"]), person["name"], sender)
        if not steps:
            raise CampaignMailError(f"No email steps for {person['name']}. Create the sequence first.")
        plan.append((person, steps))

    created: list[str] = []
    try:
        for person, steps in plan:
            created.append(
                await _insert_enrollment_with_steps(team_id, project_id, account_id, campaign["campaign_id"], mailbox, user_id, person, steps)
            )
    except Exception:
        await _delete_enrollments(created)
        raise

    delivery = await send_due_steps(mailbox_id=mailbox["id"], limit=15)
    if not _is_launched(campaign.get("status")):
        await _mark_launched(campaign["campaign_id"])
        await _safe_notify(notify_campaign_launched(team_id, user_id, project_id, account_id, len(plan)), "launchCampaign")
    return {"alreadyQueued": False, "campaignId": campaign["campaign_id"], "recipients": len(plan), **delivery}


async def _stop_campaign(user_id: str, team_id: str, project_id: str, account_id: str) -> dict:
    await assert_team_member(user_id, team_id)
    campaign = await _find_campaign(team_id, project_id, account_id)
    if not (campaign or {}).get("campaign_id"):
        return {"stopped": 0}
    admin = service_db()
    active = await rows(
        admin.from_("campaign_enrollment").select("id, status").eq("campaign_id", campaign["campaign_id"]).in_("status", ["active", "paused"])
    )
    for row in active:
        await _cancel_pending_steps(row["id"])
        await rows(
            admin.from_("campaign_enrollment").update({"status": "stopped", "pause_reason": None, "updated_at": _now()}, returning="minimal").eq("id", row["id"])
        )
    return {"stopped": len(active)}


async def stop_campaign(user: CurrentUser, team_id: str, project_id: str, account_id: str) -> dict:
    """Cancel pending sends for a campaign (used when a Launched campaign is archived)."""
    try:
        return await _stop_campaign(await acting_user_id(user), team_id, project_id, account_id)
    except CampaignMailError as err:
        raise AppError(err.message) from err


async def _stop_enrollment(user_id: str, team_id: str, enrollment_id: str) -> dict:
    await assert_team_member(user_id, team_id)
    eid = str(enrollment_id or "").strip()
    if not eid:
        raise CampaignMailError("enrollmentId is required.")
    admin = service_db()
    row = await maybe_one(admin.from_("campaign_enrollment").select("id, team_id, status").eq("id", eid))
    if not row or str(row.get("team_id")) != str(team_id):
        raise CampaignMailError("Conversation not found.")
    if str(row.get("status")) not in ("active", "paused"):
        return {"stopped": 0}
    await _cancel_pending_steps(eid)
    await rows(admin.from_("campaign_enrollment").update({"status": "stopped", "pause_reason": None, "updated_at": _now()}, returning="minimal").eq("id", eid))
    return {"stopped": 1}


async def _list_campaign_thread(user_id: str, team_id: str, project_id: str, account_id: str) -> dict:
    await assert_team_member(user_id, team_id)
    admin = service_db()
    enrollments = await rows(
        admin.from_("campaign_enrollment")
        .select(
            "id, campaign_id, mailbox_id, thread_id, recipient_name, recipient_email, status, pause_reason, opened_at, clicked_at, "
            "replied_at, bounced_at, bounce_reason, sender_user_id, messages, created_at"
        )
        .eq("team_id", team_id)
        .eq("project_id", project_id)
        .eq("account_id", account_id)
        .order("created_at")
    )
    await _sync_active_enrollment_replies(enrollments)
    campaign_ids = list(dict.fromkeys(e["campaign_id"] for e in enrollments if e.get("campaign_id")))
    names: dict = {}
    if campaign_ids:
        for r in await rows(admin.from_("automatisor_campaign").select("campaign_id, name").in_("campaign_id", campaign_ids)):
            names[r["campaign_id"]] = r.get("name") or "Campaign"
    ids = [e["id"] for e in enrollments]
    steps = (
        await rows(admin.from_("campaign_send_step").select("enrollment_id, status, last_error, step_index, subject, due_at, step_key").in_("enrollment_id", ids))
        if ids
        else []
    )
    by_enrollment: dict[str, list] = {}
    for s in steps:
        by_enrollment.setdefault(s["enrollment_id"], []).append(s)
    out = []
    for row in enrollments:
        visible = {k: v for k, v in row.items() if k != "mailbox_id"}
        own = by_enrollment.get(row["id"], [])
        errored = sorted((s for s in own if s.get("last_error")), key=lambda s: -int(s.get("step_index") or 0))
        out.append(
            {
                **visible,
                "campaignName": names.get(row.get("campaign_id")) or "Campaign",
                "senderIsMe": row.get("sender_user_id") == user_id,
                "stepError": errored[0]["last_error"] if errored else "",
                "sequence": _sequence_snapshot(own, row),
                "sequenceSteps": [
                    {
                        "stepIndex": s.get("step_index"),
                        "stepNumber": int(s.get("step_index") or 0) + 1,
                        "subject": s.get("subject") or "",
                        "status": s.get("status"),
                    }
                    for s in sorted(own, key=lambda s: int(s.get("step_index") or 0))
                ],
                "messages": sorted(_messages(row), key=lambda m: str(m.get("occurred_at") or "")),
            }
        )
    return {"enrollments": out}


async def list_campaign_thread_for(user_id: str, team_id: str, project_id: str, account_id: str) -> dict:
    """The conversation threads for one account in a campaign, with each enrollment's contact_id
    (the reply-draft prompt reads the recipient's role from it)."""
    thread = await _list_campaign_thread(user_id, team_id, project_id, account_id)
    ids = [e["id"] for e in thread.get("enrollments") or []]
    if ids:
        contacts = {r["id"]: r.get("contact_id") for r in await rows(service_db().from_("campaign_enrollment").select("id, contact_id").in_("id", ids))}
        for e in thread["enrollments"]:
            e["contact_id"] = contacts.get(e["id"])
    return thread


def _rollup(c: dict) -> str:
    total, sent, pending, sending, cancelled, failed = (c["total"], c["sent"], c["pending"], c["sending"], c["cancelled"], c["failed"])
    if total == 0:
        return "idle"
    if sent == total:
        return "sent"
    if cancelled + sent >= total and sent == 0:
        return "cancelled"
    if cancelled > 0 and pending == 0 and sending == 0 and sent < total:
        return "cancelled"
    if failed > 0 and pending == 0 and sending == 0 and sent < total:
        return "failed"
    if sent > 0 and (pending > 0 or sending > 0):
        return "partial"
    if pending > 0 or sending > 0:
        return "pending"
    return "sent" if sent > 0 else "idle"


async def _aggregate_sequence_state(user_id: str, team_id: str, project_id: str, account_id: str) -> dict:
    await assert_team_member(user_id, team_id)
    admin = service_db()
    enrollments = await rows(
        admin.from_("campaign_enrollment").select("id, contact_id").eq("team_id", team_id).eq("project_id", project_id).eq("account_id", account_id)
    )
    ids = [e["id"] for e in enrollments]
    contact_ids = [str(e["contact_id"]) for e in enrollments if e.get("contact_id")]
    if not ids:
        return {"enrollmentCount": 0, "enrolledContactIds": [], "steps": []}
    step_rows = await rows(admin.from_("campaign_send_step").select("step_index, status, subject, body, due_at, sent_at").in_("enrollment_id", ids))
    buckets: dict[int, dict] = {}
    for r in step_rows:
        idx = int(r.get("step_index") or 0)
        b = buckets.setdefault(idx, {"sent": 0, "pending": 0, "sending": 0, "cancelled": 0, "failed": 0, "total": 0, "pendingSample": None, "sentSample": None})
        b["total"] += 1
        st = r.get("status")
        if st == "sent":
            b["sent"] += 1
            b["sentSample"] = b["sentSample"] or r
        elif st == "pending":
            b["pending"] += 1
            b["pendingSample"] = r
        elif st == "sending":
            b["sending"] += 1
            b["pendingSample"] = r
        elif st == "cancelled":
            b["cancelled"] += 1
        elif st == "failed":
            b["failed"] += 1
    steps = []
    for idx in sorted(buckets):
        b = buckets[idx]
        sample = b["pendingSample"] or b["sentSample"] or {}
        steps.append(
            {
                "stepIndex": idx,
                "status": _rollup(b),
                "sentCount": b["sent"],
                "pendingCount": b["pending"] + b["sending"],
                "cancelledCount": b["cancelled"],
                "totalRecipients": b["total"],
                "subject": sample.get("subject") or "",
                "body": sample.get("body") or "",
                "dueAt": (b["pendingSample"] or {}).get("due_at"),
                "sentAt": (b["sentSample"] or {}).get("sent_at"),
            }
        )
    return {"enrollmentCount": len(ids), "enrolledContactIds": contact_ids, "steps": steps}


async def _patch_pending_step(user_id: str, team_id: str, project_id: str, account_id: str, step_index, subject, body) -> dict:
    await assert_team_member(user_id, team_id)
    subj, bod = str(subject or "").strip(), str(body or "").strip()
    if not subj:
        raise CampaignMailError("Subject is required.")
    if not bod:
        raise CampaignMailError("Body is required.")
    try:
        idx = int(float(step_index))
    except (TypeError, ValueError):
        idx = -1
    if idx < 0:
        raise CampaignMailError("Invalid step index.")
    admin = service_db()
    ids = [
        e["id"]
        for e in await rows(
            admin.from_("campaign_enrollment").select("id").eq("team_id", team_id).eq("project_id", project_id).eq("account_id", account_id)
        )
    ]
    if not ids:
        raise CampaignMailError("No enrollments for this account.")
    step_rows = await rows(admin.from_("campaign_send_step").select("id, status").in_("enrollment_id", ids).eq("step_index", idx))
    pending_ids = [r["id"] for r in step_rows if r.get("status") == "pending"]
    if not pending_ids:
        raise CampaignMailError("This email has already been sent or cancelled for everyone — it cannot be edited.")
    await rows(admin.from_("campaign_send_step").update({"subject": subj, "body": bod, "updated_at": _now()}, returning="minimal").in_("id", pending_ids))
    return {"updated": len(pending_ids)}


async def _reply_on_enrollment(user_id: str, team_id: str, enrollment_id: str, body) -> dict:
    await assert_team_member(user_id, team_id)
    text = str(body or "").strip()
    if not text:
        raise CampaignMailError("Write a reply before sending.")
    admin = service_db()
    enrollment = await maybe_one(admin.from_("campaign_enrollment").select("*").eq("id", enrollment_id).eq("team_id", team_id))
    if not enrollment:
        raise CampaignMailError("That conversation was not found.")
    if enrollment.get("sender_user_id") != user_id:
        raise CampaignMailError("Only the person who launched this campaign can reply from their mailbox.")
    if enrollment.get("status") in ("bounced", "stopped"):
        raise CampaignMailError("This conversation is closed.")
    mailbox = await maybe_one(admin.from_("nylas_mailbox").select("*").eq("id", enrollment.get("mailbox_id")))
    if not mailbox or mailbox.get("status") != "valid":
        raise CampaignMailError("Reconnect the mailbox in Integrations before replying.")
    with_ids = sorted((m for m in _messages(enrollment) if m.get("nylas_message_id")), key=lambda m: str(m.get("occurred_at") or ""), reverse=True)
    latest = with_ids[0] if with_ids else None
    reply_to = (latest or {}).get("nylas_message_id") or enrollment.get("root_message_id")
    if not reply_to:
        raise CampaignMailError("The first message has not been sent yet.")
    base = (latest or {}).get("subject") or ""
    subject = base if re.match(r"^re:", base, re.I) else f"Re: {base or 'Your note'}"
    payload = await nylas_fetch(
        f"/v3/grants/{mailbox['grant_id']}/messages/send",
        method="POST",
        headers={"Idempotency-Key": _new_key()},
        body={
            "subject": subject,
            "body": plain_to_html(text),
            "to": [{"name": enrollment.get("recipient_name") or enrollment.get("recipient_email"), "email": enrollment.get("recipient_email")}],
            "reply_to_message_id": reply_to,
            **_send_tracking(enrollment["id"]),
        },
    )
    message = (payload.get("data") if isinstance(payload, dict) else None) or payload or {}
    await _store_thread_message(
        enrollment,
        {
            "nylasMessageId": message.get("id"),
            "direction": "outbound",
            "fromEmail": mailbox.get("email"),
            "fromName": mailbox.get("display_name"),
            "subject": subject,
            "body": text,
            "source": "manual",
        },
    )
    await _cancel_pending_steps(enrollment["id"])
    await rows(
        admin.from_("campaign_enrollment")
        .update(
            {
                "status": "replied",
                "replied_at": enrollment.get("replied_at") or _now(),
                "thread_id": message.get("thread_id") or enrollment.get("thread_id"),
                "updated_at": _now(),
            },
            returning="minimal",
        )
        .eq("id", enrollment["id"])
    )
    return {"ok": True}


# ---------- webhook events and reply sync ----------


def _clean_id(value) -> str:
    v = str(value or "").strip()
    return "" if not v or v in ("message", "thread") else v


def _unique_ids(values) -> list[str]:
    return list(dict.fromkeys(x for x in (_clean_id(v) for v in values or []) if x))


def _event_type(value) -> str:
    """Nylas adds `.truncated` when it strips the body. The event is still the same kind."""
    return re.sub(r"\.truncated$", "", str(value or ""))


async def _find_enrollment_by_anchors(labels=(), thread_ids=(), message_ids=()) -> dict | None:
    admin = service_db()
    for label in _unique_ids(labels):
        if not UUID_RE.match(label):
            continue
        row = await maybe_one(admin.from_("campaign_enrollment").select("*").eq("id", label))
        if row:
            return row
    messages = _unique_ids(message_ids)
    if messages:
        by_root = await rows(admin.from_("campaign_enrollment").select("*").in_("root_message_id", messages).limit(1))
        if by_root:
            return by_root[0]
        step = await rows(admin.from_("campaign_send_step").select("enrollment_id").in_("nylas_message_id", messages).limit(1))
        if step and step[0].get("enrollment_id"):
            row = await maybe_one(admin.from_("campaign_enrollment").select("*").eq("id", step[0]["enrollment_id"]))
            if row:
                return row
    threads = _unique_ids(thread_ids)
    if threads:
        found = await rows(admin.from_("campaign_enrollment").select("*").in_("thread_id", threads).limit(1))
        if found:
            return found[0]
    return None


def _anchors(obj: dict) -> dict:
    meta = obj.get("metadata") if isinstance(obj.get("metadata"), dict) else {}
    origin = obj.get("origin") if isinstance(obj.get("origin"), dict) else {}
    return {
        "labels": _unique_ids([obj.get("label"), meta.get("label")]),
        "thread_ids": _unique_ids([obj.get("thread_id")]),
        "message_ids": _unique_ids([obj.get("message_id"), obj.get("root_message_id"), obj.get("reply_to_message_id"), origin.get("id"), obj.get("id")]),
    }


async def _fetch_message(grant_id, message_id) -> dict | None:
    if not grant_id or not message_id:
        return None
    try:
        payload = await nylas_fetch(f"/v3/grants/{grant_id}/messages/{message_id}")
    except NylasError:
        return None
    return (payload.get("data") if isinstance(payload, dict) else None) or payload


async def _list_thread_messages(grant_id: str, thread_id: str) -> list[dict]:
    from urllib.parse import quote

    payload = await nylas_fetch(f"/v3/grants/{quote(grant_id, safe='')}/messages?thread_id={quote(thread_id, safe='')}&limit=20")
    data = (payload or {}).get("data") if isinstance(payload, dict) else None
    return data if isinstance(data, list) else []


async def _resolve_message_enrollment(obj: dict, grant_id: str) -> tuple[dict | None, dict | None]:
    a = _anchors(obj)
    enrollment = await _find_enrollment_by_anchors(a["labels"], a["thread_ids"], a["message_ids"])
    origin = obj.get("origin") if isinstance(obj.get("origin"), dict) else {}
    hinted = _clean_id(obj.get("message_id") or origin.get("id") or obj.get("id"))
    full = None
    if not enrollment and grant_id and hinted:
        full = await _fetch_message(grant_id, hinted)
        if full:
            enrollment = await _find_enrollment_by_anchors(
                a["labels"],
                _unique_ids([obj.get("thread_id"), full.get("thread_id")]),
                _unique_ids([*a["message_ids"], full.get("id"), full.get("reply_to_message_id"), full.get("root_message_id")]),
            )
    return enrollment, full


async def _backfill_thread_id(enrollment: dict, thread_id) -> None:
    nxt = _clean_id(thread_id)
    if not nxt or enrollment.get("thread_id"):
        return
    enrollment["thread_id"] = nxt
    await rows(service_db().from_("campaign_enrollment").update({"thread_id": nxt, "updated_at": _now()}, returning="minimal").eq("id", enrollment["id"]))


async def _is_own_send(enrollment: dict, mailbox: dict | None, message: dict) -> bool:
    sender = (_addresses(message.get("from")) or [{}])[0]
    mailbox_email = str((mailbox or {}).get("email") or "").lower()
    if sender.get("email") and mailbox_email and sender["email"] == mailbox_email:
        return True
    mid = _clean_id(message.get("id"))
    if not mid:
        return False
    prior = next((m for m in _messages(enrollment) if m.get("nylas_message_id") == mid), None)
    if (prior or {}).get("direction") == "outbound":
        return True
    found = await rows(service_db().from_("campaign_send_step").select("id").eq("enrollment_id", enrollment["id"]).eq("nylas_message_id", mid).limit(1))
    return bool(found)


def _occurred_at(message: dict) -> str:
    try:
        raw = float(message.get("date") or 0)
    except (TypeError, ValueError):
        raw = 0
    return datetime.fromtimestamp(raw, timezone.utc).isoformat() if raw > 0 else _now()


async def _record_inbound(enrollment: dict, mailbox: dict | None, message: dict, from_self: bool | None = None) -> None:
    admin = service_db()
    sender = (_addresses(message.get("from")) or [{}])[0]
    own = from_self is True or (from_self is not False and await _is_own_send(enrollment, mailbox, message))
    if own and from_self is not False:
        if message.get("id"):
            await _store_thread_message(
                enrollment,
                {
                    "nylasMessageId": message["id"],
                    "direction": "outbound",
                    "fromEmail": sender.get("email") or (mailbox or {}).get("email"),
                    "fromName": sender.get("name") or (mailbox or {}).get("display_name"),
                    "subject": message.get("subject") or "",
                    "body": html_to_text(message.get("body") or message.get("snippet") or ""),
                    "occurredAt": _occurred_at(message),
                    "source": "sequence",
                },
            )
        await _backfill_thread_id(enrollment, message.get("thread_id"))
        return
    if not sender.get("email") and from_self is not False:
        return

    recipient = str(enrollment.get("recipient_email") or "").strip().lower()
    from_recipient = bool(sender.get("email")) and sender["email"] == recipient
    was_replied = str(enrollment.get("status")) == "replied" or bool(enrollment.get("replied_at"))
    is_new_message = await _store_thread_message(
        enrollment,
        {
            "nylasMessageId": message.get("id"),
            "direction": "inbound",
            "fromEmail": sender.get("email"),
            "fromName": sender.get("name") or "",
            "subject": message.get("subject") or "",
            "body": html_to_text(message.get("body") or message.get("snippet") or ""),
            "occurredAt": _occurred_at(message),
            "source": "reply" if from_recipient or from_self is False else "thread",
        },
    )
    await _backfill_thread_id(enrollment, message.get("thread_id"))
    await _cancel_pending_steps(enrollment["id"])
    closed = enrollment.get("status") in ("bounced", "stopped")
    replied_at = enrollment.get("replied_at") or _now()
    # Several Nylas events can arrive for one reply at once. Claim the first reply with one
    # conditional update, so only one caller sends the notification.
    first_reply = False
    if not was_replied:
        patch = {"replied_at": replied_at, "updated_at": _now()}
        if not closed:
            patch["status"] = "replied"
        try:
            claimed = await rows(admin.from_("campaign_enrollment").update(patch).eq("id", enrollment["id"]).is_("replied_at", "null").select("id"))
            first_reply = bool(claimed)
        except APIError as err:
            log.error("[recordInbound] claim first reply %s", err.message)
    elif not closed:
        await rows(
            admin.from_("campaign_enrollment")
            .update({"status": "replied", "replied_at": replied_at, "updated_at": _now()}, returning="minimal")
            .eq("id", enrollment["id"])
        )
    if not closed:
        enrollment["status"] = "replied"
    enrollment["replied_at"] = replied_at
    # The first reply notifies through the claim above. Later replies from the prospect notify
    # too, once per new message (a repeat event for the same message is not new).
    is_later_reply = is_new_message and was_replied and (from_recipient or from_self is False)
    if first_reply or is_later_reply:
        # 1. Bell for the whole team, right away.
        reply = None
        try:
            reply = await notify_campaign_reply_received(
                enrollment.get("team_id"),
                enrollment.get("sender_user_id"),
                enrollment.get("project_id"),
                enrollment.get("account_id"),
                enrollment.get("recipient_name"),
                enrollment["id"],
            )
        except Exception as err:  # noqa: BLE001
            log.error("[recordInbound] notify reply %s", err)
        # 2. Draft the reply in the background, then 3. email the sender.
        from app.domain.reply_draft import request_reply_draft

        notification_id = ((reply or {}).get("created") or {}).get(enrollment.get("sender_user_id"))
        request_reply_draft(enrollment["id"], notification_id, (reply or {}).get("payload"))


def _needs_reply_sync(enrollment: dict) -> bool:
    if not enrollment.get("thread_id") or not enrollment.get("mailbox_id"):
        return False
    if str(enrollment.get("status") or "") in ("replied", "bounced", "stopped"):
        return False
    return not any(m.get("direction") == "inbound" for m in _messages(enrollment))


async def _sync_missing_replies(enrollment: dict, mailbox: dict | None) -> None:
    if not _needs_reply_sync(enrollment) or not (mailbox or {}).get("grant_id") or mailbox.get("status") != "valid":
        return
    found = await _list_thread_messages(mailbox["grant_id"], enrollment["thread_id"])
    mailbox_email = str(mailbox.get("email") or "").lower()
    known = {m.get("nylas_message_id") for m in _messages(enrollment) if m.get("nylas_message_id")}
    for message in sorted(found, key=lambda m: float(m.get("date") or 0)):
        if not message.get("id") or message["id"] in known:
            continue
        sender = (_addresses(message.get("from")) or [{}])[0]
        if not sender.get("email") or (mailbox_email and sender["email"] == mailbox_email):
            continue
        await _record_inbound(enrollment, mailbox, message)
        known.add(message["id"])
        if str(enrollment.get("status")) == "replied":
            break


async def _sync_active_enrollment_replies(enrollments: list[dict]) -> None:
    """Catch replies the webhook missed, before the thread is shown."""
    candidates = [e for e in enrollments if _needs_reply_sync(e)]
    if not candidates:
        return
    # Callers may pass trimmed rows; a reply needs the whole row (team, account, project, contact).
    try:
        full = await rows(service_db().from_("campaign_enrollment").select("*").in_("id", [e["id"] for e in candidates]))
    except APIError as err:
        log.error("[syncActiveEnrollmentReplies] %s", err.message)
        return
    pending = [e for e in full if _needs_reply_sync(e)]
    if not pending:
        return
    ids = list(dict.fromkeys(e["mailbox_id"] for e in pending if e.get("mailbox_id")))
    try:
        mailboxes = await rows(service_db().from_("nylas_mailbox").select("*").in_("id", ids))
    except APIError as err:
        log.error("[syncActiveEnrollmentReplies] %s", err.message)
        return
    by_id = {m["id"]: m for m in mailboxes}
    for e in pending:
        try:
            await _sync_missing_replies(e, by_id.get(e["mailbox_id"]))
        except Exception as err:  # noqa: BLE001
            log.error("[syncMissingReplies] %s", err)


async def handle_nylas_notification(payload: dict) -> None:
    """Apply one Nylas webhook event (grant changes, opens, clicks, bounces, replies)."""
    admin = service_db()
    kind = _event_type((payload or {}).get("type"))
    data = (payload or {}).get("data") or {}
    obj = data.get("object") or {}
    grant_id = obj.get("grant_id") or data.get("grant_id") or ""

    if kind in ("grant.expired", "grant.updated"):
        gid = obj.get("grant_id") or obj.get("id") or grant_id
        if not gid:
            return
        expired = kind == "grant.expired"
        updated = await rows(
            admin.from_("nylas_mailbox").update({"status": "expired" if expired else "valid", "updated_at": _now()}).eq("grant_id", gid).select("id")
        )
        mailbox_id = (updated[0] if updated else {}).get("id")
        if not mailbox_id:
            return
        if expired:
            await rows(
                admin.from_("campaign_enrollment")
                .update({"status": "paused", "pause_reason": "grant_expired", "updated_at": _now()}, returning="minimal")
                .eq("mailbox_id", mailbox_id)
                .eq("status", "active")
            )
        else:
            await rows(
                admin.from_("campaign_enrollment")
                .update({"status": "active", "pause_reason": None, "updated_at": _now()}, returning="minimal")
                .eq("mailbox_id", mailbox_id)
                .eq("status", "paused")
                .eq("pause_reason", "grant_expired")
            )
        return

    origin = obj.get("origin") if isinstance(obj.get("origin"), dict) else {}
    message_id = _clean_id(obj.get("message_id") or origin.get("id") or obj.get("id"))
    needs_message = kind in ("message.created", "message.updated", "thread.replied")
    full = None
    if needs_message:
        enrollment, full = await _resolve_message_enrollment(obj, grant_id)
    else:
        a = _anchors(obj)
        enrollment = await _find_enrollment_by_anchors(a["labels"], a["thread_ids"], a["message_ids"])
    if not enrollment:
        if needs_message:
            log.warning("[nylas-webhook] no enrollment for %s", kind)
        return

    mailbox = await maybe_one(admin.from_("nylas_mailbox").select("*").eq("id", enrollment.get("mailbox_id")))

    if kind == "message.opened":
        if not enrollment.get("opened_at"):
            await rows(admin.from_("campaign_enrollment").update({"opened_at": _now(), "updated_at": _now()}, returning="minimal").eq("id", enrollment["id"]))
        return
    if kind == "message.link_clicked":
        if not enrollment.get("clicked_at"):
            await rows(admin.from_("campaign_enrollment").update({"clicked_at": _now(), "updated_at": _now()}, returning="minimal").eq("id", enrollment["id"]))
        return
    if kind in ("message.bounce_detected", "message.bounced"):
        await _cancel_pending_steps(enrollment["id"])
        await rows(
            admin.from_("campaign_enrollment")
            .update(
                {"status": "bounced", "bounced_at": _now(), "bounce_reason": obj.get("bounce_reason") or obj.get("type") or "Bounced", "updated_at": _now()},
                returning="minimal",
            )
            .eq("id", enrollment["id"])
        )
        return
    if kind == "message.send_failed":
        if not message_id:
            return
        step = await maybe_one(admin.from_("campaign_send_step").select("id, enrollment_id").eq("nylas_message_id", message_id))
        if (step or {}).get("enrollment_id"):
            await rows(
                admin.from_("campaign_send_step")
                .update({"status": "failed", "last_error": "Provider rejected the send", "idempotency_key": _new_key(), "updated_at": _now()}, returning="minimal")
                .eq("id", step["id"])
            )
            await _cancel_pending_steps(step["enrollment_id"])
            await rows(
                admin.from_("campaign_enrollment").update({"status": "failed", "updated_at": _now()}, returning="minimal").eq("id", step["enrollment_id"]).eq("status", "active")
            )
        else:
            await rows(
                admin.from_("campaign_send_step")
                .update({"status": "failed", "last_error": "Provider rejected the send", "updated_at": _now()}, returning="minimal")
                .eq("nylas_message_id", message_id)
            )
        return
    if needs_message:
        message = full or await _fetch_message(grant_id or (mailbox or {}).get("grant_id"), message_id) or obj
        from_self = obj.get("from_self") if isinstance(obj.get("from_self"), bool) else None
        await _record_inbound(enrollment, mailbox, message, from_self)


# ---------- endpoints (was the nylas-campaign edge function) ----------


def _raise_for(err: Exception) -> None:
    if isinstance(err, CampaignMailError):
        extra = {"missingEmails": err.missing_emails} if err.missing_emails else {}
        status = 400 if USER_ERROR_RE.search(err.message) else 500
        raise AppError(err.message, status, extra=extra) from err
    if isinstance(err, NylasError):
        raise AppError(err.message, 400 if USER_ERROR_RE.search(err.message) else 500) from err
    raise err


def _require(team_id: str, project_id: str | None = None, account_id: str | None = None, need_project: bool = False) -> None:
    if not str(team_id or "").strip():
        raise AppError("teamId is required.")
    if need_project and (not str(project_id or "").strip() or not str(account_id or "").strip()):
        raise AppError("projectId and accountId are required.")


@endpoint("campaign-mail")
async def save_outreach(user: CurrentUser, team_id: str = "", team_contact_id: str = "", email: str = "") -> dict:
    _require(team_id)
    if not str(team_contact_id or "").strip():
        raise AppError("teamContactId is required.")
    try:
        return await save_outreach_email(await acting_user_id(user), team_id, team_contact_id, email)
    except (CampaignMailError, NylasError) as err:
        _raise_for(err)


@endpoint("campaign-mail")
async def launch(user: CurrentUser, team_id: str = "", project_id: str = "", account_id: str = "") -> dict:
    _require(team_id, project_id, account_id, True)
    try:
        return {"ok": True, **await launch_campaign(await acting_user_id(user), user.email, team_id, project_id, account_id)}
    except (CampaignMailError, NylasError) as err:
        _raise_for(err)


@endpoint("campaign-mail")
async def enroll_new(user: CurrentUser, team_id: str = "", project_id: str = "", account_id: str = "") -> dict:
    _require(team_id, project_id, account_id, True)
    try:
        return {"ok": True, **await enroll_new_targets(await acting_user_id(user), user.email, team_id, project_id, account_id)}
    except (CampaignMailError, NylasError) as err:
        _raise_for(err)


@endpoint("campaign-mail")
async def stop(user: CurrentUser, team_id: str = "", project_id: str = "", account_id: str = "") -> dict:
    _require(team_id, project_id, account_id, True)
    try:
        return {"ok": True, **await _stop_campaign(await acting_user_id(user), team_id, project_id, account_id)}
    except (CampaignMailError, NylasError) as err:
        _raise_for(err)


@endpoint("campaign-mail")
async def stop_enrollment(user: CurrentUser, team_id: str = "", enrollment_id: str = "") -> dict:
    _require(team_id)
    try:
        return {"ok": True, **await _stop_enrollment(await acting_user_id(user), team_id, enrollment_id)}
    except (CampaignMailError, NylasError) as err:
        _raise_for(err)


@endpoint("campaign-mail")
async def thread(user: CurrentUser, team_id: str = "", project_id: str = "", account_id: str = "") -> dict:
    _require(team_id, project_id, account_id, True)
    try:
        return {"ok": True, **await _list_campaign_thread(await acting_user_id(user), team_id, project_id, account_id)}
    except (CampaignMailError, NylasError) as err:
        _raise_for(err)


@endpoint("campaign-mail")
async def sequence_state(user: CurrentUser, team_id: str = "", project_id: str = "", account_id: str = "") -> dict:
    _require(team_id, project_id, account_id, True)
    try:
        return {"ok": True, **await _aggregate_sequence_state(await acting_user_id(user), team_id, project_id, account_id)}
    except (CampaignMailError, NylasError) as err:
        _raise_for(err)


@endpoint("campaign-mail")
async def patch_step(
    user: CurrentUser, team_id: str = "", project_id: str = "", account_id: str = "", step_index=None, subject: str = "", body: str = ""
) -> dict:
    _require(team_id, project_id, account_id, True)
    try:
        return {"ok": True, **await _patch_pending_step(await acting_user_id(user), team_id, project_id, account_id, step_index, subject, body)}
    except (CampaignMailError, NylasError) as err:
        _raise_for(err)


@endpoint("campaign-mail")
async def reply(user: CurrentUser, team_id: str = "", enrollment_id: str = "", body: str = "") -> dict:
    _require(team_id)
    try:
        return await _reply_on_enrollment(await acting_user_id(user), team_id, str(enrollment_id or "").strip(), body)
    except (CampaignMailError, NylasError) as err:
        _raise_for(err)


@endpoint("campaign-mail")
async def enrollment_details(user: CurrentUser, campaign_ids: list | None = None, enrollment_ids: list | None = None) -> dict:
    """Campaign names and send steps for thread rows that came without them."""
    from app.core.pages import select_all_in

    db = user.db
    cids = [c for c in dict.fromkeys(campaign_ids or []) if c]
    eids = [e for e in dict.fromkeys(enrollment_ids or []) if e]
    campaigns = await select_all_in(db, "automatisor_campaign", "campaign_id, name", "campaign_id", cids) if cids else []
    steps = await select_all_in(db, "campaign_send_step", "enrollment_id, step_index, subject, status", "enrollment_id", eids) if eids else []
    return {"campaigns": campaigns, "steps": steps}
