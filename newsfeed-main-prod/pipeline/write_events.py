"""Write fact-checked hits to the event manager's category tables.

One row per company, site and event type, in the table of the event's
category (account_event_business, _finance, _customer, _labor or
_operational). The row has the same shape as an event manager row
(EventRecord in event_manager/schemas/outputs.py):

  account_id, company_name, site_id, event_category, event_type,
  event_type_value, metadata, verified=false

metadata follows the event manager's tub_classifier metadata. Each supporting
article is one entry in metadata.source_values, and each entry also carries
the news feed fields that pipeline/migrate_events.py copies into
automatisor_article_categories:

  article_id, category_name, category_status, category_value,
  category_vendor, category_value_text, validation_flags
"""

import urllib.error
from collections import defaultdict

from queries import EVENTS

from .clients import sb

SOURCE_NAME = "News feed"
EXTRACTION_METHOD = "newsfeed_classifier"

# Category 15 covers several event manager detectors. The kind of software picks one.
SOFTWARE_EVENT = {
    "wms": "WMS age/upgrade history", "tms": "TMS detector", "oms": "OMS detector",
    "lms": "LMS detector", "wcs": "WCS detector", "erp": "ERP detector",
}
SUPPLY_CHAIN_FUNCTIONS = {"supply_chain", "logistics", "distribution", "fulfillment"}


def event_type_for(hit: dict) -> str:
    cfg = EVENTS[hit["event"]]
    if hit["event"] == "WMS age/upgrade history":
        return SOFTWARE_EVENT.get(hit.get("category_value"), "WMS age/upgrade history")
    if hit["event"] == "Operations / supply chain leadership appointment":
        return ("Supply chain leadership appointment detector" if hit.get("category_value") in SUPPLY_CHAIN_FUNCTIONS
                else "Operations leadership appointment detector")
    return cfg["event_types"][0]


def site_for(hit: dict) -> str | None:
    """Account-only events are stored for the company (site_id null), as the event manager does."""
    return hit["article"].get("site_id") if EVENTS[hit["event"]]["scope"] in ("site", "both") else None


def tag_directly(hit: dict) -> bool:
    """True when the hit gets no event row and is tagged straight into automatisor_article_categories:
    a local story (no account), or a business event about a facility on an article with no site.
    account_event_business only takes a row with no site for account-level events (a check rule in
    the database), and a company article found by news search (ingest/from-company.mjs) often names
    a facility we do not have as a site."""
    if not hit["article"].get("account_id"):
        return True
    cfg = EVENTS[hit["event"]]
    return cfg["table"] == "account_event_business" and cfg["scope"] != "account" and not site_for(hit)


def source_value(hit: dict) -> dict:
    art, fc = hit["article"], hit["fact_check"]
    return {
        "source": SOURCE_NAME,
        "source_url": art["article_url"],
        "value": hit["category_value_text"],
        "confidence_score": round(hit["confidence"], 4),
        "fact_check_confidence_score": fc.get("confidence"),
        "supporting_quote": fc.get("supporting_quote"),
        "status": "found",
        "verification_verdict": "confirmed",
        "validation_check": not hit["validation_flags"],
        # News feed fields, copied into automatisor_article_categories by the migration
        "article_id": art["article_id"],
        "published_date": art.get("published_date"),
        "category_name": hit["event"],
        "category_status": hit.get("category_status"),
        "category_value": hit.get("category_value"),
        "category_vendor": hit.get("category_vendor"),
        "category_value_text": hit["category_value_text"],
        "validation_flags": hit["validation_flags"],
    }


def build_records(hits: list[dict]) -> list[tuple[str, dict]]:
    """(table, record) pairs from the supported hits."""
    grouped = defaultdict(list)
    for h in hits:
        if not h["fact_check"]["supported"]:
            continue
        if tag_directly(h):
            continue      # no event row: its tags go straight to the article tags (run.py)
        cfg = EVENTS[h["event"]]
        grouped[(cfg["table"], cfg["category"], h["article"]["account_id"], site_for(h), event_type_for(h))].append(h)
    out = []
    for (table, category, account_id, site_id, event_type), group in grouped.items():
        group.sort(key=lambda h: h["confidence"], reverse=True)
        best = group[0]
        fc_conf = [h["fact_check"].get("confidence") for h in group if h["fact_check"].get("confidence") is not None]
        flags = sorted({f for h in group for f in h["validation_flags"]})
        out.append((table, {
            "account_id": account_id,
            "company_name": best["article"]["company_name"],
            "site_id": site_id,
            "event_category": category,
            "event_type": event_type,
            "event_type_value": best["category_value_text"],
            "verified": False,
            "is_archived": False,
            "metadata": {
                "status": "found",
                "source_name": SOURCE_NAME,
                "sources": [h["article"]["article_url"] for h in group],
                "source_values": [source_value(h) for h in group],
                "detected_value": {"value": best["category_value_text"], "notes": None},
                "confidence_score": round(best["confidence"], 4),
                "validation_flags": flags,
                "error_message": None,
                "web_search_fallback": False,
                "fact_check_blocked": False,
                "fact_check_supported": True,
                "fact_check_confidence": round(max(fc_conf), 4) if fc_conf else None,
                "verification_verdict": "confirmed",
                "extraction_method": EXTRACTION_METHOD,
            },
        }))
    return out


def write(records: list[tuple[str, dict]]) -> list[dict]:
    """Insert the records. Returns [{table, event_id, event_type}]."""
    done = []
    for table, rec in records:
        try:
            row = sb("POST", table, [rec])[0]
        except urllib.error.HTTPError as e:
            # One bad row does not stop the others (their tags would be lost); it is reported.
            print(f"   NOT written: {table} {rec['event_type']} for {rec['company_name']}: {str(e)[:300]}")
            continue
        done.append({"table": table, "event_id": row["event_id"], "event_type": row["event_type"]})
    return done
