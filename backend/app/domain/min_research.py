"""Minimum research: what the news says about a site and its company, before deep research.
Port of src/api/minResearch.js (not wired into a page yet on production).

Facts come from automatisor_article_categories (v2 spec rows). For a site: tags about that site
plus tags about its company with no site. A copy of a story is skipped when its main article has
the same tag. The same fact from several articles is one entry (`articles` = how many).
"""

from __future__ import annotations

from app.core.auth import CurrentUser
from app.core.db import APIError, rows
from app.core.endpoint import endpoint
from app.core.errors import AppError
from app.core.pages import select_all_in


async def load_min_research(db, account_id: str, site_id: str = "") -> list[dict]:
    if not account_id:
        return []
    try:
        data = await rows(
            db.from_("automatisor_article_categories")
            .select("article_id, site_id, category_name, sub_type_category, category_value, category_status, category_value_text")
            .eq("account_id", account_id)
            .not_.is_("spec_id", "null")
        )
    except APIError as err:
        raise AppError(f"Failed to load news facts: {err.message}") from err
    tags = [r for r in data if not r.get("site_id") or r.get("site_id") == site_id]
    if not tags:
        return []
    ids = list(dict.fromkeys(r["article_id"] for r in tags))
    articles = await select_all_in(
        db, "automatisor_global_articles", "article_id, article_url, title, published_date, duplicates", "article_id", ids, order_column="article_id"
    )
    by_id = {a["article_id"]: a for a in articles}

    def key(r):
        return "|".join(str(r.get(k) or "") for k in ("category_name", "sub_type_category", "category_value", "site_id"))

    own = {f"{r['article_id']}#{key(r)}" for r in tags}
    out = []
    for r in tags:
        art = by_id.get(r["article_id"]) or {}
        dup = art.get("duplicates") if isinstance(art.get("duplicates"), dict) else {}
        main_id = dup.get("duplicate_of")
        if main_id and f"{main_id}#{key(r)}" in own:
            continue
        out.append(
            {
                "level": "site" if r.get("site_id") else "company",
                "category": r.get("category_name"),
                "subType": r.get("sub_type_category"),
                "value": r.get("category_value"),
                "status": r.get("category_status") or "",
                "text": r.get("category_value_text") or "",
                "date": str(art.get("published_date"))[:10] if art.get("published_date") else "",
                "url": art.get("article_url") or "",
                "title": art.get("title") or "",
            }
        )
    out.sort(key=lambda f: f["date"] or "", reverse=True)
    merged: dict[str, dict] = {}
    for fact in out:
        k = "|".join(str(fact.get(x) or "") for x in ("level", "category", "subType", "value"))
        if k in merged:
            merged[k]["articles"] += 1
        else:
            merged[k] = {**fact, "articles": 1}
    return list(merged.values())


def format_min_research(facts: list[dict], limit: int = 60) -> str:
    """The facts as plain lines for the AI chat. At most `limit` facts, site facts first."""

    def words(v) -> str:
        return str(v or "").replace("_", " ")

    ordered = ([f for f in facts if f["level"] == "site"] + [f for f in facts if f["level"] == "company"])[:limit]
    lines = []
    for f in ordered:
        value = f": {words(f['value'])}" if f.get("value") and f["value"] not in ("other", "unknown") else ""
        head = f"{f['category']} / {words(f['subType'])}{value}"
        when = ", ".join(
            x
            for x in (
                words(f["status"]) if f.get("status") and f["status"] != "unknown" else "",
                f.get("date") or "",
                f"in {f['articles']} articles" if f.get("articles", 1) > 1 else "",
            )
            if x
        )
        about = "this site" if f["level"] == "site" else "the company"
        lines.append(f"- [{about}] {head}{f' ({when})' if when else ''}. {f.get('text') or ''}{f' Source: {f['url']}' if f.get('url') else ''}")
    return "\n".join(lines)


@endpoint("min-research")
async def load(user: CurrentUser, account_id: str = "", site_id: str = "") -> list[dict]:
    return await load_min_research(user.db, account_id, site_id)
