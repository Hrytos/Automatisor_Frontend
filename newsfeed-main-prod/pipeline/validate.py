"""Check each hit's status and value against the lists the classifier was given.

The lists are in queries/spec.json: the kinds, statuses and values the prompts ask for. The
database's category table is automatisor_category_spec (the v2 design; it was named
automatisor_category_spec_v2 until 2026-12-03, when the first table was dropped). The vendor is not checked here: it is checked against the v2 list (allowed_values)
when the tag is written (pipeline/to_v2.py, check). A hit that breaks a list is still written to
the event table, with the problem in metadata.validation_flags, so it can be reviewed. The
migration (pipeline/migrate_events.py) refuses such a row.
"""

from queries import SPEC


def problems(hit: dict, spec: dict) -> list[str]:
    sp = spec[hit["event"]]
    out, v = [], hit.get("category_value")
    if hit.get("category_status") not in (sp.get("status_values") or []):
        out.append(f"status not allowed: {hit.get('category_status')!r}")
    if v is not None and sp["data_type"] == "enum" and v not in (sp.get("allowed_values") or []):
        out.append(f"value not allowed: {v!r}")
    if v is not None and sp["data_type"] == "number" and not str(v).isdigit():
        out.append(f"value is not a number: {v!r}")
    return out


def validate(hits: list[dict]) -> list[dict]:
    return [{**h, "validation_flags": problems(h, SPEC)} for h in hits]
