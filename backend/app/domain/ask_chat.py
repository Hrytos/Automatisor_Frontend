"""Ask Automatisor replies. Port of sendAskMessage and the prompt builders in
frontend/src/services/askAutomatisorChat.js (session open/list stays in the browser)."""

from __future__ import annotations

import asyncio
import json
import uuid
from datetime import datetime, timezone
from functools import lru_cache
from pathlib import Path

from app.ai.openai_client import create_chat_completion, default_model, get_assistant_content
from app.ai.prompts import load_prompt
from app.core.auth import CurrentUser
from app.core.jobs import report_progress
from app.core.endpoint import endpoint
from app.core.errors import AppError
from app.core.jsutil import js_str
from app.domain.ask_context import get_ask_context
from app.domain.ask_research import get_facilities_ask_context, get_icp_ask_context
from app.domain.chats import (
    COLLABORATIVE_UNAVAILABLE,
    T as CHAT_TOPIC,
    append_messages_db,
    append_shared,
    chat_owner,
    claim_turn,
    get_owned_session_row,
    public_chat_messages,
    read_shared,
)
from app.domain.icp import icp_match_site_id
from app.domain.research_fields import SCOPE_LABEL, serialize_context_tier
from app.domain.team import get_solution

MAX_HISTORY = 20


@lru_cache
def shapes() -> dict:
    return json.loads((Path(__file__).resolve().parent.parent / "data" / "ask_shapes.json").read_text())


def is_icp_topic(topic) -> bool:
    return topic in (CHAT_TOPIC["ICP"], CHAT_TOPIC["FACILITY_ICP"])


def is_facility_report_topic(topic) -> bool:
    return topic == CHAT_TOPIC["FACILITY_REPORT"]


def is_facilities_portfolio_topic(topic) -> bool:
    return topic == CHAT_TOPIC["FACILITIES"]


def is_reply_draft_topic(topic) -> bool:
    return topic == CHAT_TOPIC["REPLY_DRAFT"]


def system_message(topic, system_prompt: str) -> str:
    """The Ask rulebook forbids writing outreach, so the reply-draft chat uses its own prompt alone."""
    if is_reply_draft_topic(topic):
        return system_prompt.strip()
    return f"{load_prompt('ask/rulebook.md').strip()}\n\n---\n\n{system_prompt.strip()}"


def is_messaging_topic(topic) -> bool:
    return topic in (CHAT_TOPIC["MESSAGING_SIGNALS"], CHAT_TOPIC["MESSAGING_STRATEGY"])


def is_segment_wide_icp_ask(topic, signal_meta) -> bool:
    if topic != "icp":
        return False
    meta = signal_meta or {}
    return not js_str(meta.get("siteIdFilter") or "").strip() and not js_str(meta.get("accountIdFilter") or "").strip()


def _single_facility_icp(signal_meta, icp_context) -> bool:
    if js_str((signal_meta or {}).get("siteIdFilter") or "").strip():
        return True
    return ((icp_context or {}).get("facilityCount") or 0) == 1


def build_session_task(signal_meta: dict | None, topic, icp_context: dict | None, icp_pass: str = "initial") -> str:
    meta = signal_meta or {}
    verdict = meta.get("fitmentVerdict")
    if verdict:
        return "\n".join(
            [
                f"Explain why this facility's fitment decision is **{verdict}**.",
                "",
                "That verdict is the decision of record and the user already sees it on screen. Explain and support it — do not re-decide it.",
                "",
                '- Never state or imply the opposite verdict. If it is **No**, do not open with "Yes" or call the site a promising fit.',
                "- Lead with the verdict, then give the evidence that drives it.",
                "- Genuine counter-evidence is still worth surfacing — frame it as a caveat or something to validate, never as a competing conclusion.",
                '- Never say the verdict was "recorded", "stored", or "given to you". Answer as though it is your own assessment.',
                "",
                "<bad>## Summary\nYes — promising fit.\n\n## Details\n- Large site with labour pressure and many long caveats…</bad>",
                "",
                "\n".join(
                    [
                        "<good>## Summary",
                        "Not a strong fit for this offering — live-unload / cross-dock flow limits pallet-handling value, though capital spend leaves room for a scoped conversation.",
                        "",
                        "## Details",
                        "- **Ops:** Live-unload / cross-dock posture, not stored-pallet automation",
                        "- **Labour:** Real pressure, but bottleneck is dwell/yard flow",
                        "- **Watch:** 2025 racking install shows capital appetite for a narrower play</good>",
                    ]
                ),
            ]
        )
    if is_messaging_topic(topic):
        return "\n".join(
            [
                "Explain the reasoning behind the messaging shown on screen — why these signals were selected for this department, or why this strategy follows from them.",
                "",
                "Ground every claim in the research and the selected signals. Do **not** produce a fitment verdict, and do not write outreach copy.",
            ]
        )
    if topic in (CHAT_TOPIC["ICP"], CHAT_TOPIC["FACILITY_ICP"]):
        rollup = meta.get("segmentFitment") or "Medium"
        segment_name = js_str(meta.get("segmentName") or "this segment").strip()
        if _single_facility_icp(meta, icp_context):
            return "\n".join(
                [
                    f"Explain why **this facility** fits the ideal facility profile **{segment_name}** against the criteria on screen. Fit on screen is **{rollup}**.",
                    "",
                    "This is a **single-facility** review. Write about one site only.",
                    "",
                    '- Do **not** use a "## Facilities" section, facility subheadings, or plural phrasing ("these facilities", "facilities in this segment").',
                    "- The verdict on screen is the decision of record — explain and support it; do not re-score.",
                    "- Map evidence to the profile criteria (shifts, ground-level pick, sq ft, case volume, MHE, workflow, headcount, etc.).",
                    "- Use account-level context only when it supports a claim about **this** site.",
                    "- Where a criterion lacks evidence, say so briefly under a **Gaps** bullet in Details — do not invent support.",
                    "- Do not answer solution fitment (Yes/No/Maybe) unless the user explicitly asks.",
                ]
            )
        if icp_pass == "incremental":
            count = len(meta.get("icpSiteIds") or []) or (icp_context or {}).get("facilityCount") or 0
            return "\n".join(
                [
                    f"Explain why **{count} newly matched {'facility' if count == 1 else 'facilities'}** in this ideal facility profile were recommended against the criteria.",
                    "",
                    "This is an **incremental** update — facilities already explained earlier in this session are in the conversation history. Do **not** repeat them.",
                    "",
                    "- Add only the new facility block(s) under **## Facilities** (or a brief **## Overview** update first if the segment count changed).",
                    "- Each new facility gets its own `### Account — address` heading with **Fit: {High|Medium|Low}**.",
                    "- Map evidence to profile criteria; use **Gaps** where evidence is missing.",
                    "- Do not re-score verdicts on screen; explain and support them.",
                ]
            )
        return "\n".join(
            [
                f"Explain why the facilities in this ideal facility profile were recommended against the profile criteria. Rollup fitment on screen is **{rollup}**.",
                "",
                "Each facility block includes its own fit (High / Medium / Low). Those per-facility verdicts are the decision of record — explain and support them, do not re-score.",
                "",
                "- Map evidence to the profile criteria dimensions (shifts, ground-level pick, sq ft, case volume, MHE, workflow, headcount, etc.).",
                "- Use account-level context only when it supports a facility-level claim; do not blur site and account facts.",
                "- Where a criterion lacks evidence, say so briefly under a **Gaps** bullet — do not invent support.",
                "- Do not answer solution fitment (Yes/No/Maybe) unless the user explicitly asks.",
            ]
        )
    return "\n".join(
        [
            "Explain the specific signal named above and lay out the evidence behind it: what it is, what the research shows, and why it matters commercially.",
            "",
            'Do **not** turn this into a fitment assessment. Do not answer "is this a good fit", do not give a Yes/No/Maybe verdict, and do not recommend whether to pursue the account — unless the user explicitly asks. Stay on this one signal.',
        ]
    )


def _serialize_context(ctx: dict | None) -> dict:
    c = ctx or {}
    if c.get("preSerialized"):
        return {"high": c.get("high") or "(none)", "all": c.get("all") or "(none)"}
    return {"high": serialize_context_tier(c.get("high")) or "(none)", "all": serialize_context_tier(c.get("all")) or "(none)"}


NO_SOLUTION = (
    "No solution description is on file. Do not claim the site is or is not a fit for a specific offering — answer only what the research supports, "
    "and say that the offering has not been defined."
)
NO_SOLUTION_PORTFOLIO = (
    "No solution description is on file. Do not claim a site is or is not a fit for a specific offering — answer only what the research supports, "
    "and say that the offering has not been defined."
)


def build_facilities_portfolio_system_prompt(facility_research: str, solution) -> str:
    sol = js_str(solution).strip() if solution else ""
    return (
        load_prompt("ask/facilities.md")
        .replace("{{FACILITY_RESEARCH}}", facility_research or "No facilities are in this portfolio yet.")
        .replace("{{SOLUTION}}", sol or NO_SOLUTION_PORTFOLIO)
    )


# How much research a facility chat answers from. One facility prompt for all levels; a level
# other than full adds its note and its own evidence (micro: the warehouse check only, e.g. on
# Discover before this team's research is done). Mirrors frontend RESEARCH_LEVEL.
RESEARCH_LEVEL_FULL = "full"
LEVEL_NOTES = {"micro": "facility-levels/micro.md"}

MICRO_NO_ANSWER_START = (
    "So far I only have basic information about this site, and it does not answer this question. "
    "Automatisor only shares information verified from trusted sources, so this needs a deep research."
)
MICRO_NO_ANSWER_END = {
    "slot_free": "Do you want to start it? It uses one research slot.",
    "no_slot": "All of your plan's research slots are in use. Upgrade your plan to research this site.",
    "queued": "Your research request for this site is in the queue because your plan's research limit is reached. Upgrade your plan to get the answer.",
    "running": "Deep research on this site is running now. Ask again when it is ready.",
}


def micro_no_answer(state: str | None = None) -> str:
    return f"{MICRO_NO_ANSWER_START} {MICRO_NO_ANSWER_END.get(state or '', MICRO_NO_ANSWER_END['slot_free'])}"


def _level_note(signal_meta: dict | None) -> str | None:
    name = LEVEL_NOTES.get(str((signal_meta or {}).get("researchLevel") or RESEARCH_LEVEL_FULL))
    return load_prompt(name) if name else None


def _serialize_level_evidence(evidence) -> str:
    ev = evidence if isinstance(evidence, dict) else {}
    tags = [t for t in ev.get("tags") or [] if t] if isinstance(ev.get("tags"), list) else []
    return "\n".join(
        [
            f"- Company: {js_str(ev.get('company') or '').strip() or 'Not stated'}",
            f"- Address: {js_str(ev.get('address') or '').strip() or 'Not stated'}",
            f"- Tags: {', '.join(map(str, tags)) if tags else 'None'}",
            f"- What the check found: {js_str(ev.get('text') or '').strip() or 'Nothing stated.'}",
        ]
    )


def build_facility_system_prompt(ctx: dict | None, signal_meta: dict | None, solution) -> str:
    meta = signal_meta or {}
    level_note = _level_note(meta)
    s = (
        {"high": _serialize_level_evidence(meta.get("levelEvidence")), "all": "None at this research level."}
        if level_note
        else _serialize_context(ctx or {})
    )
    label = meta.get("facilityAddress") or meta.get("description") or meta.get("signal") or "This facility"
    user_context = (js_str(solution).strip() if solution else "") or "(empty — no solution/role on file. Apply EMPTY USER CONTEXT HANDLING for context-dependent questions.)"
    return (
        load_prompt("ask/facility.md")
        .replace("{{CONTEXT_HIGH}}", s["high"])
        .replace("{{CONTEXT_ALL}}", s["all"])
        .replace("{{USER_CONTEXT}}", user_context)
        .replace("{{FACILITY_LABEL}}", label)
        .replace(
            "{{RESEARCH_LEVEL}}",
            f"\n{level_note.replace('{{MICRO_NO_ANSWER}}', micro_no_answer(meta.get('researchState'))).strip()}\n" if level_note else "",
        )
    )


async def build_facility_report_prompt(user: CurrentUser, team_id: str, account_id, context_scope, signal_meta: dict | None) -> str:
    """The full level loads the team's research report; a lower level (micro) answers only from the
    evidence it was given, so other teams' research never leaks in. The solution loads at every level."""
    if _level_note(signal_meta):
        return build_facility_system_prompt(None, signal_meta, await _solution_or_empty(user, team_id))
    ctx, solution = await asyncio.gather(get_ask_context(user.db, team_id, account_id, context_scope), _solution_or_empty(user, team_id))
    return build_facility_system_prompt(ctx, signal_meta, solution)


def build_icp_system_prompt(icp_context: dict, signal_meta: dict, topic, icp_pass: str = "follow_up", is_first_reply: bool = False) -> str:
    sh = shapes()
    single = _single_facility_icp(signal_meta, icp_context)
    shape = sh["FOLLOW_UP_SHAPE"]
    if icp_pass == "incremental":
        shape = sh["ICP_INCREMENTAL_REPLY_SHAPE"]
    elif icp_pass == "initial" or is_first_reply:
        shape = sh["ICP_SINGLE_FACILITY_FIRST_REPLY_SHAPE"] if single else sh["ICP_FIRST_REPLY_SHAPE"]
    task = (
        "Answer the user's follow-up question using the profile criteria and facility evidence. Stay concise and commercially useful."
        if icp_pass == "follow_up"
        else build_session_task(signal_meta, topic, icp_context, "incremental" if icp_pass == "incremental" else "initial")
    )
    return (
        load_prompt("icp/ask.md")
        .replace("{{SEGMENT_NAME}}", icp_context["segmentName"])
        .replace("{{SEGMENT_FITMENT}}", icp_context["segmentFitment"])
        .replace("{{ICP_CRITERIA}}", icp_context["criteria"])
        .replace("{{FACILITY_EVIDENCE}}", icp_context["facilityEvidence"])
        .replace("{{SESSION_TASK}}", task)
        .replace("{{RESPONSE_SHAPE}}", shape)
    )


def build_signal_system_prompt(ctx: dict, signal_meta: dict | None, scope, solution, topic, is_first_reply: bool) -> str:
    s = _serialize_context(ctx)
    meta = signal_meta or {}
    focus = f"{meta['signal']}{' — ' + js_str(meta['description']) if meta.get('description') else ''}" if meta.get("signal") else "General inquiry"
    return (
        load_prompt("ask/automatisor.md")
        .replace("{{CONTEXT_HIGH}}", s["high"])
        .replace("{{CONTEXT_ALL}}", s["all"])
        .replace("{{FOCUS_SIGNAL}}", js_str(focus))
        .replace("{{SCOPE_LABEL}}", js_str(SCOPE_LABEL.get(scope, scope)))
        .replace("{{SOLUTION}}", js_str(solution) if solution else NO_SOLUTION)
        .replace("{{SESSION_TASK}}", build_session_task(meta, topic, None))
        .replace("{{RESPONSE_SHAPE}}", shapes()["FIRST_REPLY_SHAPE"] if is_first_reply else shapes()["FOLLOW_UP_SHAPE"])
    )


async def _solution_or_empty(user: CurrentUser, team_id: str) -> str:
    try:
        return await get_solution(user, team_id)
    except Exception:  # noqa: BLE001
        return ""


async def _system_prompt(
    user: CurrentUser, team_id: str, topic, account_id, context_scope, signal_meta: dict | None,
    meta: dict, user_text: str, is_first: bool, effective_pass: str,
) -> str:
    """Prompt for one Ask reply. Shared by the owner path and the shared-chat path."""
    db = user.db
    if is_reply_draft_topic(topic):
        from app.domain.nylas.campaign import acting_user_id
        from app.domain.reply_draft import build_reply_draft_prompt, is_reply_draft_request

        # Each new reply in the person's chat gets the full "why this draft" answer.
        system_prompt = await build_reply_draft_prompt(
            await acting_user_id(user), team_id, account_id, signal_meta, is_first or is_reply_draft_request(user_text)
        )
    elif is_facilities_portfolio_topic(topic):
        research, solution = await asyncio.gather(get_facilities_ask_context(db, team_id, user_text), _solution_or_empty(user, team_id))
        system_prompt = build_facilities_portfolio_system_prompt(research, solution)
    elif is_facility_report_topic(topic):
        system_prompt = await build_facility_report_prompt(user, team_id, account_id, context_scope, signal_meta)
    elif is_icp_topic(topic):
        icp_ctx = await get_icp_ask_context(
            db, team_id, meta.get("icpCriteria"), meta.get("segmentName"), meta.get("segmentFitment"), meta.get("matches"),
            meta.get("accountIdFilter"), meta.get("siteIdFilter"), meta.get("siteIdsInclude"),
        )
        pass_for_prompt = "incremental" if effective_pass == "incremental" else "initial" if (is_first or effective_pass == "initial") else "follow_up"
        system_prompt = build_icp_system_prompt(icp_ctx, meta, topic, pass_for_prompt, pass_for_prompt == "initial")
    else:
        ctx, solution = await asyncio.gather(get_ask_context(db, team_id, account_id, context_scope), _solution_or_empty(user, team_id))
        system_prompt = build_signal_system_prompt(ctx, signal_meta, context_scope, solution, topic, is_first)

    return system_prompt


async def _assistant_reply(
    user: CurrentUser, team_id: str, topic, account_id, context_scope, signal_meta: dict | None,
    user_text: str, icp_pass: str | None, icp_site_ids: list | None, prior: list,
) -> tuple[str, str]:
    """(reply, effective ICP pass) for a question, given the chat so far."""
    is_first = not any(m.get("role") == "assistant" for m in prior)
    effective_pass = icp_pass or ("initial" if is_first else "follow_up")
    meta = dict(signal_meta or {})
    if isinstance(icp_site_ids, list) and icp_site_ids:
        meta["icpSiteIds"] = icp_site_ids
        meta["siteIdsInclude"] = icp_site_ids
    system_prompt = await _system_prompt(user, team_id, topic, account_id, context_scope, signal_meta, meta, user_text, is_first, effective_pass)
    api_messages = [
        {"role": "system", "content": system_message(topic, system_prompt)},
        *({"role": m["role"], "content": m["content"]} for m in prior[-MAX_HISTORY:] if m.get("role") in ("user", "assistant") and m.get("content")),
        {"role": "user", "content": user_text},
    ]
    reply = get_assistant_content(await create_chat_completion({"model": default_model(), "messages": api_messages}))
    if not reply:
        raise AppError("OpenAI returned an empty response", 502)
    return reply, effective_pass


WAIT_FOR_TURN_SECONDS = 1.5
MAX_TURN_WAITS = 40


def _iso_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


async def _send_shared_message(
    user: CurrentUser, team_id: str, session_id: str, account_id, context_scope, topic, signal_meta: dict | None,
    user_text: str, icp_pass: str | None, icp_site_ids: list | None,
) -> dict:
    """Shared chats answer one question at a time.

    The question is saved first, then answered when it reaches the front of the queue. While
    someone else's question is being answered, the job progress says whose
    (the browser shows it as "Waiting for <name>'s question…").
    """
    question_id = str(uuid.uuid4())
    ask_context = {"contextScope": context_scope or None, "signalMeta": signal_meta or None} if (context_scope or signal_meta) else None
    await append_shared(
        user, session_id, [{"id": question_id, "role": "user", "content": user_text, "pending": True, "created_at": _iso_now()}], ask_context,
    )

    for _ in range(MAX_TURN_WAITS):
        claim = await claim_turn(user, session_id)
        if claim.get("status") == "waiting":
            report_progress(queueNote=f"Waiting for {claim.get('author_name') or 'someone'}'s question…")
            await asyncio.sleep(WAIT_FOR_TURN_SECONDS)
            continue
        if claim.get("status") != "claimed":
            # Someone else already answered everything, including this question.
            report_progress(queueNote="")
            current = await read_shared(user, session_id)
            return {"reply": "", "messages": public_chat_messages(current.get("messages")), "title": current.get("title") or None}

        report_progress(queueNote="")
        history = claim.get("history") if isinstance(claim.get("history"), list) else []
        reply, _ = await _assistant_reply(
            user, team_id, topic, account_id, context_scope, signal_meta, claim.get("content") or user_text, icp_pass, icp_site_ids, history,
        )
        saved = await append_shared(
            user, session_id,
            [{"id": str(uuid.uuid4()), "role": "assistant", "content": reply, "reply_to": claim.get("question_id"), "created_at": _iso_now()}],
        )
        if claim.get("question_id") == question_id:
            return {"reply": reply, "messages": saved["messages"], "title": saved["title"]}

    raise AppError("This chat is busy. Try again in a moment.")


@endpoint("ask")
async def send_message(
    user: CurrentUser,
    team_id: str,
    session_id: str | None = None,
    account_id: str | None = None,
    context_scope=None,
    topic: str | None = None,
    signal_meta: dict | None = None,
    user_text: str = "",
    icp_pass: str | None = None,
    icp_site_ids: list | None = None,
    history: list | None = None,
) -> dict:
    """Build the system prompt from research, ask the model, save both turns.

    A saved chat goes through the shared-chat queue first (anyone the chat was shared with can
    ask). Without the collaborative SQL, or for an unsaved chat, it is the single-owner path.
    """
    if session_id:
        try:
            return await _send_shared_message(
                user, team_id, session_id, account_id, context_scope, topic, signal_meta, user_text, icp_pass, icp_site_ids,
            )
        except AppError as err:
            if err.code != COLLABORATIVE_UNAVAILABLE:
                raise
    owner = await chat_owner(user, team_id) if session_id else None
    if session_id:
        row = await get_owned_session_row(owner, session_id)
        if not row:
            raise AppError("Chat session not found or access denied")
        if row.get("archived_at"):
            raise AppError("This conversation is archived and read-only.")
        prior = public_chat_messages(row.get("messages"))
    else:
        prior = [m for m in history or [] if m.get("role") in ("user", "assistant")]
    is_first = not any(m.get("role") == "assistant" for m in prior)
    reply, effective_pass = await _assistant_reply(
        user, team_id, topic, account_id, context_scope, signal_meta, user_text, icp_pass, icp_site_ids, prior,
    )

    now = datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
    stamped = [s for s in icp_site_ids or [] if s] if isinstance(icp_site_ids, list) else []
    if is_icp_topic(topic) and is_segment_wide_icp_ask(topic, signal_meta) and not stamped and (effective_pass == "initial" or is_first):
        stamped = [sid for sid in (icp_match_site_id(m) for m in (signal_meta or {}).get("matches") or []) if sid]
    msg_meta = (
        {"icp_site_ids": stamped, "icp_pass": "incremental" if effective_pass == "incremental" else "initial"}
        if is_icp_topic(topic) and is_segment_wide_icp_ask(topic, signal_meta) and stamped
        else None
    )
    new_messages = [
        {"role": "user", "content": user_text, "created_at": now, **({"metadata": msg_meta} if msg_meta else {})},
        {"role": "assistant", "content": reply, "created_at": now, **({"metadata": msg_meta} if msg_meta else {})},
    ]
    if not session_id:
        return {"reply": reply, "messages": [*prior, *new_messages], "title": None}
    saved = await append_messages_db(owner, session_id, new_messages)
    return {"reply": reply, "messages": saved["messages"], "title": saved["title"]}
