"""Settings → Email settings: how Automatisor writes emails for each person (tone, formality,
length, words to avoid, greeting, sign-off, booking link, signature). Port of
frontend/src/api/emailSettings.js on autodeploy-dev.

Saved on automatisor_team.email_settings under each person's user id, through the
save_my_email_settings function (scripts/migrate_team_email_settings.sql). Empty fields mean
"let Automatisor decide".
"""

from __future__ import annotations

import re

from app.core.auth import CurrentUser
from app.core.db import APIError, maybe_one, rpc
from app.core.endpoint import endpoint
from app.core.errors import AppError
from app.domain.users import require_abm_user

EMPTY_EMAIL_SETTINGS = {
    "tone": "",
    "formality": "",
    "length": "",
    "greeting": "",
    "signOff": "",
    "signature": "",
    "bookingLink": "",
    "avoidWords": [],
    "otherNotes": "",
}


def normalize_email_settings(raw) -> dict:
    value = raw if isinstance(raw, dict) else {}
    out: dict = {}
    for key, empty in EMPTY_EMAIL_SETTINGS.items():
        if isinstance(empty, list):
            items = value.get(key) if isinstance(value.get(key), list) else []
            out[key] = [str(x).strip() for x in items if str(x if x is not None else "").strip()]
        else:
            v = value.get(key)
            out[key] = "" if v is None else str(v)
    return out


def _not_set_up(err: APIError) -> bool:
    message = str(err.message or "")
    return bool(re.search(r"email_settings|save_my_email_settings", message, re.I)) and bool(
        re.search(r"does not exist|schema cache|could not find", message, re.I)
    )


@endpoint("email-settings")
async def get(user: CurrentUser, team_id: str = "") -> dict:
    """My email settings for the team. Before the migration runs this is the empty set."""
    abm = await require_abm_user(user)
    try:
        row = await maybe_one(user.db.from_("automatisor_team").select("email_settings").eq("team_id", team_id))
    except APIError as err:
        if _not_set_up(err):
            return dict(EMPTY_EMAIL_SETTINGS)
        raise AppError(f"Failed to load email settings: {err.message}") from err
    settings = (row or {}).get("email_settings")
    return normalize_email_settings(settings.get(str(abm["user_id"])) if isinstance(settings, dict) else None)


@endpoint("email-settings")
async def save(user: CurrentUser, team_id: str = "", settings: dict | None = None) -> dict:
    value = normalize_email_settings(settings)
    try:
        await rpc(user.db, "save_my_email_settings", {"p_team_id": team_id, "p_settings": value})
    except APIError as err:
        if _not_set_up(err):
            raise AppError(
                "Email settings are not set up yet. Run scripts/migrate_team_email_settings.sql in the Supabase SQL editor."
            ) from err
        raise AppError(f"Failed to save email settings: {err.message}") from err
    return value
