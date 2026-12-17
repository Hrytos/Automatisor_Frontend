"""The signed-in person's automatisor_user row and pre-login lookups.

Port of frontend/src/lib/abmUser.js (data parts) and the team lookup in lib/teamId.js.
The browser keeps its own cache; these functions always read fresh.
"""

from __future__ import annotations

import logging
import re

from app.core.auth import CurrentUser
from app.core.db import APIError, db_for, rows, rpc
from app.core.endpoint import endpoint
from app.core.errors import AppError
from app.core.super_admin import is_super_admin

log = logging.getLogger(__name__)

USER_SELECT_BASE = (
    "user_id, org_id, email, full_name, first_name, last_name, user_verified, access_enabled, "
    "email_verified, email_verified_at, created_at"
)
USER_SELECT = f"{USER_SELECT_BASE}, signup_policies_ack, city, zip_code"

# False after PostgREST reports the column is missing (migration not applied yet).
_signup_policies_ack_column = True
# False until scripts/migrate_user_city_zip.sql has run.
_location_columns = True

ZIP_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9 -]{1,19}$")


def _user_select() -> str:
    select = USER_SELECT_BASE
    if _signup_policies_ack_column:
        select += ", signup_policies_ack"
    if _location_columns:
        select += ", city, zip_code"
    return select


def _normalize(row: dict | None) -> dict | None:
    if not row:
        return row
    return {
        **row,
        "signup_policies_ack": bool(row.get("signup_policies_ack")),
        "city": str(row.get("city") or "").strip(),
        "zip_code": str(row.get("zip_code") or "").strip(),
    }


def user_location_error(city, zip_code) -> str:
    """Empty string when city and ZIP are usable. Same rule as frontend/src/lib/userLocation.js."""
    city_value = str(city or "").strip()
    zip_value = str(zip_code or "").strip()
    if not city_value:
        return "Enter your city."
    if len(city_value) > 80:
        return "City is too long."
    if not zip_value:
        return "Enter your ZIP code."
    if not ZIP_RE.match(zip_value):
        return "Enter a valid ZIP code."
    return ""


def _email(value: str | None) -> str:
    return str(value or "").strip().lower()


@endpoint("users")
async def find_users_by_email(user: CurrentUser | None, email: str) -> list[dict]:
    global _signup_policies_ack_column, _location_columns
    try:
        data = await rows(
            db_for(user).from_("automatisor_user").select(_user_select()).ilike("email", email).order("created_at")
        )
    except APIError as err:
        message = (err.message or "").lower()
        if _signup_policies_ack_column and "signup_policies_ack" in message:
            _signup_policies_ack_column = False
            return await find_users_by_email(user, email)
        if _location_columns and re.search(r"city|zip_code", message):
            _location_columns = False
            return await find_users_by_email(user, email)
        raise AppError(f"Failed to load automatisor_user: {err.message}") from err
    return [_normalize(r) for r in data]


def _pick_best(matches: list[dict], email: str) -> dict | None:
    if not matches:
        return None
    if len(matches) > 1:
        log.warning("%s automatisor_user rows for %s; using oldest access-enabled row.", len(matches), email)
    return (
        next((r for r in matches if r.get("access_enabled")), None)
        or next((r for r in matches if r.get("user_verified")), None)
        or matches[0]
    )


async def _current_via_rpc(user: CurrentUser) -> dict | None:
    """When RLS hides the direct SELECT, read through the SECURITY DEFINER function."""
    try:
        data = await rpc(user.db, "get_current_automatisor_user")
    except APIError as err:
        msg = err.message or ""
        if "Could not find the function" in msg or "schema cache" in msg:
            log.warning("get_current_automatisor_user RPC missing. Run scripts/migrate_get_current_automatisor_user.sql.")
            return None
        raise AppError(f"Failed to load automatisor_user: {msg}") from err
    if not isinstance(data, dict):
        return None
    return _normalize(data)


async def load_current_user(user: CurrentUser) -> dict | None:
    email = _email(user.email)
    if not email:
        raise AppError("Not signed in — no auth email on session.", 401)
    matches = await find_users_by_email(user, email)
    best = _pick_best(matches, email)
    if best:
        return best
    via_rpc = await _current_via_rpc(user)
    if via_rpc:
        return via_rpc
    if not matches:
        log.warning("automatisor_user SELECT returned no rows for %s (RLS or missing row).", email)
    return None


@endpoint("users", name="current")
async def get_current_abm_user(user: CurrentUser) -> dict | None:
    """Current automatisor_user row, or null when the login has no request row yet."""
    return await load_current_user(user)


async def require_abm_user(user: CurrentUser) -> dict:
    """automatisor_user for the caller (cached on the request)."""
    if user.abm_cache:
        return user.abm_cache
    row = await load_current_user(user)
    user.abm_cache = row
    if not row:
        raise AppError("No Automatisor user for this login.")
    return row


async def _lookup_access_from_table(user: CurrentUser | None, email: str) -> dict | None:
    try:
        data = await rows(
            db_for(user)
            .from_("automatisor_user")
            .select("user_verified, access_enabled, email_verified")
            .ilike("email", email)
            .order("created_at")
            .limit(1)
        )
    except APIError:
        return None
    if not data:
        return None
    r = data[0]
    return {
        "exists": True,
        "user_verified": bool(r.get("user_verified")),
        "access_enabled": bool(r.get("access_enabled")),
        "email_verified": bool(r.get("email_verified")),
        "auth_login_exists": False,
    }


@endpoint("users", auth=False)
async def lookup_user_access(user: CurrentUser | None, email: str = "") -> dict | None:
    """Pre-login: has this email requested access / does it have a login?"""
    normalized = _email(email)
    if not normalized:
        return None
    try:
        data = await rpc(db_for(user), "lookup_user_access", {"p_email": normalized})
        if isinstance(data, dict) and isinstance(data.get("exists"), bool):
            return data
    except APIError as err:
        log.warning("lookup_user_access RPC failed: %s", err.message)

    from_table = await _lookup_access_from_table(user, normalized)
    if from_table:
        return from_table

    exists = None
    try:
        exists = await rpc(db_for(user), "check_user_exists", {"p_email": normalized})
    except APIError:
        exists = None
    verified = await lookup_user_verified(user, normalized)
    if exists is True:
        return {
            "exists": True,
            "user_verified": verified is True,
            "access_enabled": verified is True,
            "email_verified": verified is True,
        }
    if verified is True:
        return {"exists": True, "user_verified": True, "access_enabled": True, "email_verified": True}
    return {"exists": False, "user_verified": False, "access_enabled": False, "email_verified": False}


@endpoint("users", auth=False)
async def lookup_user_verified(user: CurrentUser | None, email: str = "") -> bool | None:
    """True (verified), False (known unverified), or None (RPC unavailable)."""
    normalized = _email(email)
    if not normalized:
        return None
    try:
        data = await rpc(db_for(user), "check_user_verified", {"p_email": normalized})
    except APIError as err:
        log.warning("check_user_verified RPC failed: %s", err.message)
        return None
    return bool(data)


@endpoint("users")
async def accept_user_policies(
    user: CurrentUser,
    user_agent: str | None = None,
    terms_version: str | None = None,
    privacy_version: str | None = None,
    cookies_version: str | None = None,
) -> dict | None:
    """Record policy acceptance for the signed-in user. Returns the refreshed user row."""
    await require_abm_user(user)
    try:
        data = await rpc(
            user.db,
            "accept_user_policies",
            {
                "p_user_agent": user_agent or None,
                "p_terms_version": terms_version,
                "p_privacy_version": privacy_version,
                "p_cookies_version": cookies_version,
            },
        )
    except APIError as err:
        raise AppError(
            f"Failed to save policy acceptance: {err.message}. Run scripts/migrate_policy_acceptance.sql in Supabase."
        ) from err
    if not (isinstance(data, dict) and data.get("ok")):
        raise AppError("Failed to save policy acceptance: unexpected server response.")
    return await load_current_user(user)


@endpoint("users", auth=False)
async def record_signup_policies_ack(
    user: CurrentUser | None,
    email: str = "",
    user_agent: str | None = None,
    terms_version: str | None = None,
    privacy_version: str | None = None,
    cookies_version: str | None = None,
) -> dict:
    """Persist the signup policy checkbox (before a session exists)."""
    normalized = _email(email)
    if not normalized:
        raise AppError("Email is required to record policy acceptance.")
    try:
        data = await rpc(
            db_for(user),
            "record_signup_policies_ack",
            {
                "p_email": normalized,
                "p_user_agent": user_agent or None,
                "p_terms_version": terms_version,
                "p_privacy_version": privacy_version,
                "p_cookies_version": cookies_version,
            },
        )
    except APIError as err:
        raise AppError(
            f"Failed to record signup policy acceptance: {err.message}. "
            "Run scripts/migrate_signup_policies_ack.sql in Supabase."
        ) from err
    if not (isinstance(data, dict) and data.get("ok")):
        raise AppError("Failed to record signup policy acceptance: unexpected server response.")
    return data


@endpoint("users")
async def mark_email_verified(user: CurrentUser) -> dict:
    """Mark the signed-in person's inbox as confirmed. Returns the user row."""
    current = await require_abm_user(user)
    if current.get("email_verified"):
        return current
    try:
        await rpc(user.db, "mark_email_verified")
        refreshed = await load_current_user(user)
        return refreshed or current
    except APIError as err:
        log.warning("mark_email_verified RPC failed: %s", err.message)

    from datetime import datetime, timezone

    now = datetime.now(timezone.utc).isoformat()
    try:
        data = await rows(
            user.db.from_("automatisor_user")
            .update({"email_verified": True, "email_verified_at": now, "updated_at": now})
            .eq("user_id", current["user_id"])
            .select(_user_select())
        )
    except APIError as err:
        raise AppError(f"Failed to save email confirmation: {err.message}") from err
    if not data:
        raise AppError("Failed to save email confirmation: no row updated")
    return _normalize(data[0])


@endpoint("users")
async def update_current_user_location(user: CurrentUser, city: str = "", zip_code: str = "") -> dict:
    """Save city and ZIP for the signed-in person (scripts/migrate_user_city_zip.sql). Returns the user row."""
    problem = user_location_error(city, zip_code)
    if problem:
        raise AppError(problem)
    try:
        data = await rpc(
            user.db,
            "update_current_user_location",
            {"p_city": str(city or "").strip(), "p_zip_code": str(zip_code or "").strip()},
        )
    except APIError as err:
        raise AppError(
            f"Failed to save city and ZIP: {err.message}. Run scripts/migrate_user_city_zip.sql in Supabase."
        ) from err
    if not isinstance(data, dict) or not data.get("user_id"):
        raise AppError("Failed to save city and ZIP: unexpected server response.")
    user.abm_cache = None
    return await load_current_user(user) or _normalize(data)


@endpoint("users")
async def resolve_team_id(user: CurrentUser, selected_team_id: str | None = None) -> str:
    """Active workspace team. Super admins may pass the team they picked in the org selector."""
    abm = await require_abm_user(user)
    if selected_team_id and is_super_admin(abm.get("user_id")):
        return selected_team_id
    data = await rows(
        user.db.from_("automatisor_team_member").select("team_id, role").eq("user_id", abm["user_id"]).order("created_at")
    )
    if not data:
        raise AppError(
            f"No team membership for user {abm.get('email')}. "
            "Ensure automatisor_team_member has a row with this user_id."
        )
    admin = next((r for r in data if r.get("role") == "admin"), None)
    return (admin or data[0])["team_id"]
