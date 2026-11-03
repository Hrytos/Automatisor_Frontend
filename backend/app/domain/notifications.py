"""In-app notifications. Port of frontend/src/api/notifications.js (live updates stay in the browser)."""

from __future__ import annotations

from app.core.auth import CurrentUser
from app.core.db import APIError, count, rows, rpc
from app.core.endpoint import endpoint
from app.core.errors import AppError
from app.domain.users import require_abm_user

LIST_LIMIT = 30
LIST_COLUMNS = "notification_id, team_id, actor_user_id, kind, title, body, href, payload, read_at, created_at"


def safe_app_href(href) -> str:
    """Same rule as frontend/src/constants/notification.js: in-app paths only."""
    value = str(href or "").strip()
    if not value.startswith("/") or value.startswith("//"):
        return ""
    return value


def _missing_setup(err: APIError) -> bool:
    msg = (err.message or "").lower()
    names = ("automatisor_notification", "mark_notification_read", "mark_all_notifications_read")
    return any(n in msg for n in names) and any(
        s in msg for s in ("does not exist", "schema cache", "could not find the function")
    )


def _raise(err: APIError):
    if _missing_setup(err):
        raise AppError("Notifications are not set up yet. Run npm run migrate:automatisor-notification.") from err
    raise AppError(err.message or "Database error") from err


def _map_row(r: dict) -> dict:
    return {
        "id": r.get("notification_id"),
        "teamId": r.get("team_id"),
        "actorUserId": r.get("actor_user_id"),
        "kind": r.get("kind"),
        "title": r.get("title"),
        "body": r.get("body") or "",
        "href": safe_app_href(r.get("href")),
        "payload": r.get("payload") if isinstance(r.get("payload"), dict) else {},
        "readAt": r.get("read_at"),
        "createdAt": r.get("created_at"),
        "unread": not r.get("read_at"),
    }


async def _user_id(user: CurrentUser) -> str:
    abm = await require_abm_user(user)
    if not abm.get("user_id"):
        raise AppError("Not signed in.", 401)
    return abm["user_id"]


@endpoint("notifications")
async def list_notifications(user: CurrentUser, team_id: str) -> list[dict]:
    uid = await _user_id(user)
    try:
        data = await rows(
            user.db.from_("automatisor_notification")
            .select(LIST_COLUMNS)
            .eq("recipient_user_id", uid)
            .eq("team_id", team_id)
            .order("created_at", desc=True)
            .limit(LIST_LIMIT)
        )
    except APIError as err:
        _raise(err)
    return [_map_row(r) for r in data]


@endpoint("notifications")
async def count_unread_notifications(user: CurrentUser, team_id: str) -> int:
    uid = await _user_id(user)
    try:
        return await count(
            user.db.from_("automatisor_notification")
            .select("notification_id", count="exact", head=True)
            .eq("recipient_user_id", uid)
            .eq("team_id", team_id)
            .is_("read_at", "null")
        )
    except APIError as err:
        _raise(err)


@endpoint("notifications")
async def mark_notification_read(user: CurrentUser, notification_id: str) -> None:
    try:
        await rpc(user.db, "mark_notification_read", {"p_notification_id": notification_id})
    except APIError as err:
        _raise(err)


@endpoint("notifications")
async def mark_all_notifications_read(user: CurrentUser, team_id: str) -> None:
    try:
        await rpc(user.db, "mark_all_notifications_read", {"p_team_id": team_id})
    except APIError as err:
        _raise(err)
