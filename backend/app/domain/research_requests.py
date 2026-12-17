"""Research requests: Slack + Asana notice, and starting the sources run through the research-trigger Lambda.

Port of supabase/functions/notify-research-request (+ _shared/researchSlack.ts,
_shared/researchAsana.ts) and lambda/research-trigger. Called when a user adds an
account or site, or presses Request. Failures never block the add.
"""

from __future__ import annotations

import asyncio
import logging
import re
from typing import Any

from app.core.auth import CurrentUser
from app.core.config import get_settings
from app.core.db import APIError, http_client, maybe_one, rows, service_db
from app.core.endpoint import endpoint
from app.core.errors import AppError
from app.core.safe import none_result, safe_maybe_one
from app.core.super_admin import is_super_admin
from app.integrations.slack import slack_api

log = logging.getLogger(__name__)



# ---------- caller checks ----------


async def _caller_row(user: CurrentUser, select: str) -> dict | None:
    try:
        return await maybe_one(service_db().from_("automatisor_user").select(select).ilike("email", user.email or "").limit(1))
    except APIError:
        return None


async def _is_member(user_id: str, team_id: str) -> bool:
    data = await maybe_one(
        service_db().from_("automatisor_team_member").select("team_id").eq("user_id", user_id).eq("team_id", team_id)
    )
    return bool((data or {}).get("team_id"))


# ---------- Slack (researchSlack.ts) ----------


def _mrkdwn(value: Any) -> str:
    return str(value or "—").replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


def _field(label: str, value: Any) -> dict:
    return {"type": "mrkdwn", "text": f"*{label}:*\n{_mrkdwn(value)}"}


async def post_research_slack(team_id: str, account_id: str, site_id: str | None, requester: str, asana_url: str | None) -> dict:
    s = get_settings()
    if not (s.slack_bot_token.strip() and s.slack_research_channel_id.strip()):
        return {"skipped": True, "reason": "slack_not_configured"}
    admin = service_db()
    (account, _), (team, _), (site, site_err), (account_link, acc_err), (site_link, sl_err) = await asyncio.gather(
        safe_maybe_one(admin.from_("accounts").select("account_id, company_name, account_domain").eq("account_id", account_id)),
        safe_maybe_one(admin.from_("automatisor_team").select("name").eq("team_id", team_id)),
        safe_maybe_one(admin.from_("account_sites").select("site_id, full_address").eq("site_id", site_id)) if site_id else none_result(),
        safe_maybe_one(
            admin.from_("automatisor_team_account").select("account_id, slack_research_message_ts").eq("team_id", team_id).eq("account_id", account_id)
        ),
        safe_maybe_one(
            admin.from_("automatisor_team_site").select("site_id, slack_research_message_ts").eq("team_id", team_id).eq("site_id", site_id)
        )
        if site_id
        else none_result(),
    )
    if any(re.search("slack_research_message_ts", e or "", re.I) for e in (acc_err, sl_err, site_err)):
        return {"skipped": True, "reason": "migration_required"}
    for e in (acc_err, sl_err, site_err):
        if e:
            raise RuntimeError(e)
    if not account_link or not account:
        return {"skipped": True, "reason": "account_not_linked"}
    if site_id and not site_link:
        return {"skipped": True, "reason": "site_not_linked"}
    account_announced = bool(account_link.get("slack_research_message_ts"))
    site_announced = bool((site_link or {}).get("slack_research_message_ts"))
    if (site_announced if site_id else account_announced):
        return {"skipped": True, "reason": "already_posted"}

    include_account = not account_announced
    title = ("New account and site request" if include_account else "New site request") if site_id else "New account request"
    acct = {"id": account_id, "name": account.get("company_name") or "—", "domain": account.get("account_domain") or "—"}
    site_info = {"id": site_id, "address": (site or {}).get("full_address") or "—"} if site_id else None
    fields = [_field("Account", acct["name"]), _field("Domain", acct["domain"]), _field("Account ID", acct["id"])]
    if site_info:
        fields += [_field("Site", site_info["address"]), _field("Site ID", site_info["id"])]
    fields += [_field("Team", (team or {}).get("name") or team_id), _field("Requested by", requester)]
    blocks: list = [{"type": "header", "text": {"type": "plain_text", "text": title, "emoji": True}}, {"type": "section", "fields": fields}]
    if asana_url:
        blocks.append({"type": "context", "elements": [{"type": "mrkdwn", "text": f"<{asana_url}|Open in Asana>"}]})
    text = f"{title}: {acct['name']} — {site_info['address']}" if site_info else f"{title}: {acct['name']}"
    try:
        post = await slack_api("chat.postMessage", {"channel": s.slack_research_channel_id.strip(), "text": text, "blocks": blocks})
    except Exception as err:  # noqa: BLE001
        log.warning("[research-slack] %s", err)
        return {"skipped": True, "reason": str(err) or "slack_failed"}
    stamp = {"slack_research_channel_id": post.get("channel"), "slack_research_message_ts": post.get("ts")}
    if include_account:
        try:
            await rows(admin.from_("automatisor_team_account").update(stamp, returning="minimal").eq("team_id", team_id).eq("account_id", account_id))
        except APIError as err:
            log.warning("[research-slack] Failed to save account message ts: %s", err.message)
    if site_id:
        try:
            await rows(admin.from_("automatisor_team_site").update(stamp, returning="minimal").eq("team_id", team_id).eq("site_id", site_id))
        except APIError as err:
            log.warning("[research-slack] Failed to save site message ts: %s", err.message)
    return {"ok": True, "channel": post.get("channel"), "ts": post.get("ts")}


# ---------- Asana (researchAsana.ts) ----------


def _task_url(gid: str) -> str:
    return f"https://app.asana.com/0/{get_settings().asana_project_gid.strip()}/{gid}"


async def _asana(path: str, body: dict) -> dict:
    token = get_settings().asana_access_token.strip()
    if not token:
        raise RuntimeError("ASANA_ACCESS_TOKEN is not configured.")
    res = await http_client().post(
        f"https://app.asana.com/api/1.0{path}",
        headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"},
        json={"data": body},
    )
    try:
        payload = res.json()
    except ValueError:
        payload = {}
    if res.status_code >= 400:
        errors = payload.get("errors") if isinstance(payload, dict) else None
        message = "; ".join(e.get("message") for e in errors if e.get("message")) if isinstance(errors, list) else ""
        raise RuntimeError(message or f"Asana request failed ({res.status_code})")
    return payload.get("data") or {}


def _notes(lines: list[tuple[str, Any]]) -> str:
    return "\n".join(f"{label}: {value or '—'}" for label, value in lines)


async def _save_task_gid(table: str, team_id: str, id_column: str, id_value: str, gid: str) -> None:
    try:
        await rows(service_db().from_(table).update({"asana_task_gid": gid}, returning="minimal").eq("team_id", team_id).eq(id_column, id_value))
    except APIError as err:
        log.warning("[research-asana] Failed to save %s task id: %s", table, err.message)


async def sync_research_asana(team_id: str, account_id: str, site_id: str | None, requester: str) -> dict:
    s = get_settings()
    if not (s.asana_access_token.strip() and s.asana_project_gid.strip()):
        return {"skipped": True, "reason": "asana_not_configured"}
    admin = service_db()
    (account_link, acc_err), (site_link, sl_err), (account, _), (team, _), (site, _) = await asyncio.gather(
        safe_maybe_one(admin.from_("automatisor_team_account").select("account_id, asana_task_gid").eq("team_id", team_id).eq("account_id", account_id)),
        safe_maybe_one(admin.from_("automatisor_team_site").select("site_id, asana_task_gid").eq("team_id", team_id).eq("site_id", site_id))
        if site_id
        else none_result(),
        safe_maybe_one(admin.from_("accounts").select("company_name, account_domain").eq("account_id", account_id)),
        safe_maybe_one(admin.from_("automatisor_team").select("name").eq("team_id", team_id)),
        safe_maybe_one(admin.from_("account_sites").select("full_address").eq("site_id", site_id)) if site_id else none_result(),
    )
    if any(re.search("asana_task_gid", e or "", re.I) for e in (acc_err, sl_err)):
        return {"skipped": True, "reason": "migration_required"}
    for e in (acc_err, sl_err):
        if e:
            raise RuntimeError(e)
    if not account_link:
        return {"skipped": True, "reason": "account_not_linked"}
    if site_id and not site_link:
        return {"skipped": True, "reason": "site_not_linked"}
    account_name = (account or {}).get("company_name") or "Account"
    domain = (account or {}).get("account_domain") or "—"
    team_name = (team or {}).get("name") or team_id
    address = (site or {}).get("full_address") or "—"

    account_task = account_link.get("asana_task_gid") or None
    created_account = False
    if not account_task:
        task = await _asana(
            "/tasks",
            {
                "name": f"Account: {account_name}",
                "notes": _notes([("Account ID", account_id), ("Domain", domain), ("Team", team_name), ("Requested by", requester)]),
                "projects": [s.asana_project_gid.strip()],
            },
        )
        account_task = task.get("gid")
        created_account = True
        await _save_task_gid("automatisor_team_account", team_id, "account_id", account_id, account_task)
    if not site_id:
        if not created_account:
            return {"skipped": True, "reason": "already_created", "url": _task_url(account_task)}
        return {"ok": True, "url": _task_url(account_task), "taskGid": account_task}
    if (site_link or {}).get("asana_task_gid"):
        return {"skipped": True, "reason": "already_created", "url": _task_url(site_link["asana_task_gid"])}
    sub = await _asana(
        f"/tasks/{account_task}/subtasks",
        {
            "name": f"Site: {address}",
            "notes": _notes(
                [
                    ("Site ID", site_id),
                    ("Account ID", account_id),
                    ("Account", account_name),
                    ("Address", address),
                    ("Team", team_name),
                    ("Requested by", requester),
                ]
            ),
        },
    )
    await _save_task_gid("automatisor_team_site", team_id, "site_id", site_id, sub.get("gid"))
    return {"ok": True, "url": _task_url(sub.get("gid")), "taskGid": sub.get("gid"), "accountTaskGid": account_task, "createdAccount": created_account}


@endpoint("research")
async def notify_request(user: CurrentUser, team_id: str = "", account_id: str = "", site_id: str | None = None) -> dict:
    """Slack + Asana notice for a new account or site (was notify-research-request)."""
    s = get_settings()
    slack_on = bool(s.slack_bot_token.strip() and s.slack_research_channel_id.strip())
    asana_on = bool(s.asana_access_token.strip() and s.asana_project_gid.strip())
    if not slack_on and not asana_on:
        # Neither channel is set up: nothing to send, so skip the admin lookup.
        skipped = {"skipped": True, "reason": "not_configured"}
        return {"ok": True, "slack": skipped, "asana": skipped}
    caller = await _caller_row(user, "user_id, email, full_name, first_name, last_name")
    if not caller:
        raise AppError("Automatisor user not found.", 404)
    tid, aid, sid = str(team_id or "").strip(), str(account_id or "").strip(), str(site_id or "").strip() or None
    if not tid or not aid:
        raise AppError("teamId and accountId are required.")
    if not (is_super_admin(caller["user_id"]) or await _is_member(caller["user_id"], tid)):
        raise AppError("Not allowed to notify for this team.", 403)
    name = caller.get("full_name") or " ".join(x for x in (caller.get("first_name"), caller.get("last_name")) if x) or caller.get("email")
    requester = f"{name} ({caller['email']})" if caller.get("email") else name
    try:
        asana = await sync_research_asana(tid, aid, sid, requester)
    except Exception as err:  # noqa: BLE001
        log.warning("[research-asana] %s", err)
        asana = {"skipped": True, "reason": str(err) or "asana_failed"}
    slack = await post_research_slack(tid, aid, sid, requester, asana.get("url"))
    return {"ok": True, "slack": slack, "asana": asana}


# ---------- sources run: your research-trigger Lambda ----------


@endpoint("research")
async def trigger_run(user: CurrentUser, team_id: str = "", account_id: str = "", site_id: str | None = None) -> dict:
    """Ask the research-trigger Lambda (lambda/research-trigger) to start a sources run.

    The Lambda stays the only thing that starts the sources container: it checks the
    caller's token, team membership, the cooldown and running jobs, then submits to AWS Batch.
    We forward the caller's own token, exactly as the browser used to. Does nothing when
    RESEARCH_TRIGGER_URL is not set (same as VITE_RESEARCH_TRIGGER_URL before).
    """
    url = get_settings().research_trigger_url.strip()
    tid, aid = str(team_id or "").strip(), str(account_id or "").strip()
    if not url or not tid or not aid:
        return {"started": False, "skipped": True, "reason": "not_configured" if not url else "missing_ids"}
    res = await http_client().post(
        url,
        headers={"Authorization": f"Bearer {user.token}", "Content-Type": "application/json"},
        json={"teamId": tid, "accountId": aid, "siteId": str(site_id or "").strip() or None},
        timeout=40.0,  # the Lambda's own timeout is 30s
    )
    try:
        data = res.json()
    except ValueError:
        data = {}
    if res.status_code >= 400:
        log.warning("[research-trigger] Run not started: %s %s", res.status_code, (data or {}).get("error"))
        raise AppError((data or {}).get("error") or f"Research trigger failed ({res.status_code})", res.status_code if res.status_code < 500 else 502)
    return data if isinstance(data, dict) else {}


# ---------- requesting research on a site (port of services/requestResearch.js) ----------
#
# The one way to request research on a site. Request on Facilities and the account panel,
# Research on Discover, and Add facility / Add account all end here.
#
# request_site_research:
#   1. puts the site in the team's Facilities if it is not there yet
#   2. records this team's request (research_requested_at), once: this is what uses a plan
#      slot, oldest request first
#   3. checks the slot:
#      - no slot free -> 'queued'. Nothing is sent or started now. When a slot opens (upgrade,
#        or a site removed), backfill calls start_site_research for it.
#      - research already done (maybe for another team) -> 'done': Slack is told and the
#        shared results are pulled in, but no countdown.
#      - otherwise -> start_site_research -> 'running' (ETA countdown)

REQUEST_RUNNING, REQUEST_QUEUED, REQUEST_DONE = "running", "queued", "done"


async def _tell_research_team(user: CurrentUser, team_id: str, account_id: str, site_id: str, start_run: bool) -> None:
    """Slack message, plus (with start_run) the server research run. Never raises."""
    from app.core.tasks import spawn

    if start_run:
        spawn(trigger_run(user, team_id=team_id, account_id=account_id, site_id=site_id), "research-trigger")
    try:
        await notify_request(user, team_id=team_id, account_id=account_id, site_id=site_id)
    except Exception as err:  # noqa: BLE001
        log.warning("[research-notify] notification failed: %s", err)


def _run_pipelines(user: CurrentUser, team_id: str, account_id: str, site_id: str, address: str) -> None:
    """Steps that turn the server's results into signals, fit and ICP (run in the background)."""
    from app.core.tasks import spawn
    from app.domain.research_pipeline import process_account_pipeline, process_site_pipeline

    spawn(process_account_pipeline(user, account_id, team_id), "account-pipeline")
    spawn(process_site_pipeline(user, account_id, site_id, team_id, address=address), "site-pipeline")


async def start_site_research(user: CurrentUser, team_id: str, account_id: str, site_id: str, address: str = "") -> str:
    """Start research on a site that has a slot. Returns when the countdown started."""
    from app.domain.facilities import mark_site_research_started, update_facility

    sid = str(site_id)
    await update_facility(user, team_id, account_id, sid, {"preAssessmentStatus": "running"})
    # The countdown starts now (a queued site waited before this).
    started_at = await mark_site_research_started(user, team_id, sid)
    await _tell_research_team(user, team_id, account_id, sid, start_run=True)
    _run_pipelines(user, team_id, account_id, sid, address)
    return started_at


async def _site_state(user: CurrentUser, team_id: str, site_id: str) -> dict:
    """What request_site_research needs: in the team, the first request time, stored status, address."""
    from app.domain.facilities import _meta

    db = user.db
    link, _ = await safe_maybe_one(db.from_("automatisor_team_site").select("*").eq("team_id", team_id).eq("site_id", site_id))
    site, _ = await safe_maybe_one(db.from_("account_sites").select("full_address, street, city, state, zip, metadata").eq("site_id", site_id))
    s = site or {}
    address = s.get("full_address") or ", ".join(str(s[k]) for k in ("street", "city", "state", "zip") if s.get(k))
    return {
        "inPortfolio": bool(link),
        "researchRequestedAt": (link or {}).get("research_requested_at"),
        "storedPreAssessmentStatus": str(_meta(s.get("metadata")).get("preAssessmentStatus") or ""),
        "address": address or "",
    }


@endpoint("research")
async def request_site_research(user: CurrentUser, team_id: str, account_id: str, site_id: str, address: str = "") -> dict:
    """Request research for this team.

    Returns {status: 'running' | 'queued' | 'done', requestedAt, startedAt?, promoted, reason?}.
    `promoted` = the site was not in the team's Facilities before.
    """
    from app.domain.facilities import mark_site_research_requested, promote_site_to_team_portfolio
    from app.domain.plans import can_process_site_research

    aid, sid = str(account_id or "").strip(), str(site_id or "").strip()
    if not aid or not sid:
        raise AppError("accountId and siteId are required")
    site = await _site_state(user, team_id, sid)
    site_address = address or site["address"]
    promoted = not site["inPortfolio"]
    if promoted:
        await promote_site_to_team_portfolio(user, team_id, aid, sid, site_address)
    # Record the request once. Asking again keeps the first time, so the site keeps its place
    # in the slot order and its countdown.
    requested_at = (not promoted and site["researchRequestedAt"]) or await mark_site_research_requested(user, team_id, sid)

    ctx = await _fresh_eligibility(user, team_id)
    gate = can_process_site_research(aid, sid, ctx)
    if not gate.get("allowed"):
        return {"status": REQUEST_QUEUED, "requestedAt": requested_at, "promoted": promoted, "reason": gate.get("reason")}

    # Done before (for this or another team): no new run and no countdown. The server run is
    # still asked for; it skips sites with recent results and fills this team's copy.
    if site["storedPreAssessmentStatus"] == "done":
        await _tell_research_team(user, team_id, aid, sid, start_run=True)
        _run_pipelines(user, team_id, aid, sid, site_address)
        return {"status": REQUEST_DONE, "requestedAt": requested_at, "promoted": promoted}

    started_at = await start_site_research(user, team_id, aid, sid, site_address)
    return {"status": REQUEST_RUNNING, "requestedAt": requested_at, "startedAt": started_at, "promoted": promoted}


async def _fresh_eligibility(user: CurrentUser, team_id: str) -> dict:
    """Slots read now (not from a run's cache): the request just changed them."""
    from app.domain.plans import _load_processing_eligibility

    return await _load_processing_eligibility(user.db, team_id, None)
