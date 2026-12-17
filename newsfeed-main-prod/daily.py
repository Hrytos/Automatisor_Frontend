"""The morning news job: collect new stories, then process them so they show in Market Watch.

    python3 -I daily.py                 # dry run: show what would be searched, change nothing
    python3 -I daily.py --go            # the real run (collect, process, report)
    python3 -I daily.py --go --skip-collect      # only process articles that are not finished yet
    python3 -I daily.py --go --max-sites 2 --max-accounts 1 --max-zips 1   # a small test run

What is searched (read from the database each morning, so a new team site is watched the next day):
  - every US zip code on a user profile (automatisor_user.zip_code): local business news (ingest/from-zip.mjs)
  - every site a team saved (automatisor_team_site) and every team account (automatisor_team_account):
    facility and company news (ingest/from-company.mjs)
  The window is the last --days days (3): a story published late yesterday is still found today.

Steps:
  1. Collect: the finders search, judge and insert new links into automatisor_global_articles.
     A link already stored is never added again. New articles are hidden (Visited is not set).
  2. Process: run.py --write --migrate, in this order: duplicates; text, title and summary; review
     (property pages deleted, the facility address found); link (the facility is put in account_sites,
     its company in accounts); classify and fact check, knowing the exact site; save events and tags;
     Visited = true last, so the article appears in Market Watch only when it is complete.
  3. Report: output/daily-<date>.json and .md.

A finder that fails does not stop the others or step 2. The job ends with exit code 1 when any step
failed, so the scheduler shows the run as failed. Running it again the same day is safe: stored links
are skipped and the model answers are cached.

In production it runs as a container on AWS (Dockerfile; see "Deploy" in README.md), once every morning.

Keys: the environment, or the ABM-poc .env (VITE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY, EXA_API_KEY,
VITE_OPENAI_API_KEY, VITE_GOOGLE_MAPS_API_KEY).
"""

import argparse
import json
import re
import subprocess
import sys
import time
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

from pipeline.clients import in_list, sb_all  # noqa: E402

OUT = HERE / "output"
INGEST = HERE / "ingest"


def us_zip(value) -> str:
    """The US zip code in a value, or "". Five digits inside a longer number (India's PIN 110092) are not a zip."""
    m = re.search(r"(?<!\d)\d{5}(?!\d)", str(value or ""))
    return m.group(0) if m else ""


def watch_list() -> dict:
    """The zips, team sites and team accounts to search, from the database."""
    zips = sorted({us_zip(r["zip_code"]) for r in sb_all("automatisor_user?select=zip_code&zip_code=not.is.null&order=user_id")} - {""})
    site_ids = sorted({r["site_id"] for r in sb_all("automatisor_team_site?select=site_id&order=id") if r.get("site_id")})
    account_ids = sorted({r["account_id"] for r in sb_all("automatisor_team_account?select=account_id&order=id") if r.get("account_id")})
    # Archived sites are not watched.
    live = set()
    for i in range(0, len(site_ids), 100):
        live |= {s["site_id"] for s in sb_all("account_sites?select=site_id&is_archived=not.is.true&order=site_id"
                                               f"&site_id={in_list(site_ids[i:i + 100])}")}
    return {"zips": zips, "sites": [s for s in site_ids if s in live], "accounts": account_ids,
            "archived_sites_skipped": len(site_ids) - len(live)}


def run(label: str, cmd: list[str], cwd: Path, retries: int = 1) -> dict:
    """Run one step; print its output as it comes. A failed step is tried again `retries` times
    (a finder stops before inserting when some model calls failed; the next try uses the cached answers)."""
    for attempt in range(retries + 1):
        started = time.time()
        print(f"\n=== {label}{f' (try {attempt + 1})' if attempt else ''}: {' '.join(cmd[:4])} ...", flush=True)
        proc = subprocess.Popen(cmd, cwd=cwd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
        tail = []
        for line in proc.stdout:
            print(line, end="", flush=True)
            tail = (tail + [line.rstrip()])[-15:]
        code = proc.wait()
        if code == 0:
            break
    return {"step": label, "ok": code == 0, "exit_code": code, "minutes": round((time.time() - started) / 60, 1),
            "tries": attempt + 1, "last_lines": tail}


def finished_today(since_iso: str) -> list[dict]:
    """Articles added by this run that are now finished (Visited), with their tags."""
    rows = sb_all("automatisor_global_articles?select=article_id,title,article_url,company_name,account_id,site_id,city,state,"
                  f"category_ids,duplicates&Visited=is.true&created_at=gte.{since_iso}&order=article_id")
    return rows


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--go", action="store_true", help="really run (without it: show the watch list only)")
    p.add_argument("--days", type=int, default=3, help="search stories published in the last N days (default 3)")
    p.add_argument("--skip-collect", action="store_true", help="no searching: only process unfinished articles")
    p.add_argument("--skip-company", action="store_true", help="facility and local searches only, no company-wide news")
    p.add_argument("--max-zips", type=int, help="for a test run")
    p.add_argument("--max-sites", type=int, help="for a test run")
    p.add_argument("--max-accounts", type=int, help="for a test run")
    args = p.parse_args()

    started = datetime.now(timezone.utc)
    to = date.today()
    frm = to - timedelta(days=args.days)
    w = watch_list()
    zips, sites, accounts = w["zips"][:args.max_zips], w["sites"][:args.max_sites], w["accounts"][:args.max_accounts]
    print(f"Watch list: {len(zips)} US zips {zips}, {len(sites)} team sites "
          f"({w['archived_sites_skipped']} archived skipped), {len(accounts)} team accounts; {frm} to {to}")
    if not args.go:
        print("Dry run: add --go to search and process.")
        return

    steps = []
    if not args.skip_collect:
        for z in zips:
            steps.append(run(f"local news {z}", ["node", "ingest/from-zip.mjs", "--zip", z, "--from", str(frm),
                                                 "--to", str(to), "--insert"], HERE))
        if sites or accounts:
            cmd = ["node", "ingest/from-company.mjs", "--from", str(frm), "--to", str(to), "--insert"]
            cmd += [x for s in sites for x in ("--site", s)]
            if args.skip_company:
                cmd.append("--no-company")
            else:
                cmd += [x for a in accounts for x in ("--account", a)]
            steps.append(run("facility and company news", cmd, HERE))
    steps.append(run("process (run.py)", [sys.executable, "-I", "run.py", "--write", "--migrate"], HERE, retries=0))

    done = finished_today(started.strftime("%Y-%m-%dT%H:%M:%SZ"))  # no "+00:00": a "+" in the address means a space
    # duplicates: {"duplicate_of": ...} on a copy; a main article may hold a list of its copies.
    main_rows = [a for a in done if not (isinstance(a.get("duplicates"), dict) and a["duplicates"].get("duplicate_of"))]
    report = {
        "started": started.isoformat(), "finished": datetime.now(timezone.utc).isoformat(),
        "window": {"from": str(frm), "to": str(to)},
        "watch_list": {"zips": zips, "sites": len(sites), "accounts": len(accounts),
                       "archived_sites_skipped": w["archived_sites_skipped"]},
        "steps": steps,
        "new_articles": {"finished": len(done), "main": len(main_rows), "copies": len(done) - len(main_rows),
                         "with_site": sum(1 for a in main_rows if a.get("site_id")),
                         "tagged": sum(1 for a in main_rows if a.get("category_ids"))},
        "articles": [{k: a.get(k) for k in ("article_id", "title", "article_url", "company_name", "site_id", "city", "state",
                                            "category_ids")} for a in main_rows],
    }
    OUT.mkdir(exist_ok=True)
    stamp = started.strftime("%Y%m%d-%H%M%S")
    (OUT / f"daily-{stamp}.json").write_text(json.dumps(report, indent=1))
    n = report["new_articles"]
    md = [f"# Morning news run {to}", "",
          f"Searched {len(zips)} zip codes, {len(sites)} team sites and {len(accounts)} team accounts for stories from "
          f"{frm} to {to}.", "",
          f"New stories now in Market Watch: {n['main']} ({n['with_site']} about a known site, {n['tagged']} with signals). "
          f"Copies of a story we already had: {n['copies']}.", "",
          "| Step | Result | Minutes |", "|---|---|---|",
          *[f"| {s['step']} | {'ok' if s['ok'] else 'FAILED (exit ' + str(s['exit_code']) + ')'} | {s['minutes']} |" for s in steps], "",
          "## New stories", "",
          *[f"- [{a['title']}]({a['article_url']}) · {a.get('company_name') or ''}"
            f"{' · ' + ', '.join(x for x in (a.get('city'), a.get('state')) if x) if a.get('city') else ''}" for a in main_rows]]
    (OUT / f"daily-{stamp}.md").write_text("\n".join(md) + "\n")
    # Printed too: in a container the files go when it stops, and the log (CloudWatch on AWS) keeps it.
    print("\n" + "\n".join(md))
    print(f"\nReport: output/daily-{stamp}.md")
    failed = [s["step"] for s in steps if not s["ok"]]
    if failed:
        sys.exit(f"Failed steps: {', '.join(failed)}")


if __name__ == "__main__":
    main()
