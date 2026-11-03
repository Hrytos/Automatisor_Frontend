"""Super admins can open any org's workspace. Same list as frontend/src/lib/superAdmin.js."""

from __future__ import annotations

from app.core.db import maybe_one, service_db
from app.core.errors import AppError

SUPER_ADMIN_USER_IDS = frozenset(
    {
        "dcc21c7d-904c-4785-8cee-df67e9c289d8",
        "28228e5a-d897-4621-9dc7-68cba1dc685b",
        "e42c0ffd-44a1-4404-a37e-2ecd340af7ae",
    }
)


def is_super_admin(user_id: str | None) -> bool:
    return str(user_id or "").strip() in SUPER_ADMIN_USER_IDS


def parse_slack_approver_ids(raw: str | None) -> set[str] | None:
    if not raw or not raw.strip():
        return None
    ids = {s.strip() for s in raw.split(",") if s.strip()}
    return ids or None


async def resolve_super_admin_abm_user_id(caller_id: str, caller_email: str) -> str | None:
    """automatisor_user.user_id can differ from auth.uid(); fall back to the email match."""
    if is_super_admin(caller_id):
        return caller_id
    email = str(caller_email or "").strip().lower()
    if not email:
        return None
    row = await maybe_one(
        service_db()
        .from_("automatisor_user")
        .select("user_id")
        .ilike("email", email)
        .order("created_at")
        .limit(1)
    )
    uid = (row or {}).get("user_id")
    return str(uid) if is_super_admin(uid) else None


async def assert_super_admin(caller_id: str, caller_email: str) -> str:
    uid = await resolve_super_admin_abm_user_id(caller_id, caller_email)
    if not uid:
        raise AppError("Forbidden.", 403)
    return uid
