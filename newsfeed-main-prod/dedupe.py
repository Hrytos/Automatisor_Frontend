"""Find duplicate articles (the same story on several sites) and fill
automatisor_global_articles.duplicates. See pipeline/duplicates.py for the method.

    python3 -I dedupe.py                              # all articles, dry run
    python3 -I dedupe.py --write                      # also write the duplicates column
    python3 -I dedupe.py --article-ids <uuid> ...     # only these (new) articles, against the rest
    python3 -I dedupe.py --article-ids <uuid> --write

run.py calls dedupe() as its first step, for the new articles only. In that mode a story that
already has a main article keeps it: a new article that reports an older story becomes a copy,
so the tags already on the older main article stay on a main article.

Every run saves output/duplicates-<time>.json and a readable .md next to it.
"""

import argparse
import json
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

from pipeline import duplicates as dup  # noqa: E402
from pipeline.clients import sb, sb_all  # noqa: E402

FIELDS = ("article_id,article_url,title,summary,published_date,account_id,company_name,street,city,zip,category_ids,image_url,"
          "duplicates,Visited")


def stored_groups(rows: list[dict]) -> list[set[str]]:
    """Groups already in the duplicates column (from each main article's list)."""
    out = []
    for r in rows:
        if isinstance(r.get("duplicates"), list) and r["duplicates"]:
            out.append({r["article_id"], *(c["article_id"] for c in r["duplicates"])})
    return out


def dedupe(article_ids=None, write=False) -> dict:
    """Find the duplicate groups and (with write) fill the duplicates column.

    article_ids: only check these articles against the rest (the new articles of a run).
    Returns {"copies": {copy article_id: main article_id}, "groups": [...], "changed": n, "file": path}.
    """
    rows = sb_all(f"automatisor_global_articles?select={FIELDS}&order=article_id")  # a unique order, for paging
    by_id = {r["article_id"]: r for r in rows}
    only = set(article_ids or []) or None
    print(f"articles: {len(rows)}" + (f", checking {len(only)}" if only else ""))

    pairs = dup.candidates(rows, only)
    judged = dup.judge_pairs(pairs)
    matches = [(x["article_id"], y["article_id"]) for x, y in pairs
               if judged.get(dup.pair_key(x["article_id"], y["article_id"]), {}).get("same_event")]
    print(f"likely pairs: {len(pairs)}, same story: {len(matches)}")

    groups = dup.groups_from(matches, stored_groups(rows) if only else [])
    if only:
        groups = [g for g in groups if g & only]
    members = [by_id[a] for g in groups for a in g]
    print(f"groups: {len(groups)}, articles in them: {len(members)}, copies to hide: {len(members) - len(groups)}")

    lengths = dup.text_lengths(members)
    image = {r["article_id"]: bool(r.get("image_url")) for r in members}

    # Pick each group's main article. A member that the model judged a DIFFERENT event from the
    # main article was only joined through another article (A = B, B = C, but A != C), so it
    # leaves the group, and the members that left are grouped again among themselves.
    def different(a, b):
        return judged.get(dup.pair_key(a, b), {}).get("same_event") is False

    def choose(g):
        # New articles only: an older article of the story stays the main article, because its
        # tags and events are already written. First a stored main article, then a visited one.
        if only:
            old_main = [a for a in g if isinstance(by_id[a].get("duplicates"), list) and by_id[a]["duplicates"]]
            visited = [a for a in g if a not in only and by_id[a].get("Visited")]
            for pool_ in (old_main, visited):
                if pool_:
                    best = max(pool_, key=lambda a: (len(by_id[a].get("category_ids") or []), lengths.get(by_id[a]["article_url"], 0)))
                    return {"main": best, "reason": "kept: older article of this story, already processed"}
        return dup.pick_main([by_id[a] for a in g], lengths, image)

    final, todo = [], list(groups)
    with ThreadPoolExecutor(8) as pool:
        while todo:
            picks = list(pool.map(choose, todo))
            nxt = []
            for g, pick in zip(todo, picks):
                left = {a for a in g if a != pick["main"] and different(pick["main"], a)}
                if len(g - left) > 1:
                    final.append((g - left, pick))
                left_matches = [(x, y) for x, y in matches if x in left and y in left]
                nxt += dup.groups_from(left_matches)
            todo = nxt
    groups = [g for g, _ in final]
    picks = [p for _, p in final]
    print(f"after splitting mixed groups: {len(groups)} groups, copies to hide: {sum(len(g) - 1 for g in groups)}")

    updates, report = {}, []
    for g, pick in zip(groups, picks):
        main_id = pick["main"]
        copies = sorted((by_id[a] for a in g if a != main_id), key=lambda r: r.get("published_date") or "")
        updates[main_id] = [dup.copy_entry(r) for r in copies]
        for r in copies:
            updates[r["article_id"]] = {"duplicate_of": main_id}
        dates = sorted(d for d in (dup.day(by_id[a]["published_date"]) for a in g) if d)
        report.append({
            "company": by_id[main_id]["company_name"], "main": dup.copy_entry(by_id[main_id]),
            "main_reason": pick.get("reason"), "copies": [dup.copy_entry(r) for r in copies],
            "days_apart": (dates[-1] - dates[0]).days if dates else None,
        })
    if not only:
        # A full run also clears articles that are no longer in any group.
        for r in rows:
            if r.get("duplicates") is not None and r["article_id"] not in updates:
                updates[r["article_id"]] = None
    changed = {a: v for a, v in updates.items() if by_id[a].get("duplicates") != v}
    print(f"rows to change: {len(changed)}")

    report.sort(key=lambda g: (g["company"] or "", g["main"]["published_date"] or ""))
    stamp = time.strftime("%Y%m%d-%H%M%S")
    out = HERE / "output" / f"duplicates-{stamp}.json"
    out.write_text(json.dumps({"article_ids": article_ids, "write": write, "groups": report}, indent=1, default=str))
    md = [f"# Duplicate groups ({len(report)})", ""]
    for g in report:
        md.append(f"## {g['company']} · {g['main']['published_date']}" + (f" · {g['days_apart']} days apart" if g["days_apart"] else ""))
        md.append(f"- **Main:** [{g['main']['title']}]({g['main']['url']}) ({g['main']['host']}). {g['main_reason']}")
        md += [f"- Copy: [{c['title']}]({c['url']}) ({c['host']}, {c['published_date']})" for c in g["copies"]]
        md.append("")
    out.with_suffix(".md").write_text("\n".join(md))
    print(f"saved {out.relative_to(HERE)} and .md")

    if write:
        for a, v in changed.items():
            sb("PATCH", f"automatisor_global_articles?article_id=eq.{a}", {"duplicates": v}, prefer="return=minimal")
        print(f"written: {len(changed)}")
    copies = {a: v["duplicate_of"] for a, v in updates.items() if isinstance(v, dict) and v.get("duplicate_of")}
    return {"copies": copies, "groups": report, "changed": len(changed), "file": out}


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--article-ids", nargs="*")
    p.add_argument("--write", action="store_true")
    args = p.parse_args()
    dedupe(args.article_ids, args.write)


if __name__ == "__main__":
    main()
