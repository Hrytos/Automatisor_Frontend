"""Call every generated route with mocked services and fail on Python crashes.

Supabase answers every read with an empty list (single-row reads with a stub row),
writes with one stub row, OpenAI with "{}", Places with nothing. Endpoints may refuse the
input (4xx) or report missing data; they must not raise TypeError/KeyError/NameError & co.
"""

import inspect
import re

import httpx
import pytest
import respx
from fastapi.testclient import TestClient

from app.core.endpoint import REGISTRY, camel
from app.main import app

UUID = "00000000-0000-4000-8000-000000000000"
CRASH = re.compile(r"(TypeError|KeyError|NameError|AttributeError|UnboundLocalError|IndexError|ValueError|unexpected keyword|object has no attribute|not subscriptable|not iterable|missing \d+ required)", re.I)
SKIP = {"/ai/chat-completion", "/ai/response"}  # super-admin passthrough, covered by unit tests


def value_for(name: str, annotation) -> object:
    text = str(annotation)
    if "list" in text:
        return []
    if "dict" in text:
        return {}
    if "bool" in text:
        return False
    if "int" in text:
        return 0
    return UUID


def supabase_handler(request: httpx.Request) -> httpx.Response:
    accept = request.headers.get("accept", "")
    if request.method in ("GET", "HEAD"):
        if "vnd.pgrst.object" in accept:
            return httpx.Response(200, json={"team_id": UUID, "plan_id": "trial", "name": "Trial", "entitlements": {}, "note": [], "solution": None,
                                             "metadata": {}, "matches": [], "icp_id": UUID, "user_id": UUID, "email": "pat@acme.com", "access_enabled": False})
        return httpx.Response(200, json=[], headers={"content-range": "0-0/0"})
    if "/rpc/" in str(request.url):
        return httpx.Response(200, json=None)
    row = {"id": UUID, "session_id": UUID, "project_id": UUID, "site_id": UUID, "account_id": UUID, "discovery_id": UUID}
    # Like PostgREST: a single-object Accept header gets an object back.
    return httpx.Response(201, json=row if "vnd.pgrst.object" in accept else [row])


@pytest.mark.parametrize("ep", [e for e in REGISTRY if e.path not in SKIP], ids=lambda e: e.path)
def test_route_does_not_crash(ep):
    params = list(inspect.signature(ep.fn).parameters.values())[1:]
    body = {camel(p.name): value_for(p.name, p.annotation) for p in params if p.kind not in (p.VAR_KEYWORD, p.VAR_POSITIONAL)}
    with respx.mock(assert_all_called=False) as mock:
        mock.get("https://supabase.test/auth/v1/user").mock(return_value=httpx.Response(200, json={"id": UUID, "email": "pat@acme.com"}))
        mock.route(host="supabase.test").mock(side_effect=supabase_handler)
        mock.route(host="api.openai.com").mock(return_value=httpx.Response(200, json={"choices": [{"message": {"content": "{}"}}], "output_text": "{}"}))
        mock.route(host="places.googleapis.com").mock(return_value=httpx.Response(200, json={"places": []}))
        mock.route(host="slack.com").mock(return_value=httpx.Response(200, json={"ok": True}))
        mock.route(host="research-trigger.test").mock(return_value=httpx.Response(200, json={"started": False, "reason": "recently_run"}))
        mock.route(host="app.asana.com").mock(return_value=httpx.Response(200, json={"data": {"gid": "1"}}))
        with TestClient(app, raise_server_exceptions=False) as client:
            res = client.post(f"/api/v1{ep.path}", json=body, headers={"Authorization": "Bearer t"})
    error = res.json().get("error", "") if res.headers.get("content-type", "").startswith("application/json") and isinstance(res.json(), dict) else ""
    assert not (res.status_code >= 500 and CRASH.search(str(error))), f"{ep.path} -> {res.status_code}: {error}"
