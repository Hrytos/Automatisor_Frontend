"""The 19 news feed events, grouped by the event table they are written to.

    from queries import EVENTS, events_for, SPEC

EVENTS      every event by category_name, with its table and category added
events_for  the events that can run for one article: a site article uses the
            site rubrics, an account article the account rubrics
SPEC        the lists the prompts use, from spec.json. The live category table is
            automatisor_category_spec (named automatisor_category_spec_v2 until 2026-12-03).
"""

import json
from pathlib import Path

from . import business_queries, customer_queries, finance_queries, labor_queries, operational_queries

GROUPS = [business_queries, finance_queries, customer_queries, labor_queries, operational_queries]

SPEC = json.loads((Path(__file__).parent / "spec.json").read_text())

# Each event gets its allowed lists from spec.json: data_type, allowed_values,
# status_values and vendor_values.
EVENTS = {
    name: {**SPEC[name], **cfg, "name": name, "table": group.TABLE, "category": group.CATEGORY}
    for group in GROUPS
    for name, cfg in group.EVENTS.items()
}

assert len(EVENTS) == 19, len(EVENTS)
assert set(EVENTS) == set(SPEC), set(EVENTS) ^ set(SPEC)


def events_for(is_site_article: bool) -> dict[str, list[dict]]:
    """The events that can run for one article, grouped by event category.

    A site article runs all 19 events: the site rubric when the event has one,
    else the account rubric (the same choice the migration made). An account
    article runs every event with an account rubric, so site size and operation
    type, which are site-only, do not run for it.
    """
    groups: dict[str, list[dict]] = {}
    for cfg in EVENTS.values():
        rubric = (cfg.get("site_rubric") or cfg.get("account_rubric")) if is_site_article else cfg.get("account_rubric")
        if rubric:
            groups.setdefault(cfg["category"], []).append({**cfg, "rubric": rubric})
    return groups


def by_key(key: str) -> dict:
    """Look up an event by its short key, such as "automation"."""
    for cfg in EVENTS.values():
        if cfg["key"] == key:
            return cfg
    raise KeyError(key)
