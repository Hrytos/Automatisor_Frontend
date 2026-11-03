"""Who is calling: verify the Supabase JWT from `Authorization: Bearer <token>`."""

from __future__ import annotations

import hashlib
import time
from dataclasses import dataclass, field
import jwt
from fastapi import Header, HTTPException, status
from postgrest import AsyncPostgrestClient

from app.core.config import get_settings
from app.core.db import http_client, user_db

_CACHE_TTL_SECONDS = 60
_cache: dict[str, tuple[float, dict]] = {}


@dataclass
class CurrentUser:
    id: str
    email: str
    token: str
    raw: dict = field(default_factory=dict)
    # automatisor_user row, loaded once per request by app.domain.users.
    abm_cache: dict | None = field(default=None, repr=False)

    @property
    def db(self) -> AsyncPostgrestClient:
        """Data client that runs as this user (RLS applies)."""
        return user_db(self.token)


def _bearer(authorization: str | None) -> str:
    if not authorization or not authorization.lower().startswith("bearer "):
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Not signed in.")
    token = authorization.split(" ", 1)[1].strip()
    if not token:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Not signed in.")
    return token


async def _fetch_user(token: str) -> dict | None:
    s = get_settings()
    if s.supabase_jwt_secret:
        try:
            claims = jwt.decode(token, s.supabase_jwt_secret, algorithms=["HS256"], audience="authenticated")
        except jwt.PyJWTError:
            return None
        return {"id": claims.get("sub"), "email": claims.get("email") or "", **claims}

    key = hashlib.sha256(token.encode()).hexdigest()
    hit = _cache.get(key)
    now = time.monotonic()
    if hit and hit[0] > now:
        return hit[1]
    res = await http_client().get(
        f"{s.supabase_url.rstrip('/')}/auth/v1/user",
        headers={"Authorization": f"Bearer {token}", "apikey": s.supabase_anon_key},
    )
    if res.status_code != 200:
        return None
    user = res.json()
    if not user or not user.get("id"):
        return None
    _cache[key] = (now + _CACHE_TTL_SECONDS, user)
    if len(_cache) > 5000:
        for k in [k for k, (exp, _) in _cache.items() if exp <= now]:
            _cache.pop(k, None)
    return user


async def get_current_user(authorization: str | None = Header(default=None)) -> CurrentUser:
    token = _bearer(authorization)
    user = await _fetch_user(token)
    if not user:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Unauthorized")
    return CurrentUser(id=str(user["id"]), email=str(user.get("email") or ""), token=token, raw=user)


async def get_optional_user(authorization: str | None = Header(default=None)) -> CurrentUser | None:
    if not authorization:
        return None
    return await get_current_user(authorization)
