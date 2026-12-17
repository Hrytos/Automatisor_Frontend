"""Ask / Discover chat sessions (automatisor_chatbot). Port of frontend/src/api/abmChat.js
and lib/chatArchive.js.

Functions return raw session rows; the browser keeps mapping them for display (titles are
formatted in the user's locale).
"""

from __future__ import annotations

import asyncio
import re
from datetime import datetime, timezone
from typing import Any

from app.core.auth import CurrentUser
from app.core.db import APIError, maybe_one, one, rows, rpc
from app.core.endpoint import endpoint
from app.core.errors import AppError
from app.domain.users import require_abm_user

CHAT_TOPIC = {
    "ACCOUNT_SIGNALS": "Account signals",
    "FACILITY_SIGNALS": "Facility Signals",
    "FITMENT": "Fitment",
    "ICP": "icp",
    "FACILITY_ICP": "facility ICP",
    "MESSAGING_SIGNALS": "messaging signals",
    "MESSAGING_STRATEGY": "messaging strategy",
    "FACILITY_REPORT": "facility report",
    "FACILITIES": "facilities",
    "DISCOVERY": "discovery",
    # Conversations: the drafted next reply to one prospect, and the chat about it.
    "REPLY_DRAFT": "reply draft",
}
T = CHAT_TOPIC
ARCHIVE_REASON_SOLUTION_CHANGE = "solution_change"
SOLUTION_STALE_TOPICS = [
    T["ACCOUNT_SIGNALS"], T["FACILITY_SIGNALS"], T["FITMENT"], T["MESSAGING_SIGNALS"], T["MESSAGING_STRATEGY"], T["FACILITY_REPORT"], T["FACILITIES"],
    T["REPLY_DRAFT"],
]
SESSION_SELECT = (
    "session_id, title, created_at, updated_at, topic, site_id, account_id, icp_id, signal, messages, archived_at, "
    "archive_reason, forked_from_session_id"
)
UUID_RE = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$", re.I)
LEGACY_TOPICS = {T["FITMENT"]: ["fitment"], T["FACILITY_REPORT"]: ["facility_report"], T["ICP"]: ["icp"], T["FACILITY_ICP"]: ["icp"]}
SESSION_META_ROLE = "session_meta"
ARCHIVED_WRITE_ERROR = "This conversation is archived and read-only."


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


# ---------- chatArchive.js ----------


def public_chat_messages(messages: Any) -> list:
    return [m for m in (messages if isinstance(messages, list) else []) if not (isinstance(m, dict) and m.get("role") == SESSION_META_ROLE)]


def select_sessions_to_archive(items: list | None) -> list:
    return [r for r in items or [] if r and not r.get("archived_at") and len(public_chat_messages(r.get("messages"))) > 0]


def live_session_rows(items: list | None) -> list:
    return [r for r in items or [] if r and not r.get("archived_at")]


# ---------- identity ----------


def _text(v) -> str:
    return str(v or "").strip()


def _uuid(v) -> str | None:
    t = _text(v)
    return t if UUID_RE.match(t) else None


def chat_identity(topic=None, account_id=None, site_id=None, site_ref=None, icp_id=None, signal=None) -> dict:
    return {
        "topic": _text(topic),
        "account_id": _uuid(account_id),
        "site_id": _uuid(site_id or site_ref),
        "icp_id": _uuid(icp_id),
        "signal": _text(signal) or None,
    }


def chat_identity_ready(ident: dict) -> bool:
    topic, a, s, i, sig = ident.get("topic"), ident.get("account_id"), ident.get("site_id"), ident.get("icp_id"), ident.get("signal")
    if not topic:
        return False
    if topic == T["ACCOUNT_SIGNALS"]:
        return bool(a and sig)
    if topic == T["FACILITY_SIGNALS"]:
        return bool(s and sig)
    if topic == T["FITMENT"]:
        return bool(s)
    if topic == T["ICP"]:
        return bool(i)
    if topic == T["FACILITY_ICP"]:
        return bool(i and s)
    if topic in (T["MESSAGING_SIGNALS"], T["MESSAGING_STRATEGY"], T["FACILITY_REPORT"]):
        return bool(a)
    if topic == T["REPLY_DRAFT"]:
        return bool(a and sig)
    return topic == T["FACILITIES"]


def _topics(topic: str) -> list[str]:
    return [topic, *LEGACY_TOPICS.get(topic, [])]


def _apply_identity(query, ident: dict):
    topics = _topics(ident["topic"])
    query = query.eq("topic", topics[0]) if len(topics) == 1 else query.in_("topic", topics)
    t = ident["topic"]
    if t == T["ACCOUNT_SIGNALS"]:
        return query.eq("account_id", ident["account_id"]).eq("signal", ident["signal"])
    if t == T["FACILITY_SIGNALS"]:
        return query.eq("site_id", ident["site_id"]).eq("signal", ident["signal"])
    if t == T["FITMENT"]:
        return query.eq("site_id", ident["site_id"])
    if t == T["ICP"]:
        return query.eq("icp_id", ident["icp_id"]).is_("site_id", "null")
    if t == T["FACILITY_ICP"]:
        return query.eq("icp_id", ident["icp_id"]).eq("site_id", ident["site_id"])
    if t in (T["MESSAGING_SIGNALS"], T["MESSAGING_STRATEGY"]):
        return query.eq("account_id", ident["account_id"])
    if t == T["FACILITY_REPORT"]:
        query = query.eq("account_id", ident["account_id"])
        return query.eq("site_id", ident["site_id"]) if ident.get("site_id") else query
    if t == T["FACILITIES"]:
        return query.is_("account_id", "null").is_("site_id", "null").is_("icp_id", "null")
    if t == T["REPLY_DRAFT"]:
        return query.eq("account_id", ident["account_id"]).eq("signal", ident["signal"])
    return query


def _missing_archive_column(err: APIError, action: str) -> None:
    msg = err.message or ""
    if re.search(r"forked_from_session_id|ask_context", msg, re.I) and re.search(r"does not exist|schema cache", msg, re.I):
        raise AppError(f"Chat sharing is not fully set up ({action}). Run scripts/migrate_automatisor_chat_fork.sql in the Supabase SQL editor.") from err
    if re.search(r"archived_at|archive_reason", msg, re.I) and re.search(r"does not exist|schema cache", msg, re.I):
        raise AppError(f"Chat archive is not set up ({action}). Run supabase/migrate_chatbot_archive.sql in the Supabase SQL editor.") from err


class Owner:
    def __init__(self, db, user_id: str, team_id: str):
        self.db, self.user_id, self.team_id = db, user_id, team_id

    def select(self, columns: str):
        return self.db.from_("automatisor_chatbot").select(columns).eq("user_id", self.user_id).eq("team_id", self.team_id)

    def update(self, patch: dict):
        return self.db.from_("automatisor_chatbot").update(patch, returning="minimal").eq("user_id", self.user_id).eq("team_id", self.team_id)

    def insert_payload(self, ident: dict, title: str | None = None, messages: list | None = None) -> dict:
        return {
            "user_id": self.user_id,
            "team_id": self.team_id,
            "topic": ident["topic"],
            "account_id": ident["account_id"],
            "site_id": ident["site_id"],
            "icp_id": ident["icp_id"],
            "signal": ident["signal"],
            "title": title,
            "messages": messages or [],
        }


async def chat_owner(user: CurrentUser, team_id: str) -> Owner:
    abm = await require_abm_user(user)
    return Owner(user.db, abm["user_id"], team_id)


def _pick_session(items: list, ident: dict) -> dict | None:
    live = live_session_rows([r for r in items or [] if not (r or {}).get("forked_from_session_id")])
    if not live:
        return None
    if ident["topic"] in (T["FACILITY_REPORT"], T["FACILITIES"]):
        return live[0]
    return sorted(live, key=lambda r: -len(public_chat_messages(r.get("messages"))))[0]


async def list_sessions_by_identity(owner: Owner, ident: dict) -> list[dict]:
    try:
        return await rows(_apply_identity(owner.select(SESSION_SELECT), ident).order("updated_at", desc=True))
    except APIError as err:
        _missing_archive_column(err, "loading chats")
        raise


async def _adopt_legacy_row(owner: Owner, row: dict, ident: dict) -> dict:
    if not row.get("session_id"):
        return row
    same = (
        row.get("topic") == ident["topic"]
        and (row.get("account_id") or None) == ident["account_id"]
        and (row.get("site_id") or None) == ident["site_id"]
        and (row.get("icp_id") or None) == ident["icp_id"]
        and (row.get("signal") or None) == ident["signal"]
    )
    if same:
        return row
    try:
        await rows(owner.update({**ident, "updated_at": _now()}).eq("session_id", row["session_id"]))
    except APIError:
        return row
    return {**row, **ident}


_inflight: dict[str, asyncio.Future] = {}


async def find_or_create_chat_session_db(owner: Owner, ident: dict) -> str:
    if not chat_identity_ready(ident):
        raise AppError("Chat identity is incomplete for this topic")
    key = "|".join([owner.user_id, owner.team_id, ident["topic"], *(ident.get(k) or "" for k in ("account_id", "site_id", "icp_id", "signal"))])
    if key in _inflight:
        return await _inflight[key]
    fut = asyncio.ensure_future(_find_or_create_now(owner, ident))
    _inflight[key] = fut
    try:
        return await fut
    finally:
        if _inflight.get(key) is fut:
            _inflight.pop(key, None)


async def _find_or_create_now(owner: Owner, ident: dict) -> str:
    try:
        found = await list_sessions_by_identity(owner, ident)
    except (APIError, AppError) as err:
        raise AppError(f"Session lookup failed: {getattr(err, 'message', err)}") from err
    match = _pick_session(found, ident)
    if match and match.get("session_id"):
        return (await _adopt_legacy_row(owner, match, ident))["session_id"]
    try:
        created = await one(owner.db.from_("automatisor_chatbot").insert(owner.insert_payload(ident)).select("session_id"))
        return created["session_id"]
    except APIError as create_err:
        try:
            raced = await list_sessions_by_identity(owner, ident)
            raced_match = _pick_session(raced, ident)
            if raced_match and raced_match.get("session_id"):
                return raced_match["session_id"]
            unique = create_err.code == "23505" or re.search(r"duplicate key|unique constraint", create_err.message or "", re.I)
            if unique and any(r.get("archived_at") for r in raced):
                raise AppError(
                    "Could not start a new chat because an older thread still holds this slot. Run supabase/migrate_chatbot_archive.sql "
                    "so an archived chat no longer blocks a new session."
                ) from create_err
        except AppError as err:
            if "migrate_chatbot_archive" in err.message:
                raise
        except APIError:
            pass
        raise AppError(f"Session create failed: {create_err.message}") from create_err


async def get_owned_session_row(owner: Owner, session_id: str, columns: str = SESSION_SELECT, action: str = "loading chats") -> dict | None:
    try:
        return await maybe_one(owner.select(columns).eq("session_id", session_id))
    except APIError as err:
        _missing_archive_column(err, action)
        raise AppError(f"Failed to load session: {err.message}") from err


async def append_messages_db(owner: Owner, session_id: str, new_messages: list) -> dict:
    try:
        row = await maybe_one(owner.select("messages, title, archived_at").eq("session_id", session_id))
    except APIError as err:
        _missing_archive_column(err, "saving a message")
        raise AppError(f"Failed to load messages: {err.message}") from err
    if not row:
        raise AppError("Chat session not found or access denied")
    if row.get("archived_at"):
        raise AppError(ARCHIVED_WRITE_ERROR)
    current = public_chat_messages(row.get("messages"))
    updated = [*current, *(new_messages or [])]
    patch: dict = {"messages": updated, "updated_at": _now()}
    first_user = next((m for m in new_messages or [] if m.get("role") == "user" and m.get("content")), None)
    if not current and first_user and not str(row.get("title") or "").strip():
        text = str(first_user["content"]).strip()
        patch["title"] = f"{text[:60]}…" if len(text) > 60 else text
    try:
        await rows(owner.update(patch).eq("session_id", session_id))
    except APIError as err:
        raise AppError(f"Failed to save messages: {err.message}") from err
    return {"messages": updated, "title": patch.get("title", row.get("title"))}


# ---------- routes ----------


def _ident_from(body: dict | None) -> dict:
    b = body or {}
    return chat_identity(b.get("topic"), b.get("accountId"), b.get("siteId"), b.get("siteRef"), b.get("icpId"), b.get("signal"))


@endpoint("chats")
async def archive_solution_stale(user: CurrentUser, team_id: str) -> dict:
    """Freeze non-empty Ask threads whose answers depend on the team solution."""
    owner = await chat_owner(user, team_id)
    topics = list(dict.fromkeys(t for topic in SOLUTION_STALE_TOPICS for t in _topics(topic)))
    try:
        data = await rows(owner.select("session_id, messages, archived_at, topic").in_("topic", topics).is_("archived_at", "null"))
    except APIError as err:
        _missing_archive_column(err, "archiving chats")
        raise AppError(f"Failed to list chats to archive: {err.message}") from err
    ids = [r["session_id"] for r in select_sessions_to_archive(data)]
    if not ids:
        return {"archivedCount": 0}
    now = _now()
    for i in range(0, len(ids), 100):
        try:
            await rows(owner.update({"archived_at": now, "archive_reason": ARCHIVE_REASON_SOLUTION_CHANGE}).in_("session_id", ids[i : i + 100]))
        except APIError as err:
            _missing_archive_column(err, "archiving chats")
            raise AppError(f"Failed to archive chats: {err.message}") from err
    return {"archivedCount": len(ids)}


@endpoint("chats")
async def find_or_create_session(user: CurrentUser, team_id: str, identity: dict | None = None) -> str:
    return await find_or_create_chat_session_db(await chat_owner(user, team_id), _ident_from(identity))


@endpoint("chats")
async def list_identity_sessions(user: CurrentUser, team_id: str, identity: dict | None = None) -> list[dict]:
    """Raw session rows for one Ask identity, newest first."""
    return await list_sessions_by_identity(await chat_owner(user, team_id), _ident_from(identity))


@endpoint("chats")
async def list_recent(user: CurrentUser, team_id: str | None = None, limit: int = 5) -> list[dict]:
    """Latest chats across topics (including shared copies). [] when the SQL is not installed."""
    try:
        data = await rpc(user.db, "list_recent_chats", {"p_limit": limit, "p_team_id": team_id})
    except APIError as err:
        if not re.search(r"could not find the function|schema cache", err.message or "", re.I):
            if re.search(r"list_recent_chats", err.message or "", re.I):
                return []
            raise AppError(err.message) from err
        try:
            data = await rpc(user.db, "list_recent_chats", {"p_limit": limit})
        except APIError as err2:
            if re.search(r"list_recent_chats|schema cache|could not find the function", err2.message or "", re.I):
                return []
            raise AppError(err2.message) from err2
    return [
        {
            "sessionId": r.get("session_id"),
            "title": r.get("title") or "Ask chat",
            "topic": r.get("topic"),
            "updatedAt": r.get("updated_at"),
            "sharedBy": r.get("shared_by") or "",
        }
        for r in (data if isinstance(data, list) else [])
    ]


@endpoint("chats")
async def create_session(user: CurrentUser, team_id: str, identity: dict | None = None, title: str | None = None) -> dict:
    """New facility-report or facilities-portfolio thread. Returns the raw row."""
    ident = _ident_from(identity)
    if ident["topic"] == T["FACILITY_REPORT"] and not ident["account_id"]:
        raise AppError("accountId is required")
    owner = await chat_owner(user, team_id)
    try:
        return await one(owner.db.from_("automatisor_chatbot").insert(owner.insert_payload(ident, title or None, [])).select(SESSION_SELECT))
    except APIError as err:
        raise AppError(f"Failed to create chat session: {err.message}") from err


async def _session_rpc(user: CurrentUser, fn: str, session_id: str, missing: str, empty: str) -> dict:
    try:
        data = await rpc(user.db, fn, {"p_session_id": session_id})
    except APIError as err:
        if re.search(rf"{fn}|schema cache|could not find the function", err.message or "", re.I):
            raise AppError(missing) from err
        raise AppError(err.message) from err
    if not isinstance(data, dict):
        raise AppError(empty)
    return data


@endpoint("chats")
async def read_shared(user: CurrentUser, session_id: str) -> dict:
    return await _session_rpc(
        user, "read_chat_session", session_id,
        "Chat sharing is not set up yet. Run scripts/migrate_automatisor_chat_share.sql in Supabase.",
        "Chat session not found or access denied",
    )


@endpoint("chats")
async def fork(user: CurrentUser, session_id: str) -> dict:
    return await _session_rpc(
        user, "fork_chat_session", session_id,
        "Chat sharing is not fully set up. Run scripts/migrate_automatisor_chat_fork.sql in Supabase.",
        "Could not continue this chat.",
    )


# ---------- shared (collaborative) chats ----------
# scripts/migrate_automatisor_chat_collaborate.sql: the sharer and everyone invited write to the
# same chat row through these SQL functions, which append on the server so nobody overwrites
# anyone else. Without the migration, callers fall back to the single-owner paths.

COLLABORATIVE_UNAVAILABLE = "collaborative_unavailable"


def _collaborative_unavailable(err: APIError) -> bool:
    return bool(re.search(r"could not find the function|schema cache", err.message or "", re.I))


@endpoint("chats")
async def append_shared(user: CurrentUser, session_id: str, messages: list | None = None, ask_context: dict | None = None) -> dict:
    """Add messages on the server so two people cannot overwrite each other."""
    try:
        data = await rpc(user.db, "append_chat_messages", {"p_session_id": session_id, "p_messages": messages or [], "p_ask_context": ask_context})
    except APIError as err:
        if _collaborative_unavailable(err):
            raise AppError(COLLABORATIVE_UNAVAILABLE, code=COLLABORATIVE_UNAVAILABLE) from err
        raise AppError(err.message) from err
    data = data if isinstance(data, dict) else {}
    return {"messages": public_chat_messages(data.get("messages")), "title": data.get("title") or None}


@endpoint("chats")
async def claim_turn(user: CurrentUser, session_id: str) -> dict:
    """Take the oldest unanswered question, or report who is being answered now."""
    try:
        data = await rpc(user.db, "claim_chat_turn", {"p_session_id": session_id})
    except APIError as err:
        raise AppError(err.message) from err
    return data if isinstance(data, dict) else {"status": "idle"}


@endpoint("chats")
async def remove_participant(user: CurrentUser, session_id: str, user_id: str) -> None:
    """Sharer only."""
    try:
        await rpc(user.db, "remove_chat_participant", {"p_session_id": session_id, "p_user_id": user_id})
    except APIError as err:
        raise AppError(err.message) from err
    return None


@endpoint("chats")
async def get_session(user: CurrentUser, team_id: str, session_id: str) -> dict:
    """The caller's own session row with public messages only."""
    row = await get_owned_session_row(await chat_owner(user, team_id), session_id)
    if not row:
        raise AppError("Chat session not found or access denied")
    return {**row, "messages": public_chat_messages(row.get("messages"))}


@endpoint("chats")
async def append(user: CurrentUser, team_id: str, session_id: str, messages: list | None = None) -> dict:
    return await append_messages_db(await chat_owner(user, team_id), session_id, messages or [])


@endpoint("chats")
async def set_feedback(user: CurrentUser, team_id: str, session_id: str, message_index: int, feedback: str | None = None) -> list:
    fb = feedback if feedback in ("up", "down") else None
    # Shared chats: anyone in the chat can rate, saved on the server. Falls back to the owner path.
    try:
        data = await rpc(user.db, "set_chat_message_feedback", {"p_session_id": session_id, "p_message_index": message_index, "p_feedback": fb})
        return public_chat_messages(data)
    except APIError as err:
        if not _collaborative_unavailable(err):
            raise AppError(err.message) from err
    owner = await chat_owner(user, team_id)
    try:
        row = await maybe_one(owner.select("messages, archived_at").eq("session_id", session_id))
    except APIError as err:
        _missing_archive_column(err, "saving feedback")
        raise AppError(f"Failed to load messages: {err.message}") from err
    if not row:
        raise AppError("Chat session not found or access denied")
    if row.get("archived_at"):
        raise AppError(ARCHIVED_WRITE_ERROR)
    current = public_chat_messages(row.get("messages"))
    if message_index < 0 or message_index >= len(current):
        raise AppError("Message not found")
    target = current[message_index]
    if (target or {}).get("role") != "assistant":
        raise AppError("Feedback applies to assistant messages only")
    nxt = None if fb and target.get("feedback") == fb else fb
    updated = [{**m, "feedback": nxt} if i == message_index else m for i, m in enumerate(current)]
    try:
        await rows(owner.update({"messages": updated, "updated_at": _now()}).eq("session_id", session_id))
    except APIError as err:
        raise AppError(f"Failed to save feedback: {err.message}") from err
    return updated


async def find_or_create_discovery_session_db(owner: Owner, session_id: str | None = None) -> str:
    existing = _uuid(session_id)
    if existing:
        try:
            data = await maybe_one(owner.select("session_id").eq("session_id", existing).eq("topic", T["DISCOVERY"]))
        except APIError as err:
            raise AppError(f"Session lookup failed: {err.message}") from err
        if data and data.get("session_id"):
            return data["session_id"]
    ident = chat_identity(T["DISCOVERY"])
    try:
        created = await one(owner.db.from_("automatisor_chatbot").insert(owner.insert_payload(ident, None, [])).select("session_id"))
    except APIError as err:
        raise AppError(f"Session create failed: {err.message}") from err
    return created["session_id"]


@endpoint("chats")
async def find_or_create_discovery_session(user: CurrentUser, team_id: str, session_id: str | None = None) -> str:
    return await find_or_create_discovery_session_db(await chat_owner(user, team_id), session_id)


@endpoint("chats")
async def list_discovery_sessions(user: CurrentUser, team_id: str) -> list[dict]:
    owner = await chat_owner(user, team_id)
    try:
        data = await rows(owner.select(SESSION_SELECT).eq("topic", T["DISCOVERY"]).order("updated_at", desc=True))
    except APIError as err:
        raise AppError(f"Failed to list discovery sessions: {err.message}") from err
    out = []
    for r in data:
        messages = public_chat_messages(r.get("messages"))
        first = next((m.get("content") for m in messages if isinstance(m, dict) and m.get("role") == "user"), "")
        # firstQuery names the session in Discover's recent searches.
        out.append({**r, "turns": len(messages), "firstQuery": str(first or "").strip()})
    return out


# ---------- reply-draft chats: the seller's reply box ----------
# Kept on the chat row itself, in ask_context.signalMeta.replyBoxText, with replyBoxFor naming
# the reply it answers (one chat holds every reply to a person). Chat turns write the same
# fields (the Ask panel sends the reply box with every question), so one place holds the
# latest text.


@endpoint("chats")
async def get_reply_draft_edit(user: CurrentUser, session_id: str = "", draft_key: str = "") -> str | None:
    if not session_id:
        return None
    try:
        data = await maybe_one(user.db.from_("automatisor_chatbot").select("ask_context").eq("session_id", session_id))
    except APIError:
        return None
    if not data:
        return None
    ctx = data.get("ask_context") if isinstance(data.get("ask_context"), dict) else {}
    meta = ctx.get("signalMeta") if isinstance(ctx.get("signalMeta"), dict) else {}
    # Text typed for an earlier reply is not an edit of this one.
    if draft_key and meta.get("replyBoxFor") != draft_key:
        return None
    value = meta.get("replyBoxText")
    # An empty box is not an edit: Automatisor's latest draft shows instead.
    return value if isinstance(value, str) and value.strip() else None


@endpoint("chats")
async def save_reply_draft_edit(user: CurrentUser, session_id: str = "", text: str = "", draft_key: str = "") -> dict:
    """Save the reply box on its own draft chat row. Only the chat's owner can write it."""
    try:
        data = await maybe_one(user.db.from_("automatisor_chatbot").select("ask_context").eq("session_id", session_id))
    except APIError as err:
        raise AppError(err.message) from err
    if not data:
        raise AppError("Draft chat not found")
    ctx = data.get("ask_context") if isinstance(data.get("ask_context"), dict) else {}
    meta = ctx.get("signalMeta") if isinstance(ctx.get("signalMeta"), dict) else {}
    try:
        updated = await rows(
            user.db.from_("automatisor_chatbot")
            .update({"ask_context": {**ctx, "signalMeta": {**meta, "replyBoxText": text, "replyBoxFor": draft_key or None}}})
            .eq("session_id", session_id)
            .select("session_id")
        )
    except APIError as err:
        raise AppError(err.message) from err
    if not updated:
        raise AppError("Could not save the draft")
    return {"ok": True}
