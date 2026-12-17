"""Pick the articles to run, load their text, and fill title and summary.

Text comes from the saved Exa cache first
(newsfeed-main-prod/cache/global-table-exa-pages.jsonl), then from Exa.
"""

import json
from concurrent.futures import ThreadPoolExecutor

from .clients import REPO, ask_json, exa_contents, in_list, prompt, sb, sb_all

CACHE = REPO / "newsfeed-main-prod" / "cache" / "global-table-exa-pages.jsonl"
ARTICLE_FIELDS = ("article_id,article_url,title,summary,published_date,account_id,site_id,company_name,street,city,state,zip,"
                  "category_ids,duplicates,Visited")


def select(article_ids=None, account_id=None, since=None, only_new=True, limit=None) -> list[dict]:
    """Articles from automatisor_global_articles.

    only_new: only articles not visited yet (Visited is null or false). The pipeline sets
              Visited = true on every article it has handled, copies included.
    since:    only articles created on or after this day (YYYY-MM-DD).
    """
    # article_id breaks ties: many rows share one created_at, and paging by it alone repeats and skips rows.
    q = f"automatisor_global_articles?select={ARTICLE_FIELDS}&order=created_at.desc,article_id.desc"
    if article_ids:
        q += "&article_id=" + in_list(article_ids)
    if account_id:
        q += f"&account_id=eq.{account_id}"
    if since:
        q += f"&created_at=gte.{since}"
    if only_new and not article_ids:
        q += "&or=(Visited.is.null,Visited.is.false)"
    rows = sb_all(q)
    return rows[:limit] if limit else rows


def is_local(a: dict) -> bool:
    """A local story (ingest/from-zip.mjs): no account, found by its place."""
    return not a.get("account_id")


def place_of(a: dict) -> str:
    """"12 Main St, Woburn, MA 01801" from the article row, or ""."""
    tail = " ".join(x for x in (a.get("state"), a.get("zip")) if x)
    return ", ".join(x for x in (a.get("street"), a.get("city"), tail) if x)


def sites_for(articles: list[dict]) -> dict[str, str]:
    """site_id -> full address, for the site articles."""
    ids = sorted({a["site_id"] for a in articles if a.get("site_id")})
    out = {}
    for i in range(0, len(ids), 100):
        for s in sb("GET", "account_sites?select=site_id,full_address&site_id=" + in_list(ids[i:i + 100])):
            out[s["site_id"]] = s["full_address"]
    return out


def load_text(articles: list[dict]) -> dict[str, str]:
    """article_url -> text. Cache first, then Exa for the rest."""
    want = {a["article_url"] for a in articles}
    text = {}
    if CACHE.exists():
        with CACHE.open() as f:
            for line in f:
                d = json.loads(line)
                if d.get("url") in want and d.get("text"):
                    text[d["url"]] = d["text"]
    missing = sorted(want - set(text))
    for i in range(0, len(missing), 50):
        for url, page in exa_contents(missing[i:i + 50]).items():
            text[url] = page["text"]
    return text


def summarize(articles: list[dict], sites: dict[str, str], text: dict[str, str], write: bool) -> list[dict]:
    """Run prompts/title_summary.md for articles with no summary yet.

    Fills title, summary and published_date. Returns the articles with
    "about_company" set; an article that is not about the company is skipped
    by the classifier.
    """
    template = prompt("title_summary.md")

    def one(a):
        if a.get("summary"):
            return {**a, "about_company": True}
        site = sites.get(a.get("site_id") or "", "") or (place_of(a) if is_local(a) else "")
        msg = (template.replace("{{company}}", a["company_name"] or "")
               .replace("{{site_address}}", site)
               .replace("{{city}}", a.get("city") or "").replace("{{state}}", a.get("state") or "")
               .replace("{{zip}}", a.get("zip") or "")
               .replace("{{storedTitle}}", a.get("title") or "").replace("{{storedDate}}", a.get("published_date") or "")
               .replace("{{pageTitle}}", a.get("title") or "").replace("{{fetchedDate}}", a.get("published_date") or "")
               .replace("{{text}}", text.get(a["article_url"], "")[:12000]))
        r = ask_json("Follow the instructions in the user message.", msg)
        if "error" in r:
            return {**a, "about_company": True}
        update = {k: r.get(k) for k in ("title", "summary", "published_date") if r.get(k)}
        if write and update:
            sb("PATCH", f"automatisor_global_articles?article_id=eq.{a['article_id']}",
               {**update, "updated_at": "now()"}, prefer="return=minimal")
        # A local story was already judged local business news by the finder; it may name no company.
        about = True if is_local(a) else r.get("about_company", True) is not False
        return {**a, **update, "about_company": about}

    with ThreadPoolExecutor(8) as pool:
        return list(pool.map(one, articles))
