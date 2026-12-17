"""Exa: page text for known links (/contents) and web search with page text (/search).

Port of the Exa proxy in lambda/openai-chat and src/lib/exaClient.js. EXA_API_KEYS may hold
several keys (comma separated); when one is out of credit or rejected, the next is tried.
"""

from __future__ import annotations

import logging
import re

from app.core.config import get_settings
from app.core.db import http_client

log = logging.getLogger(__name__)

# Characters of text kept per page. Enough for a location or services page.
EXA_PAGE_CHARS = 8000

# The key that last worked, kept for this process.
_key_index = 0


class ExaError(Exception):
    def __init__(self, message: str, status: int = 0):
        super().__init__(message)
        self.message = message
        self.status = status


def _key_failed(status: int, text: str) -> bool:
    if status in (401, 402, 403, 429):
        return True
    return 400 <= status < 500 and bool(re.search(r"credit|quota|balance|billing|limit", text, re.I))


async def _post(path: str, body: dict) -> dict:
    global _key_index
    keys = get_settings().exa_key_list
    if not keys:
        raise ExaError("EXA_API_KEYS is not configured on the backend.", 500)
    last_status, last_payload = 0, None
    for tried in range(len(keys)):
        index = (_key_index + tried) % len(keys)
        res = await http_client().post(
            f"https://api.exa.ai/{path}", headers={"x-api-key": keys[index], "Content-Type": "application/json"}, json=body
        )
        last_status = res.status_code
        try:
            last_payload = res.json()
        except ValueError:
            last_payload = None
        if res.status_code < 400:
            _key_index = index
            return last_payload or {}
        if not _key_failed(res.status_code, res.text):
            break
        log.warning("[exa] key %d of %d failed (%d); trying the next one", index + 1, len(keys), res.status_code)
    detail = last_payload.get("error") if isinstance(last_payload, dict) else None
    message = (detail.get("message") if isinstance(detail, dict) else detail) or f"Exa {path} failed ({last_status})"
    raise ExaError(str(message), last_status)


def _pages(payload: dict) -> list[dict]:
    out = []
    for item in (payload or {}).get("results") or []:
        page = {"url": str(item.get("url") or ""), "title": str(item.get("title") or ""), "text": str(item.get("text") or "")}
        if page["url"] and page["text"].strip():
            out.append(page)
    return out


async def exa_contents(urls: list[str], max_characters: int = EXA_PAGE_CHARS) -> list[dict]:
    """Page text for these links. Links Exa cannot read are left out."""
    items = list(dict.fromkeys(u for u in urls or [] if u))
    if not items:
        return []
    return _pages(await _post("contents", {"urls": items, "text": {"maxCharacters": max_characters}}))


async def exa_search(query: str, num_results: int = 5, max_characters: int = EXA_PAGE_CHARS) -> list[dict]:
    """Web search; each result comes with its page text."""
    if not str(query or "").strip():
        return []
    return _pages(
        await _post("search", {"query": query, "type": "auto", "numResults": num_results, "contents": {"text": {"maxCharacters": max_characters}}})
    )
