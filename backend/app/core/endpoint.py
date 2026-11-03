"""Expose plain async domain functions as POST routes.

    @endpoint("accounts")
    async def add_accounts(user: CurrentUser, team_id: str, rows: list) -> dict: ...

becomes `POST /api/v1/accounts/add-accounts` with JSON body `{"teamId": ..., "rows": [...]}`.
Body keys are the camelCase names the JavaScript callers already used. The first
parameter receives the authenticated caller (or None when `auth=False`).
"""

from __future__ import annotations

import inspect
import re
from dataclasses import dataclass
from typing import Any, Awaitable, Callable

REGISTRY: list["Endpoint"] = []


@dataclass
class Endpoint:
    area: str
    name: str
    fn: Callable[..., Awaitable[Any]]
    auth: bool

    @property
    def path(self) -> str:
        return f"/{self.area}/{self.name}"


def kebab(name: str) -> str:
    return re.sub(r"_+", "-", name.strip("_"))


def camel(name: str) -> str:
    head, *rest = name.split("_")
    return head + "".join(p[:1].upper() + p[1:] for p in rest)


def endpoint(area: str, *, name: str | None = None, auth: bool = True):
    def deco(fn: Callable[..., Awaitable[Any]]):
        REGISTRY.append(Endpoint(area=area, name=name or kebab(fn.__name__), fn=fn, auth=auth))
        return fn

    return deco


def bind_args(fn: Callable[..., Any], body: dict) -> dict:
    """Map a camelCase JSON body onto the function's keyword parameters (after the first)."""
    params = list(inspect.signature(fn).parameters.values())[1:]
    kwargs: dict[str, Any] = {}
    for p in params:
        if p.kind in (p.VAR_POSITIONAL, p.VAR_KEYWORD):
            continue
        for key in (camel(p.name), p.name):
            if key in body:
                kwargs[p.name] = body[key]
                break
    return kwargs
