"""Database access through Supabase's data API (PostgREST).

Two kinds of client:

- `user_db(token)` sends the caller's Supabase JWT, so row-level security and
  `auth.uid()` inside SQL functions behave exactly as they did when the browser
  queried Supabase directly.
- `service_db()` uses the service-role key and skips RLS. Only for work the old
  code already did with the service role (edge functions, Lambda) or for writing
  model output the user must not be able to forge.

The query builder mirrors supabase-js (`.from_("t").select(...).eq(...)`), which
keeps each ported query a line-for-line match of the JavaScript it replaced.
"""

from __future__ import annotations

from typing import Any

import httpx
from postgrest import AsyncPostgrestClient
from postgrest.exceptions import APIError

from app.core.config import get_settings
from app.core.request_context import client_ip

_http: httpx.AsyncClient | None = None


def http_client() -> httpx.AsyncClient:
    """One pooled HTTP client for every outbound call. Headers are set per request."""
    global _http
    if _http is None or _http.is_closed:
        _http = httpx.AsyncClient(timeout=httpx.Timeout(60.0, connect=10.0), follow_redirects=True)
    return _http


async def close_http_client() -> None:
    global _http
    if _http is not None and not _http.is_closed:
        await _http.aclose()
    _http = None


def _client(bearer: str) -> AsyncPostgrestClient:
    s = get_settings()
    if not s.supabase_url:
        raise RuntimeError("SUPABASE_URL is not configured")
    headers = {
        "apikey": s.supabase_anon_key or s.supabase_service_role_key,
        "Authorization": f"Bearer {bearer}",
    }
    # SQL such as get_request_client_ip() reads the caller's IP from x-forwarded-for.
    ip = client_ip.get()
    if ip:
        headers["X-Forwarded-For"] = ip
    return AsyncPostgrestClient(
        f"{s.supabase_url.rstrip('/')}/rest/v1",
        headers=headers,
        http_client=http_client(),
    )


def user_db(token: str) -> AsyncPostgrestClient:
    return _client(token)


def anon_db() -> AsyncPostgrestClient:
    """Signed-out caller (pre-login lookups). Same rights as the browser's anon key."""
    return _client(get_settings().supabase_anon_key)


def db_for(user: Any) -> AsyncPostgrestClient:
    """The caller's client when signed in, else the anon client."""
    return user_db(user.token) if user is not None else anon_db()


def service_db() -> AsyncPostgrestClient:
    s = get_settings()
    if not s.supabase_service_role_key:
        raise RuntimeError("SUPABASE_SERVICE_ROLE_KEY is not configured")
    client = _client(s.supabase_service_role_key)
    client.headers["apikey"] = s.supabase_service_role_key
    return client


async def rows(query: Any) -> list[dict]:
    """Run a select/insert/update/delete and return `data` as a list."""
    res = await query.execute()
    data = res.data if res is not None else None
    if data is None:
        return []
    return data if isinstance(data, list) else [data]


async def maybe_one(query: Any) -> dict | None:
    """Like supabase-js `.maybeSingle()`: one row or None."""
    res = await query.maybe_single().execute()
    return res.data if res is not None else None


async def one(query: Any) -> dict:
    """Like supabase-js `.single()`: exactly one row or an error."""
    res = await query.single().execute()
    return res.data


async def count(query: Any) -> int:
    res = await query.execute()
    return int(res.count or 0)


async def rpc(client: AsyncPostgrestClient, fn: str, params: dict | None = None) -> Any:
    res = await client.rpc(fn, params or {}).execute()
    return res.data


__all__ = ["APIError", "user_db", "anon_db", "db_for", "service_db", "rows", "maybe_one", "one", "count", "rpc", "http_client"]
