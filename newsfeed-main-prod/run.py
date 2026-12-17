"""Run the news feed event pipeline over a group of articles.

    python3 -I run.py                                   # new articles, dry run
    python3 -I run.py --limit 20                        # the 20 newest new articles
    python3 -I run.py --article-ids <uuid> <uuid>       # these articles
    python3 -I run.py --account <account_id> --since 2026-11-01
    python3 -I run.py --write                           # also write the event tables
    python3 -I run.py --write --migrate                 # and copy into automatisor_article_categories

Steps:
  1. Select articles from automatisor_global_articles (default: Visited is not true; output/processed.jsonl
     is only a log of what was done). An article whose event rows a stopped run already wrote
     (found in the event tables, so no local file is needed) is not classified again: its tags
     are copied and it gets Visited = true.
     Then find duplicates first (dedupe.py, pipeline/duplicates.py): is each article a copy of
     a story we already have, or the main article? Copies are stored in the duplicates column
     and get Visited = true, but no title, tags or events: they leave the run here.
     Only main articles (and articles with no copy) go on.
  2. Load the article text (saved Exa cache, then Exa).
  3. Title and summary (prompts/title_summary.md) for articles with no summary.
     An article that is not about the company is skipped.
     Then, with --write, the facility (before classifying, so site events land on the right site):
     review_articles.py deletes property pages and finds the one facility the story is about,
     with Google's full address; link_sites.py makes sure that facility is in account_sites and
     its company in accounts (an existing one is reused, else they are created). The articles
     are read again, with their account_id and site_id. A story with a city and state but no
     zip and no site gets the zip of that city (pipeline/city_zip.py), so Market Watch can place it.
  4. Classify in batches of 15 articles per company and site, once per event
     category (prompts/classify_system.md, prompts/classify_batch.md, queries/). The events are the
     system message (cached by OpenAI), reasoning effort low.
  5. Fact check the hits against their article, all hits of one article in one call (prompts/fact_check.md).
  6. Check status and value against the classifier's lists (queries/spec.json). The vendor is
     checked against automatisor_category_spec when tagged (step 8).
  7. Write the supported hits to account_event_<category> (only with --write).
     A local story (no account_id, from ingest/from-zip.mjs) has no event row.
  8. Copy them into automatisor_article_categories, in the v2 shape of
     automatisor_category_spec (pipeline/to_v2.py; only with --migrate).
     The hits of local stories are tagged here directly, with the same checks.
With --write, every article of the run gets Visited = true as the very last step, after the
tags are copied (step 8). Market Watch shows only articles with Visited = true, so a story does not
appear, or change, while it is being processed. If the run stops after step 7 (a database or network
error, or the process is stopped), its articles stay hidden. To finish them:
    python3 -I run.py --resume output/run-<time>.json --write --migrate
It copies the tags of the event rows already written (step 8 can run twice safely) and sets Visited.

Every run saves output/run-<time>.json with all hits, including the blocked ones.
"""

import argparse
import json
import subprocess
import sys
import time
from collections import Counter
from datetime import date, timedelta
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

from pipeline import articles as art_step  # noqa: E402
from dedupe import dedupe  # noqa: E402
from pipeline.classify import classify  # noqa: E402
from pipeline.clients import sb, sb_all  # noqa: E402
from pipeline.fact_check import fact_check  # noqa: E402
from pipeline.validate import validate  # noqa: E402
from pipeline.write_events import EXTRACTION_METHOD, build_records, tag_directly, write  # noqa: E402

OUT = HERE / "output"
PROCESSED = OUT / "processed.jsonl"
EVENT_TABLES = ("account_event_business", "account_event_finance", "account_event_customer",
                "account_event_labor", "account_event_operational")
LINK_FIELDS = ("account_id", "site_id", "company_name", "street", "city", "state", "zip")


def events_already_written(article_ids: list[str], days: int = 14) -> dict[str, list[str]]:
    """article_id -> event_ids of this pipeline's event rows (last `days` days) that cite it.
    A run that stopped after writing them left the article without Visited; it is not classified again."""
    want, out = set(article_ids), {}
    since = (date.today() - timedelta(days=days)).isoformat()
    for table in EVENT_TABLES:
        rows = sb_all(f"{table}?select=event_id,metadata&metadata->>extraction_method=eq.{EXTRACTION_METHOD}"
                      f"&created_at=gte.{since}&order=event_id")
        for r in rows:
            meta = r.get("metadata") or {}
            if isinstance(meta, str):
                meta = json.loads(meta or "{}")
            for sv in meta.get("source_values") or []:
                if sv.get("article_id") in want:
                    out.setdefault(sv["article_id"], []).append(r["event_id"])
    return out


def review_and_link(arts: list[dict]) -> tuple[list[dict], int]:
    """review_articles.py, then link_sites.py, for these articles (with --write). Returns the articles
    read again (account_id, site_id and address from the database) and how many were deleted
    (property pages)."""
    ids = [a["article_id"] for a in arts]
    for script in ("review_articles.py", "link_sites.py"):
        print(f"   {script} ...", flush=True)
        subprocess.run([sys.executable, "-I", script, "--write", "--article-ids", *ids], cwd=HERE, check=True)
    fresh = {}
    for i in range(0, len(ids), 100):
        for a in art_step.select(ids[i:i + 100], only_new=False):
            fresh[a["article_id"]] = a
    kept = [{**a, **{k: fresh[a["article_id"]].get(k) for k in LINK_FIELDS}} for a in arts if a["article_id"] in fresh]
    return kept, len(arts) - len(kept)


def mark_processed(article_ids: list[str], run: str = "") -> None:
    """A line in output/processed.jsonl for each article, so a later run does not classify it again."""
    with PROCESSED.open("a") as f:
        for aid in article_ids:
            f.write(json.dumps({"article_id": aid, "at": time.strftime("%Y-%m-%dT%H:%M:%S"), "run": run}) + "\n")


def mark_visited(article_ids: list[str]) -> None:
    """Visited = true in the table: the article is finished, and Market Watch shows it."""
    for i in range(0, len(article_ids), 100):
        sb("PATCH", "automatisor_global_articles?article_id=in.(" + ",".join(article_ids[i:i + 100]) + ")",
           {"Visited": True, "updated_at": "now()"}, prefer="return=minimal")


def slim(hit: dict) -> dict:
    a = hit["article"]
    return {**{k: v for k, v in hit.items() if k != "article"},
            "article_id": a["article_id"], "article_url": a["article_url"], "company_name": a["company_name"],
            "account_id": a["account_id"], "site_id": a.get("site_id"), "title": a.get("title"),
            "published_date": a.get("published_date")}


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--article-ids", nargs="*")
    p.add_argument("--account")
    p.add_argument("--since", help="created on or after YYYY-MM-DD")
    p.add_argument("--limit", type=int)
    p.add_argument("--all", action="store_true", help="include articles that already have categories")
    p.add_argument("--rerun", action="store_true", help="no longer needed: output/processed.jsonl is only a log now")
    p.add_argument("--write", action="store_true", help="write title/summary and the event tables")
    p.add_argument("--migrate", action="store_true", help="after --write, copy the new events into automatisor_article_categories")
    p.add_argument("--resume", metavar="RUN_FILE", help="finish a saved output/run-*.json with no new classify calls: write its event rows (after a failed write), or, when they are written, copy the tags and set Visited")
    args = p.parse_args()

    OUT.mkdir(exist_ok=True)
    if args.resume:
        saved = json.loads(Path(args.resume).read_text())
        if saved.get("written") and not (args.write and args.migrate):
            sys.exit(f"{args.resume} already has written event rows: add --write --migrate to copy the tags and set Visited.")
        keys = ("article_id", "article_url", "company_name", "account_id", "site_id", "title", "published_date")
        hits = [{**{k: v for k, v in h.items() if k not in keys}, "article": {k: h.get(k) for k in keys}}
                for h in saved["hits"]]
        print(f"resume {args.resume}: {len(saved['articles'])} articles, {len(hits)} hits")
        finish(args, [{"article_id": i} for i in saved["articles"]],
               [{"article_id": i} for i in saved["skipped_not_about_company"]], set(saved["copies"]), saved["errors"], hits,
               written=saved.get("written") or None)
        return
    arts = art_step.select(args.article_ids, args.account, args.since, only_new=not args.all, limit=None)
    if args.limit:
        arts = arts[:args.limit]
    print(f"1. articles: {len(arts)}")
    if not arts:
        return

    # A stopped run wrote these articles' event rows but did not finish: copy the tags, set Visited.
    already = events_already_written([a["article_id"] for a in arts])
    if already:
        print(f"   {len(already)} articles already have event rows from a stopped run: finishing them, not classifying again")
        if args.write and args.migrate:
            from pipeline.migrate_events import migrate  # noqa: E402
            migrate(event_ids=sorted({e for ids in already.values() for e in ids}), write=True)
            mark_processed(sorted(already), "finished")
            mark_visited(sorted(already))
        arts = [a for a in arts if a["article_id"] not in already]
    if not arts:
        return

    # Duplicates first: a copy of a story is stored and marked visited, but gets no tags or events.
    found = dedupe([a["article_id"] for a in arts], write=args.write)
    copies = {a["article_id"] for a in arts if a["article_id"] in found["copies"]
              or (isinstance(a.get("duplicates"), dict) and a["duplicates"].get("duplicate_of"))}
    if args.write and copies:
        # A copy is finished here. Market Watch shows it only under its main article.
        mark_processed(sorted(copies), "duplicate")
        mark_visited(sorted(copies))
    arts = [a for a in arts if a["article_id"] not in copies]
    print(f"   duplicates: {len(copies)} copies stored and skipped, {len(arts)} main articles go on")
    if not arts:
        return

    sites = art_step.sites_for(arts)
    text = art_step.load_text(arts)
    print(f"2. text loaded for {sum(1 for a in arts if a['article_url'] in text)} of {len(arts)}")

    arts = art_step.summarize(arts, sites, text, write=args.write)
    skipped = [a for a in arts if not a["about_company"]]
    arts = [a for a in arts if a["about_company"]]
    print(f"3. title and summary done; {len(skipped)} not about the company, skipped")

    # The facility before classifying: property pages out, the facility in account_sites, the company in accounts.
    if args.write and arts:
        arts, deleted = review_and_link(arts)
        # A story that names only a city gets that city's zip, so Market Watch can place it (Near you).
        from pipeline.city_zip import fill_zips  # noqa: E402
        fill_zips(arts, write=True)
        sites = art_step.sites_for(arts)
        print(f"   facility: {deleted} property pages deleted; {sum(1 for a in arts if a.get('site_id'))} of {len(arts)} articles have a site")
    else:
        print("   facility: review_articles.py and link_sites.py run only with --write")

    hits = classify(arts, text, sites)
    errors = [h for h in hits if "error" in h]
    print(f"4. classified: {len(hits) - len(errors)} hits, {len(errors)} failed calls")

    hits = validate(fact_check(hits, text))
    supported = [h for h in hits if h["fact_check"]["supported"]]
    print(f"5. fact check: {len(supported)} supported, {len(hits) - len(supported)} blocked")
    flagged = [h for h in supported if h["validation_flags"]]
    print(f"6. outside the lists: {len(flagged)}")
    for h in flagged:
        print(f"   {h['article']['article_id'][:8]} {h['event']}: {'; '.join(h['validation_flags'])}")

    finish(args, arts, skipped, copies, errors, hits)


def finish(args, arts, skipped, copies, errors, hits, written=None):
    """Steps 7 on: the event rows, the run file, and the direct tags. --resume starts here.
    written: the event rows a stopped run already wrote. They are not written again."""
    supported = [h for h in hits if h["fact_check"]["supported"]]
    records = build_records(hits)
    print(f"7. event rows: {len(records)}  {dict(Counter(t for t, _ in records))}")
    stamp = time.strftime("%Y%m%d-%H%M%S")
    run_file = OUT / f"run-{stamp}.json"

    def save(written):
        run_file.write_text(json.dumps({
            "args": vars(args), "articles": [a["article_id"] for a in arts], "copies": sorted(copies), "skipped_not_about_company": [a["article_id"] for a in skipped],
            "errors": errors, "hits": [slim(h) for h in hits], "events": [{"table": t, **r} for t, r in records], "written": written,
        }, indent=1, default=str))

    if written is None:
        save([])  # saved before writing: a failed insert does not lose the model's answers
        written = write(records) if args.write else []
    else:
        print(f"   already written: {len(written)} event rows (not written again)")
    done = [a["article_id"] for a in arts + skipped]
    if args.write:
        print(f"   written: {len(written)}")
        mark_processed(done)
    save(written)
    print(f"   saved {run_file.relative_to(HERE)}")

    # Local stories, and facility events on company articles with no site, have no event rows:
    # their supported hits are tagged directly (write_events.tag_directly).
    local_hits = [h for h in supported if tag_directly(h)]
    if local_hits:
        print(f"   no event row (local story, or a facility event with no site): {len(local_hits)} supported hits, tagged directly with --migrate")
    if args.migrate:
        if not args.write:
            sys.exit("--migrate needs --write: there are no new event rows to copy.")
        from pipeline.migrate_events import migrate  # noqa: E402
        event_ids = [w["event_id"] for w in written]
        if event_ids or local_hits:
            migrate(event_ids=event_ids or None, write=True, hits=local_hits)
    if args.write:
        # The last step: the articles are finished and show in Market Watch.
        mark_visited(done)
        print(f"   Visited set on {len(done)} articles")


if __name__ == "__main__":
    main()
