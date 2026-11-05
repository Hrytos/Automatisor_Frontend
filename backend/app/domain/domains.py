"""Company domain helpers. Port of frontend/src/lib/companyDomain.js."""

from __future__ import annotations

import re

DOMAIN_RE = re.compile(r"^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$")


def normalize_company_domain(raw) -> str:
    """Strip protocol, www, path, port and casing. Orgs are matched on this value."""
    value = str(raw or "").strip().lower()
    value = re.sub(r"^https?://", "", value)
    value = re.sub(r"^www\.", "", value)
    value = value.split("/")[0].split("?")[0].split("#")[0]
    value = re.sub(r":\d+$", "", value)
    value = re.sub(r"\.$", "", value)
    return value


def is_valid_company_domain(domain) -> bool:
    return bool(DOMAIN_RE.match(str(domain or "")))


# ---------- frontend/src/utils/domain.js ----------


def normalize_domain(raw) -> str:
    """Normalize a company website/domain the same way the account upsert does."""
    value = str(raw or "").strip().lower()
    if not value:
        return ""
    value = re.sub(r"^https?://", "", value)
    value = re.sub(r"^www\.", "", value)
    value = value.split("/")[0].split("?")[0].split("#")[0]
    return value.strip()


def domain_match_key(raw) -> str:
    """Host used to decide two websites are the same account.

    Strips the port and a trailing dot that normalize_domain keeps, so
    target.com:443 and target.com. match target.com. A subdomain stays different.
    """
    value = normalize_domain(raw)
    value = re.sub(r":\d+$", "", value)
    return value.rstrip(".")


def company_name_from_domain(raw) -> str:
    """target.com -> Target, acme-corp.com -> Acme Corp."""
    domain = normalize_domain(raw)
    if not domain:
        return ""
    label = domain.split(".")[0] or ""
    return " ".join(part[:1].upper() + part[1:] for part in label.split("-") if part)


def resolve_account_company_name(name=None, domain=None) -> str:
    """Platform account / site label: the domain wins when present."""
    from_domain = company_name_from_domain(domain)
    return from_domain or str(name or "").strip()


# ---------- frontend/src/utils/logo.js ----------


def logo_url_for_domain(raw) -> str | None:
    from urllib.parse import quote

    from app.core.config import get_settings

    domain = normalize_domain(raw)
    if not domain:
        return None
    token = get_settings().logo_dev_token.strip()
    if token:
        return f"https://img.logo.dev/{quote(domain, safe='')}?token={quote(token, safe='')}&size=128&format=png"
    return f"https://www.google.com/s2/favicons?domain={quote(domain, safe='')}&sz=128"


def resolve_account_logo(logo, domain) -> str | None:
    if logo and "logo.clearbit.com/" not in str(logo):
        return logo
    return logo_url_for_domain(domain) or logo or None
