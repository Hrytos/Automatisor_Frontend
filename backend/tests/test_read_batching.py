"""Contact sync and plan checks read the database once per run, not once per account."""

import asyncio
import json
from collections import Counter
from urllib.parse import parse_qs, urlparse

import httpx
import respx

from app.core.db import user_db
from app.domain import plans
from app.domain.seed_portfolio import link_team_contacts_for_account, sync_team_account_contacts_db

TEAM = "11111111-1111-4111-8111-111111111111"
A1 = "aaaaaaaa-0000-4000-8000-000000000001"
A2 = "aaaaaaaa-0000-4000-8000-000000000002"
A3 = "aaaaaaaa-0000-4000-8000-000000000003"


def _in_values(params: dict, column: str) -> list[str]:
    raw = (params.get(column) or [""])[0]
    return raw[len("in.(") : -1].split(",") if raw.startswith("in.(") else []


def _contact_db(contacts: list[dict], linked: list[str]):
    """Fake PostgREST for the contact tables; records every request and every upsert."""
    seen: Counter = Counter()
    upserts: list[dict] = []

    def handler(request: httpx.Request) -> httpx.Response:
        url = urlparse(str(request.url))
        table = url.path.rsplit("/", 1)[-1]
        params = parse_qs(url.query)
        seen[(request.method, table)] += 1
        if request.method == "POST":
            upserts.append(json.loads(request.content))
            return httpx.Response(201)
        if table == "automatisor_team_account":
            return httpx.Response(200, json=[{"account_id": a} for a in (A1, A2, A3)])
        if table == "contacts":
            if "account_id" in params and params["account_id"][0].startswith("eq."):
                wanted = {params["account_id"][0][3:]}
            else:
                wanted = set(_in_values(params, "account_id"))
            return httpx.Response(200, json=[c for c in contacts if c["account_id"] in wanted])
        if table == "automatisor_team_contact":
            ids = _in_values(params, "contact_id")
            rows = [{"contact_id": c} for c in linked if not ids or c in ids]
            return httpx.Response(200, json=rows)
        return httpx.Response(200, json=[])

    return handler, seen, upserts


CONTACTS = [
    {"id": "c1", "account_id": A1, "department": "Ops", "seniority": "VP", "metadata": {}},
    {"id": "c2", "account_id": A1, "department": None, "seniority": None, "metadata": {"department": "Finance"}},
    {"id": "c3", "account_id": A2, "department": "IT", "seniority": "Manager", "metadata": {}},
    {"id": "c4", "account_id": A3, "department": "Ops", "seniority": "Director", "metadata": {}},
]


def test_team_sync_reads_once_and_links_only_missing():
    handler, seen, upserts = _contact_db(CONTACTS, linked=["c1", "c4"])
    with respx.mock:
        respx.route(host="supabase.test").mock(side_effect=handler)
        asyncio.run(sync_team_account_contacts_db(user_db("t"), TEAM))
    # One read each, not one pair per account.
    assert seen[("GET", "contacts")] == 1
    assert seen[("GET", "automatisor_team_contact")] == 1
    # Same rows the per-account version wrote: missing contacts, right account, same defaults.
    assert [(u["contact_id"], u["account_id"], u["department"], u["seniority"]) for u in upserts] == [
        ("c2", A1, "Finance", "Execution"),
        ("c3", A2, "IT", "Manager"),
    ]
    assert all(u["team_id"] == TEAM and u["metadata"] == {"isTarget": False, "cohorts": 0} for u in upserts)


def test_team_sync_with_nothing_missing_writes_nothing():
    handler, seen, upserts = _contact_db(CONTACTS, linked=["c1", "c2", "c3", "c4"])
    with respx.mock:
        respx.route(host="supabase.test").mock(side_effect=handler)
        asyncio.run(sync_team_account_contacts_db(user_db("t"), TEAM))
    assert upserts == []
    assert sum(seen.values()) == 3  # team accounts, contacts, team contact links


def test_single_account_link_checks_only_that_accounts_contacts():
    handler, _seen, upserts = _contact_db(CONTACTS, linked=["c1"])
    requested: list[str] = []

    def spy(request: httpx.Request) -> httpx.Response:
        requested.append(str(request.url))
        return handler(request)

    with respx.mock:
        respx.route(host="supabase.test").mock(side_effect=spy)
        asyncio.run(link_team_contacts_for_account(user_db("t"), TEAM, A1))
    team_contact_reads = [u for u in requested if "/automatisor_team_contact?select=" in u]
    assert len(team_contact_reads) == 1 and f"account_id=eq.{A1}" in team_contact_reads[0]
    assert [u["contact_id"] for u in upserts] == ["c2"]


def _plan_db():
    seen: Counter = Counter()

    def handler(request: httpx.Request) -> httpx.Response:
        table = urlparse(str(request.url)).path.rsplit("/", 1)[-1]
        seen[table] += 1
        single = "vnd.pgrst.object" in request.headers.get("accept", "")
        rows = {
            "automatisor_team": {"team_id": TEAM, "plan_id": "trial", "plan_overrides": None, "trial_ends_at": None,
                                 "solution": None, "onboarding_complete": True},
            "plans": {"plan_id": "trial", "name": "Trial", "entitlements": {"limits": {"accounts": 1, "facilities": 1}}},
            "automatisor_team_account": {"account_id": A1, "created_at": "2026-01-01T00:00:00Z", "id": 1},
            "automatisor_team_site": {"site_id": "s1", "account_id": A1, "created_at": "2026-01-01T00:00:00Z", "id": 1},
        }
        row = rows.get(table, {})
        return httpx.Response(200, json=row if single else [row])

    return handler, seen


def test_plan_checks_load_once_inside_a_run():
    handler, seen = _plan_db()

    async def run():
        db = user_db("t")
        with plans.plan_cache_scope():
            results = [await plans.load_processing_eligibility(db, TEAM) for _ in range(5)]
            results += await asyncio.gather(*(plans.load_processing_eligibility(db, TEAM) for _ in range(5)))
        return results

    with respx.mock:
        respx.route(host="supabase.test").mock(side_effect=handler)
        results = asyncio.run(run())
    assert seen["plans"] == 1
    assert all(r == results[0] for r in results)
    # Callers get their own copy.
    results[0]["eligibleAccountIds"].add("x")
    assert "x" not in results[1]["eligibleAccountIds"]


def test_plan_checks_are_not_cached_outside_a_run():
    handler, seen = _plan_db()

    async def run():
        db = user_db("t")
        for _ in range(3):
            await plans.load_processing_eligibility(db, TEAM)

    with respx.mock:
        respx.route(host="supabase.test").mock(side_effect=handler)
        asyncio.run(run())
    assert seen["plans"] == 3


def test_plan_cache_expires(monkeypatch):
    handler, seen = _plan_db()
    clock = [1000.0]
    monkeypatch.setattr(plans.time, "monotonic", lambda: clock[0])

    async def run():
        db = user_db("t")
        with plans.plan_cache_scope():
            await plans.load_processing_eligibility(db, TEAM)
            clock[0] += plans.PLAN_CACHE_TTL_SECONDS + 1
            await plans.load_processing_eligibility(db, TEAM)

    with respx.mock:
        respx.route(host="supabase.test").mock(side_effect=handler)
        asyncio.run(run())
    assert seen["plans"] == 2


def test_running_site_that_is_already_complete_gets_marked_done(monkeypatch):
    from app.domain import research_pipeline as rp

    patched: list[tuple] = []
    calls: list[str] = []

    async def fake_pipeline(user, account_id, site_id, team_id, address=None, **_):
        calls.append(site_id)
        return {"complete": {"status": "complete"}, "waiting": {"status": "waiting_for_context"},
                "fresh": {"status": "complete", "fitment": "Yes", "score": 0.9}}[site_id]

    async def fake_patch(user, team_id, account_id, site_id, patch):
        patched.append((site_id, patch))

    async def fake_elig(db, team_id, plan=None):
        return {"applyLimits": False, "eligibleAccountIds": set(), "eligibleSiteIds": set()}

    async def noop(*a, **k):
        return None

    monkeypatch.setattr(rp, "process_site_pipeline", fake_pipeline)
    monkeypatch.setattr(rp, "_patch_site", fake_patch)
    monkeypatch.setattr(rp, "load_processing_eligibility", fake_elig)
    monkeypatch.setattr(rp, "process_pending_account_pipelines", noop)
    monkeypatch.setattr(rp, "is_facility_processing_eligible", lambda *a: True)

    class U:
        db = None

    rows = [{"accountId": A1, "siteId": sid, "preAssessmentStatus": "running"} for sid in ("complete", "waiting", "fresh")]
    asyncio.run(rp.process_running_site_pipelines(U(), TEAM, rows))
    assert sorted(calls) == ["complete", "fresh", "waiting"]
    # Only the row that was already finished is patched here; a fresh run marks itself done,
    # and a row still waiting for research stays running.
    assert patched == [("complete", {"preAssessmentStatus": "done"})]
