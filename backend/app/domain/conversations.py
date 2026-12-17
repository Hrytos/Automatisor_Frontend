"""Campaign conversations (one row per recipient). Port of src/api/conversations.js.
Team members can read campaign_enrollment rows, so this runs as the caller (RLS)."""

from __future__ import annotations

import re

from app.core.auth import CurrentUser
from app.core.db import rows
from app.core.endpoint import endpoint

MAX_CONVERSATIONS = 300


def _last_message(messages) -> dict | None:
    last = None
    for item in messages if isinstance(messages, list) else []:
        if last is None or str(item.get("occurred_at") or "") >= str(last.get("occurred_at") or ""):
            last = item
    return last


@endpoint("conversations")
async def project_ids_with_replies(user: CurrentUser, team_id: str) -> list[str]:
    data = await rows(
        user.db.from_("campaign_enrollment").select("project_id").eq("team_id", team_id).not_.is_("replied_at", "null").limit(1000)
    )
    return list(dict.fromkeys(str(r["project_id"]) for r in data if r.get("project_id")))


@endpoint("conversations")
async def project_has_replies(user: CurrentUser, team_id: str, project_id: str, account_id: str | None = None) -> bool:
    q = user.db.from_("campaign_enrollment").select("id").eq("team_id", team_id).eq("project_id", project_id).not_.is_("replied_at", "null")
    if account_id:
        q = q.eq("account_id", account_id)
    return bool(await rows(q.limit(1)))


@endpoint("conversations")
async def list_team(user: CurrentUser, team_id: str) -> list[dict]:
    db = user.db
    data = await rows(
        db.from_("campaign_enrollment")
        .select(
            "id, project_id, account_id, campaign_id, contact_id, recipient_name, recipient_email, status, pause_reason, "
            "opened_at, clicked_at, replied_at, bounced_at, messages, created_at, updated_at"
        )
        .eq("team_id", team_id)
        .order("updated_at", desc=True)
        .limit(MAX_CONVERSATIONS)
    )
    if not data:
        return []
    account_ids = list(dict.fromkeys(r["account_id"] for r in data if r.get("account_id")))
    project_ids = list(dict.fromkeys(r["project_id"] for r in data if r.get("project_id")))
    contact_ids = list(dict.fromkeys(r["contact_id"] for r in data if r.get("contact_id")))
    accounts = await rows(db.from_("accounts").select("account_id, company_name").in_("account_id", account_ids)) if account_ids else []
    projects = await rows(db.from_("automatisor_project").select("project_id, name").in_("project_id", project_ids)) if project_ids else []
    contacts = await rows(db.from_("contacts").select("id, job_title").in_("id", contact_ids)) if contact_ids else []
    account_name = {r["account_id"]: r.get("company_name") for r in accounts}
    project_name = {r["project_id"]: r.get("name") for r in projects}
    job_title = {r["id"]: r.get("job_title") for r in contacts}
    out = []
    for r in data:
        last = _last_message(r.get("messages"))
        out.append(
            {
                "id": r["id"],
                "projectId": r.get("project_id"),
                "accountId": r.get("account_id"),
                "accountName": account_name.get(r.get("account_id")) or "Account",
                "cohortName": project_name.get(r.get("project_id")) or "Campaign",
                "name": r.get("recipient_name") or "",
                "designation": str(job_title.get(r.get("contact_id")) or "").strip(),
                "email": r.get("recipient_email") or "",
                "status": str(r.get("status") or "").lower(),
                "pauseReason": r.get("pause_reason") or None,
                "openedAt": r.get("opened_at"),
                "clickedAt": r.get("clicked_at"),
                "repliedAt": r.get("replied_at"),
                "bouncedAt": r.get("bounced_at"),
                "updatedAt": r.get("updated_at") or r.get("created_at"),
                "lastMessage": (
                    {
                        "direction": last.get("direction"),
                        "body": re.sub(r"\s+", " ", str(last.get("body") or "")).strip()[:140],
                        "subject": last.get("subject") or "",
                        "occurredAt": last.get("occurred_at") or None,
                    }
                    if last
                    else None
                ),
            }
        )
    return out
