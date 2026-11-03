"""Model calls for Discover (chat JSON + web-search JSON). Port of discovery/openai.js and responses.js."""

from __future__ import annotations

import asyncio
import json

from app.ai.openai_client import OpenAIError, create_chat_completion, create_response, default_model, get_assistant_content
from app.core.jsutil import js_str

RETRYABLE = {429, 500, 502, 503, 504}


class _Retryable(Exception):
    pass


async def complete_json(prompt: str, retries: int = 1):
    last: Exception | None = None
    for attempt in range(retries + 1):
        try:
            payload = await create_chat_completion(
                {"model": default_model(), "response_format": {"type": "json_object"}, "messages": [{"role": "user", "content": prompt}]}
            )
            content = get_assistant_content(payload)
            try:
                return json.loads(content)
            except ValueError as err:
                raise _Retryable(f"Model returned non-JSON: {js_str(content)[:200]}") from err
        except (_Retryable, OpenAIError) as err:
            last = err
            retryable = isinstance(err, _Retryable) or getattr(err, "status", None) in RETRYABLE
            if not retryable or attempt >= retries:
                raise
            await asyncio.sleep(1.0 * 2**attempt)
    raise last or RuntimeError("completion failed")


def _collect_text(payload: dict) -> str:
    if isinstance(payload.get("output_text"), str) and payload["output_text"]:
        return payload["output_text"]
    return "".join(
        part.get("text") or "" for item in payload.get("output") or [] if item.get("type") == "message" for part in item.get("content") or []
    )


def _collect_citations(payload: dict) -> list[str]:
    urls: list[str] = []
    for item in payload.get("output") or []:
        if item.get("type") != "message":
            continue
        for part in item.get("content") or []:
            for note in part.get("annotations") or []:
                url = (note or {}).get("url")
                if url and url not in urls:
                    urls.append(url)
    return urls


async def research_json(prompt: str, schema: dict | None = None, schema_name: str = "discovery_research", max_searches: int = 8, retries: int = 1) -> dict:
    body: dict = {"model": default_model(), "input": prompt, "tools": [{"type": "web_search"}], "max_tool_calls": max_searches}
    if schema:
        body["text"] = {"format": {"type": "json_schema", "name": schema_name, "strict": True, "schema": schema}}
    last: Exception | None = None
    for attempt in range(retries + 1):
        try:
            payload = await create_response(body)
            raw = _collect_text(payload)
            if not raw:
                raise RuntimeError("Model returned an empty response")
            data = raw
            if schema:
                try:
                    data = json.loads(raw)
                except ValueError as err:
                    raise _Retryable(f"Model returned non-JSON: {raw[:200]}") from err
            return {"data": data, "citations": _collect_citations(payload), "model": default_model()}
        except (_Retryable, OpenAIError) as err:
            last = err
            retryable = isinstance(err, _Retryable) or getattr(err, "status", None) in RETRYABLE
            if not retryable or attempt >= retries:
                raise
            await asyncio.sleep(1.5 * 2**attempt)
    raise last or RuntimeError("research failed")
