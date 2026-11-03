"""OpenAI calls for every pipeline. Port of frontend/src/lib/{openaiClient,openAiSlot,openAiRateLimit}.js.

Bodies are sent as-is to /v1/chat/completions or /v1/responses, so each ported pipeline
keeps the exact request it used to send through the Lambda proxy. The key never leaves
the server.
"""

from __future__ import annotations

import asyncio
import logging
import re
import time
from typing import Any

from app.core.config import get_settings
from app.core.db import http_client

log = logging.getLogger(__name__)

OPENAI_CHAT_URL = "https://api.openai.com/v1/chat/completions"
OPENAI_RESPONSES_URL = "https://api.openai.com/v1/responses"
DEFAULT_PAUSE_SECONDS = 60
CREDITS_EXHAUSTED_PAUSE_SECONDS = 24 * 60 * 60
REASONING_MODELS = re.compile(r"^(gpt-5|o1|o3|o4)", re.I)


def default_model() -> str:
    return get_settings().openai_model


class OpenAIError(Exception):
    def __init__(self, message: str, status: int | None = None, code: str | None = None, retryable: bool = False):
        super().__init__(message)
        self.message = message
        self.status = status
        self.code = code
        self.retryable = retryable


class _RateState:
    paused_until = 0.0
    credits_exhausted = False


_state = _RateState()
_slots: asyncio.Semaphore | None = None
MAX_IN_FLIGHT = 6


def _semaphore() -> asyncio.Semaphore:
    global _slots
    if _slots is None:
        _slots = asyncio.Semaphore(MAX_IN_FLIGHT)
    return _slots


def is_openai_credits_exhausted() -> bool:
    return _state.credits_exhausted


def paused_seconds() -> float:
    return max(0.0, _state.paused_until - time.monotonic())


def is_openai_paused() -> bool:
    return _state.credits_exhausted or paused_seconds() > 0


def _note_error(err: OpenAIError) -> bool:
    """Returns True when the error pauses all calls (quota or 429)."""
    msg = err.message or ""
    if err.status == 402 or err.code == "insufficient_quota" or re.search(
        r"insufficient_quota|exceeded your current quota|billing hard limit|credit balance is too low|out of credits|quota exceeded", msg, re.I
    ):
        _state.credits_exhausted = True
        _state.paused_until = time.monotonic() + CREDITS_EXHAUSTED_PAUSE_SECONDS
        return True
    if err.status == 429:
        if not _state.credits_exhausted:
            _state.paused_until = max(_state.paused_until, time.monotonic() + DEFAULT_PAUSE_SECONDS)
        return True
    return False


async def _wait_if_paused() -> None:
    if _state.credits_exhausted:
        return
    wait = paused_seconds()
    if wait > 0:
        await asyncio.sleep(wait)


def _retryable(status: int, message: str) -> bool:
    if status in (429, 502, 503, 504):
        return True
    return bool(re.search(r"rate limit|overloaded|temporarily unavailable|timeout", message or "", re.I))


async def _request(url: str, body: dict, label: str) -> dict:
    key = get_settings().openai_api_key
    if not key:
        raise OpenAIError("OPENAI_API_KEY is not configured on the backend", 500)
    res = await http_client().post(
        url,
        headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json"},
        json=body,
        timeout=180.0,
    )
    try:
        payload = res.json()
    except ValueError:
        payload = {}
    if res.status_code >= 400:
        error = payload.get("error") if isinstance(payload, dict) else None
        message = (error or {}).get("message") or f"{label} request failed ({res.status_code})"
        code = (error or {}).get("code") or (error or {}).get("type")
        status = 402 if code == "insufficient_quota" else res.status_code
        raise OpenAIError(message, status, code, _retryable(res.status_code, message) and status != 402)
    return payload


# Production went through the Lambda with one retry after 4s; keep that.
async def _with_retry(url: str, body: dict, label: str, retries: int = 1, base_delay: float = 4.0) -> dict:
    await _wait_if_paused()
    last: OpenAIError | None = None
    for attempt in range(retries + 1):
        try:
            async with _semaphore():
                await _wait_if_paused()
                return await _request(url, body, label)
        except OpenAIError as err:
            last = err
            if _note_error(err):
                raise
            if not err.retryable or attempt >= retries:
                raise
            await asyncio.sleep(base_delay * 2**attempt)
    raise last or OpenAIError(f"{label} failed")


async def create_chat_completion(body: dict) -> dict:
    """POST /v1/chat/completions with the body the pipeline built."""
    if is_openai_credits_exhausted():
        raise OpenAIError("OpenAI credits are exhausted. Add billing credits to resume AI processing.", 402)
    if is_openai_paused():
        raise OpenAIError("OpenAI rate limit — backing off before retrying.", 429, retryable=True)
    try:
        return await _with_retry(OPENAI_CHAT_URL, body, "OpenAI chat")
    except OpenAIError as err:
        if is_openai_credits_exhausted():
            raise OpenAIError("OpenAI credits are exhausted. Add billing credits to resume AI processing.", 402) from err
        if err.status in (503, 429):
            raise OpenAIError("OpenAI is temporarily overloaded. Wait a moment and try again.", err.status) from err
        raise


async def create_response(body: dict) -> dict:
    """POST /v1/responses (web_search steps)."""
    return await _with_retry(OPENAI_RESPONSES_URL, body, "OpenAI responses")


def get_assistant_content(payload: Any) -> str:
    try:
        return payload["choices"][0]["message"]["content"] or ""
    except (KeyError, IndexError, TypeError):
        return ""
