"""Give every main article with a full street address a site (account_sites.site_id).

Market Watch shows "Add facility" only for an article with a site_id, so this runs after
review_articles.py. For each main article that names a company, has a street with a number,
a city, a state and a zip, and has no site_id yet:

  1. The address must exist on Google Maps: Places is searched for "company, address", else the
     address alone is geocoded. The answer must have the same street number and street, and the
     same city or zip. No match: the article is left as it is. An address outside the US is also
     left as it is (sites are US-only; on 2026-12-07 sixteen sites abroad were removed).
  2. The account: the article's own account_id; else an account with the company's website
     domain (Google's website for the company at that address, or for the company in that town,
     the same rule as the Discover map); else an account with the same company name. With none,
     a new account is created, only when a domain was found (accounts are found by domain).
  3. The site: one of the account's sites with the same Google place id, or the same street
     number and street and the same zip or city. With none, a new account_sites row is created,
     shaped like the Discover map's (full address, parts, place id, Maps link, map position).
  4. The article gets site_id (and account_id when it had none). Its tags get account_id, and
     site_id when their v2 sub type is not account-level.

    python3 -I link_sites.py                        # dry run over all main articles: report only
    python3 -I link_sites.py --since 2026-12-03     # articles created on or after that day
    python3 -I link_sites.py --article-ids <uuid> ...
    python3 -I link_sites.py --write                # create accounts and sites, link the articles

Google answers are saved in cache/google-sites.jsonl, so a rerun asks only for new addresses.
Every run saves output/link-sites-<time>.json and .md. With --write, the article and tag rows
as they were go in output/link-sites-undo-<time>.json.
"""

import argparse
import json
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

from pipeline.clients import in_list, sb, sb_all  # noqa: E402
from review_articles import G_KEY, append_jsonl, core_name, is_copy, is_store, norm, read_jsonl, street_key  # noqa: E402

CACHE = HERE / "cache" / "google-sites.jsonl"
OUT = HERE / "output"
_cache = {d["q"]: d["r"] for d in read_jsonl(CACHE)} if CACHE.exists() else {}

FIELDS = ("places.id,places.displayName,places.formattedAddress,places.addressComponents,places.types,"
          "places.location,places.websiteUri,places.googleMapsUri")


# ── Google ────────────────────────────────────────────────────────────────────

def _parts(components: list[dict], long_key: str, short_key: str) -> dict:
    get = lambda t, f: next((c[f] for c in components if t in c["types"]), "")  # noqa: E731
    number, route = get("street_number", long_key), get("route", short_key)
    return {"street": f"{number} {route}".strip() if number else "",
            "city": get("locality", long_key) or get("postal_town", long_key) or get("sublocality", long_key)
            or get("administrative_area_level_3", long_key),
            "state": get("administrative_area_level_1", short_key), "zip": get("postal_code", long_key),
            "country": get("country", short_key)}


def google(kind: str, query: str) -> list[dict] | None:
    """Places text search or geocoding, as a list of {name, address, parts, place_id, lat, lng, website, maps, types}."""
    key = f"{kind}:{query}"
    if key in _cache:
        return _cache[key]
    try:
        if kind == "geocode":
            url = ("https://maps.googleapis.com/maps/api/geocode/json?"
                   + urllib.parse.urlencode({"address": query, "key": G_KEY}))
            with urllib.request.urlopen(url, timeout=30) as r:
                d = json.load(r)
            result = [{"name": "", "address": x["formatted_address"], "types": x.get("types", []),
                       "parts": _parts(x["address_components"], "long_name", "short_name"),
                       "place_id": x.get("place_id", ""), "lat": x["geometry"]["location"]["lat"],
                       "lng": x["geometry"]["location"]["lng"], "website": "", "maps": ""}
                      for x in d.get("results", [])[:3]]
        else:
            req = urllib.request.Request(
                "https://places.googleapis.com/v1/places:searchText", method="POST",
                headers={"X-Goog-Api-Key": G_KEY, "Content-Type": "application/json", "X-Goog-FieldMask": FIELDS},
                data=json.dumps({"textQuery": query, "maxResultCount": 5}).encode())
            with urllib.request.urlopen(req, timeout=30) as r:
                d = json.load(r)
            result = [{"name": (x.get("displayName") or {}).get("text", ""), "address": x.get("formattedAddress", ""),
                       "types": x.get("types", []), "parts": _parts(x.get("addressComponents", []), "longText", "shortText"),
                       "place_id": x.get("id", ""), "lat": (x.get("location") or {}).get("latitude"),
                       "lng": (x.get("location") or {}).get("longitude"), "website": x.get("websiteUri", ""),
                       "maps": x.get("googleMapsUri", "")} for x in d.get("places", [])]
    except (urllib.error.HTTPError, urllib.error.URLError, TimeoutError, ValueError, KeyError):
        return None  # not saved: a rerun tries again
    _cache[key] = result
    append_jsonl(CACHE, {"q": key, "r": result})
    return result


def same_address(hit: dict, a: dict) -> bool:
    """Same street number and street, and the same zip or city."""
    p = hit["parts"]
    if not p["street"] or street_key(p["street"]) != street_key(a["street"]):
        return False
    if a.get("state") and p["state"] and p["state"].upper() != a["state"].upper():
        return False
    return (a.get("zip") or "")[:5] == (p["zip"] or "")[:5] or norm(a.get("city")) == norm(p["city"])


def in_us(place: dict) -> bool:
    """The place is in the United States: Google's country, else (older cached answers) its map position
    is inside the US (Alaska and Hawaii included, the box the Discover map uses), with a 2-letter
    state and a 5-digit zip. Sites are US-only: Discover hides a pin outside the US."""
    p = place.get("parts") or {}
    if p.get("country"):
        return p["country"].upper() == "US"
    lat, lng = place.get("lat"), place.get("lng")
    if lat is None or lng is None or not (17 <= lat <= 72 and -180 <= lng <= -64):
        return False
    return bool(re.fullmatch(r"[A-Z]{2}", (p.get("state") or "").upper()) and re.match(r"\d{5}", p.get("zip") or ""))


def names_company(hit: dict, company: str) -> bool:
    """The place carries the company's name ("Accu Inc" for "Accu"; not "Accurate Plumbing")."""
    core = core_name(company)
    return bool(core) and f" {core} " in f" {norm(hit['name'])} "


def domain_of(url: str) -> str:
    """The same key as the app's domainMatchKey: no scheme, no www, no path or port."""
    d = re.sub(r"^https?://", "", (url or "").strip().lower())
    d = re.sub(r"^www\.", "", d).split("/")[0].split("?")[0].split("#")[0]
    return re.sub(r":\d+$", "", d).rstrip(".")


def confirm_address(a: dict, company: str) -> tuple[dict | None, str]:
    """The Google place at the article's address, and the company's domain when Google gives it."""
    address = f"{a['street']}, {a['city']}, {a['state']} {a['zip']}"
    hits = google("places", f"{company}, {address}") if company else []
    business = next((h for h in hits or [] if same_address(h, a) and names_company(h, company) and not is_store(h)), None)
    if business:
        return business, domain_of(business["website"])
    for h in google("geocode", address) or []:
        if same_address(h, a):
            return h, ""
    for h in hits or []:  # an address-only place (no business name) from the first search
        if same_address(h, a):
            return h, ""
    return None, ""


def company_domain(company: str, a: dict) -> str:
    """The company's website from Google: the company in that town, when the place carries its name."""
    for h in google("places", f"{company}, {a['city']}, {a['state']}") or []:
        if names_company(h, company) and h["website"]:
            return domain_of(h["website"])
    return ""


# ── Accounts and sites ────────────────────────────────────────────────────────

def account_by_domain(domain: str) -> dict | None:
    if not domain:
        return None
    rows = sb_all("accounts?select=account_id,account_domain,company_name&order=account_id"
                  f"&account_domain=ilike.*{urllib.parse.quote(domain)}*")
    return next((r for r in rows if domain_of(r["account_domain"]) == domain), None)


def account_by_name(company: str) -> dict | None:
    core = core_name(company)
    if not core:
        return None
    rows = sb_all("accounts?select=account_id,account_domain,company_name&order=account_id"
                  f"&company_name=ilike.*{urllib.parse.quote(core.split()[0])}*")
    same = [r for r in rows if core_name(r["company_name"]) == core]
    return same[0] if len(same) == 1 else None  # two accounts with that name: cannot tell which


def site_street(site: dict) -> str:
    return site.get("street") or (site.get("full_address") or "").split(",")[0]


def meta_of(site: dict) -> dict:
    """account_sites.metadata is an object, or on some rows a JSON string."""
    m = site.get("metadata")
    if isinstance(m, str):
        try:
            m = json.loads(m)
        except ValueError:
            m = {}
    return m if isinstance(m, dict) else {}


def matching_site(sites: list[dict], place: dict) -> dict | None:
    for s in sites:
        if place["place_id"] and meta_of(s).get("place_id") == place["place_id"]:
            return s
    p = place["parts"]
    for s in sites:
        if street_key(site_street(s)) and street_key(site_street(s)) == street_key(p["street"]):
            addr = norm(s.get("full_address"))
            if (p["zip"] and (s.get("zip") == p["zip"] or p["zip"] in addr)) or (p["city"] and norm(p["city"]) in addr):
                return s
    return None


def site_record(account_id: str, name: str, place: dict) -> dict:
    """The same shape as the Discover map's new site (src/api/facilities.js buildAccountSiteRecord)."""
    p = place["parts"]
    full = f"{p['street']}, {p['city']}, {p['state']} {p['zip']}".strip()
    maps = place["maps"] or ("https://www.google.com/maps/search/?api=1&query="
                             + urllib.parse.quote(full) + (f"&query_place_id={place['place_id']}" if place["place_id"] else ""))
    meta = {"notes": "", "preAssessmentStatus": "", "place_id": place["place_id"] or None, "google_map_url": maps,
            "company_name": name}
    if place.get("lat") is not None:
        meta |= {"gps_coordinates": {"latitude": place["lat"], "longitude": place["lng"]}, "gps_source": "newsfeed",
                 "gps_resolved_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())}
    return {"account_id": account_id, "full_address": full, "street": p["street"], "city": p["city"], "state": p["state"],
            "zip": p["zip"], "country": "USA", "company_name": name, "google_maps_uri": maps, "metadata": meta}


# ── Run ───────────────────────────────────────────────────────────────────────

def full_address(a: dict) -> bool:
    return bool(a.get("street") and re.search(r"\d", a["street"]) and a.get("city") and a.get("state") and a.get("zip"))


def plan(a: dict, accounts: dict, sites_of) -> dict:
    """What to do for one article: {status, account, site, place, ...}. Nothing is written here."""
    company = a.get("company_name") or (accounts.get(a.get("account_id")) or {}).get("company_name") or ""
    out = {"article_id": a["article_id"], "title": a.get("title"), "company": company,
           "address": f"{a['street']}, {a['city']}, {a['state']} {a['zip']}"}
    place, domain = confirm_address(a, company)
    if not place:
        return out | {"status": "address not found on Google Maps"}
    out["google_address"] = place["address"]
    if not in_us(place):
        return out | {"status": "address is outside the US"}
    account = accounts.get(a.get("account_id"))
    how = "article's account" if account else ""
    if not account:
        domain = domain or company_domain(company, a)
        account = account_by_domain(domain)
        how = f"domain {domain}" if account else ""
    if not account:
        account = account_by_name(company)
        how = "same name" if account else ""
    if not account and not domain:
        return out | {"status": "no account: no website found for the company", "place": place}
    if not account:
        account = {"account_id": None, "company_name": company, "account_domain": domain}
        how = f"new account ({domain})"
    out |= {"account": account, "account_how": how, "place": place}
    site = matching_site(sites_of(account["account_id"]), place) if account["account_id"] else None
    site_name = place["name"] if place["name"] and not re.match(r"\d", place["name"]) and names_company(place, company) else company
    out |= {"site": site, "site_how": "existing site" if site else "new site", "site_name": site_name,
            "status": "link"}
    return out


def write_one(p: dict, art: dict, levels: dict, undo: list) -> str:
    account = p["account"]
    if not account["account_id"]:
        account["account_id"] = sb("POST", "accounts", {"company_name": account["company_name"],
                                                        "account_domain": account["account_domain"]})[0]["account_id"]
    site = p["site"]
    if not site:
        site = sb("POST", "account_sites", site_record(account["account_id"], p["site_name"], p["place"]))[0]
    tags = sb_all(f"automatisor_article_categories?select=*&order=article_category_id&article_id=eq.{art['article_id']}")
    undo.append({"article": {k: art.get(k) for k in ("article_id", "account_id", "site_id")}, "tags": [
        {k: t.get(k) for k in ("article_category_id", "account_id", "site_id")} for t in tags],
        "created_account": p["account_how"].startswith("new account") and account["account_id"],
        "created_site": p["site_how"] == "new site" and site["site_id"]})
    sb("PATCH", f"automatisor_global_articles?article_id=eq.{art['article_id']}",
       {"account_id": account["account_id"], "site_id": site["site_id"], "updated_at": "now()"}, prefer="return=minimal")
    for t in tags:
        patch = {"account_id": account["account_id"]}
        if levels.get(t.get("spec_id")) != "account":
            patch["site_id"] = site["site_id"]
        try:
            sb("PATCH", f"automatisor_article_categories?article_category_id=eq.{t['article_category_id']}", patch,
               prefer="return=minimal")
        except urllib.error.HTTPError as e:  # the same fact already on that site: keep the row as it is
            print(f"   tag {t['article_category_id'][:8]} not moved: {e.msg[:120]}")
    return site["site_id"]


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--article-ids", nargs="*")
    ap.add_argument("--since", help="articles created on or after YYYY-MM-DD")
    ap.add_argument("--write", action="store_true")
    args = ap.parse_args()

    q = ("automatisor_global_articles?select=article_id,title,account_id,site_id,company_name,street,city,state,zip,"
         "duplicates&order=article_id")
    if args.article_ids:
        q += "&article_id=" + in_list(args.article_ids)
    if args.since:
        q += f"&created_at=gte.{args.since}"
    arts = [a for a in sb_all(q) if not is_copy(a) and not a.get("site_id") and full_address(a)
            and (a.get("company_name") or a.get("account_id"))]
    print(f"articles with a full address, a company and no site: {len(arts)}")

    acc_ids = sorted({a["account_id"] for a in arts if a.get("account_id")})
    accounts = {}
    for i in range(0, len(acc_ids), 100):
        for r in sb_all("accounts?select=account_id,account_domain,company_name&order=account_id&account_id="
                        + in_list(acc_ids[i:i + 100])):
            accounts[r["account_id"]] = r
    site_cache = {}

    def sites_of(account_id):
        if account_id not in site_cache:
            site_cache[account_id] = sb_all("account_sites?select=site_id,full_address,street,city,state,zip,metadata"
                                            f"&order=site_id&account_id=eq.{account_id}")
        return site_cache[account_id]

    plans = [plan(a, accounts, sites_of) for a in arts]
    stamp = time.strftime("%Y%m%d-%H%M%S")
    links = [p for p in plans if p["status"] == "link"]
    print(f"to link: {len(links)} ({sum(1 for p in links if p['site'])} existing sites, "
          f"{sum(1 for p in links if not p['site'])} new sites, "
          f"{sum(1 for p in links if p['account_how'].startswith('new account'))} new accounts)")
    for status in sorted({p["status"] for p in plans} - {"link"}):
        print(f"   {status}: {sum(1 for p in plans if p['status'] == status)}")

    lines = [f"# Link sites {stamp}", "", f"{len(arts)} articles; {len(links)} to link.", ""]
    for p in sorted(plans, key=lambda p: (p["status"] != "link", p["company"] or "")):
        if p["status"] == "link":
            lines.append(f"- **{p['company']}** | {p['address']} → {p['google_address']} | account: "
                         f"{p['account']['company_name']} ({p['account_how']}) | {p['site_how']}"
                         f"{' ' + p['site']['site_id'][:8] if p['site'] else ''} | {p['title']}")
        else:
            lines.append(f"- [{p['status']}] **{p['company']}** | {p['address']} | {p['title']}")
    (OUT / f"link-sites-{stamp}.md").write_text("\n".join(lines) + "\n")
    (OUT / f"link-sites-{stamp}.json").write_text(json.dumps(plans, indent=1, default=str))
    print(f"report: output/link-sites-{stamp}.md")
    if not args.write or not links:
        return

    levels = {r["spec_id"]: r["level"] for r in sb_all("automatisor_category_spec?select=spec_id,level&order=spec_id")}
    by_id = {a["article_id"]: a for a in arts}
    undo, done = [], 0
    for p in links:
        # An account or site made for an earlier article of this run is reused.
        if not p["account"]["account_id"]:
            again = account_by_domain(p["account"]["account_domain"])
            if again:
                p["account"] = again
        if not p["site"] and p["account"]["account_id"]:
            site_cache.pop(p["account"]["account_id"], None)
            p["site"] = matching_site(sites_of(p["account"]["account_id"]), p["place"])
        try:
            write_one(p, by_id[p["article_id"]], levels, undo)
            done += 1
        except urllib.error.HTTPError as e:
            print(f"   NOT linked {p['article_id'][:8]} {p['company']}: {e.msg[:200]}")
        (OUT / f"link-sites-undo-{stamp}.json").write_text(json.dumps(undo, indent=1, default=str))
    print(f"linked: {done}; undo file output/link-sites-undo-{stamp}.json")


if __name__ == "__main__":
    main()
