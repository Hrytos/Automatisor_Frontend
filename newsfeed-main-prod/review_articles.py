"""Review every main article of automatisor_global_articles (copies are skipped).

    python3 -I review_articles.py                      # dry run over all main articles: report only
    python3 -I review_articles.py --limit 40           # the first 40 (for a test)
    python3 -I review_articles.py --article-ids <uuid> ...
    python3 -I review_articles.py --write              # also write the results

One model call per article (prompts/review_article.md) answers:
  1. Property page or news? With --write a property page (a listing, lease comps, a project profile,
     an import-record page) is deleted, with its rows in automatisor_article_categories and its copies,
     after a backup to output/property-pages-backup-<time>.json. Sites are not touched. (The tags of
     those pages were also facts in facility research's "Minimum research"; those facts go with them.)
  2. Signal groups (timing, pain, readiness, fit) and one sentence that names the signal: in the report
     only (Market Watch shows every story for now).
  3. The one facility the story is about, with the address the page states. The full address comes
     from Google (geocoding for a street address, Places for a named facility such as "Target
     Distribution Center, Lacey WA"). It is matched to the account's sites in account_sites:
     a match sets site_id; otherwise the address goes on the article (street, city, state, zip),
     so the story is placed on the map and Save makes it a facility.
     An article that already has a site_id or a street keeps it.

Answers are saved (cache/article-reviews.jsonl, cache/google-places.jsonl), so a rerun only asks
for new articles. Page text: cache/global-table-exa-pages.jsonl, then Exa (saved there too).
Every run saves output/review-<time>.json and .md.
"""

import argparse
import json
import os
import re
import sys
import threading
import urllib.error
import urllib.parse
import urllib.request
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from pipeline.clients import PROD, ask_json, in_list, prompt, sb, sb_all  # noqa: E402

PAGES = PROD / "cache" / "global-table-exa-pages.jsonl"
REVIEWS = PROD / "cache" / "article-reviews.jsonl"
GOOGLE = PROD / "cache" / "google-places.jsonl"
OUT = PROD / "output"
VERSION = "v2"  # change it when the prompt changes: older answers are then asked again
GROUPS = ("timing", "pain", "readiness", "fit")
GROUP_MEANING = {
    "timing": "something is changing now or soon, which opens a buying window",
    "pain": "a problem with labor, volume, safety, compliance or costs",
    "readiness": "systems, automation or warehouse processes the company has or is adding",
    "fit": "facts that show whether a facility or company fits: facility type and size, products, workforce, revenue",
}
FIELDS = ("article_id,article_url,title,summary,published_date,account_id,site_id,company_name,"
          "street,city,state,zip,duplicates")
GENERIC = {"distribution", "center", "centre", "warehouse", "facility", "plant", "industrial", "park", "building",
           "logistics", "fulfillment", "the", "inc", "llc", "corp", "company", "co", "and", "of", "dc", "site",
           "campus", "cold", "storage", "manufacturing", "new", "north", "south", "east", "west"}

lock = threading.Lock()
G_KEY = (os.environ.get("VITE_GOOGLE_MAPS_API_KEY") or "").strip().strip("'\"")


def is_copy(a: dict) -> bool:
    return isinstance(a.get("duplicates"), dict) and bool(a["duplicates"].get("duplicate_of"))


def read_jsonl(path: Path) -> list[dict]:
    if not path.exists():
        return []
    out = []
    for line in path.open():
        try:
            out.append(json.loads(line))
        except ValueError:
            pass
    return out


def append_jsonl(path: Path, row: dict) -> None:
    with lock, path.open("a") as f:
        f.write(json.dumps(row) + "\n")


# ── Page text ─────────────────────────────────────────────────────────────────

def exa_texts(urls: list[str]) -> dict[str, dict]:
    """Text for up to 50 URLs, keyed by the URL that was asked for (Exa's "id")."""
    req = urllib.request.Request(
        "https://api.exa.ai/contents", method="POST",
        headers={"x-api-key": os.environ.get("EXA_API_KEY", ""), "Content-Type": "application/json"},
        data=json.dumps({"urls": urls, "text": True}).encode())
    try:
        with urllib.request.urlopen(req, timeout=180) as r:
            results = json.load(r).get("results") or []
    except (urllib.error.HTTPError, urllib.error.URLError, TimeoutError, ValueError):
        return {}
    out = {}
    for x in results:
        if not x.get("text"):
            continue
        for key in (x.get("id"), x.get("url")):
            if key in urls:
                out[key] = x
    return out


def load_texts(rows: list[dict]) -> dict[str, str]:
    want = {r["article_url"] for r in rows}
    text = {d["url"]: d["text"] for d in read_jsonl(PAGES) if d.get("url") in want and d.get("text")}
    missing = sorted(want - set(text))
    batches = [missing[i:i + 50] for i in range(0, len(missing), 50)]
    with ThreadPoolExecutor(4) as pool:
        for found in pool.map(exa_texts, batches):
            for url, page in found.items():
                text[url] = page["text"]
                append_jsonl(PAGES, {"url": url, "text": page["text"], "title": page.get("title"),
                                     "publishedDate": page.get("publishedDate")})
    print(f"   text: {len(text)} of {len(want)} ({len(want) - len(missing)} saved, "
          f"{len(text) - (len(want) - len(missing))} fetched)")
    return text


# ── The review ────────────────────────────────────────────────────────────────

def groups_text() -> str:
    spec = sb_all("automatisor_category_spec?select=category_name,sub_types,feed_group&order=spec_id")
    lines = []
    for group in GROUPS:
        cats = {}
        for row in spec:
            if row.get("feed_group") == group:
                cats.setdefault(row["category_name"], []).extend(row.get("sub_types") or [])
        topics = "; ".join(f"{name} ({', '.join(dict.fromkeys(subs))})" for name, subs in cats.items())
        lines.append(f'- "{group}": {GROUP_MEANING[group]}. Topics: {topics}.')
    return "\n".join(lines)


def clean(r: dict) -> dict:
    fac = r.get("facility") if isinstance(r.get("facility"), dict) else {}
    s = lambda v: str(v or "").strip()  # noqa: E731
    return {
        "page_kind": "property_page" if r.get("page_kind") == "property_page" else "news",
        "page_kind_reason": s(r.get("page_kind_reason")),
        "signal_groups": [g for g in GROUPS if g in (r.get("signal_groups") or [])],
        "signal_reason": s(r.get("signal_reason")),
        "facility": {
            "about_facility": bool(fac.get("about_facility")),
            "facility_name": s(fac.get("facility_name")),
            "operator": s(fac.get("operator")),
            "street": s(fac.get("street")),
            "city": s(fac.get("city")),
            "state": s(fac.get("state")).upper()[:2],
            "zip": (re.search(r"\d{5}", s(fac.get("zip"))) or [""])[0],
        },
    }


def review_all(rows: list[dict], text: dict[str, str], company: dict[str, str]) -> dict[str, dict]:
    saved = {d["article_id"]: d["review"] for d in read_jsonl(REVIEWS) if d.get("version") == VERSION}
    todo = [r for r in rows if r["article_id"] not in saved]
    print(f"   reviews: {len(rows) - len(todo)} saved, {len(todo)} to ask")
    template = prompt("review_article.md").replace("{{groups}}", groups_text())

    def one(a):
        body = text.get(a["article_url"]) or "(The page text could not be loaded. Judge from the title and summary.)"
        msg = (template.replace("{{company}}", company.get(a.get("account_id") or "", "") or a.get("company_name") or "")
               .replace("{{url}}", a["article_url"]).replace("{{title}}", a.get("title") or "")
               .replace("{{date}}", a.get("published_date") or "").replace("{{summary}}", a.get("summary") or "")
               .replace("{{text}}", body[:10000]))
        r = ask_json("Follow the instructions in the user message.", msg)
        if "error" in r:
            return a["article_id"], None
        review = {**clean(r), "had_text": a["article_url"] in text}
        append_jsonl(REVIEWS, {"article_id": a["article_id"], "version": VERSION, "review": review})
        return a["article_id"], review

    done = 0
    with ThreadPoolExecutor(12) as pool:
        for aid, review in pool.map(one, todo):
            done += 1
            if review:
                saved[aid] = review
            if done % 100 == 0:
                print(f"   ... {done} of {len(todo)}", flush=True)
    failed = len(todo) - sum(1 for r in todo if r["article_id"] in saved)
    if failed:
        print(f"   {failed} model calls failed (run again to ask them)")
    return saved


# ── Address (Google) ──────────────────────────────────────────────────────────

_google = {d["q"]: d["r"] for d in read_jsonl(GOOGLE)}


def google(kind: str, query: str):
    key = f"{kind}:{query}"
    if key in _google:
        return _google[key]
    try:
        if kind == "geocode":
            url = ("https://maps.googleapis.com/maps/api/geocode/json?"
                   + urllib.parse.urlencode({"address": query, "key": G_KEY}))
            with urllib.request.urlopen(url, timeout=30) as r:
                d = json.load(r)
            result = [{"address": x["formatted_address"], "parts": [
                {"types": c["types"], "long": c["long_name"], "short": c["short_name"]} for c in x["address_components"]],
                "types": x.get("types", []), "name": ""} for x in d.get("results", [])[:3]]
        else:
            req = urllib.request.Request(
                "https://places.googleapis.com/v1/places:searchText", method="POST",
                headers={"X-Goog-Api-Key": G_KEY, "Content-Type": "application/json",
                         "X-Goog-FieldMask": "places.displayName,places.formattedAddress,places.addressComponents,places.types"},
                data=json.dumps({"textQuery": query, "maxResultCount": 5}).encode())
            with urllib.request.urlopen(req, timeout=30) as r:
                d = json.load(r)
            result = [{"address": x.get("formattedAddress", ""), "parts": [
                {"types": c["types"], "long": c.get("longText", ""), "short": c.get("shortText", "")}
                for c in x.get("addressComponents", [])], "types": x.get("types", []),
                "name": (x.get("displayName") or {}).get("text", "")} for x in d.get("places", [])]
    except (urllib.error.HTTPError, urllib.error.URLError, TimeoutError, ValueError, KeyError):
        return None  # not saved: a rerun tries again
    _google[key] = result
    append_jsonl(GOOGLE, {"q": key, "r": result})
    return result


def parts_of(hit: dict) -> dict:
    get = lambda t, f="long": next((p[f] for p in hit["parts"] if t in p["types"]), "")  # noqa: E731
    number, route = get("street_number"), get("route", "short")
    return {"street": f"{number} {route}".strip() if number else "",
            "city": get("locality") or get("postal_town") or get("sublocality") or get("administrative_area_level_3"),
            "state": get("administrative_area_level_1", "short"), "zip": get("postal_code"),
            "address": hit["address"]}


def norm(s: str) -> str:
    return re.sub(r"[^a-z0-9]+", " ", (s or "").lower()).strip()


def same_place(p: dict, city: str, state: str) -> bool:
    if state and p["state"] and p["state"].upper() != state.upper():
        return False
    return not city or norm(city) in norm(p["address"]) or norm(p["city"]) == norm(city)


def words(s: str) -> set[str]:
    return {w for w in norm(s).split() if len(w) > 2 and w not in GENERIC}


def resolve_address(fac: dict, company: str) -> dict | None:
    """The full address of the facility, or None when Google gives nothing sure."""
    city, state = fac["city"], fac["state"]
    if fac["street"]:
        query = ", ".join(x for x in (fac["street"], city, f"{state} {fac['zip']}".strip()) if x)
        for hit in google("geocode", query) or []:
            p = parts_of(hit)
            if p["street"] and same_place(p, city, state) and street_key(p["street"]) == street_key(fac["street"]):
                return {**p, "source": "google geocode"}
    if not city:
        return None
    operator = fac["operator"] or company
    name = fac["facility_name"]
    lead = name if operator and norm(operator).split()[:1] and norm(operator).split()[0] in norm(name) else f"{operator} {name}".strip()
    query = f"{lead or operator + ' warehouse'}, {city}, {state}".strip(", ")
    # The place's name must carry the company's whole name ("RIM Logistics", not "Rapid Rim Repair")
    # or the facility's distinctive name ("Speedway Industrial Park").
    names = [n for n in (core_name(operator), core_name(company), norm(name)) if n and words(n)]
    found = []
    for hit in google("places", query) or []:
        p = parts_of(hit)
        if is_store(hit) or not p["street"] or not same_place(p, city, state):
            continue
        if any(n in norm(hit["name"]) for n in names):
            found.append({**p, "source": "google places", "place_name": hit["name"]})
    # With no facility name on the page, two candidates in the city mean we cannot tell which one it is.
    if len({f["address"] for f in found}) > 1 and not name:
        return None
    return found[0] if found else None


STORE_TYPES = {"department_store", "store", "supermarket", "grocery_store", "discount_store", "warehouse_store",
               "shopping_mall", "convenience_store", "clothing_store", "home_goods_store", "electronics_store",
               "pharmacy", "drugstore", "restaurant", "gas_station"}
STORE_NAME = re.compile(r"supercenter|neighborhood market|pickup|\bstore\b|pharmacy|outlet|market\b", re.I)


def is_store(hit: dict) -> bool:
    """Stores and pickup points are not facilities ("Walmart Supercenter", "Walmart Pickup")."""
    return bool(set(hit.get("types") or []) & STORE_TYPES) or bool(STORE_NAME.search(hit.get("name") or ""))


def same_company(a: str, b: str) -> bool:
    """ "Lineage Logistics" and "Lineage"; not "Ford" and "GE HealthCare". """
    x, y = core_name(a).split(), core_name(b).split()
    return bool(x and y) and (x[0] == y[0] or " ".join(x) in " ".join(y) or " ".join(y) in " ".join(x))


LEGAL = {"inc", "llc", "ltd", "corp", "corporation", "co", "company", "the", "plc", "lp", "llp", "group", "holdings"}


def core_name(company: str) -> str:
    """ "RIM logistics, ltd." → "rim logistics" """
    return " ".join(w for w in norm(company).split() if w not in LEGAL)


DIRECTIONS = {"n", "s", "e", "w", "ne", "nw", "se", "sw", "north", "south", "east", "west",
              "northeast", "northwest", "southeast", "southwest"}


def street_key(street: str) -> str:
    """The house number and the first street word that is not a direction: "123 main" for
    "123 N. Main St.". Utah grid addresses match Google's spelling: "12733 S. 4000 W." and
    "12733 4000 W" are both "12733 4000"; "229 West Harris Avenue" and "229 Harris Ave S" are
    both "229 harris". Same rule as pipeline/duplicates.py and src/features/news-feed/feedModel.js."""
    words = re.findall(r"[a-z0-9]+", (street or "").lower())
    for i, word in enumerate(words):
        if re.fullmatch(r"\d+[a-z]?", word):
            rest = [w for w in words[i + 1:] if w not in DIRECTIONS]
            return f"{word} {rest[0]}" if rest else ""
    return ""


# ── Run ───────────────────────────────────────────────────────────────────────

def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--article-ids", nargs="*")
    ap.add_argument("--limit", type=int)
    ap.add_argument("--write", action="store_true")
    args = ap.parse_args()
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")

    allrows = sb_all(f"automatisor_global_articles?select={FIELDS}&order=article_id")
    rows = [a for a in allrows if not is_copy(a)]
    if args.article_ids:
        rows = [a for a in rows if a["article_id"] in set(args.article_ids)]
    if args.limit:
        rows = rows[:args.limit]
    print(f"1. articles: {len(allrows)}; main articles to review: {len(rows)} (copies skipped)")

    account_ids = sorted({a["account_id"] for a in rows if a.get("account_id")})
    accounts = []
    for i in range(0, len(account_ids), 150):
        accounts += sb_all(f"accounts?select=account_id,company_name&account_id={in_list(account_ids[i:i + 150])}")
    company = {r["account_id"]: r["company_name"] for r in accounts}

    text = load_texts(rows)
    reviews = review_all(rows, text, company)
    tagged = {t["article_id"] for t in sb_all("automatisor_article_categories?select=article_id&order=article_category_id")}

    # Property pages, and their copies.
    props = [a for a in rows if reviews.get(a["article_id"], {}).get("page_kind") == "property_page"]
    prop_ids = {a["article_id"] for a in props}
    prop_copies = [a for a in allrows if is_copy(a) and a["duplicates"]["duplicate_of"] in prop_ids]
    print(f"2. property pages: {len(props)} (+ {len(prop_copies)} copies)")

    # Facilities: the full address, then the account's sites.
    facs = [a for a in rows if a["article_id"] not in prop_ids and not a.get("site_id")
            and reviews.get(a["article_id"], {}).get("facility", {}).get("about_facility")]
    site_rows = []
    fac_accounts = sorted({a["account_id"] for a in facs if a.get("account_id")})
    for i in range(0, len(fac_accounts), 100):
        site_rows += sb_all("account_sites?select=site_id,account_id,full_address,city,state,zip,is_archived"
                            f"&account_id={in_list(fac_accounts[i:i + 100])}")
    sites_by_account = {}
    for s in site_rows:
        if not s.get("is_archived"):
            sites_by_account.setdefault(s["account_id"], []).append(s)

    def place(a):
        fac = reviews[a["article_id"]]["facility"]
        owner = company.get(a.get("account_id") or "", "") or a.get("company_name") or ""
        # A facility run by another company (a customer in a case study, a partner) is not this account's.
        theirs = bool(a.get("account_id") and fac["operator"] and owner and not same_company(fac["operator"], owner))
        found = None if theirs else resolve_address(fac, owner)
        addr = found or {"street": fac["street"], "city": fac["city"], "state": fac["state"], "zip": fac["zip"],
                         "address": "", "source": "another company's site" if theirs else "article"}
        key, zip5 = street_key(addr["street"]), addr["zip"]
        site = None
        if key:
            for s in sites_by_account.get(a.get("account_id"), []):
                s_zip = (re.findall(r"\b\d{5}\b", s.get("zip") or s.get("full_address") or "") or [""])[-1]
                if street_key(s.get("full_address")) == key and (not zip5 or not s_zip or s_zip == zip5):
                    site = s
                    break
        return a["article_id"], {"address": addr, "site_id": site["site_id"] if site else None,
                                 "site_address": site["full_address"] if site else ""}

    with ThreadPoolExecutor(8) as pool:
        placed = dict(pool.map(place, facs))
    matched = sum(1 for p in placed.values() if p["site_id"])
    with_street = sum(1 for p in placed.values() if p["address"]["street"])
    print(f"3. facility stories without a site: {len(facs)}; full street address: {with_street}; "
          f"matched to an account site: {matched}")

    # Signal groups.
    showable = [a for a in rows if a["article_id"] not in prop_ids and a["article_id"] not in tagged
                and reviews.get(a["article_id"], {}).get("signal_groups")]
    group_count = Counter(g for a in rows if a["article_id"] not in prop_ids
                          for g in reviews.get(a["article_id"], {}).get("signal_groups", []))
    print(f"4. (report only) untagged stories with a signal group: {len(showable)}; groups: {dict(group_count)}")

    # Write.
    written = Counter()
    if args.write and (props or prop_copies):
        backup = OUT / f"property-pages-backup-{stamp}.json"
        doomed = [a["article_id"] for a in props + prop_copies]
        tag_rows = []
        for i in range(0, len(doomed), 100):
            tag_rows += sb_all(f"automatisor_article_categories?select=*&article_id={in_list(doomed[i:i + 100])}")
        backup.write_text(json.dumps({"articles": props + prop_copies, "tags": tag_rows,
                                      "reviews": {i: reviews.get(i) for i in prop_ids}}, indent=1))
        for i in range(0, len(doomed), 100):
            ids = in_list(doomed[i:i + 100])
            sb("DELETE", f"automatisor_article_categories?article_id={ids}", prefer="return=minimal")
            sb("DELETE", f"automatisor_global_articles?article_id={ids}", prefer="return=minimal")
        written["property pages deleted"] = len(doomed)
        print(f"   backup: {backup.relative_to(PROD)}")
    if args.write:
        updates = {}
        for a in rows:
            r = reviews.get(a["article_id"])
            if not r or a["article_id"] in prop_ids:
                continue
            up = {}
            p = placed.get(a["article_id"])
            if p and p["site_id"]:
                up["site_id"] = p["site_id"]
                written["site linked"] += 1
            elif p and p["address"]["street"] and p["address"]["source"].startswith("google") and not a.get("street"):
                ad = p["address"]
                up.update({"street": ad["street"], "city": ad["city"] or None, "state": ad["state"] or None,
                           "zip": ad["zip"] or None})
                written["address added"] += 1
            if up:
                updates[a["article_id"]] = up
        # The values before the change, to undo it.
        before = {a["article_id"]: {k: a.get(k) for k in ("site_id", "street", "city", "state", "zip")}
                  for a in allrows if a["article_id"] in updates}
        undo = OUT / f"review-write-undo-{stamp}.json"
        undo.write_text(json.dumps({"before": before, "updates": updates}, indent=1))
        print(f"   undo file: {undo.relative_to(PROD)}")

        def patch(item):
            aid, up = item
            sb("PATCH", f"automatisor_global_articles?article_id=eq.{aid}", {**up, "updated_at": "now()"},
               prefer="return=minimal")
        with ThreadPoolExecutor(8) as pool:
            list(pool.map(patch, updates.items()))
        written["rows updated"] = len(updates)
        print(f"5. written: {dict(written)}")

    # Report.
    out = {"args": vars(args), "at": stamp, "reviewed": len(rows), "property_pages": [
        {"article_id": a["article_id"], "url": a["article_url"], "title": a["title"],
         "reason": reviews[a["article_id"]]["page_kind_reason"]} for a in props],
        "property_copies": [a["article_id"] for a in prop_copies],
        "facilities": [{"article_id": a["article_id"], "title": a["title"], "company": company.get(a.get("account_id") or "") or a.get("company_name"),
                        "stated": reviews[a["article_id"]]["facility"], **placed[a["article_id"]]} for a in facs],
        "showable_untagged": [{"article_id": a["article_id"], "title": a["title"],
                               "groups": reviews[a["article_id"]]["signal_groups"],
                               "reason": reviews[a["article_id"]]["signal_reason"]} for a in showable],
        "group_count": dict(group_count), "written": dict(written)}
    (OUT / f"review-{stamp}.json").write_text(json.dumps(out, indent=1))
    md = [f"# Article review ({stamp})", "",
          f"Main articles reviewed: {len(rows)}. Property pages: {len(props)} (+ {len(prop_copies)} copies). "
          f"Facility stories without a site: {len(facs)} ({with_street} with a full street address, {matched} matched "
          f"to an account site). Untagged stories with a signal group: {len(showable)}.", "",
          "## Property pages", "", *[f"- [{x['title']}]({x['url']}): {x['reason']}" for x in out["property_pages"]], "",
          "## Facilities", "", "| Story | Company | Stated | Full address | Source | Account site |", "|---|---|---|---|---|---|",
          *[f"| {(f['title'] or '')[:70].replace('|', '/')} | {f['company'] or ''} | "
            f"{', '.join(x for x in (f['stated']['facility_name'], f['stated']['street'], f['stated']['city'], f['stated']['state']) if x)} | "
            f"{f['address'].get('address') or ', '.join(x for x in (f['address']['street'], f['address']['city'], f['address']['state'], f['address']['zip']) if x)} | "
            f"{f['address']['source']} | {f['site_address'] or '—'} |" for f in out["facilities"]], "",
          "## Untagged stories now shown", "", *[f"- {', '.join(x['groups'])}: {x['title']}: {x['reason']}" for x in out["showable_untagged"]]]
    (OUT / f"review-{stamp}.md").write_text("\n".join(md))
    print(f"   saved output/review-{stamp}.json and .md")


if __name__ == "__main__":
    main()
