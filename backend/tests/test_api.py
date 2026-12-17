"""HTTP-level tests. Supabase, OpenAI, Slack and AWS are all mocked."""

import ast
import hashlib
import hmac
import importlib
import json
import pkgutil
import time
from pathlib import Path
from urllib.parse import urlencode

import httpx
import pytest
import respx
from fastapi.testclient import TestClient

import app.domain as domain_pkg
from app.ai import openai_client
from app.core.config import get_settings
from app.main import app

SUPA = "https://supabase.test"
USER = {"id": "11111111-1111-4111-8111-111111111111", "email": "pat@acme.com"}
AUTH = {"Authorization": "Bearer user-jwt"}


@pytest.fixture
def client():
    with TestClient(app) as c:
        yield c


def mock_auth(router):
    router.get(f"{SUPA}/auth/v1/user").mock(return_value=httpx.Response(200, json=USER))


def test_every_domain_module_imports_and_lazy_imports_resolve():
    for mod in pkgutil.walk_packages(domain_pkg.__path__, prefix="app.domain."):
        importlib.import_module(mod.name)
    missing = []
    for path in Path("app").rglob("*.py"):
        for node in ast.walk(ast.parse(path.read_text())):
            if isinstance(node, ast.ImportFrom) and node.module and node.module.startswith("app.") and node.col_offset > 0:
                module = importlib.import_module(node.module)
                missing += [f"{path}: {node.module}.{a.name}" for a in node.names if not hasattr(module, a.name)]
    assert not missing


def test_routes_are_unique_and_prefixed():
    paths = list(app.openapi()["paths"])
    assert all(p.startswith("/api/v1/") for p in paths)
    assert len(paths) == len(set(paths))
    assert len(paths) > 150


def test_health(client):
    assert client.get("/api/v1/health").json() == {"ok": True}


def test_auth_required(client):
    res = client.post("/api/v1/notes/list-notes", json={"teamId": "t"})
    assert res.status_code == 401
    assert res.json() == {"error": "Not signed in."}


@respx.mock
def test_bad_token_rejected(client):
    respx.get(f"{SUPA}/auth/v1/user").mock(return_value=httpx.Response(401, json={"msg": "bad jwt"}))
    res = client.post("/api/v1/notes/list-notes", json={"teamId": "t"}, headers={"Authorization": "Bearer nope"})
    assert res.status_code == 401


@respx.mock
def test_user_query_carries_caller_jwt_and_filters(client):
    mock_auth(respx)
    route = respx.get(f"{SUPA}/rest/v1/automatisor_team").mock(
        return_value=httpx.Response(200, json={"note": [{"key": "1", "accountId": "acc", "title": "t"}, {"key": "2", "accountId": "other"}]})
    )
    res = client.post("/api/v1/notes/list-notes", json={"teamId": "team-1", "accountId": "acc"}, headers={**AUTH, "X-Forwarded-For": "203.0.113.9"})
    assert res.status_code == 200, res.text
    assert res.json() == [{"key": "1", "accountId": "acc", "title": "t"}]
    request = route.calls.last.request
    assert request.headers["authorization"] == "Bearer user-jwt"
    assert request.headers["apikey"] == "anon-test"
    assert request.headers["x-forwarded-for"] == "203.0.113.9"
    assert request.url.params["team_id"] == "eq.team-1"


@respx.mock
def test_database_errors_become_json(client):
    mock_auth(respx)
    respx.get(f"{SUPA}/rest/v1/automatisor_org").mock(
        return_value=httpx.Response(400, json={"message": "permission denied", "code": "42501", "details": None, "hint": None})
    )
    res = client.post("/api/v1/workspace/list-orgs-for-super-admin", json={}, headers=AUTH)
    assert res.status_code == 400
    assert res.json()["error"] == "permission denied"


@respx.mock
def test_plan_limit_is_403_not_402(client):
    mock_auth(respx)
    respx.get(f"{SUPA}/rest/v1/automatisor_team").mock(
        return_value=httpx.Response(200, json={"team_id": "t", "plan_id": "trial", "plan_overrides": None, "trial_ends_at": None, "solution": None})
    )
    respx.get(f"{SUPA}/rest/v1/plans").mock(return_value=httpx.Response(200, json={"plan_id": "trial", "name": "Trial", "entitlements": {"limits": {"solutions": 1}}}))
    respx.get(f"{SUPA}/rest/v1/automatisor_team_account").mock(return_value=httpx.Response(200, json=[]))
    respx.get(f"{SUPA}/rest/v1/automatisor_team_site").mock(return_value=httpx.Response(200, json=[]))
    res = client.post("/api/v1/solution/save-team-solutions", json={"teamId": "t", "solutions": [{"key": 1}, {"key": 2}]}, headers=AUTH)
    assert res.status_code == 403
    assert res.json()["code"] == "PLAN_LIMIT"
    assert "allows 1 solution" in res.json()["error"]


@respx.mock
def test_background_job_runs_and_reports(client):
    mock_auth(respx)
    respx.get(f"{SUPA}/rest/v1/automatisor_team").mock(return_value=httpx.Response(200, json={"note": []}))
    started = client.post("/api/v1/notes/list-notes", json={"teamId": "t", "accountId": "a", "__job": True}, headers=AUTH)
    job_id = started.json()["jobId"]
    for _ in range(50):
        job = client.get(f"/api/v1/jobs/{job_id}", headers=AUTH).json()
        if job["status"] != "running":
            break
        time.sleep(0.02)
    assert job["status"] == "succeeded"
    assert job["result"] == []
    assert client.get("/api/v1/jobs/unknown-id", headers=AUTH).json()["status"] == "unknown"


def _slack_post(client, payload: dict, secret="slack-secret", ts=None):
    body = urlencode({"payload": json.dumps(payload)}).encode()
    ts = str(ts or int(time.time()))
    sig = "v0=" + hmac.new(secret.encode(), f"v0:{ts}:".encode() + body, hashlib.sha256).hexdigest()
    return client.post(
        "/api/v1/webhooks/slack",
        content=body,
        headers={"Content-Type": "application/x-www-form-urlencoded", "X-Slack-Request-Timestamp": ts, "X-Slack-Signature": sig},
    )


def test_slack_signature_checked(client):
    assert _slack_post(client, {"type": "url_verification", "challenge": "c"}, secret="wrong").status_code == 401
    assert _slack_post(client, {"type": "url_verification", "challenge": "c"}, ts=int(time.time()) - 3600).status_code == 401
    ok = _slack_post(client, {"type": "url_verification", "challenge": "c"})
    assert ok.json() == {"challenge": "c"}
    assert _slack_post(client, {"type": "block_actions", "actions": [{"action_id": "other"}]}).json() == {}


@respx.mock
def test_research_trigger_forwards_to_lambda(client):
    mock_auth(respx)
    lam = respx.post("https://research-trigger.test/").mock(return_value=httpx.Response(200, json={"started": True, "jobId": "job-1"}))
    res = client.post("/api/v1/research/trigger-run", json={"teamId": "t", "accountId": "a", "siteId": "s"}, headers=AUTH)
    assert res.status_code == 200, res.text
    assert res.json() == {"started": True, "jobId": "job-1"}
    sent = lam.calls.last.request
    assert sent.headers["authorization"] == "Bearer user-jwt"
    assert json.loads(sent.content) == {"teamId": "t", "accountId": "a", "siteId": "s"}


@respx.mock
def test_research_trigger_passes_lambda_refusal(client):
    mock_auth(respx)
    respx.post("https://research-trigger.test/").mock(return_value=httpx.Response(403, json={"error": "Not allowed to request research for this team."}))
    res = client.post("/api/v1/research/trigger-run", json={"teamId": "t", "accountId": "a"}, headers=AUTH)
    assert res.status_code == 403
    assert res.json()["error"] == "Not allowed to request research for this team."


@respx.mock
async def test_openai_rate_limit_pauses_calls(monkeypatch):
    openai_client._state.paused_until = 0
    openai_client._state.credits_exhausted = False
    respx.post(openai_client.OPENAI_CHAT_URL).mock(return_value=httpx.Response(429, json={"error": {"message": "Rate limit reached", "code": "rate_limit_exceeded"}}))
    with pytest.raises(openai_client.OpenAIError) as err:
        await openai_client.create_chat_completion({"model": "m", "messages": []})
    assert err.value.status == 429
    assert openai_client.is_openai_paused()
    openai_client._state.paused_until = 0


@respx.mock
async def test_openai_sends_server_key():
    openai_client._state.paused_until = 0
    route = respx.post(openai_client.OPENAI_CHAT_URL).mock(return_value=httpx.Response(200, json={"choices": [{"message": {"content": "{}"}}]}))
    payload = await openai_client.create_chat_completion({"model": "m", "messages": []})
    assert openai_client.get_assistant_content(payload) == "{}"
    assert route.calls.last.request.headers["authorization"] == "Bearer sk-test"


def test_prompts_are_bundled():
    from app.ai.prompts import PROMPTS_DIR

    names = {p.relative_to(PROMPTS_DIR).as_posix() for p in PROMPTS_DIR.rglob("*.md")}
    for required in ["fitment/fitment.md", "icp/rank.md", "onboarding/find-offerings.md", "discovery/relevance.md", "ask/rulebook.md"]:
        assert required in names


def test_settings_defaults():
    assert get_settings().openai_model
