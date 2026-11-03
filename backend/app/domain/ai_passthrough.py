"""Raw OpenAI requests for Platform-Agent test tooling only (replaces lambda/openai-chat).

Every product feature now builds its own prompt server-side. These two routes exist so the
Platform-Agent test harness keeps working; they are limited to super admins because a raw
model request from the browser is exactly what the migration removes for everyone else.
"""

from __future__ import annotations

from app.ai.openai_client import create_chat_completion, create_response
from app.core.auth import CurrentUser
from app.core.endpoint import endpoint
from app.core.errors import AppError
from app.core.super_admin import resolve_super_admin_abm_user_id


async def _require_super_admin(user: CurrentUser) -> None:
    if not await resolve_super_admin_abm_user_id(user.id, user.email):
        raise AppError("Raw model requests are limited to Platform-Agent testers (super admins).", 403)


@endpoint("ai")
async def chat_completion(user: CurrentUser, body: dict | None = None) -> dict:
    await _require_super_admin(user)
    return await create_chat_completion(body or {})


@endpoint("ai")
async def response(user: CurrentUser, body: dict | None = None) -> dict:
    await _require_super_admin(user)
    return await create_response(body or {})
