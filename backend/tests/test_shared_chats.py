"""Shared (collaborative) Ask chats: the turn queue, the owner fallback, feedback, and card lookups."""

import asyncio
import json

import httpx
import pytest
import respx

from app.core.db import user_db
from app.core.errors import AppError
from app.domain import ask_chat, chats, lookups

SESSION = "22222222-2222-4222-8222-222222222222"
TEAM = "11111111-1111-4111-8111-111111111111"


class FakeUser:
    token = "t"

    @property
    def db(self):
        # Built per use, like a real request: other tests close the shared HTTP client when they finish.
        return user_db("t")


@pytest.fixture
def shared(monkeypatch):
    """Fake the collaborative SQL functions and the model; record what the flow did."""
    state = {"appended": [], "claims": [], "progress": [], "replies": [], "read": 0}

    async def append_shared(user, session_id, messages=None, ask_context=None):
        state["appended"].append({"messages": messages, "ask_context": ask_context})
        return {"messages": [m for a in state["appended"] for m in a["messages"]], "title": "T"}

    async def claim_turn(user, session_id):
        script = state["claims"].pop(0)
        return script(state) if callable(script) else script

    async def read_shared(user, session_id):
        state["read"] += 1
        return {"messages": [{"role": "user", "content": "q"}, {"role": "assistant", "content": "a"}], "title": "T"}

    async def assistant_reply(user, team_id, topic, account_id, context_scope, signal_meta, user_text, icp_pass, icp_site_ids, prior):
        state["replies"].append({"team_id": team_id, "user_text": user_text, "prior": prior})
        return f"answer to {user_text}", "initial"

    async def no_sleep(_):
        return None

    monkeypatch.setattr(ask_chat, "append_shared", append_shared)
    monkeypatch.setattr(ask_chat, "claim_turn", claim_turn)
    monkeypatch.setattr(ask_chat, "read_shared", read_shared)
    monkeypatch.setattr(ask_chat, "_assistant_reply", assistant_reply)
    monkeypatch.setattr(ask_chat, "report_progress", lambda **p: state["progress"].append(p))
    monkeypatch.setattr(ask_chat.asyncio, "sleep", no_sleep)
    return state


def _my_question_id(state):
    return state["appended"][0]["messages"][0]["id"]


def _send(**kw):
    args = {"team_id": TEAM, "session_id": SESSION, "topic": "Fitment", "user_text": "Why a fit?", "account_id": "A1",
            "context_scope": "S1", "signal_meta": {"fitment": "Yes"}}
    args.update(kw)
    return asyncio.run(ask_chat.send_message(FakeUser(), **args))


def test_waits_for_someone_elses_question_then_answers_mine(shared):
    shared["claims"] = [
        {"status": "waiting", "author_name": "Pat Lee"},
        lambda s: {"status": "claimed", "question_id": _my_question_id(s), "content": "Why a fit?", "history": [{"role": "user", "content": "earlier"}]},
    ]
    result = _send()

    question = shared["appended"][0]
    assert question["messages"][0]["role"] == "user" and question["messages"][0]["pending"] is True
    assert question["ask_context"] == {"contextScope": "S1", "signalMeta": {"fitment": "Yes"}}
    assert {"queueNote": "Waiting for Pat Lee's question…"} in shared["progress"]
    assert shared["progress"][-1] == {"queueNote": ""}
    # The model sees the queue's history, not a browser-supplied one, and the chat's team.
    assert shared["replies"] == [{"team_id": TEAM, "user_text": "Why a fit?", "prior": [{"role": "user", "content": "earlier"}]}]
    answer = shared["appended"][1]["messages"][0]
    assert answer["role"] == "assistant" and answer["reply_to"] == _my_question_id(shared)
    assert result["reply"] == "answer to Why a fit?" and result["title"] == "T"


def test_answers_an_earlier_question_first_when_it_is_claimed(shared):
    shared["claims"] = [
        {"status": "claimed", "question_id": "someone-elses", "content": "Their question", "history": []},
        lambda s: {"status": "claimed", "question_id": _my_question_id(s), "content": "Why a fit?", "history": []},
    ]
    result = _send()
    assert [r["user_text"] for r in shared["replies"]] == ["Their question", "Why a fit?"]
    assert [a["messages"][0].get("reply_to") for a in shared["appended"][1:]] == ["someone-elses", _my_question_id(shared)]
    assert result["reply"] == "answer to Why a fit?"


def test_already_answered_returns_the_chat_without_calling_the_model(shared):
    shared["claims"] = [{"status": "idle"}]
    result = _send()
    assert shared["replies"] == [] and shared["read"] == 1
    assert result["reply"] == "" and len(result["messages"]) == 2


def test_busy_chat_gives_up_after_the_wait_limit(shared, monkeypatch):
    monkeypatch.setattr(ask_chat, "MAX_TURN_WAITS", 3)
    shared["claims"] = [{"status": "waiting", "author_name": ""}] * 3
    with pytest.raises(AppError, match="This chat is busy"):
        _send()
    assert {"queueNote": "Waiting for someone's question…"} in shared["progress"]


def test_falls_back_to_the_owner_path_without_the_collaborative_sql(monkeypatch):
    async def unavailable(*a, **k):
        raise AppError(chats.COLLABORATIVE_UNAVAILABLE, code=chats.COLLABORATIVE_UNAVAILABLE)

    owner_calls = []

    async def chat_owner(user, team_id):
        return "owner"

    async def get_owned_session_row(owner, session_id):
        return {"messages": [{"role": "user", "content": "hi"}, {"role": "assistant", "content": "hello"}]}

    async def assistant_reply(user, team_id, topic, account_id, context_scope, signal_meta, user_text, icp_pass, icp_site_ids, prior):
        owner_calls.append(prior)
        return "owner reply", "follow_up"

    async def append_messages_db(owner, session_id, new_messages):
        return {"messages": new_messages, "title": None}

    monkeypatch.setattr(ask_chat, "append_shared", unavailable)
    monkeypatch.setattr(ask_chat, "chat_owner", chat_owner)
    monkeypatch.setattr(ask_chat, "get_owned_session_row", get_owned_session_row)
    monkeypatch.setattr(ask_chat, "_assistant_reply", assistant_reply)
    monkeypatch.setattr(ask_chat, "append_messages_db", append_messages_db)
    result = _send()
    assert result["reply"] == "owner reply"
    assert owner_calls == [[{"role": "user", "content": "hi"}, {"role": "assistant", "content": "hello"}]]


def test_other_errors_are_not_swallowed(monkeypatch):
    async def denied(*a, **k):
        raise AppError("Chat session not found or access denied")

    monkeypatch.setattr(ask_chat, "append_shared", denied)
    with pytest.raises(AppError, match="access denied"):
        _send()


def _rpc_mock(responses: dict):
    calls = []

    def handler(request: httpx.Request) -> httpx.Response:
        fn = str(request.url).rsplit("/rpc/", 1)[-1].split("?")[0]
        calls.append((fn, json.loads(request.content or b"{}")))
        status, body = responses[fn]
        return httpx.Response(status, json=body)

    return handler, calls


# The shape PostgREST really returns for a function that is not installed.
MISSING_FN = {
    "code": "PGRST202",
    "details": "Searched for the function public.append_chat_messages with parameters p_ask_context, p_messages, p_session_id",
    "hint": None,
    "message": "Could not find the function public.append_chat_messages(p_ask_context, p_messages, p_session_id) in the schema cache",
}


def test_append_shared_reports_missing_sql_with_a_code():
    handler, calls = _rpc_mock({"append_chat_messages": (404, MISSING_FN)})
    with respx.mock:
        respx.route(host="supabase.test").mock(side_effect=handler)
        with pytest.raises(AppError) as err:
            asyncio.run(chats.append_shared(FakeUser(), SESSION, [{"role": "user", "content": "x"}]))
    assert err.value.code == chats.COLLABORATIVE_UNAVAILABLE
    assert calls[0][1] == {"p_session_id": SESSION, "p_messages": [{"role": "user", "content": "x"}], "p_ask_context": None}


def test_append_shared_hides_session_meta_rows():
    body = {"messages": [{"role": "__session_meta"}, {"role": "user", "content": "x", "author_name": "Pat"}], "title": "T"}
    handler, _ = _rpc_mock({"append_chat_messages": (200, body)})
    with respx.mock:
        respx.route(host="supabase.test").mock(side_effect=handler)
        out = asyncio.run(chats.append_shared(FakeUser(), SESSION, []))
    assert [m["role"] for m in out["messages"]] == [m["role"] for m in chats.public_chat_messages(body["messages"])]


def test_feedback_uses_the_shared_function_when_installed():
    handler, calls = _rpc_mock({"set_chat_message_feedback": (200, [{"role": "assistant", "content": "a", "feedback": "up"}])})
    with respx.mock:
        respx.route(host="supabase.test").mock(side_effect=handler)
        out = asyncio.run(chats.set_feedback(FakeUser(), TEAM, SESSION, 0, "up"))
    assert calls == [("set_chat_message_feedback", {"p_session_id": SESSION, "p_message_index": 0, "p_feedback": "up"})]
    assert out[0]["feedback"] == "up"


def test_remove_participant_calls_the_sql_function():
    handler, calls = _rpc_mock({"remove_chat_participant": (200, None)})
    with respx.mock:
        respx.route(host="supabase.test").mock(side_effect=handler)
        asyncio.run(chats.remove_participant(FakeUser(), SESSION, "u1"))
    assert calls == [("remove_chat_participant", {"p_session_id": SESSION, "p_user_id": "u1"})]


A1 = "aaaaaaaa-0000-4000-8000-000000000001"
S1 = "bbbbbbbb-0000-4000-8000-000000000001"
S2 = "bbbbbbbb-0000-4000-8000-000000000002"


def test_portfolio_summary_names_the_account_on_each_address():
    def handler(request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        if "/automatisor_team_site" in url:
            return httpx.Response(200, json=[{"site_id": S1}, {"site_id": S2}], headers={"content-range": "0-1/7"})
        if "/account_sites" in url:
            return httpx.Response(200, json=[
                {"site_id": S1, "account_id": A1, "full_address": "1 Main St, Austin, TX"},
                {"site_id": S2, "account_id": "", "full_address": "9 Oak Ave, Dallas, TX"},
            ])
        if "/accounts" in url:
            return httpx.Response(200, json=[{"account_id": A1, "company_name": "Acme Foods"}])
        return httpx.Response(200, json=[])

    with respx.mock:
        respx.route(host="supabase.test").mock(side_effect=handler)
        out = asyncio.run(lookups.portfolio_summary(FakeUser(), TEAM, 3))
    assert out == {"total": 7, "addresses": ["Acme Foods · 1 Main St, Austin, TX", "9 Oak Ave, Dallas, TX"]}


def test_format_address_line_matches_the_card():
    assert lookups.format_address_line("Acme", "1 Main St") == "Acme · 1 Main St"
    assert lookups.format_address_line("", "1 Main St") == "1 Main St"
    assert lookups.format_address_line("Acme", "") == "Acme"
