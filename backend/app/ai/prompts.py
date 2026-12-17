"""Prompt templates (moved from frontend/src/prompts)."""

from functools import lru_cache
from pathlib import Path

PROMPTS_DIR = Path(__file__).resolve().parent.parent / "prompts"


@lru_cache
def load_prompt(name: str) -> str:
    """`name` is the path under app/prompts, e.g. 'fitment/fitment.md' or 'icp/rank.md'."""
    return (PROMPTS_DIR / name).read_text(encoding="utf-8")
