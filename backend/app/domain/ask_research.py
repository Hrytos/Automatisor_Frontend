"""Research packets for the Ask drawer's portfolio and ICP chats.

Port of frontend/src/lib/facilitiesAskResearch.js, api/facilitiesAskContext.js and
api/icpAskContext.js.
"""

from __future__ import annotations

import re

from app.core.db import rows
from app.core.jsutil import js_str
from app.domain.icp import icp_match_account_id, icp_match_site_id
from app.domain.research_fields import flatten_context_tier, serialize_context_tier, unpack_context_column
from app.domain.team_research import list_team_research_site_map

STOPWORDS = set(
    "about across and are ask best can compare disqualify does facility facilities focus for from give have has help how into its me most now our "
    "please portfolio priority rank recommend research right should show site sites tell that the their these this those top warehouse warehouses "
    "what when where which who why with would your many much".split()
)
ADDRESS_NOISE = set("ave avenue blvd boulevard court ct dr drive highway hwy lane ln rd road st street way".split())
SYNONYM_GROUPS = [
    ["labor", "labour", "headcount", "workforce", "hiring", "overtime", "staffing"],
    ["dock", "docks", "yard", "trailer", "loading"],
    ["workflow", "picking", "conveyor", "automation", "asrs", "wms"],
    ["sqft", "square", "footprint", "size"],
    ["shift", "shifts"],
]
THIN_SITE_CAP = 8
THIN_COMPANY_CAP = 6


def _sort_key(value) -> tuple:
    s = js_str(value or "")
    return (s.casefold(), s)


def _tier_has_facts(tier) -> bool:
    t = serialize_context_tier(tier)
    return bool(t) and t != "(no data)"


def _format_tier_block(raw) -> str:
    pack = unpack_context_column(raw)
    hi, al = _tier_has_facts(pack["high"]), _tier_has_facts(pack["all"])
    if not hi and not al:
        return ""
    return "\n".join(
        ["#### Well-verified", serialize_context_tier(pack["high"]) if hi else "(none)", "", "#### Additional findings", serialize_context_tier(pack["all"]) if al else "(none)"]
    )


def format_facilities_research(items: list | None, names: dict | None) -> str:
    """One block per portfolio facility; company research written once per account."""
    lst = [r for r in items or [] if (r or {}).get("site_id")]
    if not lst:
        return "No facilities are in this portfolio yet."
    names = names or {}
    lst.sort(key=lambda r: (_sort_key(names.get(r.get("account_id"))), _sort_key(r.get("site_address"))))
    written: set = set()
    blocks = []
    for r in lst:
        company = names.get(r.get("account_id")) or "Unknown account"
        address = js_str(r.get("site_address") or "").strip() or "Address unknown"
        lines = [f"## FACILITY: {company} — {address}", ""]
        body = _format_tier_block(r.get("account_level_context"))
        if not body:
            lines += ["### Company (shared)", "No company research yet.", ""]
        elif r.get("account_id") in written:
            lines += ["### Company (shared)", f"Same company research as the other {company} facilities in this portfolio. Use it as company or network background only. Do not treat it as this building.", ""]
        else:
            written.add(r.get("account_id"))
            lines += ["### Company (shared)", body, ""]
        site_body = _format_tier_block(r.get("site_level_context"))
        lines += ["### This facility", site_body] if site_body else ["### This facility", "Research for this facility is not ready. Do not infer its operations from sibling sites or from the company research."]
        blocks.append("\n".join(lines))
    return "\n\n".join(blocks)


def _normalize(value) -> str:
    return re.sub(r"\s+", " ", re.sub(r"[^a-z0-9\s]", " ", js_str(value or "").lower())).strip()


def _tokens(value) -> list[str]:
    return [t for t in _normalize(value).split(" ") if t and t not in STOPWORDS and (len(t) >= 4 or re.match(r"^\d{3,}$", t))]


def _address_tokens(address) -> list[str]:
    out = []
    for t in _normalize(address).split(" "):
        if not t or t in STOPWORDS or t in ADDRESS_NOISE:
            continue
        if t.isdigit():
            if len(t) >= 3:
                out.append(t)
        elif len(t) >= 4:
            out.append(t)
    return out


def _facts_from_tier(tier, name: str) -> list[dict]:
    if not isinstance(tier, dict):
        return []
    flat = flatten_context_tier(tier)
    if flat:
        return [{"section": f.get("section") or "", "label": f.get("label") or "", "value": f.get("value") or "", "description": f.get("description") or "", "tier": name} for f in flat]
    t = serialize_context_tier(tier)
    if not t or t == "(no data)":
        return []
    return [{"section": "", "label": "Research", "value": t, "description": "", "tier": name}]


def _facts_from_context(raw) -> list[dict]:
    pack = unpack_context_column(raw)
    by_key: dict = {}
    for f in [*_facts_from_tier(pack["high"], "high"), *_facts_from_tier(pack["all"], "all")]:
        key = f"{f['section']}|{f['label']}|{f['value']}".lower()
        cur = by_key.get(key)
        if not cur or (cur["tier"] != "high" and f["tier"] == "high"):
            by_key[key] = f
    return list(by_key.values())


def _site_named(record: dict, query: str) -> bool:
    company = _normalize(record["company"])
    if len(company) >= 3 and company in query:
        return True
    parts = _address_tokens(record["address"])
    numbers = [t for t in parts if t.isdigit()]
    words = [t for t in parts if not t.isdigit()]
    qt = set(query.split(" "))
    number_hit = any(t in qt for t in numbers)
    word_hits = [t for t in words if t in qt]
    if number_hit and word_hits:
        return True
    return any(len(t) >= 5 for t in word_hits)


def _expand_terms(query: str) -> list[str]:
    base = [t for t in _tokens(query) if not t.isdigit()]
    terms = list(dict.fromkeys(base))
    for t in base:
        group = next((g for g in SYNONYM_GROUPS if any(t.startswith(i) or i.startswith(t) for i in g)), None)
        if group:
            for i in group:
                if i not in terms:
                    terms.append(i)
    return terms


def _fact_matches(fact: dict, terms: list[str]) -> bool:
    leaf = js_str(fact.get("section") or "").split("›")[-1]
    hay = _normalize(f"{leaf or ''} {fact.get('label') or ''}")
    if not hay:
        return False
    return any(len(t) >= 4 and (t in hay or hay in t) for t in terms)


def _fact_line(f: dict) -> str:
    desc = f" — {js_str(f['description'])[:400]}" if f.get("description") else ""
    section = f"[{f['section']}] " if f.get("section") else ""
    return f"{section}{f['label']}: {f['value']}{desc}"


def _cap(facts: list, limit: int, verified_only: bool) -> list:
    verified = [f for f in facts if f["tier"] == "high"]
    chosen = verified if verified else facts
    pool = verified if verified_only and verified else chosen
    return pool[:limit]


def _render_tiers(facts: list) -> str:
    verified = [f for f in facts if f["tier"] == "high"]
    additional = [f for f in facts if f["tier"] != "high"]
    lines: list = []
    if verified:
        lines += ["#### Well-verified", "\n".join(_fact_line(f) for f in verified), ""]
    if additional:
        lines += ["#### Additional findings", "\n".join(_fact_line(f) for f in additional), ""]
    return "\n".join(lines).rstrip()


def select_facilities_research(items: list | None, names: dict | None, user_text) -> str:
    """Named site/company -> full research for those; matching topic -> matching facts; else verified only."""
    names = names or {}
    records = sorted(
        (
            {
                "siteId": str(r["site_id"]),
                "accountId": r.get("account_id"),
                "company": names.get(r.get("account_id")) or "Unknown account",
                "address": js_str(r.get("site_address") or "").strip() or "Address unknown",
                "companyFacts": _facts_from_context(r.get("account_level_context")),
                "siteFacts": _facts_from_context(r.get("site_level_context")),
            }
            for r in items or []
            if (r or {}).get("site_id")
        ),
        key=lambda x: (_sort_key(x["company"]), _sort_key(x["address"])),
    )
    if not records:
        return "No facilities are in this portfolio yet."
    query = _normalize(user_text)
    named = [r for r in records if _site_named(r, query)] if query else []
    terms = _expand_terms(query) if query and not named else []
    topic_hit = bool(terms) and any(any(_fact_matches(f, terms) for f in r["siteFacts"]) or any(_fact_matches(f, terms) for f in r["companyFacts"]) for r in records)
    mode = "named" if named else "topic" if topic_hit else "thin"
    named_ids = {r["siteId"] for r in named}
    if mode == "named":
        scope = (
            "Included for this question: full research for "
            + "; ".join(f"{r['company']} — {r['address']}" for r in named)
            + ". Other facilities are listed so you know they exist; their research was not expanded."
        )
    elif mode == "topic":
        scope = "Included for this question: every facility, limited to facts whose labels match what was asked. A facility with no matching facts still has research; it just has nothing on this topic."
    else:
        scope = "Included for this question: every facility, limited to well-verified findings. Additional estimates were left out so the whole portfolio can be compared."
    written: set = set()
    blocks = []
    for r in records:
        lines = [f"## FACILITY: {r['company']} — {r['address']}", ""]
        if mode == "named" and r["siteId"] not in named_ids:
            lines.append("Not expanded for this question. Do not invent this facility’s operations from the sites that were expanded.")
            blocks.append("\n".join(lines))
            continue
        cf, sf = r["companyFacts"], r["siteFacts"]
        if mode == "topic":
            cf = [f for f in cf if _fact_matches(f, terms)]
            sf = [f for f in sf if _fact_matches(f, terms)]
        elif mode == "thin":
            cf = _cap(cf, THIN_COMPANY_CAP, True)
            sf = _cap(sf, THIN_SITE_CAP, True)
        if not r["companyFacts"]:
            lines += ["### Company (shared)", "No company research yet.", ""]
        elif r["accountId"] in written:
            lines += ["### Company (shared)", f"Same company research as the other {r['company']} facilities in this portfolio. Use it as company or network background only. Do not treat it as this building.", ""]
        elif not cf:
            written.add(r["accountId"])
            lines += ["### Company (shared)", "No company facts match this question.", ""]
        else:
            written.add(r["accountId"])
            lines += ["### Company (shared)", _render_tiers(cf), ""]
        if not r["siteFacts"]:
            lines += ["### This facility", "Research for this facility is not ready. Do not infer its operations from sibling sites or from the company research."]
        elif not sf:
            lines += ["### This facility", "No labeled facts at this facility match the question. That is not the same as missing research. Do not borrow another site’s figures."]
        else:
            lines += ["### This facility", _render_tiers(sf)]
        blocks.append("\n".join(lines))
    return f"{scope}\n\n" + "\n\n".join(blocks)


async def get_facilities_ask_context(db, team_id: str, user_text: str = "") -> str:
    by_site = await list_team_research_site_map(db, team_id)
    items = list(by_site.values())
    account_ids = list(dict.fromkeys(r["account_id"] for r in items if r.get("account_id")))
    names: dict = {}
    if account_ids:
        for row in await rows(db.from_("accounts").select("account_id, company_name").in_("account_id", account_ids)):
            name = js_str(row.get("company_name") or "").strip()
            if name:
                names[row["account_id"]] = name
    return select_facilities_research(items, names, user_text)


# ---------- api/icpAskContext.js ----------


def icp_segment_context_scope(icp_id) -> str:
    return f"icp_segment:{icp_id}"


def icp_facility_context_scope(icp_id, site_id) -> str:
    return f"icp_segment:{icp_id}:{site_id}"


def icp_facility_topic_ref(icp_id, site_id) -> str:
    return f"{icp_id}:{site_id}"


def _serialize_facility_block(match: dict, research: dict | None) -> str:
    sid = icp_match_site_id(match)
    account_name = match.get("account_name") or (research or {}).get("account_name") or "(unknown account)"
    addr = js_str(match.get("facility_address") or match.get("facility") or (research or {}).get("site_address") or "").strip()
    label = addr or (f"Site {sid}" if sid else "(unknown facility)")
    fitment = match.get("fitment") or "(unknown)"
    if not research:
        return "\n".join([f"### {account_name} — {label}", f"**Fit: {fitment}**", "", "_Research data not loaded for this site._"])
    ac = unpack_context_column(research.get("account_level_context"))
    sc = unpack_context_column(research.get("site_level_context"))
    return "\n".join(
        [
            f"### {account_name} — {label}",
            f"**Fit: {fitment}**",
            "",
            "#### Account context (well-verified)",
            serialize_context_tier(ac["high"]) or "(none)",
            "",
            "#### Account context (additional)",
            serialize_context_tier(ac["all"]) or "(none)",
            "",
            "#### Site context (well-verified)",
            serialize_context_tier(sc["high"]) or "(none)",
            "",
            "#### Site context (additional)",
            serialize_context_tier(sc["all"]) or "(none)",
        ]
    )


async def get_icp_ask_context(
    db, team_id: str, criteria="", segment_name="", segment_fitment="Medium", matches=None, account_id_filter="", site_id_filter="", site_ids_include=None
) -> dict:
    by_site = await list_team_research_site_map(db, team_id)
    scoped = list(matches) if isinstance(matches, list) else []
    af, sf = js_str(account_id_filter or "").strip(), js_str(site_id_filter or "").strip()
    include = {js_str(i or "").strip() for i in site_ids_include if js_str(i or "").strip()} if isinstance(site_ids_include, list) and site_ids_include else None
    if af:
        scoped = [m for m in scoped if icp_match_account_id(m) == af]
    if sf:
        scoped = [m for m in scoped if icp_match_site_id(m) == sf]
    if include:
        scoped = [m for m in scoped if icp_match_site_id(m) in include]
    blocks = [_serialize_facility_block(m, by_site.get(icp_match_site_id(m)) if icp_match_site_id(m) else None) for m in scoped]
    return {
        "segmentName": js_str(segment_name or "").strip() or "(unnamed segment)",
        "criteria": js_str(criteria or "").strip() or "(no criteria provided)",
        "segmentFitment": segment_fitment or "Medium",
        "facilityCount": len(scoped),
        "facilityEvidence": "\n\n---\n\n".join(blocks) if blocks else "(no facilities in scope)",
    }
