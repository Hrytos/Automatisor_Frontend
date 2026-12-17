"""Copy news feed events from the event tables into automatisor_article_categories.

    python3 -I pipeline/migrate_events.py                  # dry run: every news feed event
    python3 -I pipeline/migrate_events.py --since 2026-11-18
    python3 -I pipeline/migrate_events.py --write

Reads the rows that run.py wrote (metadata.extraction_method = "newsfeed_classifier")
from the five account_event_* tables. Each entry in metadata.source_values is one
article and becomes one row:

  article_id, spec_id, account_id, site_id, company_name, category_name, sub_type_category,
  category_status, category_value, category_vendor, category_value_text,
  confidence_score

account_id, site_id and company_name come from the article row, as in the
backfill. The row is upserted on the fact (article_id, spec_id, sub_type_category,
category_value, site_id), so a rerun replaces it, and the v2 spec_id is added to automatisor_global_articles.category_ids.

Two checks, then the v2 shape:
  1. The classifier's answer must fit the lists it was given in queries/spec.json
     (status and value).
  2. It is turned into the v2 shape (pipeline/to_v2.py): spec_id, the v2
     category_name, sub_type_category and category_value, as in
     automatisor_category_spec. For a few categories the model reads the v2
     value from the evidence sentence (for example the name of the company bought).
  3. The v2 tag must fit automatisor_category_spec (sub type, value, level). For automation
     and software the value is the vendor, so a new vendor goes in the v2 allowed_values only.
A row that fails a check is not written. Fix the event, or add the new vendor or
kind to the spec, then run again.

No model call is needed: the classifier already filled the fields. For older
event manager rows, which do not have these fields, see legacy/ and README.md.
"""

import argparse
import json
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))

from pipeline.clients import in_list, sb, sb_all  # noqa: E402
from queries import SPEC  # noqa: E402
from pipeline.to_v2 import ask_all, to_v2, v2_spec  # noqa: E402
from pipeline.write_events import source_value  # noqa: E402

TABLES = ["account_event_business", "account_event_finance", "account_event_customer",
          "account_event_labor", "account_event_operational"]
OUT = HERE.parent / "output"
# One row per article and fact (sql/article-categories-fact-key.sql): an article can hold
# several facts of one category, for example a WMS and a TMS.
FACT_KEY = ("article_id", "spec_id", "sub_type_category", "category_value", "site_id")


def events(event_ids=None, since=None) -> list[dict]:
    rows = []
    for t in TABLES:
        q = f"{t}?select=event_id,event_type,metadata,created_at&metadata->>extraction_method=eq.newsfeed_classifier"
        if event_ids:
            q += "&event_id=" + in_list(event_ids)
        if since:
            q += f"&created_at=gte.{since}"
        rows += [{**r, "table": t} for r in sb_all(q)]
    return rows


def problems(row: dict, sp: dict) -> list[str]:
    out, v = [], row["category_value"]
    if row["category_status"] not in (sp.get("status_values") or []):
        out.append(f"status {row['category_status']!r}")
    if v is not None and sp["data_type"] == "enum" and v not in sp["allowed_values"]:
        out.append(f"value {v!r}")
    if v is not None and sp["data_type"] == "number" and not str(v).isdigit():
        out.append(f"number {v!r}")
    if not sp.get("vendor_values") and row["category_vendor"]:
        out.append("vendor set for a category with no vendor")
    return out


def migrate(event_ids=None, since=None, write=False, hits=None) -> dict:
    """hits: supported hits of local stories (no account, so no event row). They are tagged
    the same way, straight from the hit. With hits and no event_ids, no event table is read."""
    spec = SPEC  # the lists the classifier was given (queries/spec.json)
    evs = events(event_ids, since) if event_ids or not hits else []
    entries = [(e, sv) for e in evs for sv in (e["metadata"].get("source_values") or []) if sv.get("article_id")]
    entries += [({"event_id": None}, source_value(h)) for h in hits or []]
    art_ids = sorted({sv["article_id"] for _, sv in entries})
    arts = {}
    for i in range(0, len(art_ids), 100):
        for a in sb("GET", "automatisor_global_articles?select=article_id,account_id,site_id,company_name,category_ids"
                           "&article_id=" + in_list(art_ids[i:i + 100])):
            arts[a["article_id"]] = a

    rows, rejected = {}, []
    for e, sv in entries:
        a = arts.get(sv["article_id"])
        sp = spec.get(sv.get("category_name"))
        if not a or not sp:
            rejected.append({"event_id": e["event_id"], "article_id": sv["article_id"], "problems": ["article or category not found"]})
            continue
        row = {
            "article_id": a["article_id"], "account_id": a["account_id"],
            "site_id": a["site_id"], "company_name": a["company_name"], "category_name": sv["category_name"],
            "category_status": sv.get("category_status"), "category_value": sv.get("category_value"),
            "category_vendor": sv.get("category_vendor"), "category_value_text": sv.get("category_value_text") or sv.get("value"),
            "confidence_score": round(min(max(float(sv.get("confidence_score") or 0), 0), 1), 2),
        }
        p = problems(row, sp)
        if p:
            rejected.append({"event_id": e["event_id"], "article_id": a["article_id"], "category": sv["category_name"], "problems": p})
            continue
        key = (row["article_id"], row["category_name"], row["category_value"], row["category_vendor"])
        if key not in rows or row["confidence_score"] > rows[key]["confidence_score"]:
            rows[key] = row   # one row per article and fact: keep the strongest

    # The v2 shape: spec_id, the v2 category_name, sub_type_category and category_value.
    by_sub = v2_spec()
    tags = [{**r, "key": f"{r['article_id']}|{r['category_name']}|{r['category_value']}|{r['category_vendor']}"}
            for r in rows.values()]
    answers = ask_all(tags)
    out = {}
    for tag in tags:
        new, p = to_v2(tag, answers, by_sub)
        if p:
            rejected.append({"article_id": tag["article_id"], "category": tag["category_name"], "problems": p})
            continue
        row = {**{k: v for k, v in tag.items() if k != "key"}, **new}
        out.setdefault(tuple(row.get(k) for k in FACT_KEY), row)
    rows = list(out.values())

    print(f"events: {len(evs)} | local hits: {len(hits or [])} | article entries: {len(entries)} | rows: {len(rows)} | rejected: {len(rejected)}")
    for r in rejected:
        print(f"  rejected {r['article_id'][:8]} {r.get('category', '')}: {', '.join(r['problems'])}")

    written = []
    if write and rows:
        written = sb("POST", "automatisor_article_categories?on_conflict=" + ",".join(FACT_KEY), rows,
                     prefer="resolution=merge-duplicates,return=representation")
        for r in rows:
            ids = arts[r["article_id"]]["category_ids"] or []
            if r["spec_id"] not in ids:
                ids = sorted(ids + [r["spec_id"]])
                arts[r["article_id"]]["category_ids"] = ids
                sb("PATCH", f"automatisor_global_articles?article_id=eq.{r['article_id']}",
                   {"category_ids": ids, "updated_at": "now()"}, prefer="return=minimal")
        print(f"written: {len(written)}")

    OUT.mkdir(exist_ok=True)
    f = OUT / f"migrate-{time.strftime('%Y%m%d-%H%M%S')}.json"
    f.write_text(json.dumps({"rows": rows, "rejected": rejected,
                             "written": [w["article_category_id"] for w in written]}, indent=1, default=str))
    print(f"saved {f.relative_to(HERE.parent)}")
    return {"rows": rows, "rejected": rejected, "written": written}


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--event-ids", nargs="*")
    p.add_argument("--since")
    p.add_argument("--write", action="store_true")
    a = p.parse_args()
    migrate(a.event_ids, a.since, a.write)
