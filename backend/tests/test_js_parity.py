"""Python ports vs the original JavaScript (fixtures generated from commit afde8dd)."""

import json
from pathlib import Path

import pytest

from app.domain.ask_research import format_facilities_research, select_facilities_research
from app.domain.domains import company_name_from_domain, normalize_company_domain, normalize_domain, resolve_account_company_name
from app.domain.icp_pipeline import flatten_context_column
from app.domain.addresses import canonical_full_address, parse_address_components, parse_formatted_us_address
from app.domain.plans import can_add_more, merge_entitlements
from app.domain.research_fields import build_research_field_pool, flatten_context_tier, normalize_extracted_signals, serialize_context_tier, validate_evidence_fields
from app.domain.research_state import (
    account_signals_insights_need_work,
    addresses_match,
    dedupe_insight_rows,
    flatten_solution_keyed_list,
    merge_team_site_research_row,
    normalize_solution_keyed_list,
    parse_solution_fit,
    resolve_pre_assessment_status,
    site_signals_insights_need_work,
)
from app.domain.signals import build_insights

JS = json.loads((Path(__file__).parent / "fixtures" / "js_parity.json").read_text())

TIER = {
    "sections": [
        {"section_title": "Labor", "section_id": "labor", "items": [
            {"id": "kv", "title": "Hiring", "table_type": "key_value", "rows": [
                {"field": "hiring", "label": "Warehouse hiring volume", "value": "Seasonal surge", "description": "Multiple open warehouse roles"},
                {"field": "size", "label": "Building size", "value": 120000, "description": ""},
                {"field": "flag", "label": "Union", "value": True},
                {"field": "empty", "label": "Empty", "value": ""},
            ]},
            {"id": "grp", "title": "Group", "table_type": "group", "tables": [{"title": "Inner", "rows": [{"label": "Shifts", "value": "2", "description": "x" * 450}]}]},
            {"id": "ops", "title": "Ops", "table_type": "operational_snapshot", "operations": [{"operation": "Case Picking", "fields": [{"field": "auto", "label": "Automation", "value": "Manual", "description": "RF guns"}]}]},
            {"id": "rec", "title": "Equipment", "table_type": "records", "columns": [{"field": "name", "label": "Name"}, {"field": "qty", "label": "Qty"}],
             "records": [{"row": 1, "cells": {"name": {"value": "Forklift"}, "qty": {"value": 12, "description": "est"}}}, {"row": 2, "cells": {"qty": {"value": 3}}}]},
        ]},
    ],
}
REPORT = {
    "operations": {"picking": {"nature": {"value": {"site": {"high": "Each pick", "all": "Each and case"}}, "description": {"site": {"high": "from tour"}}}}},
    "facility_size": {"value": {"site": {"all": "200k"}, "account": {"high": "1M total"}}},
    "empty_node": {"value": {}},
}
CONTEXT = {"high": TIER, "all": {"sections": []}}
SIGNALS_RAW = {"signals": [
    {"signal": "Labor pressure", "description": "Hiring", "costOfNotAutomating": "x", "risk": "High", "confidence": "High",
     "evidenceFields": ["Warehouse hiring volume", "Unknown", "Warehouse hiring volume"]},
    {"signal": "Signal 2", "description": "placeholder", "evidenceFields": ["a"]},
    {"field": "Size", "description": "Big", "evidence_fields": ["Building size: 120000"], "confidence": "Low"},
    {"signal": "labor pressure", "description": "dup", "evidenceFields": ["x"]},
    {"signal": "No evidence", "description": "d"},
]}
RESEARCH_ROWS = [
    {"site_id": "s2", "account_id": "a1", "site_address": "2 B St, Austin, TX 78701", "account_level_context": CONTEXT, "site_level_context": {"all": TIER}},
    {"site_id": "s1", "account_id": "a1", "site_address": "1 Main St, Austin, TX 78701", "account_level_context": CONTEXT, "site_level_context": {}},
    {"site_id": "s3", "account_id": "a2", "site_address": "9 Dock Rd, Reno, NV 89501", "account_level_context": {}, "site_level_context": CONTEXT},
]
NAMES = {"a1": "Acme", "a2": "Zeta"}


def test_context_serialization():
    assert serialize_context_tier(TIER) == JS["serialize"]
    assert [serialize_context_tier({}), serialize_context_tier(""), serialize_context_tier("pre"), serialize_context_tier({"foo": 1})] == JS["serializeEmpty"]
    assert flatten_context_tier(TIER) == JS["flatten"]


def test_field_pool_and_signals():
    assert build_research_field_pool(REPORT, CONTEXT, "site") == JS["pool"]
    normalized = normalize_extracted_signals(SIGNALS_RAW)
    assert normalized == JS["normalized"]
    acct = validate_evidence_fields(normalized, REPORT, CONTEXT, "account")
    site = validate_evidence_fields(normalized, REPORT, CONTEXT, "site")
    assert acct == JS["validatedAcct"]
    assert site == JS["validatedSite"]
    assert build_insights(site, REPORT, CONTEXT, "site", "Site X") == JS["insightsSite"]
    assert build_insights(acct, REPORT, CONTEXT, "account") == JS["insightsAcct"]


def test_research_state():
    fits = [parse_solution_fit(v) for v in ["Yes", " Maybe ", '{"fitment":"No","score":"0.35"}', {"fitment": "Yes", "score": 1.2}, {"score": 0.5}, "garbage", None, 7]]
    assert fits == JS["solutionFit"]
    merged = merge_team_site_research_row(
        {"site_id": "s", "account_id": "a", "facility_level_signals": {}, "automatisor_site_research": [{"site_level_context": {"a": 1}, "site_report": None}]},
        {"account_level_context": {"b": 2}},
    )
    assert {k: v for k, v in merged.items() if v is not None} == {k: v for k, v in JS["mergeSite"].items() if v is not None}
    statuses = [
        resolve_pre_assessment_status("done", {"site_id": "s", "site_level_context": {"a": 1}, "account_level_context": {}}),
        resolve_pre_assessment_status("running", None),
        resolve_pre_assessment_status("", None),
        resolve_pre_assessment_status("done", None, "Yes"),
    ]
    assert statuses == JS["preAssessment"]
    keyed = [
        flatten_solution_keyed_list([{"signal": "a"}]),
        flatten_solution_keyed_list({"1": [{"signal": "a"}], "2": [{"signal": "b"}]}),
        flatten_solution_keyed_list({"1": [{"signal": "a"}], "2": [{"signal": "b"}]}, solution_key="2"),
        flatten_solution_keyed_list({"5": [{"signal": "x"}]}, solution_keys=["1", "2"]),
        flatten_solution_keyed_list({"signals": [{"signal": "n"}]}, nested_key="signals"),
    ]
    assert keyed == JS["keyed"]
    assert [normalize_solution_keyed_list(r, "signals") for r in [[{"a": 1}], [], {"1": [], "2": [1], "x": "no"}, {"signals": [1]}]] == JS["normalizedKeyed"]
    rows = [
        {"key": "k1", "field": "Size", "value": "100", "confidence": "Medium", "description": "short", "facility": "A"},
        {"key": "k2", "field": "size", "value": "100 ", "confidence": "High", "description": "longer one", "facility": "a"},
        {"key": "k3", "field": "Size", "value": "100", "siteId": "s1", "confidence": "Low"},
        {"key": "k4", "field": "", "value": "x"},
    ]
    assert dedupe_insight_rows(rows) == JS["dedupe"]
    assert [
        account_signals_insights_need_work({"account_level_signals": {"1": [{"signal": "a", "evidenceFields": ["x"]}]}, "account_level_insights": {"1": [{}]}}),
        account_signals_insights_need_work({"account_level_signals": {"1": [{"signal": "a"}]}, "account_level_insights": {"1": [{}]}}),
        site_signals_insights_need_work({"facility_level_signals": []}),
    ] == JS["needWork"]
    assert [addresses_match("1 Main St, Austin, TX, United States", "1 main st, austin, tx"), addresses_match("", "x")] == JS["addrMatch"]


@pytest.mark.parametrize(
    "question,key",
    [("what should we prioritise", "facilitiesThin"), ("tell me about hiring and overtime", "facilitiesTopic"), ("zeta reno site", "facilitiesNamed")],
)
def test_facilities_ask_research(question, key):
    assert select_facilities_research(RESEARCH_ROWS, NAMES, question) == JS[key]


def test_facilities_format():
    assert format_facilities_research(RESEARCH_ROWS, NAMES) == JS["facilitiesFormat"]


def test_plans_domains_addresses():
    assert merge_entitlements(
        {"limits": {"a": 1}, "features": {"x": True, "integrations": {"s": True}}, "support": "basic"},
        {"limits": {"b": 2}, "features": {"integrations": {"t": True}}, "support": None},
    ) == JS["entitlements"]
    assert [can_add_more(1, 1, 2), can_add_more(1, 2, 2), can_add_more(5, 5, None), can_add_more(1, 1, "x")] == JS["canAdd"]
    got = [
        [normalize_domain(d), company_name_from_domain(d), resolve_account_company_name(" Fallback ", d), normalize_company_domain(d + ":8080")]
        for d in ["https://www.Target.com/stores?x=1", "acme-corp.co.uk", "", "http://foo.bar#x"]
    ]
    assert got == JS["domains"]
    addresses = [
        canonical_full_address("1 Main St, Austin, TX 78701, USA", {"street": "1 Main St", "city": "Austin", "state": "TX", "zip": "78701"}),
        canonical_full_address("1 Main St, Austin, TX 78701, United States", {}),
        parse_formatted_us_address("1100 Valley Rd, Oconomowoc, WI 53066-1234, USA"),
        parse_formatted_us_address("somewhere 90210"),
        parse_address_components(
            [{"types": ["street_number"], "longText": "12"}, {"types": ["route"], "long_name": "Elm St"}, {"types": ["locality"], "longText": "Reno"},
             {"types": ["administrative_area_level_1"], "shortText": "NV"}, {"types": ["country"], "short_name": "US"}]
        ),
    ]
    assert addresses == JS["addresses"]


def test_icp_flatten():
    assert flatten_context_column({"high": TIER, "report_context_all": TIER}) == JS["icpFlatten"]
