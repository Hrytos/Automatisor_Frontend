"""Small helpers that reproduce JavaScript string/JSON behaviour the ported prompts depend on."""

from __future__ import annotations

import json
import math
import re
from typing import Any

_WORD_START = re.compile(r"\b\w", re.ASCII)


def js_str(value: Any) -> str:
    """`String(value)` for JSON-like values."""
    if value is None:
        return "null"
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, float):
        if math.isnan(value):
            return "NaN"
        if math.isinf(value):
            return "Infinity" if value > 0 else "-Infinity"
        return str(int(value)) if value.is_integer() else repr(value)
    if isinstance(value, list):
        return ",".join("" if v is None else js_str(v) for v in value)
    if isinstance(value, dict):
        return "[object Object]"
    return str(value)


def text(value: Any) -> str:
    """`value == null ? '' : String(value).trim()`."""
    return "" if value is None else js_str(value).strip()


def js_json(value: Any, indent: int | None = None) -> str:
    """`JSON.stringify(value[, null, indent])`."""
    if indent:
        return json.dumps(value, ensure_ascii=False, indent=indent)
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def title_words(value: str) -> str:
    """`.replace(/\\b\\w/g, c => c.toUpperCase())`."""
    return _WORD_START.sub(lambda m: m.group(0).upper(), value)


def js_number(value: Any) -> float:
    """`Number(value)` (NaN when not numeric)."""
    if value is None:
        return 0.0
    if isinstance(value, bool):
        return float(value)
    if isinstance(value, (int, float)):
        return float(value)
    if isinstance(value, str):
        s = value.strip()
        if not s:
            return 0.0
        try:
            return float(s)
        except ValueError:
            return math.nan
    return math.nan


def truthy(value: Any) -> bool:
    """JavaScript truthiness: {} and [] are true; '', 0, NaN, None, False are false."""
    if value is None or value is False:
        return False
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        return value != 0 and not (isinstance(value, float) and math.isnan(value))
    if isinstance(value, str):
        return value != ""
    return True
