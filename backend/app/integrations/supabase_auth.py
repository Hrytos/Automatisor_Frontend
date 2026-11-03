"""Supabase Auth admin calls (service role), e.g. one-time sign-in links for emails."""

from __future__ import annotations

import re
from urllib.parse import parse_qsl, urlencode, urlparse, urlunparse

from app.core.config import get_settings
from app.core.db import http_client


class AuthAdminError(Exception):
    def __init__(self, message: str, status: int | None = None, code: str | None = None):
        super().__init__(message)
        self.message = message
        self.status = status
        self.code = code


async def generate_link(link_type: str, email: str, redirect_to: str) -> str:
    """POST /auth/v1/admin/generate_link and return the action link."""
    s = get_settings()
    res = await http_client().post(
        f"{s.supabase_url.rstrip('/')}/auth/v1/admin/generate_link",
        headers={"apikey": s.supabase_service_role_key, "Authorization": f"Bearer {s.supabase_service_role_key}"},
        json={"type": link_type, "email": email, "redirect_to": redirect_to},
    )
    data = {}
    try:
        data = res.json()
    except ValueError:
        pass
    if res.status_code >= 400:
        raise AuthAdminError(
            data.get("msg") or data.get("message") or data.get("error_description") or res.text or "generateLink failed",
            res.status_code,
            data.get("error_code") or data.get("code"),
        )
    link = data.get("action_link") or (data.get("properties") or {}).get("action_link")
    if not link:
        raise AuthAdminError("generateLink returned no action_link", res.status_code)
    return link


def with_set_password_param(url: str) -> str:
    try:
        parsed = urlparse(url)
        if not parsed.scheme:
            return url
        query = [(k, v) for k, v in parse_qsl(parsed.query, keep_blank_values=True) if k != "setPassword"]
        query.append(("setPassword", "1"))
        # Like the JS URL class: an empty path becomes "/".
        return urlunparse(parsed._replace(path=parsed.path or "/", query=urlencode(query)))
    except ValueError:
        return url


def _is_user_not_found(err: AuthAdminError) -> bool:
    return err.code == "user_not_found" or bool(re.search(r"user.*not found", err.message or "", re.I))


def _is_retryable(err: AuthAdminError) -> bool:
    return _is_user_not_found(err) or bool(re.search(r"already registered|already been registered|user already", err.message or "", re.I))


async def _link_for_destinations(email: str, types: list[str], destinations: list[str]) -> str:
    last = ""
    for t in types:
        seen: set[str] = set()
        for dest in destinations:
            if not dest or dest in seen:
                continue
            seen.add(dest)
            try:
                return await generate_link(t, email, dest)
            except AuthAdminError as err:
                last = ": ".join(str(x) for x in (f"generateLink {t}", err.status, err.code, err.message) if x)
                if not _is_retryable(err):
                    raise RuntimeError(last) from err
    raise RuntimeError(last or "Failed to create auth link.")


async def create_set_password_link(email: str, redirect_to: str, app_url: str) -> str:
    """After admin approve: the user may already exist in Auth."""
    candidates = [redirect_to, with_set_password_param(app_url), "https://app.automatisor.com/?setPassword=1"]
    return await _link_for_destinations(email, ["recovery", "invite"], candidates)


async def create_signup_confirm_link(email: str, redirect_to: str, app_url: str) -> str:
    """New self-serve signup: invite (admin signup links need a password upfront)."""
    candidates = [redirect_to, with_set_password_param(app_url), "https://app.automatisor.com/?setPassword=1"]
    return await _link_for_destinations(email, ["invite", "recovery"], candidates)
