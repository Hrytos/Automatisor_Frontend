"""Find articles that report the same story, and pick the main article of each story.

Steps:
  1. Likely pairs (no model calls): same account, and either the same title, or
     published within 14 days of each other with a similar title or a shared signal.
  2. The model reads both titles and summaries and says if they report the same event.
     Answers are saved in output/duplicate-pairs.jsonl, so a pair is judged once.
  3. Matched pairs are joined into groups (A = B and B = C makes one group).
  4. The model picks each group's main article: the one with more information and
     the better source. Text length comes from the Exa text (cached in cache/).

The result is stored in automatisor_global_articles.duplicates:
  main article: [{"article_id", "url", "host", "title", "published_date"}, ...]   (its copies)
  each copy:    {"duplicate_of": "<main article_id>"}
"""

import json
import re
from concurrent.futures import ThreadPoolExecutor
from datetime import date
from difflib import SequenceMatcher
from pathlib import Path
from urllib.parse import urlparse

from .clients import ask_json, exa_contents

PROD = Path(__file__).resolve().parents[1]
PAIRS_FILE = PROD / "output" / "duplicate-pairs.jsonl"
CACHE = PROD / "cache" / "global-table-exa-pages.jsonl"

WINDOW_DAYS = 14
TITLE_SIMILAR = 0.45

PAIR_SYSTEM = """You compare two news articles about the same company. Answer in JSON only:
{"same_event": true or false, "reason": "one short sentence"}

"same_event" is true only when both articles report the same event or announcement: the same
deal, opening, layoff, hire, investment, contract, results release, and so on. Different
wording, a different news site or a few days apart does not matter.
It is false for two different events, even when they are alike: preliminary and final results,
two different facilities, two different deals, a plan and its later completion, or a news story
and a later feature article about the same topic."""

MAIN_SYSTEM = """These articles all report the same story. Pick the main article: the one with
more information and the better source. Answer in JSON only:
{"main": "<article_id>", "reason": "one short sentence"}

More information: more facts (numbers, places, dates, names, cost, jobs, square feet).
The text length is a guide, but a long page full of unrelated text is not more information.
Better source, from best to worst:
  1. The company's own press release, on its own site or on a press wire (Business Wire,
     PR Newswire, GlobeNewswire).
  2. A news or trade outlet that reports the story itself (Supply Chain Dive, DC Velocity,
     Modern Materials Handling, Reuters, local newspapers, business journals).
  3. Copies and lists: press releases copied onto other sites (AP News press releases, Yahoo
     Finance, Morningstar, MarketScreener, EIN Presswire), directories and SEO pages.
When the information is about the same, the better source wins."""


def host(url: str) -> str:
    h = urlparse(url or "").netloc.lower()
    return h[4:] if h.startswith("www.") else h


def norm_title(t: str) -> str:
    t = re.sub(r"\s*\|\s*[^|]{2,40}$", "", (t or "").lower())   # drop "| Site name"
    return re.sub(r"[^a-z0-9 ]", "", t).strip()


def day(s):
    try:
        return date.fromisoformat((s or "")[:10])
    except ValueError:
        return None


def pair_key(a: str, b: str) -> str:
    return "|".join(sorted((a, b)))


def company_key(name: str | None) -> str:
    """"doppelmayr" for "Doppelmayr USA" and "Doppelmayr"; "industrial supply" for "Industrial Supply Company"."""
    words = re.sub(r"[^a-z0-9 ]+", " ", (name or "").lower()).split()
    words = [w for w in words if w not in {"inc", "llc", "ltd", "co", "corp", "corporation", "company", "the", "usa", "us", "group"}]
    return " ".join(words[:2])


def street_key(r: dict) -> str:
    """A local story's street: "3 wheeling" for "3 Wheeling Ave." ('' when it has an account or no street)."""
    if r.get("account_id"):
        return ""
    # The house number and the first street word that is not a direction (review_articles.street_key).
    words = re.findall(r"[a-z0-9]+", (r.get("street") or "").lower())
    for i, word in enumerate(words):
        if re.fullmatch(r"\d+[a-z]?", word):
            rest = [w for w in words[i + 1:] if w not in DIRECTIONS]
            return f"{word} {rest[0]}" if rest else ""
    return ""


DIRECTIONS = {"n", "s", "e", "w", "ne", "nw", "se", "sw", "north", "south", "east", "west",
              "northeast", "northwest", "southeast", "southwest"}


def candidates(rows: list[dict], only: set[str] | None = None) -> list[tuple[dict, dict]]:
    """Likely pairs. With `only`, just the pairs that include one of those article ids."""
    by_account = {}
    for r in rows:
        if r["account_id"]:
            keys = [r["account_id"]]
        else:
            # A local story is compared by place and by company: two sites can give one story different zips
            # ("84101" and "84104" for one Salt Lake City plant) or none.
            keys = [f"place:{r.get('zip') or r.get('city') or ''}"]
            name = company_key(r.get("company_name"))
            if name:
                keys.append(f"name:{name}")
        for key in keys:
            by_account.setdefault(key, []).append(r)
    out, seen = [], set()
    for group in by_account.values():
        for i in range(len(group)):
            for j in range(i + 1, len(group)):
                x, y = group[i], group[j]
                if only and x["article_id"] not in only and y["article_id"] not in only:
                    continue
                pair = pair_key(x["article_id"], y["article_id"])
                if pair in seen:
                    continue
                seen.add(pair)
                tx, ty = norm_title(x["title"]), norm_title(y["title"])
                if tx and tx == ty:
                    out.append((x, y))
                    continue
                dx, dy = day(x["published_date"]), day(y["published_date"])
                if not dx or not dy or abs((dx - dy).days) > WINDOW_DAYS:
                    continue
                shared = set(x.get("category_ids") or []) & set(y.get("category_ids") or [])
                # Two local stories at one street address: titles can differ (another language, another angle).
                same_street = bool(street_key(x)) and street_key(x) == street_key(y)
                # Two local stories about one company close in time: the model decides if it is one event.
                same_company = (not x["account_id"] and not y["account_id"] and bool(company_key(x.get("company_name")))
                                and company_key(x.get("company_name")) == company_key(y.get("company_name")))
                if shared or same_street or same_company or SequenceMatcher(None, tx, ty).ratio() >= TITLE_SIMILAR:
                    out.append((x, y))
    return out


def _brief(r: dict) -> str:
    return (f"Site: {host(r['article_url'])}\nDate: {r.get('published_date') or 'unknown'}\n"
            f"Title: {r.get('title') or ''}\nSummary: {(r.get('summary') or '')[:1500]}")


def load_pairs() -> dict:
    if not PAIRS_FILE.exists():
        return {}
    return {d["key"]: d for d in map(json.loads, PAIRS_FILE.open())}


def judge_pairs(pairs: list[tuple[dict, dict]], workers: int = 8) -> dict:
    """{pair key: {"same_event", "reason"}}. Pairs judged before come from the saved file."""
    saved = load_pairs()
    todo = [(x, y) for x, y in pairs if pair_key(x["article_id"], y["article_id"]) not in saved]

    def run(p):
        x, y = p
        ans = ask_json(PAIR_SYSTEM, f"Article A\n{_brief(x)}\n\nArticle B\n{_brief(y)}")
        return {"key": pair_key(x["article_id"], y["article_id"]), **ans}

    PAIRS_FILE.parent.mkdir(exist_ok=True)
    with ThreadPoolExecutor(workers) as pool, PAIRS_FILE.open("a") as f:
        for ans in pool.map(run, todo):
            if "error" in ans:
                continue                      # not saved, so it is tried again next run
            f.write(json.dumps(ans) + "\n")
            saved[ans["key"]] = ans
    return saved


def groups_from(matches: list[tuple[str, str]], existing: list[set[str]] = ()) -> list[set[str]]:
    """Join matched pairs (and groups already stored) into groups."""
    parent = {}

    def find(a):
        parent.setdefault(a, a)
        while parent[a] != a:
            parent[a] = parent[parent[a]]
            a = parent[a]
        return a

    def union(a, b):
        parent[find(a)] = find(b)

    for g in existing:
        g = list(g)
        for other in g[1:]:
            union(g[0], other)
    for a, b in matches:
        union(a, b)
    out = {}
    for a in parent:
        out.setdefault(find(a), set()).add(a)
    return [g for g in out.values() if len(g) > 1]


def text_lengths(rows: list[dict]) -> dict[str, int]:
    """article_url -> length of the Exa text. Cached in cache/; missing pages are fetched."""
    want = {r["article_url"] for r in rows}
    lengths = {}
    if CACHE.exists():
        for line in CACHE.open():
            d = json.loads(line)
            if d.get("url") in want and d.get("text"):
                lengths[d["url"]] = len(d["text"])
    missing = sorted(want - set(lengths))
    CACHE.parent.mkdir(exist_ok=True)
    with CACHE.open("a") as f:
        for i in range(0, len(missing), 50):
            for url, page in exa_contents(missing[i:i + 50]).items():
                f.write(json.dumps({"url": url, "text": page["text"], "title": page.get("title")}) + "\n")
                lengths[url] = len(page["text"])
    return lengths


def pick_main(members: list[dict], lengths: dict[str, int], image: dict[str, bool]) -> dict:
    lines = []
    for r in members:
        lines.append(f"article_id: {r['article_id']}\n{_brief(r)}\n"
                     f"Text length: {lengths.get(r['article_url'], 0)} characters\n"
                     f"Signals tagged: {len(r.get('category_ids') or [])}\n"
                     f"Has a photo: {'yes' if image.get(r['article_id']) else 'no'}")
    ans = ask_json(MAIN_SYSTEM, "\n\n".join(lines))
    ids = {r["article_id"] for r in members}
    if ans.get("main") not in ids:
        # Model failed or gave an unknown id: the longest text wins.
        best = max(members, key=lambda r: (lengths.get(r["article_url"], 0), len(r.get("category_ids") or [])))
        return {"main": best["article_id"], "reason": "fallback: longest text"}
    return ans


def copy_entry(r: dict) -> dict:
    return {"article_id": r["article_id"], "url": r["article_url"], "host": host(r["article_url"]),
            "title": r.get("title"), "published_date": r.get("published_date")}
