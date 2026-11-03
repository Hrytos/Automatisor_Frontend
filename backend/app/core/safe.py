"""Run a query the way supabase-js did: get (data, error message) instead of raising."""

from __future__ import annotations

from typing import Any

from app.core.db import APIError


async def safe_maybe_one(query: Any) -> tuple[dict | None, str | None]:
    try:
        res = await query.maybe_single().execute()
        return (res.data if res is not None else None), None
    except APIError as err:
        return None, err.message or "Database error"


async def safe_rows(query: Any) -> tuple[list[dict], str | None]:
    try:
        res = await query.execute()
        data = res.data if res is not None else None
        return (data if isinstance(data, list) else ([] if data is None else [data])), None
    except APIError as err:
        return [], err.message or "Database error"


async def none_result() -> tuple[None, None]:
    return None, None
