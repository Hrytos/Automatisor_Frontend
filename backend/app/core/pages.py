"""Read past PostgREST's 1000-row page limit. Port of frontend/src/lib/supabasePages.js."""

from __future__ import annotations

from typing import Any, Callable

from postgrest import AsyncPostgrestClient

SUPABASE_PAGE_SIZE = 1000
# `.in_()` filters go on the URL. Keep each list short enough to avoid a 400.
SUPABASE_IN_CHUNK = 80


async def select_all(build: Callable[[], Any], order_column: str | None = None) -> list[dict]:
    """`build` must return a new filtered query each call. `order_column` keeps pages stable."""
    out: list[dict] = []
    start = 0
    while True:
        query = build()
        if order_column:
            query = query.order(order_column)
        res = await query.range(start, start + SUPABASE_PAGE_SIZE - 1).execute()
        page = res.data or []
        out.extend(page)
        if len(page) < SUPABASE_PAGE_SIZE:
            return out
        start += SUPABASE_PAGE_SIZE


async def select_all_in(
    db: AsyncPostgrestClient,
    table: str,
    columns: str,
    column: str,
    ids: list | None,
    order_column: str | None = None,
    filter: Callable[[Any], Any] | None = None,
) -> list[dict]:
    unique = list(dict.fromkeys(i for i in (ids or []) if i))
    if not unique:
        return []
    out: list[dict] = []
    for i in range(0, len(unique), SUPABASE_IN_CHUNK):
        chunk = unique[i : i + SUPABASE_IN_CHUNK]

        def build(chunk=chunk):
            q = db.from_(table).select(columns).in_(column, chunk)
            return filter(q) if filter else q

        out.extend(await select_all(build, order_column))
    return out
