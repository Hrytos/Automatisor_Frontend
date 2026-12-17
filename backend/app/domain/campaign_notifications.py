"""Team bell notifications for campaigns. Port of supabase/functions/_shared/teamCampaignNotifications.ts
and the campaign-notify edge function."""

from __future__ import annotations

import logging
from urllib.parse import quote

from app.core.auth import CurrentUser
from app.core.db import APIError, maybe_one, rows, rpc, service_db
from app.core.endpoint import endpoint
from app.core.errors import AppError

log = logging.getLogger(__name__)

KIND_CREATED = "campaign.created"
KIND_LAUNCHED = "campaign.launched"
KIND_RECIPIENT_ADDED = "campaign.recipient_added"
KIND_REPLY = "campaign.reply_received"


def _prospect_href(project_id) -> str:
    pid = str(project_id or "").strip()
    return f"/prospect/{quote(pid, safe='')}" if pid else ""


async def _team_member_user_ids(team_id: str) -> list[str]:
    data = await rows(service_db().from_("automatisor_team_member").select("user_id").eq("team_id", team_id))
    return list(dict.fromkeys(r["user_id"] for r in data if r.get("user_id")))


async def _account_label(account_id) -> str:
    if not account_id:
        return "Account"
    try:
        row = await maybe_one(service_db().from_("accounts").select("company_name").eq("account_id", account_id))
    except APIError:
        row = None
    return str((row or {}).get("company_name") or "").strip() or "Account"


async def _cohort_label(project_id) -> str:
    if not project_id:
        return "Campaign"
    try:
        row = await maybe_one(service_db().from_("automatisor_project").select("name").eq("project_id", project_id))
    except APIError:
        row = None
    return str((row or {}).get("name") or "").strip() or "Campaign"


async def fan_out_team_notification(
    team_id: str,
    kind: str,
    title: str,
    body: str,
    actor_user_id: str | None = None,
    href: str = "",
    payload: dict | None = None,
    notify_actor: bool = False,
) -> dict:
    """Returns recipient user id -> new notification id, so a caller can also email some of them."""
    members = await _team_member_user_ids(team_id)
    admin = service_db()
    created: dict = {}
    for recipient in members:
        is_actor = bool(actor_user_id and recipient == actor_user_id)
        if not notify_actor and is_actor and len(members) > 1:
            continue
        try:
            notification_id = await rpc(
                admin,
                "create_notification",
                {
                    "p_recipient_user_id": recipient,
                    "p_team_id": team_id,
                    "p_actor_user_id": actor_user_id,
                    "p_kind": kind,
                    "p_title": title,
                    "p_body": body,
                    "p_href": href,
                    "p_payload": payload or {},
                },
            )
        except APIError as err:
            log.error("[campaign-notify] %s %s %s", kind, recipient, err.message)
            continue
        if notification_id:
            created[recipient] = notification_id
    return created


async def notify_campaign_created(team_id: str, actor_user_id: str, project_id: str, account_id: str, account_name: str = "") -> None:
    account = account_name or await _account_label(account_id)
    cohort = await _cohort_label(project_id)
    await fan_out_team_notification(
        team_id,
        KIND_CREATED,
        "Campaign created",
        f"{account} — sequence ready in “{cohort}”.",
        actor_user_id=actor_user_id,
        href=_prospect_href(project_id),
        payload={"project_id": project_id, "account_id": account_id},
    )


async def notify_campaign_launched(team_id: str, actor_user_id: str, project_id: str, account_id: str, recipient_count: int = 0) -> None:
    account = await _account_label(account_id)
    cohort = await _cohort_label(project_id)
    n = int(recipient_count or 0)
    body = f"{account} — {n} recipient{'' if n == 1 else 's'} in “{cohort}”." if n else f"{account} — live in “{cohort}”."
    await fan_out_team_notification(
        team_id,
        KIND_LAUNCHED,
        "Campaign launched",
        body,
        actor_user_id=actor_user_id,
        href=_prospect_href(project_id),
        payload={"project_id": project_id, "account_id": account_id, "recipient_count": n},
    )


async def notify_campaign_recipients_added(
    team_id: str, actor_user_id: str, project_id: str, account_id: str, count: int, names: list | None = None
) -> None:
    added = int(count or 0)
    if added < 1:
        return
    account = await _account_label(account_id)
    cohort = await _cohort_label(project_id)
    name_list = [n for n in (names or []) if n][:3]
    suffix = ""
    if name_list:
        more = f" +{added - len(name_list)} more" if added > len(name_list) else ""
        suffix = f" ({', '.join(name_list)}{more})"
    await fan_out_team_notification(
        team_id,
        KIND_RECIPIENT_ADDED,
        "New campaign recipient" if added == 1 else "New campaign recipients",
        f"{added} added to {account} in “{cohort}”{suffix}.",
        actor_user_id=actor_user_id,
        href=_prospect_href(project_id),
        payload={"project_id": project_id, "account_id": account_id, "count": added},
    )


def _conversation_href(enrollment_id) -> str:
    eid = str(enrollment_id or "").strip()
    return f"/conversations?c={quote(eid, safe='')}" if eid else "/conversations"


async def notify_campaign_reply_received(
    team_id: str, actor_user_id: str, project_id: str, account_id: str, recipient_name: str, enrollment_id: str
) -> dict:
    """A prospect replied: a bell item for every team member. Returns what the sender's email
    needs ({created, payload}, see email_reply_to_sender), which is sent once the server has
    tried to draft a reply."""
    account = await _account_label(account_id)
    cohort = await _cohort_label(project_id)
    who = str(recipient_name or "").strip() or "A recipient"
    payload = {"project_id": project_id, "account_id": account_id, "enrollment_id": enrollment_id}
    created = await fan_out_team_notification(
        team_id,
        KIND_REPLY,
        "Reply received",
        f"{who} replied on {account} in “{cohort}”.",
        actor_user_id=actor_user_id,
        href=_conversation_href(enrollment_id),
        payload=payload,
        notify_actor=True,
    )
    return {"created": created, "payload": payload}


async def email_reply_to_sender(notification_id: str | None, payload: dict | None, drafted: bool = False) -> None:
    """Email the sender (the one who answers from their mailbox) about a reply.
    drafted: Automatisor's draft is already waiting in the conversation."""
    from app.domain.notification_emails import send_pending_notification_emails

    if not notification_id:
        return
    try:
        await rows(
            service_db()
            .from_("automatisor_notification")
            .update({"email_status": "pending", "payload": {**(payload or {}), "draft_ready": bool(drafted)}}, returning="minimal")
            .eq("notification_id", notification_id)
        )
    except APIError as err:
        log.error("[campaign-notify] mark reply email pending %s", err.message)
        return
    # A failure only delays or skips the email, so it is logged, not raised.
    try:
        await send_pending_notification_emails()
    except Exception as err:  # noqa: BLE001
        log.error("[campaign-notify] email run %s", err)


@endpoint("campaign-notify")
async def created(user: CurrentUser, team_id: str = "", project_id: str = "", account_id: str = "", account_name: str = "") -> dict:
    """Sequence ready: tell every team member (was campaign-notify, action 'created')."""
    from app.domain.nylas.campaign import acting_user_id, assert_team_member

    tid, pid, aid = str(team_id or "").strip(), str(project_id or "").strip(), str(account_id or "").strip()
    if not tid:
        raise AppError("teamId is required.")
    if not pid or not aid:
        raise AppError("projectId and accountId are required.")
    uid = await acting_user_id(user)
    await assert_team_member(uid, tid)
    await notify_campaign_created(tid, uid, pid, aid, str(account_name or "").strip())
    return {"ok": True}
