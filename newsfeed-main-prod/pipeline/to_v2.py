"""Turn a news feed tag from the old 19-category list (queries/spec.json) into the
v2 shape (automatisor_category_spec): v2 category, sub type and value.

Used by pipeline/migrate_events.py for every new tag, and by
migration/standardize_article_categories.py for the one-time move of the old tags.

Each tag is a dict with the old fields (category_name, category_value, category_vendor,
category_status, category_value_text, company_name, site_id) and a "key" that names it
(the article_category_id, or "<article_id>|<old category name>" for a new tag).

Most tags map by the fixed tables below. Some v2 values are not in the old tag (a
counterparty name, a job title, a worker count, an amount): the model reads them from the
evidence sentence (ask_all). Answers are saved in output/standardize-answers.jsonl, so a
tag is read once.
"""

import json
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from .clients import ask_json, sb_all

HERE = Path(__file__).resolve().parents[1]

ANSWERS = HERE / "output" / "standardize-answers.jsonl"   # {"id": tag key, "sub_type", "value"}

# v1 category name -> (v2 category name, v2 sub type or None when it depends on the tag)
CATEGORY = {
    "Inventory type": ("Inventory and products", "product_category"),
    "Automation deployment age/history": ("Warehouse automation", None),
    "New facility opening detector": ("Facility changes", "new_facility_opening"),
    "Acquisitions": ("Deals", None),
    "Warehouse operation type classifier": ("Facility profile", "facility_type"),
    "Investments more than $100k": ("Company financials", "capital_investment"),
    "Economic development job creation announcement detector": ("Incentives and job creation", "jobs_announced"),
    "WMS age/upgrade history": ("Supply chain technologies", None),
    "Site size detector": ("Facility profile", "building_size"),
    "Facility expansion detector": ("Facility changes", "facility_expansion"),
    "layoffs/downsizing": ("Layoffs and restructuring", None),
    "Operations / supply chain leadership appointment": ("Leadership appointments", None),
    "Volume growth signal": ("Volume and demand", "volume_trend"),
    "Recent ownership change detector": (None, None),          # Ownership and funding, or Deals for a merger
    "Government incentive detector": ("Incentives and job creation", None),
    "Peak season hiring spike detector": ("Warehouse hiring", "peak_season_hiring"),
    "Mentions about labor scarcity/challenges": ("Labor scarcity", None),
    "New customer win detector": ("Customers and partners", "new_customer"),
    "Legal cases/mentions with labor unions": ("Labor unions", None),
}

# v1 values that change name in v2.
AUTOMATION_KIND = {
    "asrs": "asrs", "amr": "autonomous_mobile_robot", "robotic_picking": "robotic_picking",
    "palletizing": "robotic_palletizer", "truck_unloading": "robotic_trailer_unloader",
    "packing": "automated_packing", "voice_picking": "voice_or_light_picking",
    "automated_receiving": "automated_receiving", "autonomous_delivery": "autonomous_delivery",
    "production_line": "other", "other": "other", "unknown": "unknown",
    # conveyor_sortation: the model picks conveyor_system or automated_sorter
}
INVENTORY_VALUE = {"jansan_packaging": "industrial_products", "food_ingredients": "grocery_food"}
LAYOFF_KIND = {"layoff": "layoffs", "facility_closure": "facility_closure"}
UNION_KIND = {"contract": "union_contract", "strike": "union_strike", "election": "union_election",
              "organizing": "union_organizing"}
INCENTIVE_KIND = {"grant": "grant", "tax_abatement": "tax_abatement", "tax_credit": "tax_credit",
                  "ftz": "foreign_trade_zone"}
# Tags set by hand: article_category_id -> sub type.
HAND_SUB_TYPE = {
    "dabfcd77-caa2-4f29-a32e-967aed87101c": "grant",   # Macy's: "$51.9 million in financial incentives", no kind named
}
OWNERSHIP_KIND = {"ipo": "ownership_change", "sold": "ownership_change", "acquired": "ownership_change",
                  "spin_off": "ownership_change", "recapitalization": "refinancing", "other": "ownership_change"}

# What the model reads from the evidence sentence, per v1 category.
ASK = {
    "Acquisitions": ('"sub_type": "acquisition", "merger" or "joint_venture"; '
                     '"value": the name of the other company (the one bought, sold, or merged with). '
                     'Empty when no name is given.'),
    "Operations / supply chain leadership appointment": (
        '"sub_type": "c_suite_executive" for a chief officer or president, "supply_chain_leader" for a supply chain, '
        'logistics or distribution leader, else "operations_leader"; "value": the job title as written, empty when none.'),
    "layoffs/downsizing": ('"value": the number of workers affected, digits only, empty when no number is given.'),
    "Government incentive detector": (
        '"sub_type": "tax_credit", "grant", "tax_abatement", "foreign_trade_zone" or "government_loan"; '
        '"value": the amount in US dollars, digits only, empty when no amount is given.'),
    "Recent ownership change detector": (
        '"sub_type": "merger" when two companies merge, else one of "ownership_change", "private_equity_backing", '
        '"venture_capital_backing", "private_equity_buyout", "refinancing", "activist_investor"; '
        '"value": the name of the other firm (buyer, investor, or merger partner), empty when none.'),
    "Mentions about labor scarcity/challenges": (
        '"sub_type": "forklift_driver_shortage" when about forklift drivers, "skilled_worker_shortage" when about '
        'skilled or technical workers, else "general_labor_shortage".'),
    "Legal cases/mentions with labor unions": ('"value": the union name, empty when none is given.'),
    "conveyor_sortation": ('"sub_type": "automated_sorter" when the text names a sorter or sortation system, '
                           'else "conveyor_system".'),
}

SYSTEM = """You read one evidence sentence about a company and fill fields for a database. Answer in JSON only,
with the fields asked for. Use only what the sentence says. Do not guess."""


def needs_model(r):
    if r["category_name"] == "Automation deployment age/history":
        return "conveyor_sortation" if r["category_value"] == "conveyor_sortation" else None
    return r["category_name"] if r["category_name"] in ASK else None


def load_answers():
    if not ANSWERS.exists():
        return {}
    return {d["id"]: d for d in map(json.loads, ANSWERS.open())}


def ask_all(rows):
    saved = load_answers()
    todo = [r for r in rows if needs_model(r) and r["key"] not in saved]

    def run(r):
        what = ASK[needs_model(r)]
        user = (f"Company: {r['company_name']}\nTag: {r['category_name']} = {r['category_value']}\n"
                f"Evidence: {r.get('category_value_text') or ''}\n\nFields: {what}")
        return {"id": r["key"], **ask_json(SYSTEM, user)}

    ANSWERS.parent.mkdir(exist_ok=True)
    with ThreadPoolExecutor(8) as pool, ANSWERS.open("a") as f:
        for ans in pool.map(run, todo):
            if "error" in ans:
                continue
            f.write(json.dumps(ans) + "\n")
            saved[ans["id"]] = ans
    return saved


def digits(v):
    v = "".join(ch for ch in str(v or "") if ch.isdigit())
    return v or None


def convert(r, answers):
    """v1 tag -> (v2 category, sub type, value)."""
    name, value, vendor = r["category_name"], r["category_value"], r.get("category_vendor")
    cat, sub = CATEGORY[name]
    a = answers.get(r["key"], {})
    raw = a.get("value")
    if isinstance(raw, list):                 # the model sometimes gives a list: keep the first name
        raw = raw[0] if raw else ""
    ans_value = str(raw if raw is not None else "").strip() or None

    if name == "Inventory type":
        value = INVENTORY_VALUE.get(value, value)
    elif name == "Automation deployment age/history":
        sub = a.get("sub_type") if value == "conveyor_sortation" else AUTOMATION_KIND.get(value, value)
        value = vendor or "unknown"
    elif name == "WMS age/upgrade history":
        sub, value = value, vendor or "other"
    elif name == "Acquisitions":
        sub, value = a.get("sub_type") or "acquisition", ans_value
    elif name == "layoffs/downsizing":
        sub, value = LAYOFF_KIND.get(value, value), digits(ans_value)
    elif name == "Operations / supply chain leadership appointment":
        sub, value = a.get("sub_type") or "operations_leader", ans_value
    elif name == "Recent ownership change detector":
        sub = a.get("sub_type") or OWNERSHIP_KIND.get(value, "ownership_change")
        cat = "Deals" if sub == "merger" else "Ownership and funding"
        value = ans_value
    elif name == "Government incentive detector":
        sub = a.get("sub_type") or INCENTIVE_KIND.get(value, value)
        value = digits(ans_value)
    elif name == "Mentions about labor scarcity/challenges":
        sub = a.get("sub_type") or "general_labor_shortage"
    elif name == "Legal cases/mentions with labor unions":
        sub, value = UNION_KIND.get(value, value), ans_value
    sub = HAND_SUB_TYPE.get(r["key"], sub)
    return cat, sub, value


def check(row, spec_row):
    """Problems with a converted tag, judged by the v2 spec."""
    out = []
    if not spec_row:
        return ["no v2 spec row for this category and sub type"]
    value = row["category_value"]
    if spec_row["data_type"] == "enum" and value not in (spec_row["allowed_values"] or []):
        out.append(f"value not in v2 list: {value!r}")
    if spec_row["data_type"] == "number" and value is not None and not str(value).isdigit():
        out.append(f"value is not digits: {value!r}")
    if spec_row["level"] == "account" and row.get("site_id"):     # cleared by main() before this check
        out.append("site on an account-level sub type")
    # A local story (no account) is about one place that is not a stored site, so a site fact may stand without site_id.
    if spec_row["level"] == "site" and not row.get("site_id") and row.get("account_id"):
        out.append("no site on a site-level sub type")
    if row.get("category_status") not in (spec_row["status_values"] or []):
        out.append(f"status not in v2 list: {row.get('category_status')!r}")
    return out


def v2_spec() -> dict:
    """(v2 category name, sub type) -> spec row."""
    rows = sb_all("automatisor_category_spec?select=*")
    return {(s["category_name"], st): s for s in rows for st in s["sub_types"]}


def to_v2(tag: dict, answers: dict, by_sub: dict) -> tuple[dict, list[str]]:
    """The v2 fields for one tag, and the problems with them (empty when it fits the v2 spec).
    An account-level sub type gets no site."""
    cat, sub, value = convert(tag, answers)
    s = by_sub.get((cat, sub))
    new = {"spec_id": s["spec_id"] if s else None, "category_name": cat, "sub_type_category": sub,
           "category_value": value}
    if s and s["level"] == "account" and tag.get("site_id"):
        new["site_id"] = None
    return new, check({**tag, **new}, s)
