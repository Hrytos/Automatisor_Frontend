"""Check that every article link in automatisor_global_articles opens.

    python3 -I check_links.py                 # every row (main articles and copies): report only
    python3 -I check_links.py --since 2026-12-03

Each link is fetched like a browser (https, redirects followed). The result is one of:
  ok        the page loads with content
  broken    404 or 410, a "page not found" title, an empty page, or a redirect to the site's home page
  blocked   401/403/429/999 or a bot check: the site refuses scripts; it may open in a browser
  error     no answer (DNS, TLS, timeout) after two tries
The answers are saved in cache/link-checks.jsonl for a day, so a rerun asks only for new links.
Report: output/link-check-<time>.md and .json.
"""

import argparse
import gzip
import json
import re
import ssl
import sys
import time
import urllib.error
import urllib.request
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

from pipeline.clients import sb_all  # noqa: E402

CACHE = HERE / "cache" / "link-checks.jsonl"
OUT = HERE / "output"
DAY = 24 * 3600
UA = ("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) "
      "Chrome/131.0 Safari/537.36")
NOT_FOUND = re.compile(r"\b(404|page not found|not found|page (?:can(?:no|')t|could not) be found|no longer available|"
                       r"doesn'?t exist|does not exist|error 404|oops)\b", re.I)
BOT_CHECK = re.compile(r"just a moment|attention required|are you a robot|verify you are human|access denied|"
                       r"captcha|cf-browser-verification|enable javascript and cookies", re.I)


class _Redirects(urllib.request.HTTPRedirectHandler):
    """Python 3.10 does not follow 308 (permanent redirect, keep the method); browsers do."""
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if code == 308:
            code = 307  # the same handling: follow, keep the method
        return super().redirect_request(req, fp, code, msg, headers, newurl)

    def http_error_308(self, req, fp, code, msg, headers):
        return self.http_error_302(req, fp, code, msg, headers)


_opener = urllib.request.build_opener(_Redirects, urllib.request.HTTPSHandler(context=ssl.create_default_context()))


def fetch(url: str) -> dict:
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "text/html,application/xhtml+xml,*/*",
                                               "Accept-Language": "en-US,en;q=0.9", "Accept-Encoding": "gzip"})
    with _opener.open(req, timeout=25) as r:
        raw = r.read(400_000)
        if r.headers.get("Content-Encoding") == "gzip":
            try:
                raw = gzip.decompress(raw)
            except (OSError, EOFError):
                pass
        return {"status": r.status, "final": r.geturl(), "body": raw.decode("utf-8", "replace"),
                "type": r.headers.get("Content-Type", "")}


def path_of(url: str) -> str:
    return re.sub(r"^https?://[^/]+", "", url).split("?")[0].split("#")[0].rstrip("/")


def check(url: str) -> dict:
    url = re.sub(r"^http://", "https://", url.strip())  # what a browser opens
    last = None
    for attempt in range(2):
        try:
            got = fetch(url)
            break
        except urllib.error.HTTPError as e:
            if e.code in (404, 410):
                return {"result": "broken", "why": f"HTTP {e.code}"}
            if e.code in (401, 402, 403, 429, 999, 451):
                body = ""
                try:
                    body = e.read(50_000).decode("utf-8", "replace")
                except Exception:  # noqa: BLE001
                    pass
                return {"result": "blocked", "why": f"HTTP {e.code}" + (" bot check" if BOT_CHECK.search(body) else "")}
            last = f"HTTP {e.code}"
        except (urllib.error.URLError, TimeoutError, ssl.SSLError, ConnectionError, OSError, ValueError) as e:
            last = type(e).__name__ + ": " + str(getattr(e, "reason", e))[:80]
        time.sleep(1.5)
    else:
        return {"result": "error", "why": last}
    if "pdf" in got["type"].lower():
        return {"result": "ok", "why": "pdf", "final": got["final"]}
    body = got["body"]
    title = re.search(r"<title[^>]*>(.*?)</title>", body, re.S | re.I)
    title = re.sub(r"\s+", " ", title.group(1)).strip()[:150] if title else ""
    text = re.sub(r"<script.*?</script>|<style.*?</style>|<[^>]+>", " ", body, flags=re.S | re.I)
    words = len(text.split())
    if BOT_CHECK.search(title) or (words < 80 and BOT_CHECK.search(body)):
        return {"result": "blocked", "why": "bot check", "title": title}
    if NOT_FOUND.search(title):
        return {"result": "broken", "why": "not-found title", "title": title, "final": got["final"]}
    if path_of(url) and not path_of(got["final"]):
        return {"result": "broken", "why": "redirected to the home page", "title": title, "final": got["final"]}
    if words < 40:
        return {"result": "broken", "why": f"empty page ({words} words)", "title": title, "final": got["final"]}
    return {"result": "ok", "title": title, "final": got["final"], "words": words}


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--since")
    args = ap.parse_args()
    q = "automatisor_global_articles?select=article_id,article_url,title,company_name,duplicates,created_at&order=article_id"
    if args.since:
        q += f"&created_at=gte.{args.since}"
    rows = sb_all(q)
    saved = {}
    if CACHE.exists():
        for line in CACHE.open():
            d = json.loads(line)
            if time.time() - d["at"] < DAY:
                saved[d["url"]] = d["r"]
    todo = sorted({r["article_url"] for r in rows} - set(saved))
    print(f"rows {len(rows)}; links to check {len(todo)} ({len(saved)} saved from today)")
    done = [0]

    def one(url):
        r = check(url)
        with CACHE.open("a") as f:
            f.write(json.dumps({"url": url, "at": time.time(), "r": r}) + "\n")
        done[0] += 1
        if done[0] % 200 == 0:
            print(f"  checked {done[0]}", flush=True)
        return url, r

    with ThreadPoolExecutor(16) as pool:
        for url, r in pool.map(one, todo):
            saved[url] = r

    out = []
    for row in rows:
        r = saved[row["article_url"]]
        copy = isinstance(row.get("duplicates"), dict) and bool(row["duplicates"].get("duplicate_of"))
        out.append({**{k: row[k] for k in ("article_id", "article_url", "title", "company_name")},
                    "copy": copy, **r})
    stamp = time.strftime("%Y%m%d-%H%M%S")
    (OUT / f"link-check-{stamp}.json").write_text(json.dumps(out, indent=1))
    count = Counter((o["copy"], o["result"]) for o in out)
    print("main:", {k[1]: v for k, v in count.items() if not k[0]}, "| copies:", {k[1]: v for k, v in count.items() if k[0]})
    lines = [f"# Link check {stamp}", ""]
    for result in ("broken", "error", "blocked"):
        bad = [o for o in out if o["result"] == result]
        lines += [f"## {result} ({len(bad)})", ""]
        lines += [f"- {'copy ' if o['copy'] else ''}{o['article_id'][:8]} [{o['why']}] {o['title'][:80]} <{o['article_url']}>"
                  for o in sorted(bad, key=lambda o: o["article_url"])]
        lines.append("")
    (OUT / f"link-check-{stamp}.md").write_text("\n".join(lines))
    print(f"report: output/link-check-{stamp}.md")


if __name__ == "__main__":
    main()
