"""The zip code of a city, for articles that name a city and state but no zip.

Market Watch places a story without a facility by its zip code ("Near you · 4 mi"). A story that names only
a city gets the zip at the middle of that city: Google geocodes "City, ST, USA", then the zip at that
point. Answers are saved in cache/city-zip.jsonl, so each city is looked up once.

    python3 -I pipeline/city_zip.py            # dry run: the stored articles that would get a zip
    python3 -I pipeline/city_zip.py --write    # store the zips

run.py --write does the same for the articles of each run (after the facility review), before they show.
"""

import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from pipeline.clients import PROD, sb, sb_all  # noqa: E402

CACHE = PROD / "cache" / "city-zip.jsonl"
GEOCODE = "https://maps.googleapis.com/maps/api/geocode/json?"
_cache: dict[str, str] = {}


def _key() -> str:
    return (os.environ.get("VITE_GOOGLE_MAPS_API_KEY") or "").strip().strip("'\"")


def _load() -> None:
    if _cache or not CACHE.exists():
        return
    for line in CACHE.open():
        if line.strip():
            d = json.loads(line)
            _cache[d["q"]] = d["zip"]


def _geocode(params: dict) -> list[dict]:
    with urllib.request.urlopen(GEOCODE + urllib.parse.urlencode({**params, "key": _key()}), timeout=30) as r:
        return json.load(r).get("results") or []


def _part(result: dict, kind: str, field: str = "long_name") -> str:
    return next((c[field] for c in result.get("address_components", []) if kind in c["types"]), "")


def zip_for_city(city: str, state: str) -> str:
    """The zip at the middle of the city, or "" when Google does not know it (or it is in another state)."""
    city, state = (city or "").strip(), (state or "").strip()
    if not city or not state or not _key():
        return ""
    _load()
    q = f"{city.lower()}|{state.upper()}"
    if q in _cache:
        return _cache[q]
    try:
        hits = [h for h in _geocode({"address": f"{city}, {state}, USA", "components": "country:US"})
                if _part(h, "administrative_area_level_1", "short_name").upper() == state.upper()[:2]
                or _part(h, "administrative_area_level_1").lower() == state.lower()]
        zip5 = ""
        if hits:
            zip5 = _part(hits[0], "postal_code")
            if not zip5:
                loc = hits[0]["geometry"]["location"]
                near = _geocode({"latlng": f"{loc['lat']},{loc['lng']}", "result_type": "postal_code"})
                zip5 = _part(near[0], "postal_code") if near else ""
    except (urllib.error.URLError, TimeoutError, ValueError, KeyError, IndexError):
        return ""  # not saved: the next run tries again
    zip5 = zip5[:5] if len(zip5) >= 5 and zip5[:5].isdigit() else ""
    _cache[q] = zip5
    CACHE.parent.mkdir(exist_ok=True)
    with CACHE.open("a") as f:
        f.write(json.dumps({"q": q, "zip": zip5}) + "\n")
    return zip5


def needs_zip(a: dict) -> bool:
    """No facility and no zip, but a city and state to look up."""
    return not a.get("site_id") and not a.get("zip") and bool(a.get("city")) and bool(a.get("state"))


def fill_zips(articles: list[dict], write: bool) -> list[dict]:
    """Find the zip of each article that needs one; with write, store it. Returns [{article_id, city, state, zip}]."""
    found = []
    for a in articles:
        if not needs_zip(a):
            continue
        zip5 = zip_for_city(a["city"], a["state"])
        found.append({"article_id": a["article_id"], "city": a["city"], "state": a["state"], "zip": zip5})
        if zip5:
            a["zip"] = zip5
            if write:
                sb("PATCH", f"automatisor_global_articles?article_id=eq.{a['article_id']}", {"zip": zip5},
                   prefer="return=minimal")
    return found


def main():
    write = "--write" in sys.argv
    rows = sb_all("automatisor_global_articles?select=article_id,title,site_id,city,state,zip&site_id=is.null"
                  "&zip=is.null&city=not.is.null&order=article_id")
    for f in fill_zips(rows, write):
        title = next((r["title"] for r in rows if r["article_id"] == f["article_id"]), "") or ""
        print(f"{f['article_id'][:8]} {f['city']}, {f['state']} -> {f['zip'] or 'not found'} | {title[:70]}")
    print("written" if write else "dry run: add --write to store the zips")


if __name__ == "__main__":
    main()
