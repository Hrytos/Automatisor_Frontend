"""Remove a facility or an account from the team portfolio, with every team-scoped row that
hangs off it (campaign links, research, chats, ICP matches). Port of frontend/src/api/portfolioRemoval.js.

The browser still recomputes plan slots and starts newly eligible research afterwards.
"""

from __future__ import annotations

import logging
import re

from app.core.auth import CurrentUser
from app.core.db import APIError, rows
from app.core.endpoint import endpoint
from app.core.errors import AppError
from app.domain.icp import (
    ICP_TABLE,
    delete_icp_segment_db,
    icp_match_account_id,
    icp_match_site_id,
    normalize_icp_matches,
    update_icp_segment_matches_db,
)
from app.domain.team import delete_account_notes

log = logging.getLogger(__name__)

IFP_SOURCE_DESC_RE = re.compile(r"^ifp_source:([0-9a-f-]{36})(?:\|(.*?))?$", re.I)


def _norm_site_id(site_id) -> str:
    raw = str(site_id or "").strip()
    i = raw.rfind(":")
    return raw[i + 1 :].strip() if i >= 0 else raw


def _campaign_account_id(metadata) -> str:
    builder = metadata.get("builder") if isinstance(metadata, dict) else None
    return str((builder or {}).get("contextAccountId") or "").strip() if isinstance(builder, dict) else ""


def _parse_icp_source(description) -> dict | None:
    from app.domain.icp import normalize_icp_segment_id

    m = IFP_SOURCE_DESC_RE.match(str(description or "").strip())
    if not m:
        return None
    return {"sourceIcpId": normalize_icp_segment_id(m.group(1)), "note": m.group(2) or ""}


def _resolve_project_icp_id(row: dict) -> str | None:
    from app.domain.icp import normalize_icp_segment_id

    primary = normalize_icp_segment_id(row.get("icp_id") if row.get("icp_id") is not None else row.get("icpId"))
    return primary or (_parse_icp_source(row.get("description")) or {}).get("sourceIcpId")


class _Run:
    """Collects what the browser needs to tidy up afterwards."""

    def __init__(self, user: CurrentUser, team_id: str):
        self.user, self.db, self.team_id = user, user.db, team_id
        self.deleted_project_ids: list[str] = []
        self.chats_deleted = False

    async def q(self, query, action: str):
        try:
            return await rows(query)
        except APIError as err:
            raise AppError(f"Failed to {action}: {err.message}") from err

    async def delete_project(self, project_id: str) -> None:
        pid = str(project_id or "").strip()
        if not pid:
            return
        db = self.db
        await self.q(db.from_("automatisor_campaign").delete(returning="minimal").eq("project_id", pid), "remove the campaign")
        await self.q(db.from_("automatisor_project_contact").delete(returning="minimal").eq("project_id", pid), "remove people from the campaign")
        await self.q(db.from_("automatisor_project_account").delete(returning="minimal").eq("project_id", pid), "remove accounts from the campaign")
        await self.q(db.from_("automatisor_project_site").delete(returning="minimal").eq("project_id", pid), "remove facilities from the campaign")
        await self.q(db.from_("automatisor_project").delete(returning="minimal").eq("project_id", pid), "remove the campaign")
        self.deleted_project_ids.append(pid)

    async def drop_account_from_project(self, project_id: str, account_id: str) -> None:
        db = self.db
        await self.q(db.from_("automatisor_project_contact").delete(returning="minimal").eq("project_id", project_id).eq("account_id", account_id), "remove people from the campaign")
        campaigns = await self.q(db.from_("automatisor_campaign").select("campaign_id, metadata").eq("project_id", project_id), "load campaigns")
        ids = [c["campaign_id"] for c in campaigns if _campaign_account_id(c.get("metadata")) == account_id and c.get("campaign_id")]
        if ids:
            await self.q(db.from_("automatisor_campaign").delete(returning="minimal").in_("campaign_id", ids), "remove the campaign for this account")
        await self.q(db.from_("automatisor_project_account").delete(returning="minimal").eq("project_id", project_id).eq("account_id", account_id), "remove the account from the campaign")

    async def prune_project_after_sites_removed(self, project_id: str) -> None:
        pid = str(project_id or "").strip()
        if not pid:
            return
        sites = await self.q(self.db.from_("automatisor_project_site").select("account_id").eq("project_id", pid), "load campaign facilities")
        with_sites = {str(r.get("account_id") or "").strip() for r in sites if str(r.get("account_id") or "").strip()}
        if not with_sites:
            await self.delete_project(pid)
            return
        accounts = await self.q(self.db.from_("automatisor_project_account").select("account_id").eq("project_id", pid), "load campaign accounts")
        for r in accounts:
            aid = str(r.get("account_id") or "").strip()
            if aid and aid not in with_sites:
                await self.drop_account_from_project(pid, aid)

    async def delete_chats(self, column: str, value) -> None:
        vid = str(value or "").strip()
        if not vid:
            return
        try:
            await rows(self.db.from_("automatisor_chatbot").delete(returning="minimal").eq("team_id", self.team_id).eq(column, vid))
        except APIError as err:
            log.warning("[portfolio] Could not delete chats by %s: %s", column, err.message)
            return
        self.chats_deleted = True

    async def detach_campaigns_from_profile(self, icp_id: str) -> None:
        projects = await self.q(self.db.from_("automatisor_project").select("project_id, icp_id, description").eq("team_id", self.team_id), "load campaigns")
        for p in [r for r in projects if _resolve_project_icp_id(r) == icp_id]:
            sites = await self.q(self.db.from_("automatisor_project_site").select("site_id").eq("project_id", p["project_id"]).limit(1), "load campaign facilities")
            if not sites:
                await self.delete_project(p["project_id"])
                continue
            parsed = _parse_icp_source(p.get("description"))
            description = (parsed.get("note") or "") if parsed and parsed.get("sourceIcpId") == icp_id else (p.get("description") or "")
            await self.q(
                self.db.from_("automatisor_project").update({"icp_id": None, "icp_fitments": [], "description": description}, returning="minimal").eq("project_id", p["project_id"]),
                "unlink the campaign from the ideal facility profile",
            )
        await self.delete_chats("icp_id", icp_id)

    async def drop_from_profiles(self, site_ids: list[str], account_id: str = "") -> None:
        sites = {str(s or "").strip() for s in site_ids if str(s or "").strip()}
        aid = str(account_id or "").strip()
        if not sites and not aid:
            return
        data = await self.q(self.db.from_(ICP_TABLE).select("icp_id, matches").eq("team_id", self.team_id), "load ideal facility profiles")
        for row in data:
            matches = normalize_icp_matches(row.get("matches"))
            nxt = [
                m
                for m in matches
                if not (aid and icp_match_account_id(m) == aid) and not (icp_match_site_id(m) and icp_match_site_id(m) in sites)
            ]
            if len(nxt) == len(matches):
                continue
            if not nxt:
                await self.detach_campaigns_from_profile(row["icp_id"])
                try:
                    await rows(self.db.from_("ICP_discovery_logging").delete(returning="minimal").eq("icp_id", row["icp_id"]))
                except APIError as err:
                    if not re.search(r"does not exist|schema cache", err.message or "", re.I):
                        raise AppError(f"Failed to remove ideal facility profile history: {err.message}") from err
                await delete_icp_segment_db(self.db, row["icp_id"], self.team_id)
                continue
            await update_icp_segment_matches_db(self.db, self.team_id, row["icp_id"], nxt)

    async def unlink_team_site(self, account_id: str, site_id: str) -> None:
        db, tid = self.db, self.team_id
        memberships = await self.q(db.from_("automatisor_project_site").select("project_id").eq("team_id", tid).eq("site_id", site_id), "load campaigns for this facility")
        project_ids = list(dict.fromkeys(r["project_id"] for r in memberships if r.get("project_id")))
        await self.q(db.from_("automatisor_project_site").delete(returning="minimal").eq("team_id", tid).eq("site_id", site_id), "remove the facility from campaigns")
        for pid in project_ids:
            await self.prune_project_after_sites_removed(pid)
        await self.q(db.from_("automatisor_team_site_data").delete(returning="minimal").eq("team_id", tid).eq("site_id", site_id), "remove facility research")
        await self.q(
            db.from_("automatisor_team_site").delete(returning="minimal").eq("team_id", tid).eq("account_id", account_id).eq("site_id", site_id),
            "remove the facility from your portfolio",
        )

    async def unlink_team_account(self, account_id: str) -> None:
        db, tid = self.db, self.team_id
        links = await self.q(db.from_("automatisor_team_contact").select("id").eq("team_id", tid).eq("account_id", account_id), "load people for this account")
        contact_ids = [r["id"] for r in links if r.get("id")]
        if contact_ids:
            await self.q(db.from_("automatisor_project_contact").delete(returning="minimal").in_("team_contact_id", contact_ids), "remove people from campaigns")
        await self.q(db.from_("automatisor_team_contact").delete(returning="minimal").eq("team_id", tid).eq("account_id", account_id), "remove people from your portfolio")
        plinks = await self.q(db.from_("automatisor_project_account").select("project_id").eq("team_id", tid).eq("account_id", account_id), "load campaigns for this account")
        project_ids = list(dict.fromkeys(r["project_id"] for r in plinks if r.get("project_id")))
        await self.q(db.from_("automatisor_project_account").delete(returning="minimal").eq("team_id", tid).eq("account_id", account_id), "remove the account from campaigns")
        for pid in project_ids:
            accounts = await self.q(db.from_("automatisor_project_account").select("account_id").eq("project_id", pid).limit(1), "load campaign accounts")
            sites = await self.q(db.from_("automatisor_project_site").select("site_id").eq("project_id", pid).limit(1), "load campaign facilities")
            if not accounts and not sites:
                await self.delete_project(pid)
        campaigns = await self.q(db.from_("automatisor_campaign").select("campaign_id, metadata").eq("team_id", tid), "load campaigns")
        ids = [c["campaign_id"] for c in campaigns if _campaign_account_id(c.get("metadata")) == account_id and c.get("campaign_id")]
        if ids:
            await self.q(db.from_("automatisor_campaign").delete(returning="minimal").in_("campaign_id", ids), "remove campaigns for this account")
        await delete_account_notes(self.user, tid, account_id)
        await self.q(db.from_("automatisor_team_account_data").delete(returning="minimal").eq("team_id", tid).eq("account_id", account_id), "remove account research")
        await self.q(db.from_("automatisor_team_account").delete(returning="minimal").eq("team_id", tid).eq("account_id", account_id), "remove the account from your portfolio")

    def result(self, profile_error: str | None) -> dict:
        return {"deletedProjectIds": self.deleted_project_ids, "chatsDeleted": self.chats_deleted, "profileError": profile_error}


@endpoint("portfolio")
async def remove_facility(user: CurrentUser, team_id: str, account_id: str, site_id: str) -> dict:
    aid, sid = str(account_id or "").strip(), _norm_site_id(site_id)
    if not aid or not sid:
        raise AppError("accountId and siteId are required")
    run = _Run(user, team_id)
    await run.unlink_team_site(aid, sid)
    await run.delete_chats("site_id", sid)
    profile_error = None
    try:
        await run.drop_from_profiles([sid])
    except Exception as err:  # noqa: BLE001
        log.exception("[portfolio] Failed to update ideal facility profiles after facility removal")
        profile_error = str(err) or "Failed to update ideal facility profiles"
    return run.result(profile_error)


@endpoint("portfolio")
async def remove_account(user: CurrentUser, team_id: str, account_id: str) -> dict:
    aid = str(account_id or "").strip()
    if not aid:
        raise AppError("accountId is required")
    run = _Run(user, team_id)
    links = await run.q(user.db.from_("automatisor_team_site").select("site_id").eq("team_id", team_id).eq("account_id", aid), "load facilities for this account")
    site_ids = list(dict.fromkeys(str(r.get("site_id") or "").strip() for r in links if str(r.get("site_id") or "").strip()))
    for sid in site_ids:
        await run.unlink_team_site(aid, sid)
        await run.delete_chats("site_id", sid)
    await run.delete_chats("account_id", aid)
    await run.unlink_team_account(aid)
    profile_error = None
    try:
        await run.drop_from_profiles(site_ids, aid)
    except Exception as err:  # noqa: BLE001
        log.exception("[portfolio] Failed to update ideal facility profiles after account removal")
        profile_error = str(err) or "Failed to update ideal facility profiles"
    return run.result(profile_error)
