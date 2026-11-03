"""Second sweep: the fake database returns realistic rows so routes run their main path."""

import inspect
import json

import httpx
import pytest
import respx
from fastapi.testclient import TestClient

from app.core.endpoint import REGISTRY, camel
from app.main import app
from tests.test_endpoint_sweep import CRASH, SKIP, UUID, value_for

TIER = {"sections": [{"section_title": "Ops", "items": [{"title": "Size", "rows": [{"label": "Building size", "value": "100000", "description": "permit"}]}]}]}
ROW = {
    "id": UUID, "session_id": UUID, "user_id": UUID, "team_id": UUID, "org_id": UUID, "account_id": UUID, "site_id": UUID, "project_id": UUID,
    "icp_id": UUID, "contact_id": UUID, "team_contact_id": UUID, "campaign_id": UUID, "notification_id": UUID, "discovery_id": UUID,
    "account_research_id": UUID, "site_research_id": UUID, "plan_id": "pro", "name": "Pro", "role": "admin",
    "entitlements": {"limits": {"solutions": 5}, "features": {"campaign_department_picker": True}}, "plan_overrides": None, "trial_ends_at": None,
    "solution": {"solutions": [{"key": 1, "name": "Pallet AMR", "description": "d", "goodFit": "g", "badFit": "b"}]}, "updated_at": "2026-01-01T00:00:00Z",
    "created_at": "2026-01-01T00:00:00Z", "note": [{"key": "1", "accountId": UUID, "title": "n"}], "onboarding_complete": True,
    "messages": [{"role": "user", "content": "hi"}, {"role": "assistant", "content": "hello"}], "title": "t", "topic": "Fitment", "archived_at": None,
    "signal": "s", "company_name": "Acme", "account_domain": "acme.com", "linkedin_url": "", "full_address": "1 Main St, Austin, TX 78701",
    "street": "1 Main St", "city": "Austin", "state": "TX", "zip": "78701", "email": "pat@acme.com", "full_name": "Pat Lee", "first_name": "Pat",
    "access_enabled": True, "email_verified": True, "user_verified": True, "signup_policies_ack": True, "department": "C-Suite", "seniority": "C-Suite",
    "metadata": {"preAssessmentStatus": "done", "builder": {"contextAccountId": UUID}}, "segment_name": "Seg", "criteria": "big sites", "fitment": "High",
    "matches": [{"account_id": UUID, "site_id": UUID, "fitment": "High", "score": 0.9, "account_name": "Acme", "facility_address": "1 Main St"}],
    "account_level_context": {"high": TIER}, "site_level_context": {"high": TIER}, "account_report": {}, "site_report": {},
    "account_level_signals": {"1": [{"signal": "Labor", "description": "d", "confidence": "High", "evidenceFields": ["Facility size (sqft)"]}]},
    "account_level_insights": {"1": [{"field": "f", "value": "v"}]},
    "facility_level_signals": {"1": [{"signal": "Labor", "description": "d", "confidence": "High", "evidenceFields": ["Facility size (sqft)"]}]},
    "facility_level_insights": {"1": [{"field": "f", "value": "v"}]}, "solution_fit": {"fitment": "Yes", "score": 0.9},
    "automatisor_account_research": {"id": UUID, "account_level_context": {"high": TIER}, "account_report": {}},
    "automatisor_site_research": {"id": UUID, "site_level_context": {"high": TIER}, "site_report": {}},
    "goal": "Book a demo", "messaging_content": {}, "campaign_sequence": [], "sequence_selection": {"min": 3, "max": 5}, "status": "Active",
    "description": "", "owner_name": "Pat", "icp_fitments": ["High"], "read_at": None, "kind": "chat.shared", "payload": {},
    "slack_signup_channel_id": None, "slack_signup_message_ts": None, "company_domain": "acme.com",
}
MODEL_JSON = json.dumps({
    "fitment": "Yes", "score": 0.8, "signals": [{"signal": "Labor", "description": "d", "evidenceFields": ["Facility size (sqft)"]}],
    "intent": "other", "reply": "hi", "questions": [], "sites": [], "segments": [{"name": "n", "criteria": "c"}],
    "Account": {"strategy": "s", "relevantSignals": [{"signal": "a", "description": "b"}]}, "offerings": [], "goodFit": [], "badFit": [],
})


def handler(request: httpx.Request) -> httpx.Response:
    accept = request.headers.get("accept", "")
    if "/rpc/" in str(request.url):
        return httpx.Response(200, json=[ROW])
    if request.method in ("GET", "HEAD"):
        return httpx.Response(200, json=ROW if "vnd.pgrst.object" in accept else [ROW], headers={"content-range": "0-0/1"})
    return httpx.Response(201, json=ROW if "vnd.pgrst.object" in accept else [ROW])


@pytest.mark.parametrize("ep", [e for e in REGISTRY if e.path not in SKIP], ids=lambda e: e.path)
def test_route_main_path(ep):
    params = list(inspect.signature(ep.fn).parameters.values())[1:]
    body = {camel(p.name): value_for(p.name, p.annotation) for p in params if p.kind not in (p.VAR_KEYWORD, p.VAR_POSITIONAL)}
    for key in ("userText", "query", "criteria", "goal", "accountName", "segmentName", "domain", "email", "companyDomain", "resolved"):
        if key in body:
            body[key] = "acme.com" if "omain" in key else "pat@acme.com" if key == "email" else "test text"
    with respx.mock(assert_all_called=False) as mock:
        mock.get("https://supabase.test/auth/v1/user").mock(return_value=httpx.Response(200, json={"id": UUID, "email": "pat@acme.com"}))
        mock.route(host="supabase.test").mock(side_effect=handler)
        mock.route(host="api.openai.com").mock(
            return_value=httpx.Response(200, json={"choices": [{"message": {"content": MODEL_JSON}}], "output_text": MODEL_JSON, "output": []})
        )
        mock.route(host="places.googleapis.com").mock(return_value=httpx.Response(200, json={"places": []}))
        mock.route(host="slack.com").mock(return_value=httpx.Response(200, json={"ok": True, "channel": "C", "ts": "1"}))
        mock.route(host="research-trigger.test").mock(return_value=httpx.Response(200, json={"started": False, "reason": "recently_run"}))
        mock.route(host="app.asana.com").mock(return_value=httpx.Response(200, json={"data": {"gid": "1"}}))
        with TestClient(app, raise_server_exceptions=False) as client:
            res = client.post(f"/api/v1{ep.path}", json=body, headers={"Authorization": "Bearer t"})
    data = res.json() if res.headers.get("content-type", "").startswith("application/json") else {}
    error = data.get("error", "") if isinstance(data, dict) else ""
    assert not (res.status_code >= 500 and CRASH.search(str(error))), f"{ep.path} -> {res.status_code}: {error}"
