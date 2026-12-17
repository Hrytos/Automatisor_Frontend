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
    """Host used to decide two websites are the same account. A subdomain stays different."""
    return re.sub(r"\.+$", "", re.sub(r":\d+$", "", normalize_domain(raw)))


# Business words that end many company domains. They are split off the end of a domain label,
# so arnoldlogistics.com is "Arnold Logistics". Longest first.
NAME_ENDINGS = sorted(
    [
        "transportation", "manufacturing", "international", "distribution", "fulfillment", "enterprises",
        "warehousing", "industries", "industrial", "worldwide", "solutions", "logistics", "warehouse", "beverages",
        "packaging", "logistic", "services", "holdings", "partners", "products", "trucking", "shipping", "beverage",
        "company", "systems", "freight", "express", "transport", "brands", "global", "supply", "stores", "group",
        "foods", "chain",
    ],
    key=len,
    reverse=True,
)


def _split_name_endings(part: str) -> list[str]:
    """"arnoldlogisticsgroup" -> ["arnold", "logistics", "group"]. The part left in front keeps 3+ letters."""
    tail: list[str] = []
    rest = part
    while True:
        word = next((w for w in NAME_ENDINGS if rest.endswith(w) and len(rest) - len(w) >= 3), None)
        if not word:
            break
        tail.insert(0, word)
        rest = rest[: -len(word)]
    return [rest, *tail]


def company_name_from_domain(raw) -> str:
    """target.com -> Target, acme-corp.com -> Acme Corp, arnoldlogistics.com -> Arnold Logistics."""
    domain = normalize_domain(raw)
    if not domain:
        return ""
    label = domain.split(".")[0] or ""
    parts = [w for part in label.split("-") if part for w in _split_name_endings(part)]
    return " ".join(p[:1].upper() + p[1:] for p in parts)


LEGAL_ENDING = re.compile(r"[\s,]+(inc|llc|l\.l\.c|ltd|co|corp|corporation|company)\.?$", re.I)


def _letters_only(value) -> str:
    return re.sub(r"[^a-z0-9]", "", str(value or "").lower())


def resolve_account_company_name(name=None, domain=None) -> str:
    """Platform account / site label: the domain wins when present.

    When the given name is the domain spelled out ("Big Sky Fulfillment" for
    bigskyfulfillment.com), the name is kept for its spacing, without "Inc" etc.
    """
    given = str(name or "").strip()
    from_domain = company_name_from_domain(domain)
    if not from_domain:
        return given
    plain = LEGAL_ENDING.sub("", given).strip()
    # An all-capitals one-word name ("COREGISTICS"): the domain's "Coregistics" reads better.
    shouting = plain == plain.upper() and not re.search(r"\s", plain)
    if plain and not shouting and _letters_only(plain) == _letters_only(from_domain):
        return plain
    return from_domain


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
