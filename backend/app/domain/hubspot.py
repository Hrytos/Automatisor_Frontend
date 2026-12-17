"""HubSpot two-way company sync. Port of supabase/functions/_shared/hubspot.ts and the
hubspot-connect edge function (one endpoint per action under /api/v1/hubspot/...).

Tokens live in hubspot_connection, which has RLS on and no policies, so every read and
write here uses the service role.
"""

from __future__ import annotations

import logging
import re
from datetime import datetime, timedelta, timezone
from urllib.parse import quote

from app.core.auth import CurrentUser
from app.core.db import maybe_one, rows, service_db
from app.core.endpoint import endpoint
from app.core.errors import AppError
from app.core.pages import select_all, select_all_in
from app.domain.nylas.campaign import acting_user_id
from app.domain.seed_portfolio import link_team_contacts_for_account
from app.integrations.hubspot import (
    ADDRESS_PROPS,
    HubspotError,
    build_auth_url,
    hs,
    random_state,
    refresh_tokens,
)
from app.integrations.nylas import allowed_return_origin, app_url

log = logging.getLogger(__name__)

# Stay inside one run's time budget. The rest goes in the next run.
MAX_PUSH_PER_RUN = 150
MAX_PULL_PAGES = 100


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


# ---------- domains and names (mirror frontend/src/utils/domain.js) ----------


def domain_key(raw) -> str:
    value = str(raw or "").strip().lower()
    if not value:
        return ""
    value = re.sub(r"^https?://", "", value)
    value = re.sub(r"^www\.", "", value)
    value = value.split("/")[0].split("?")[0].split("#")[0].strip()
    value = re.sub(r":\d+$", "", value)
    return re.sub(r"\.+$", "", value)


def _name_from_domain(domain) -> str:
    label = domain_key(domain).split(".")[0] if domain_key(domain) else ""
    return label[:1].upper() + label[1:] if label else ""


def _escape_like(value: str) -> str:
    return re.sub(r"([\\%_])", r"\\\1", str(value))


def _props(company: dict) -> dict:
    return (company or {}).get("properties") or {}


def _s(value) -> str:
    return str(value or "").strip()


# ---------- tokens ----------


async def get_access_token(team_id: str) -> str | None:
    """A usable access token for the team, refreshed when it is about to expire. None when not connected."""
    admin = service_db()
    conn = await maybe_one(admin.from_("hubspot_connection").select("*").eq("team_id", team_id))
    if not conn or conn.get("status") != "valid":
        return None
    try:
        expires = datetime.fromisoformat(str(conn.get("expires_at")).replace("Z", "+00:00"))
    except ValueError:
        expires = datetime.now(timezone.utc)
    if expires - datetime.now(timezone.utc) > timedelta(seconds=60):
        return conn["access_token"]
    try:
        tokens = await refresh_tokens(conn["refresh_token"])
    except HubspotError as err:
        if err.status in (400, 401):
            await rows(
                admin.from_("hubspot_connection")
                .update(
                    {"status": "expired", "last_sync_error": "HubSpot access was revoked. Reconnect.", "updated_at": _now()},
                    returning="minimal",
                )
                .eq("team_id", team_id)
            )
            return None
        raise
    await rows(
        admin.from_("hubspot_connection")
        .update(
            {
                "access_token": tokens["accessToken"],
                "refresh_token": tokens.get("refreshToken") or conn["refresh_token"],
                "expires_at": tokens["expiresAt"],
                "updated_at": _now(),
            },
            returning="minimal",
        )
        .eq("team_id", team_id)
    )
    return tokens["accessToken"]


# ---------- HubSpot companies ----------


async def _list_hubspot_companies(token: str) -> list[dict]:
    out: list[dict] = []
    after = ""
    for _ in range(MAX_PULL_PAGES):
        qs = f"limit=100&properties={ADDRESS_PROPS}" + (f"&after={quote(after, safe='')}" if after else "")
        data = await hs(token, f"/crm/v3/objects/companies?{qs}") or {}
        out.extend(data.get("results") or [])
        after = (((data.get("paging") or {}).get("next") or {}).get("after")) or ""
        if not after:
            break
    return out


async def get_hubspot_company(token: str, company_id: str) -> dict | None:
    try:
        return await hs(token, f"/crm/v3/objects/companies/{quote(str(company_id), safe='')}?properties={ADDRESS_PROPS}")
    except HubspotError as err:
        if err.status == 404:
            return None
        raise


async def _search_hubspot_company(token: str, name: str, domain: str) -> dict | None:
    flt = {"propertyName": "domain", "operator": "EQ", "value": domain} if domain else {"propertyName": "name", "operator": "EQ", "value": name}
    data = await hs(
        token,
        "/crm/v3/objects/companies/search",
        method="POST",
        body={"filterGroups": [{"filters": [flt]}], "properties": ADDRESS_PROPS.split(","), "limit": 1},
    ) or {}
    return (data.get("results") or [None])[0]


async def _create_hubspot_company(token: str, name: str, domain: str, site: dict | None) -> dict:
    properties = {"name": name}
    if domain:
        properties["domain"] = domain
    for col, prop in (("street", "address"), ("city", "city"), ("state", "state"), ("zip", "zip"), ("country", "country")):
        if site and site.get(col):
            properties[prop] = site[col]
    return await hs(token, "/crm/v3/objects/companies", method="POST", body={"properties": properties})


# ---------- Automatisor accounts ----------


def _site_from_hubspot(props: dict) -> dict | None:
    street, city, state, zip_code, country = (_s(props.get(k)) for k in ("address", "city", "state", "zip", "country"))
    if not street and not city:
        return None
    full = ", ".join(p for p in (street, city, " ".join(p for p in (state, zip_code) if p), country) if p)
    return {"street": street, "city": city, "state": state, "zip": zip_code, "country": country, "full_address": full}


async def _add_site_from_hubspot(account_id: str, name: str, props: dict) -> None:
    site = _site_from_hubspot(props)
    if not site:
        return
    try:
        await service_db().from_("account_sites").upsert(
            {
                "account_id": account_id,
                "street": site["street"] or None,
                "city": site["city"] or None,
                "state": site["state"] or None,
                "zip": site["zip"] or None,
                "country": site["country"] or None,
                "full_address": site["full_address"],
                "company_name": name or None,
                "source_url": "hubspot",
                "verified": False,
            },
            on_conflict="account_id,full_address",
            ignore_duplicates=True,
            returning="minimal",
        ).execute()
    except Exception as err:  # noqa: BLE001
        log.error("[hubspot] could not add site %s %s", account_id, getattr(err, "message", err))


async def _find_account(name: str, domain: str) -> str | None:
    admin = service_db()
    if domain:
        data = await rows(
            admin.from_("accounts").select("account_id, account_domain").ilike("account_domain", f"%{_escape_like(domain)}%").limit(50)
        )
        hit = next((r for r in data if domain_key(r.get("account_domain")) == domain), None)
        return (hit or {}).get("account_id")
    if not name:
        return None
    data = await rows(admin.from_("accounts").select("account_id").ilike("company_name", _escape_like(name)).limit(1))
    return data[0]["account_id"] if data else None


async def _create_account(name: str, domain: str) -> str:
    data = await rows(
        service_db()
        .from_("accounts")
        .insert({"company_name": name or _name_from_domain(domain), "account_domain": domain or None})
        .select("account_id")
    )
    return data[0]["account_id"]


async def _ensure_team_link(team_id: str, account_id: str) -> bool:
    admin = service_db()
    existing = await maybe_one(
        admin.from_("automatisor_team_account").select("account_id").eq("team_id", team_id).eq("account_id", account_id)
    )
    if existing:
        return False
    await admin.from_("automatisor_team_account").upsert(
        {"team_id": team_id, "account_id": account_id}, on_conflict="team_id,account_id", returning="minimal"
    ).execute()
    return True


async def ingest_hubspot_company(team_id: str, company: dict) -> str:
    """HubSpot company -> Automatisor account. Returns 'created', 'linked' or 'skipped'."""
    admin = service_db()
    hubspot_id = _s((company or {}).get("id"))
    if not hubspot_id:
        return "skipped"
    already = await maybe_one(
        admin.from_("hubspot_company_link").select("id").eq("team_id", team_id).eq("hubspot_company_id", hubspot_id)
    )
    if already:
        return "skipped"
    props = _props(company)
    name = _s(props.get("name"))
    domain = domain_key(props.get("domain"))
    if not name and not domain:
        return "skipped"

    account_id = await _find_account(name, domain) or await _create_account(name, domain)
    linked_elsewhere = await maybe_one(
        admin.from_("hubspot_company_link").select("id").eq("team_id", team_id).eq("account_id", account_id)
    )
    if linked_elsewhere:
        return "skipped"

    new_to_team = await _ensure_team_link(team_id, account_id)
    await _add_site_from_hubspot(account_id, name, props)
    if new_to_team:
        # Was linkTeamContactsForAccount in the browser after the import.
        try:
            await link_team_contacts_for_account(admin, team_id, account_id)
        except Exception as err:  # noqa: BLE001
            log.warning("[hubspot] could not link contacts for %s: %s", account_id, err)
    await admin.from_("hubspot_company_link").upsert(
        {
            "team_id": team_id,
            "account_id": account_id,
            "hubspot_company_id": hubspot_id,
            "origin": "hubspot",
            "research_pending": new_to_team,
        },
        on_conflict="team_id,hubspot_company_id",
        ignore_duplicates=True,
        returning="minimal",
    ).execute()
    return "created" if new_to_team else "linked"


async def _list_team_accounts(team_id: str) -> list[dict]:
    admin = service_db()
    links = await select_all(
        lambda: admin.from_("automatisor_team_account").select("account_id").eq("team_id", team_id), "account_id"
    )
    ids = [r["account_id"] for r in links]
    return await select_all_in(admin, "accounts", "account_id, company_name, account_domain", "account_id", ids)


async def _save_link(team_id: str, account_id: str, hubspot_id, origin: str) -> None:
    await service_db().from_("hubspot_company_link").upsert(
        {"team_id": team_id, "account_id": account_id, "hubspot_company_id": str(hubspot_id), "origin": origin, "research_pending": False},
        on_conflict="team_id,hubspot_company_id",
        ignore_duplicates=True,
        returning="minimal",
    ).execute()


async def _push_accounts(team_id: str, token: str, accounts: list[dict], lookup) -> dict:
    """Automatisor accounts -> HubSpot companies. `lookup(name, domain)` finds an existing
    HubSpot company so nothing is duplicated."""
    created = matched = 0
    # The oldest active site of each account becomes the HubSpot company address.
    main_site: dict[str, dict] = {}
    sites = await select_all_in(
        service_db(),
        "account_sites",
        "account_id, street, city, state, zip, country, created_at",
        "account_id",
        [a["account_id"] for a in accounts],
        filter=lambda q: q.eq("is_archived", False),
    )
    for row in sorted(sites, key=lambda r: str(r.get("created_at") or "")):
        main_site.setdefault(row["account_id"], row)
    for account in accounts:
        domain = domain_key(account.get("account_domain"))
        name = _s(account.get("company_name")) or _name_from_domain(domain)
        if not name and not domain:
            continue
        existing = await lookup(name, domain)
        if existing:
            await _save_link(team_id, account["account_id"], existing["id"], "hubspot")
            matched += 1
            continue
        made = await _create_hubspot_company(token, name, domain, main_site.get(account["account_id"]))
        await _save_link(team_id, account["account_id"], made["id"], "automatisor")
        created += 1
    return {"created": created, "matched": matched}


async def push_selected_accounts(team_id: str, account_ids: list | None) -> dict:
    """Push specific accounts (called right after a user adds them)."""
    token = await get_access_token(team_id)
    if not token:
        return {"skipped": True}
    ids = list(dict.fromkeys(str(i) for i in (account_ids or [])))[:100]
    if not ids:
        return {"created": 0, "matched": 0}
    admin = service_db()
    linked = await rows(admin.from_("hubspot_company_link").select("account_id").eq("team_id", team_id).in_("account_id", ids))
    done = {r["account_id"] for r in linked}
    todo = [i for i in ids if i not in done]
    if not todo:
        return {"created": 0, "matched": 0}
    accounts = await rows(admin.from_("accounts").select("account_id, company_name, account_domain").in_("account_id", todo))

    async def lookup(name, domain):
        return await _search_hubspot_company(token, name, domain)

    return await _push_accounts(team_id, token, accounts, lookup)


async def list_available_companies(team_id: str) -> dict:
    """HubSpot companies that are not linked to a team account yet (for the manual picker)."""
    token = await get_access_token(team_id)
    if not token:
        return {"skipped": True, "companies": []}
    companies = await _list_hubspot_companies(token)
    admin = service_db()
    linked = {
        r["hubspot_company_id"]
        for r in await select_all(
            lambda: admin.from_("hubspot_company_link").select("hubspot_company_id").eq("team_id", team_id), "hubspot_company_id"
        )
    }
    out = []
    for c in companies:
        if str(c.get("id")) in linked:
            continue
        p = _props(c)
        item = {
            "id": str(c.get("id")),
            "name": _s(p.get("name")),
            "domain": domain_key(p.get("domain")),
            "location": ", ".join(v for v in (_s(p.get("city")), _s(p.get("state")), _s(p.get("country"))) if v),
        }
        if item["name"] or item["domain"]:
            out.append(item)
    return {"companies": out}


async def import_selected_companies(team_id: str, company_ids: list | None) -> dict:
    token = await get_access_token(team_id)
    if not token:
        return {"skipped": True}
    imported = linked = 0
    for cid in list(dict.fromkeys(str(i) for i in (company_ids or [])))[:200]:
        company = await get_hubspot_company(token, cid)
        if not company:
            continue
        result = await ingest_hubspot_company(team_id, company)
        imported += result == "created"
        linked += result == "linked"
    return {"imported": imported, "linked": linked}


async def sync_team(team_id: str) -> dict:
    """Full two-way catch-up for one team. Additions only."""
    token = await get_access_token(team_id)
    if not token:
        return {"skipped": True}
    admin = service_db()
    try:
        # 1. HubSpot -> Automatisor. In manual mode nothing is imported here: the user picks the companies.
        conn = await maybe_one(admin.from_("hubspot_connection").select("import_mode").eq("team_id", team_id))
        import_all = ((conn or {}).get("import_mode") or "auto") == "auto"
        companies = await _list_hubspot_companies(token)
        pulled_new = pulled_linked = 0
        if import_all:
            for company in companies:
                result = await ingest_hubspot_company(team_id, company)
                pulled_new += result == "created"
                pulled_linked += result == "linked"

        # 2. Automatisor -> HubSpot
        by_domain: dict[str, dict] = {}
        by_name: dict[str, dict] = {}
        for company in companies:
            p = _props(company)
            d = domain_key(p.get("domain"))
            n = _s(p.get("name")).lower()
            if d:
                by_domain.setdefault(d, company)
            if n:
                by_name.setdefault(n, company)
        accounts = await _list_team_accounts(team_id)
        links = await select_all(lambda: admin.from_("hubspot_company_link").select("account_id").eq("team_id", team_id), "account_id")
        linked_ids = {r["account_id"] for r in links}
        unlinked = [a for a in accounts if a["account_id"] not in linked_ids][:MAX_PUSH_PER_RUN]

        async def lookup(name, domain):
            return by_domain.get(domain) if domain else by_name.get(name.lower())

        pushed = await _push_accounts(team_id, token, unlinked, lookup)
        await rows(
            admin.from_("hubspot_connection")
            .update({"last_synced_at": _now(), "last_sync_error": None}, returning="minimal")
            .eq("team_id", team_id)
        )
        return {"pulledNew": pulled_new, "pulledLinked": pulled_linked, "pushedNew": pushed["created"], "pushedMatched": pushed["matched"]}
    except Exception as err:
        await rows(
            admin.from_("hubspot_connection")
            .update({"last_sync_error": str(getattr(err, "message", None) or err)[:300]}, returning="minimal")
            .eq("team_id", team_id)
        )
        raise


async def sync_all_teams() -> list[dict]:
    """Catch-up for every connected team (was the hubspot-sync-all schedule)."""
    connections = await rows(service_db().from_("hubspot_connection").select("team_id").eq("status", "valid"))
    results = []
    for conn in connections:
        team_id = conn["team_id"]
        try:
            results.append({"teamId": team_id, **await sync_team(team_id)})
        except Exception as err:  # noqa: BLE001
            log.error("[hubspot-sync-all] %s %s", team_id, err)
            results.append({"teamId": team_id, "error": str(err)})
    return results


# ---------- endpoints (was the hubspot-connect edge function) ----------


async def _member_user_id(user: CurrentUser, team_id: str) -> str:
    team_id = _s(team_id)
    if not team_id:
        raise AppError("Missing team.", 400)
    uid = await acting_user_id(user)
    member = await rows(
        service_db().from_("automatisor_team_member").select("team_id").eq("user_id", uid).eq("team_id", team_id).limit(1)
    )
    if not member:
        raise AppError("You are not a member of this team.", 403)
    return uid


async def _pending_research(team_id: str) -> list[str]:
    pending = await rows(
        service_db().from_("hubspot_company_link").select("account_id").eq("team_id", team_id).eq("research_pending", True).limit(200)
    )
    return [r["account_id"] for r in pending]


def _hubspot_errors(fn):
    """HubSpot failures reach the browser as a normal error message."""
    import functools

    @functools.wraps(fn)
    async def wrapper(*args, **kwargs):
        try:
            return await fn(*args, **kwargs)
        except HubspotError as err:
            raise AppError(str(err), 500) from err

    return wrapper


@endpoint("hubspot")
async def status(user: CurrentUser, team_id: str = "") -> dict:
    await _member_user_id(user, team_id)
    data = await maybe_one(
        service_db()
        .from_("hubspot_connection")
        .select("hub_id, hub_domain, import_mode, status, connected_at, last_synced_at, last_sync_error")
        .eq("team_id", team_id)
    )
    return {"connection": data or None}


@endpoint("hubspot")
@_hubspot_errors
async def start(user: CurrentUser, team_id: str = "", return_url: str = "") -> dict:
    uid = await _member_user_id(user, team_id)
    admin = service_db()
    state = random_state()
    await rows(admin.from_("hubspot_oauth_state").delete(returning="minimal").lt("expires_at", _now()))
    await rows(
        admin.from_("hubspot_oauth_state").insert(
            {
                "state": state,
                "user_id": uid,
                "team_id": team_id,
                "return_url": allowed_return_origin(return_url) or app_url(),
                "expires_at": (datetime.now(timezone.utc) + timedelta(minutes=15)).isoformat(),
            },
            returning="minimal",
        )
    )
    return {"url": build_auth_url(state)}


@endpoint("hubspot")
async def disconnect(user: CurrentUser, team_id: str = "") -> dict:
    await _member_user_id(user, team_id)
    # Keep the links so a reconnect to the same HubSpot account does not create duplicates.
    await rows(
        service_db()
        .from_("hubspot_connection")
        .update({"status": "disconnected", "updated_at": _now()}, returning="minimal")
        .eq("team_id", team_id)
    )
    return {"ok": True}


@endpoint("hubspot")
@_hubspot_errors
async def sync(user: CurrentUser, team_id: str = "") -> dict:
    await _member_user_id(user, team_id)
    result = await sync_team(team_id)
    return {**result, "pendingResearchAccountIds": await _pending_research(team_id)}


@endpoint("hubspot")
async def set_mode(user: CurrentUser, team_id: str = "", mode: str = "") -> dict:
    await _member_user_id(user, team_id)
    value = "manual" if mode == "manual" else "auto"
    await rows(
        service_db()
        .from_("hubspot_connection")
        .update({"import_mode": value, "updated_at": _now()}, returning="minimal")
        .eq("team_id", team_id)
    )
    return {"ok": True, "mode": value}


@endpoint("hubspot")
@_hubspot_errors
async def list_available(user: CurrentUser, team_id: str = "") -> dict:
    await _member_user_id(user, team_id)
    return await list_available_companies(team_id)


@endpoint("hubspot")
@_hubspot_errors
async def import_selected(user: CurrentUser, team_id: str = "", company_ids: list | None = None) -> dict:
    await _member_user_id(user, team_id)
    result = await import_selected_companies(team_id, company_ids)
    return {**result, "pendingResearchAccountIds": await _pending_research(team_id)}


@endpoint("hubspot")
@_hubspot_errors
async def push(user: CurrentUser, team_id: str = "", account_ids: list | None = None) -> dict:
    await _member_user_id(user, team_id)
    return await push_selected_accounts(team_id, account_ids)


@endpoint("hubspot")
async def ack_research(user: CurrentUser, team_id: str = "", account_ids: list | None = None) -> dict:
    await _member_user_id(user, team_id)
    ids = [str(i) for i in (account_ids or [])][:200]
    if ids:
        await rows(
            service_db()
            .from_("hubspot_company_link")
            .update({"research_pending": False}, returning="minimal")
            .eq("team_id", team_id)
            .in_("account_id", ids)
        )
    return {"ok": True}
