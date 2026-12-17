"""OpenAI, Supabase and Exa calls. Standard library only, no packages to install.

Keys come from the ABM-poc root .env:
  VITE_OPENAI_API_KEY, VITE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY, EXA_API_KEY
"""

import json
import os
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

PROD = Path(__file__).resolve().parents[1]          # newsfeed-main-prod
REPO = PROD.parent                                  # ABM-poc
PROMPTS = PROD / "prompts"

# On a server there is no .env: the keys are already environment variables.
for _line in ((REPO / ".env").read_text().splitlines() if (REPO / ".env").exists() else []):
    if "=" in _line and not _line.strip().startswith("#"):
        _k, _v = _line.split("=", 1)
        os.environ.setdefault(_k.strip(), _v.strip())

MODEL = os.environ.get("FEED_MODEL") or "gpt-5.6-luna"
FACT_CHECK_MODEL = os.environ.get("FEED_FACT_CHECK_MODEL") or MODEL
SB_URL = os.environ["VITE_SUPABASE_URL"]
SB_KEY = os.environ["VITE_SUPABASE_ANON_KEY"]


def prompt(name: str) -> str:
    """A prompt file without its leading <!-- comment -->."""
    text = (PROMPTS / name).read_text()
    if text.startswith("<!--"):
        text = text[text.index("-->") + 3:]
    return text.strip()


# ── OpenAI ────────────────────────────────────────────────────────────────────

USAGE_LOG = PROD / "output" / "llm-usage.jsonl"


def log_usage(model: str, usage: dict) -> None:
    """One line per OpenAI call in output/llm-usage.jsonl: the step (the calling file), the model and the tokens.
    OpenAI returns these counts with every answer; without this log they were dropped (2026-12-04)."""
    import inspect
    caller = next((Path(f.filename).stem for f in inspect.stack()[2:] if Path(f.filename).stem != "clients"), "?")
    details = usage.get("prompt_tokens_details") or {}
    out = usage.get("completion_tokens_details") or {}
    line = {"at": time.strftime("%Y-%m-%dT%H:%M:%S"), "step": caller, "model": model,
            "input": usage.get("prompt_tokens", 0), "cached": details.get("cached_tokens", 0),
            "output": usage.get("completion_tokens", 0), "reasoning": out.get("reasoning_tokens", 0)}
    try:
        USAGE_LOG.parent.mkdir(exist_ok=True)
        with USAGE_LOG.open("a") as f:
            f.write(json.dumps(line) + "\n")
    except OSError:
        pass  # the log never stops a run


def ask_json(system: str, user: str, model: str = MODEL, retries: int = 3, effort: str | None = None) -> dict:
    """One chat call in JSON mode. Returns {"error": ...} after the last retry.
    effort: the model's reasoning effort (none, low, medium, high, xhigh); None is the model's default."""
    payload = {
        "model": model,
        "response_format": {"type": "json_object"},
        "messages": [{"role": "system", "content": system}, {"role": "user", "content": user}],
    }
    if effort:
        payload["reasoning_effort"] = effort
    body = json.dumps(payload).encode()
    for attempt in range(retries + 1):
        try:
            req = urllib.request.Request(
                "https://api.openai.com/v1/chat/completions", data=body,
                headers={"Authorization": f"Bearer {os.environ['VITE_OPENAI_API_KEY']}",
                         "Content-Type": "application/json"})
            with urllib.request.urlopen(req, timeout=180) as r:
                payload = json.load(r)
            log_usage(model, payload.get("usage") or {})
            return json.loads(payload["choices"][0]["message"]["content"])
        except (urllib.error.HTTPError, urllib.error.URLError, TimeoutError, ValueError) as e:
            if attempt == retries:
                return {"error": str(e)[:300]}
            time.sleep(2 * 2 ** attempt)


# ── Supabase (PostgREST) ──────────────────────────────────────────────────────

def sb(method: str, path: str, body=None, prefer: str = "return=representation", range_: str | None = None):
    headers = {"apikey": SB_KEY, "Authorization": f"Bearer {SB_KEY}", "Content-Type": "application/json",
               "Prefer": prefer}
    if range_:
        headers["Range"] = range_
    req = urllib.request.Request(f"{SB_URL}/rest/v1/{path}", method=method, headers=headers,
                                 data=json.dumps(body).encode() if body is not None else None)
    try:
        # A time limit: without one, a stalled connection hangs the whole run (seen 2026-12-03).
        with urllib.request.urlopen(req, timeout=60) as r:
            raw = r.read()
    except urllib.error.HTTPError as e:
        # Keep PostgREST's own message ("null value in column ..."): a bare "400 Bad Request" says nothing.
        detail = e.read().decode(errors="replace")[:500]
        raise urllib.error.HTTPError(e.url, e.code, f"{e.msg}: {method} {path.split('?')[0]}: {detail}", e.hdrs, None) from None
    return json.loads(raw) if raw else None


def sb_all(path: str) -> list:
    """Every row of a GET, 1,000 at a time."""
    rows, start = [], 0
    while True:
        page = sb("GET", path, range_=f"{start}-{start + 999}")
        rows += page
        if len(page) < 1000:
            return rows
        start += 1000


def in_list(values) -> str:
    """A PostgREST in.(...) filter value."""
    return "in.(" + ",".join(urllib.parse.quote(f'"{v}"') for v in values) + ")"


# ── Exa ───────────────────────────────────────────────────────────────────────

def exa_contents(urls: list[str]) -> dict[str, dict]:
    """Fetch article text for up to 100 URLs. Returns {url: {"text", "title", "publishedDate"}}."""
    if not urls:
        return {}
    global _exa_key_index
    keys = _exa_keys()
    while _exa_key_index < len(keys):
        index = _exa_key_index
        req = urllib.request.Request(
            "https://api.exa.ai/contents", method="POST",
            headers={"x-api-key": keys[index], "Content-Type": "application/json"},
            data=json.dumps({"urls": urls, "text": True}).encode())
        try:
            with urllib.request.urlopen(req, timeout=120) as r:
                results = json.load(r).get("results") or []
        except urllib.error.HTTPError as e:
            detail = e.read()[:200].decode("utf-8", "replace")
            if e.code in (401, 402, 403) or (e.code == 429 and "credit" in detail.lower()):
                if _exa_key_index == index:  # out of credit: the next key
                    _exa_key_index += 1
                continue
            return {}
        except (urllib.error.URLError, TimeoutError, ValueError):
            return {}
        return {x.get("url"): x for x in results if x.get("text")}
    return {}


# EXA_API_KEYS (comma separated) or EXA_API_KEY; the next key is used when one is out of credit, as vite.config.js does.
_exa_key_index = 0


def _exa_keys() -> list[str]:
    raw = (os.environ.get("EXA_API_KEYS") or os.environ.get("EXA_API_KEY") or "").strip('"')
    return [k.strip() for k in raw.split(",") if k.strip()]
