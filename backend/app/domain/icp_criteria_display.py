"""Display-only criteria cards for ideal facility profiles (column ABM_poc_icp.criteria_display).

Port of frontend/src/lib/icpCriteriaDisplayModel.js and services/icpCriteriaDisplay.js. The
cards are for the UI only; ranking and synthesis always use the criteria text.
"""

from __future__ import annotations

import json
import logging
import re
from typing import Any

from app.ai.openai_client import create_chat_completion, default_model, get_assistant_content
from app.ai.prompts import load_prompt
from app.core.auth import CurrentUser
from app.core.endpoint import endpoint

log = logging.getLogger(__name__)

RULE_KINDS = {"evidence", "primary", "fallback", "exclude"}
MAX_CARDS = 6
_cache: dict[str, dict] = {}


def _slug_id(label: str, index: int) -> str:
    base = re.sub(r"^_|_$", "", re.sub(r"[^a-z0-9]+", "_", str(label or "criteria").lower()))
    return base or f"card_{index}"


def normalize_criteria_display(raw: Any) -> dict | None:
    if not isinstance(raw, dict):
        return None
    cards_in = raw.get("cards") if isinstance(raw.get("cards"), list) else []
    cards = []
    for index, card in enumerate(cards_in[:MAX_CARDS]):
        card = card if isinstance(card, dict) else {}
        label = str(card.get("label") or "").strip()
        value = str(card.get("value") or "").strip()
        if not label or not value:
            continue
        rules = []
        for rule in card.get("rules") if isinstance(card.get("rules"), list) else []:
            rule = rule if isinstance(rule, dict) else {}
            kind = str(rule.get("kind") or "").strip().lower()
            text = str(rule.get("text") or "").strip()
            if kind in RULE_KINDS and text:
                rules.append({"kind": kind, "text": text})
        cards.append(
            {
                "id": str(card.get("id") or "").strip() or _slug_id(label, index),
                "label": label,
                "value": value,
                "detail": str(card.get("detail") or "").strip(),
                "rules": rules,
            }
        )
    return {"cards": cards} if cards else None


def serialize_criteria_display_for_db(raw: Any) -> dict | None:
    return None if raw is None else normalize_criteria_display(raw)


def criteria_display_from_icp_row(row: dict | None) -> dict | None:
    """Column first, then the legacy metadata.criteria_display."""
    r = row or {}
    if r.get("criteriaDisplay"):
        return normalize_criteria_display(r["criteriaDisplay"])
    if r.get("criteria_display") is not None:
        return normalize_criteria_display(r["criteria_display"])
    meta = r.get("metadata") if isinstance(r.get("metadata"), dict) else {}
    return normalize_criteria_display(meta["criteria_display"]) if meta.get("criteria_display") else None


async def format_criteria_display_text(criteria_text: str) -> dict | None:
    criteria = str(criteria_text or "").strip()
    if not criteria:
        return None
    if criteria in _cache:
        return _cache[criteria]
    try:
        prompt = load_prompt("icp/criteria-display.md").replace("{{CRITERIA}}", criteria)
        payload = await create_chat_completion(
            {"model": default_model(), "response_format": {"type": "json_object"}, "messages": [{"role": "user", "content": prompt}]}
        )
        text = get_assistant_content(payload)
        normalized = normalize_criteria_display(json.loads(text))
    except Exception as err:  # noqa: BLE001
        log.warning("[icp] criteria display failed: %s", err)
        return None
    if normalized:
        if len(_cache) > 500:
            _cache.clear()
        _cache[criteria] = normalized
    return normalized


@endpoint("icp")
async def format_criteria_display(user: CurrentUser, criteria: str = "") -> dict | None:
    """Turn long criteria rubric text into UI cards. None when it could not be done."""
    return await format_criteria_display_text(criteria)
