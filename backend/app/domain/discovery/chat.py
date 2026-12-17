"""Discover chat turn: classify, search, answer, save. Port of services/discovery/{chat,runTurn}.js."""

from __future__ import annotations

import asyncio
import re
from datetime import datetime, timezone

from app.core.auth import CurrentUser
from app.core.endpoint import endpoint
from app.core.errors import AppError
from app.core.jsutil import js_str
from app.domain.chats import (
    append_messages_db,
    chat_owner,
    find_or_create_discovery_session_db,
    get_owned_session_row,
    public_chat_messages,
)
from app.domain.discovery.ask_sites import (
    answer_about_sites,
    evidence_text,
    is_kind,
    known_site_test,
    last_shown_sites,
    sites_in_place,
    tags_of,
    zip_of_location,
)
from app.domain.discovery.search import (
    NEARBY_LIMIT,
    NeedsSpecificAddress,
    classify,
    find_area_sites,
    find_nearby_sites,
    find_zip_sites,
    map_limited,
    progress,
    resolve_anchor,
)

# Most sites an area search shows by default (a search near an address: NEARBY_LIMIT, 10).
AREA_LIMIT = 5
MAX_SCREENED = 10
# Our own sites shown for one answer; the rest are counted in the sentence.
MAX_OUR_SITES_SHOWN = 25
# Site ids kept on an answer for "show me the others" (the next pages).
MAX_MORE_IDS = 500
CARD_HINT = "For more details, click a facility to open its card and use Ask Automatisor."
# Discover finds and describes sites; judging them as sales targets is for the facility card,
# which knows the solution, the research and the account.
QUALIFY_REPLY = "To answer questions like this, click a facility to open its card and use Ask Automatisor."
# The words decide too, in case the router misses the flag.
QUALIFY_WORDS = re.compile(
    r"\b(approach|prospect|prioriti[sz]e|focus on|go after|pursue|reach out|(should|do|can) (i|we) target|"
    r"best (fit|opportunit|bet|lead|prospect)|worth (it|pursuing|going)|qualif|good fit|most likely to (buy|need))",
    re.I,
)

STATE_LABEL = {
    "AL": "Alabama", "AK": "Alaska", "AZ": "Arizona", "AR": "Arkansas", "CA": "California", "CO": "Colorado",
    "CT": "Connecticut", "DE": "Delaware", "DC": "Washington, DC", "FL": "Florida", "GA": "Georgia", "HI": "Hawaii",
    "ID": "Idaho", "IL": "Illinois", "IN": "Indiana", "IA": "Iowa", "KS": "Kansas", "KY": "Kentucky", "LA": "Louisiana",
    "ME": "Maine", "MD": "Maryland", "MA": "Massachusetts", "MI": "Michigan", "MN": "Minnesota", "MS": "Mississippi",
    "MO": "Missouri", "MT": "Montana", "NE": "Nebraska", "NV": "Nevada", "NH": "New Hampshire", "NJ": "New Jersey",
    "NM": "New Mexico", "NY": "New York", "NC": "North Carolina", "ND": "North Dakota", "OH": "Ohio", "OK": "Oklahoma",
    "OR": "Oregon", "PA": "Pennsylvania", "RI": "Rhode Island", "SC": "South Carolina", "SD": "South Dakota",
    "TN": "Tennessee", "TX": "Texas", "UT": "Utah", "VT": "Vermont", "VA": "Virginia", "WA": "Washington",
    "WV": "West Virginia", "WI": "Wisconsin", "WY": "Wyoming",
}


def shown_site(site: dict) -> dict:
    """One of our sites in the shape the results use (and the session stores)."""
    return {
        "siteId": site.get("siteId") or "",
        "placeId": site.get("placeId") or "",
        "name": site.get("name"),
        "address": site.get("address"),
        "lat": site.get("lat"),
        "lng": site.get("lng"),
        "website": site.get("website") or "",
        "mapsUri": site.get("mapsUri") or "",
        "facilityTypes": tags_of(site),
        "reason": evidence_text(site),
    }


def where_label(city: str = "", state: str = "", zip_code: str = "") -> str:
    """"in Memphis, TN", "in Ohio", "in 38116"."""
    if zip_code:
        return f"in {zip_code}"
    if city:
        return f"in {city}{f', {state}' if state else ''}"
    if state:
        return f"in {STATE_LABEL.get(state, state)}"
    return "here"
TYPE_LABEL = {
    "distribution_center": ["distribution center", "distribution centers"],
    "fulfillment_center": ["fulfillment center", "fulfillment centers"],
    "cold_storage": ["cold storage site", "cold storage sites"],
    "cross_dock": ["cross-dock site", "cross-dock sites"],
    "third_party_logistics": ["3PL", "3PLs"],
}


def _name_for(wanted: str, n: int) -> str:
    pair = TYPE_LABEL.get(wanted)
    return (pair[0] if n == 1 else pair[1]) if pair else ""


def narrow_to_type(sites: list, wanted: str, where: str, noun: str = "facilities", tail: str = "") -> dict:
    if wanted not in TYPE_LABEL:
        return {"sites": sites, "text": f"Showing {len(sites)} {noun} {where}.{tail}"}
    matched = [s for s in sites if wanted in (s.get("facilityTypes") or [])]
    if matched:
        return {"sites": matched, "text": f"Showing {len(matched)} {_name_for(wanted, len(matched))} {where}.{tail}"}
    return {"sites": sites, "text": f"I could not find {_name_for(wanted, 2)} {where} — showing the {len(sites)} {noun} I did find.{tail}"}


def ask_for_specific_address(err: NeedsSpecificAddress) -> str:
    if err.kind == "bad-zip":
        return f"{err.input} is not a US ZIP code I can find — I think it is a typo. Could you check it and send another, or give me a street address instead?"
    if err.kind == "not-us":
        return f'I can only search US locations, and "{err.input}" is not one. Give me a US city, address or ZIP.'
    if err.kind == "no-zip":
        return f"I found {err.resolved}, but it runs across too many ZIP codes for me to search from one point. Could you add a building number, or give me the ZIP?"
    if err.kind == "unknown":
        return f'I could not find "{err.input}". Try writing it a different way — the street with the city after it, or the ZIP on its own.'
    return f'"{err.input}" covers a lot of ground. Which part should I search? A street address works, or a ZIP.'


def list_names(rows: list) -> str:
    names = [f'"{r["input"]}"' for r in rows]
    if len(names) == 1:
        return names[0]
    return f"{', '.join(names[:-1])} and {names[-1]}"


def skipped_note(dropped: list) -> str:
    names = list_names(dropped)
    every = "both" if len(dropped) == 2 else "all"
    plural = len(dropped) > 1
    them_it = "them" if plural else "it"
    kinds = {r["kind"] for r in dropped}
    if len(kinds) == 1:
        k = dropped[0]["kind"]
        if k == "too-broad":
            return f"{names} {f'{every} cover' if plural else 'covers'} a large area — send me a street address or a ZIP there and I will check {them_it} too."
        if k == "no-zip":
            return f"{names} {'run' if plural else 'runs'} across too many ZIP codes to search from one point — add a building number and I will check {them_it} too."
        if k == "bad-zip":
            return f"{names} {'are not ZIP codes' if plural else 'is not a ZIP code'} I can find — check {them_it} and I will search {them_it} next."
        if k == "unknown":
            return f"I could not find {names} — write {them_it} another way and I will check {them_it} too."
        if k == "not-us":
            return f"I left out {names}: US locations are all I can search."
    return f"I could not search {names} yet — send {them_it} to me with a street address or ZIP and I will check {them_it}."


def why_none_work(dropped: list) -> str:
    if len(dropped) == 1:
        return dropped[0]["why"]
    names = list_names(dropped)
    every = "both" if len(dropped) == 2 else "all"
    kinds = {r["kind"] for r in dropped}
    if len(kinds) == 1:
        k = dropped[0]["kind"]
        if k == "too-broad":
            return f"{names} {every} cover a lot of ground. Give me a street address or a ZIP inside whichever one you want."
        if k == "bad-zip":
            return f"{names} are not US ZIP codes I can find. Could you check them and send one again, or give me a street address?"
        if k == "not-us":
            return f"I could not find {names} in the US, and US locations are all I can search."
        if k == "unknown":
            return f"I could not find {names}. Try writing them a different way — the street with the city after it, or the ZIP on its own."
    return " ".join(r["why"] for r in dropped)


def result_metadata(result: dict | None) -> dict | None:
    """What the assistant turn keeps (stored on the chat message's metadata)."""
    if not result:
        return None
    if result.get("kind") == "sites":
        return {
            "kind": "sites",
            "source": result.get("source") or "search",
            "search_more": result.get("searchMore"),
            # Our sites not shown yet, for "show me the others".
            "more": result.get("more"),
            "resolved_address": result.get("resolvedAddress"),
            "zip": result.get("zip"),
            "radius_miles": result.get("radiusMiles"),
            "fallback_used": bool(result.get("fallbackUsed")),
            "sites": [
                {
                    **({"site_id": s["siteId"]} if s.get("siteId") else {}),
                    "place_id": s.get("placeId"), "name": s.get("name"), "address": s.get("address"), "zip": s.get("zip"),
                    "lat": s.get("lat"), "lng": s.get("lng"), "distance_miles": s.get("distanceMiles"), "site_type": s.get("siteType"),
                    "facility_types": s.get("facilityTypes") or [], "website": s.get("website"), "maps_uri": s.get("mapsUri"),
                    "reason": s.get("reason"), "sources": s.get("citations") or [],
                }
                for s in result.get("sites") or []
            ],
        }
    if result.get("kind") == "area":
        return {
            "kind": "area",
            "area": result.get("area"),
            "submarkets": result.get("submarkets") or [],
            "proposed": result.get("proposed"),
            "verified_count": result.get("verified"),
            "sites": [
                {
                    "place_id": s.get("placeId"), "name": s.get("name"), "address": s.get("address"), "zip": s.get("zip"),
                    "lat": s.get("lat"), "lng": s.get("lng"), "submarket": s.get("submarket"), "facility_types": s.get("facilityTypes") or [],
                    "verified": True, "address_disputed": bool(s.get("addressDisputed")), "claimed_address": s.get("claimedAddress") or "",
                    "website": s.get("website"), "maps_uri": s.get("mapsUri"), "reason": s.get("reason"), "sources": s.get("sources") or [],
                }
                for s in result.get("sites") or []
            ],
        }
    if result.get("kind") == "choose":
        return {"kind": "choose", "locations": result.get("locations") or []}
    # An answer with nothing to show can still offer a search for new sites.
    if result.get("searchMore"):
        return {"kind": "message", "search_more": result["searchMore"]}
    return None


async def answer(
    query: str,
    address_override: str = "",
    history=None,
    context: dict | None = None,
    force_search: bool = False,
    limit: int | None = None,
) -> dict:
    """One chat turn. `context["sites"]` are the sites we know (the map's `account_sites`),
    `context["viewSites"]` the ones in the map view and `context["viewPlace"]` the place at its
    centre. Questions about sites (ask_sites) are answered from them. A search first shows the
    sites we already have in that place, with "Search for new warehouses" (searchMore); with none
    there, or with `force_search`, it runs the live search."""
    result = await _answer_question(query, address_override, history or [], context or {}, force_search, limit)
    # Advice and details: the usual answer, then where to learn more.
    if result.get("facilityHelp") and result.get("text"):
        return {**result, "text": f"{result['text']} {CARD_HINT}"}
    return result


async def _answer_question(
    query: str, address_override: str, history: list, context: dict, force_search: bool, limit: int | None = None
) -> dict:
    text = js_str(query or "").strip()
    if not text:
        return {"kind": "message", "text": "Ask me to find warehouse sites near a place, or about the sites we know."}
    progress("intent", "reading your question")
    view_place = context.get("viewPlace") if isinstance(context.get("viewPlace"), dict) else {}
    intent = await classify(text, history, js_str(view_place.get("label") or ""))
    if intent["intent"] == "other":
        return {"kind": "message", "text": intent["reply"] or "I can only help with warehouse sites.", "intent": intent["intent"]}

    known = context.get("sites") if isinstance(context.get("sites"), list) else []
    view_sites = context.get("viewSites") if isinstance(context.get("viewSites"), list) else []

    # "Show me the other 25": the next page of the sites we have, never a new search.
    if intent["more"] and not force_search:
        last = next((m for m in reversed(history) if (m or {}).get("role") == "assistant"), None) or {}
        md = last.get("metadata") if isinstance(last.get("metadata"), dict) else {}
        pending = md.get("more") if isinstance(md.get("more"), dict) else None
        page = _next_our_page(pending, known, intent["intent"]) if pending and pending.get("site_ids") else None
        if page:
            return page
        # All of ours are shown already: then new ones from a live search.
        if md.get("source") == "ours" and intent["locations"]:
            kind = "nearby_sites" if zip_of_location(intent["locations"][0]) else "area_sites"
            result = await _search_answer(text, {**intent, "intent": kind}, known=known, limit=limit)
            return {**result, "text": f"That's every site we have there, so I searched for new ones. {result.get('text') or ''}".strip()}

    if intent["intent"] == "ask_sites" and (intent["qualify"] or QUALIFY_WORDS.search(text)):
        return {"kind": "message", "source": "ours", "intent": intent["intent"], "text": QUALIFY_REPLY}

    if intent["intent"] == "ask_sites":
        # The words decide too: the model can miss the flag.
        in_view = intent["inView"] or bool(re.search(r"\b(in (the )?view|on (the )?map|on (the )?screen)\b", text, re.I))
        reply = (
            await _ask_about_view(text, intent, history, view_sites, view_place)
            if in_view
            else await _ask_about_sites(text, intent, history, known, view_sites, force_search, address_override, limit)
        )
        return {**reply, "facilityHelp": intent["facilityHelp"] and reply.get("source") == "ours"}

    if not force_search and not address_override:
        ours = _our_sites_answer(text, intent, known)
        if ours:
            return ours
    return await _search_answer(text, intent, address_override=address_override, known=[] if address_override else known, limit=limit)


def _more_of(rest: list, total: int, noun: str, where: str, query: str) -> dict | None:
    """What an answer keeps of our sites it did not show, for "show me the others"."""
    site_ids = [s.get("siteId") for s in rest if s.get("siteId")][:MAX_MORE_IDS]
    return {"site_ids": site_ids, "total": total, "noun": noun, "where": where, "query": query} if site_ids else None


def _next_our_page(pending: dict, known: list, intent_name: str) -> dict | None:
    """The next page of our sites an earlier answer did not show."""
    by_id = {s.get("siteId"): s for s in known if s.get("siteId")}
    rest = [by_id[i] for i in pending.get("site_ids") or [] if i in by_id]
    if not rest:
        return None
    shown, left = rest[:MAX_OUR_SITES_SHOWN], rest[MAX_OUR_SITES_SHOWN:]
    where = f" {pending['where']}" if pending.get("where") else ""
    of = f" of the {pending['total']} {pending.get('noun') or 'sites'}{where}" if pending.get("total") else ""
    if left:
        text = f"Here are {len(shown)} more{of}."
    else:
        text = f"Here {'is the last one' if len(shown) == 1 else f'are the other {len(shown)}'}{of}."
    return {
        "kind": "sites",
        "source": "ours",
        "intent": intent_name,
        "sites": [shown_site(s) for s in shown],
        "text": text,
        "more": {**pending, "site_ids": [s.get("siteId") for s in left]} if left else None,
        "searchMore": {"query": pending["query"]} if pending.get("query") else None,
    }


def _our_sites_answer(text: str, intent: dict, known: list) -> dict | None:
    """The sites we already have where they asked, or None when there are none (then we search)."""
    zip_code = zip_of_location(intent["locations"][0] if intent["locations"] else "") if intent["intent"] == "nearby_sites" else ""
    # A street address with no ZIP: search from it (a city filter would be too broad).
    if intent["intent"] == "nearby_sites" and not zip_code:
        return None
    place = {"zip_code": zip_code} if zip_code else {"state": intent["state"], "city": intent["city"]}
    if not any(place.values()):
        return None
    matching = [s for s in sites_in_place(known, **place) if is_kind(s, intent["facilityType"])]
    if not matching:
        return None
    noun = _name_for(intent["facilityType"], len(matching)) or ("warehouse site" if len(matching) == 1 else "warehouse sites")
    where = where_label(intent["city"], intent["state"], zip_code)
    shown = matching[:MAX_OUR_SITES_SHOWN]
    tail = f"; here are {len(shown)} of them" if len(matching) > len(shown) else ""
    return {
        "kind": "sites",
        "source": "ours",
        "intent": intent["intent"],
        "sites": [shown_site(s) for s in shown],
        "text": f"We already have {len(matching)} {noun} {where}{tail}.",
        "more": _more_of(matching[MAX_OUR_SITES_SHOWN:], len(matching), noun, where, text),
        "searchMore": {"query": text},
    }


async def _ask_about_view(text: str, intent: dict, history: list, view_sites: list, view_place: dict) -> dict:
    """A question about the sites in the map view, answered from those only. It never searches by
    itself; when they cannot answer, "Search for new warehouses" is offered for the map centre."""
    kind = _name_for(intent["facilityType"], 2) or "warehouses"
    near = js_str(view_place.get("zip") or view_place.get("label") or "")
    search_more = {"query": f"{kind} near {near}"} if near else None
    if not view_sites:
        return {
            "kind": "message",
            "source": "ours",
            "intent": intent["intent"],
            "text": "There are no sites in the map view. Move or zoom the map to an area with sites, then ask again.",
            "searchMore": search_more,
        }
    progress("answering", f"reading {len(view_sites)} sites")
    reply = await answer_about_sites(text, history, view_sites, "These are the sites in the map view right now.", intent["facilityType"])
    shown = reply["sites"][:MAX_OUR_SITES_SHOWN]
    return {
        "kind": "sites" if shown else "message",
        "source": "ours",
        "intent": intent["intent"],
        "sites": [shown_site(s) for s in shown],
        "text": reply["text"],
        "more": _more_of(reply["sites"][MAX_OUR_SITES_SHOWN:], len(reply["sites"]), "sites", "in view", ""),
        "searchMore": search_more,
    }


async def _ask_about_sites(
    text: str,
    intent: dict,
    history: list,
    known: list,
    view_sites: list,
    force_search: bool,
    address_override: str,
    limit: int | None = None,
) -> dict:
    """A question about sites, answered from the ones we know; a live search when they cannot answer it."""
    zip_code = zip_of_location(intent["locations"][0] if intent["locations"] else "")
    where = where_label(intent["city"], intent["state"], zip_code)
    pool: list = []
    scope = ""
    if intent["company"]:
        pool = sites_in_place(known, company=intent["company"], state=intent["state"])
        scope = f"These are all the sites we know for {intent['company']}{f' {where}' if intent['state'] else ''}."
    if not pool and intent["aboutShown"]:
        pool, scope = last_shown_sites(history, known), "These are the sites the last answer showed."
    if not pool and not intent["company"] and (zip_code or intent["state"] or intent["city"]):
        pool = sites_in_place(known, zip_code=zip_code) if zip_code else sites_in_place(known, state=intent["state"], city=intent["city"])
        scope = f"These are the sites we know {where}."
    # A place they named with none of ours is an answer of its own, not a cue to reuse the last list.
    if not pool and not intent["company"] and not (intent["oursOnly"] and intent["locations"]):
        pool, scope = last_shown_sites(history, known), "These are the sites the last answer showed."
    if not pool and not intent["company"] and not intent["locations"]:
        pool, scope = view_sites, "These are the sites in the map view right now."

    # A live search needs a place to search, and is never run when they said not to search.
    searchable = not intent["oursOnly"] and (bool(intent["locations"]) or bool(address_override))

    async def live_search(lead: str = "") -> dict:
        result = await _search_answer(
            text, {**intent, "intent": "nearby_sites" if zip_code else "area_sites"}, address_override=address_override, known=known, limit=limit
        )
        return {**result, "text": f"{lead} {result.get('text') or ''}".strip()} if lead else result

    # "Search for new warehouses" on an earlier answer: straight to the live search.
    if force_search and searchable and not intent["company"]:
        return await live_search()
    if not pool:
        if searchable and not intent["company"]:
            return await live_search(f"We have no sites {where} yet, so I searched for new ones.")
        return {
            "kind": "message",
            "intent": intent["intent"],
            "text": f"We don't have any sites for {intent['company']} yet."
            if intent["company"]
            else f"We don't have any sites {where} yet."
            if intent["oursOnly"] and intent["locations"]
            else "There are no sites to answer from here. Move the map to an area, or name a place.",
        }

    progress("answering", f"reading {len(pool)} sites")
    reply = await answer_about_sites(text, history, pool, scope, intent["facilityType"])
    if reply["search"] and searchable and not force_search:
        return await live_search(f"{reply['text']} So I searched for new ones.")
    shown = reply["sites"][:MAX_OUR_SITES_SHOWN]
    return {
        "kind": "sites" if shown else "message",
        "source": "ours",
        "intent": intent["intent"],
        "sites": [shown_site(s) for s in shown],
        "text": reply["text"],
        "more": _more_of(reply["sites"][MAX_OUR_SITES_SHOWN:], len(reply["sites"]), "sites", "", text if searchable else ""),
        "searchMore": {"query": text} if searchable else None,
    }


async def _search_answer(
    text: str, intent: dict, address_override: str = "", known: list | None = None, limit: int | None = None
) -> dict:
    """The live search (Google + the warehouse check) for a nearby or area intent. It looks for
    NEW sites: the ones we already have (`known`) are left out."""
    known = known or []
    is_ours = known_site_test(known)
    new_only = bool(known)
    chosen = js_str(address_override or "").strip()
    locations = [chosen] if chosen else intent["locations"]
    if not locations:
        return {"kind": "message", "text": "Which address should I search around?", "intent": intent["intent"], "needsAddress": True}
    ftype = intent.get("facilityType") or ""

    if intent["intent"] == "area_sites":
        area = locations[0]
        try:
            found = await find_area_sites(area, limit or AREA_LIMIT, ftype, skip=is_ours)
        except NeedsSpecificAddress as err:
            return {"kind": "message", "intent": intent["intent"], "needsAddress": True, "text": ask_for_specific_address(err)}
        if not found["sites"] and found.get("known"):
            return {"kind": "message", "intent": intent["intent"], "text": f"Every warehouse the search found around {found['area']} is one we already have."}
        if not found["sites"]:
            return {
                "kind": "message",
                "intent": intent["intent"],
                "needsAddress": True,
                "text": f"I could not confirm any warehouse sites around {area}. Try a street address or a ZIP there and I will search outward from it.",
            }
        fresh = [x for x in found["sites"] if not is_ours(x)]
        if not fresh:
            return {"kind": "message", "intent": intent["intent"], "text": f"Every warehouse the search found around {found['area']} is one we already have."}
        narrowed = narrow_to_type(fresh, ftype, f"around {found['area']}", noun="new facilities" if new_only else "confirmed facilities")
        return {
            "kind": "area", "intent": intent["intent"], "requestedType": ftype, "area": found["area"], "proposed": found["proposed"],
            "verified": found["verified"], "checked": found.get("checked"), "accepted": found.get("accepted"), "submarkets": found["submarkets"],
            "sites": narrowed["sites"], "text": narrowed["text"],
        }

    address = locations[0]
    skipped = ""
    if len(locations) > 1:
        shortlist = locations[:MAX_SCREENED]
        progress("locating", f"checking {len(shortlist)} locations")

        async def screen(place):
            try:
                r = await resolve_anchor(place)
                return {"input": place, "ok": True, "resolved": r["anchor"]["address"]}
            except NeedsSpecificAddress as err:
                return {"input": place, "ok": False, "kind": err.kind, "why": ask_for_specific_address(err)}

        screened = await map_limited(shortlist, 5, screen)
        usable = [r for r in screened if r["ok"]]
        dropped = [r for r in screened if not r["ok"]]
        if not usable:
            return {"kind": "message", "intent": intent["intent"], "needsAddress": True, "text": why_none_work(dropped)}
        if len(usable) > 1:
            trimmed = len(locations) - len(shortlist)
            parts = [
                f"I can search {len(usable)} of these — which should I start with?",
                f"I left out {list_names(dropped)}; {'they are' if len(dropped) > 1 else 'it is'} not specific enough yet." if dropped else "",
                f"That is the first {len(shortlist)} of the {len(locations)} you named." if trimmed > 0 else "",
            ]
            return {
                "kind": "choose", "intent": intent["intent"], "locations": [r["resolved"] for r in usable],
                "dropped": [r["input"] for r in dropped], "text": " ".join(p for p in parts if p),
            }
        address = usable[0]["resolved"]
        if dropped:
            skipped = f" {skipped_note(dropped)}"

    try:
        # Our places (same place id or street address) are never checked again, so the search
        # spends its checks on new ones.
        result = await find_nearby_sites(address, limit or NEARBY_LIMIT, ftype, skip=is_ours)
    except NeedsSpecificAddress as err:
        return {"kind": "message", "intent": intent["intent"], "needsAddress": True, "text": ask_for_specific_address(err)}
    fresh_sites = [x for x in result["sites"] if not is_ours(x)]
    if not fresh_sites:
        text_out = (
            f"Every warehouse the search found near {result['resolvedAddress']} is one we already have.{skipped}"
            if result["sites"]
            else f"No {'new ' if new_only else ''}warehouse sites passed the checks near {result['resolvedAddress']}.{skipped}"
        )
        return {"kind": "message", "text": text_out, "intent": intent["intent"]}
    narrowed = narrow_to_type(
        fresh_sites, ftype, f"within {result['radiusMiles']} miles of {result['resolvedAddress']}", tail=skipped, noun="new facilities" if new_only else "facilities"
    )
    return {
        "kind": "sites", "intent": intent["intent"], "requestedType": ftype, "address": address, "resolvedAddress": result["resolvedAddress"],
        "zip": result["zip"], "radiusMiles": result["radiusMiles"], "radiusBands": result["radiusBands"], "fallbackUsed": result["fallbackUsed"],
        "fetched": result["fetched"], "checked": result["checked"], "sites": narrowed["sites"], "skipped": skipped.strip(), "text": narrowed["text"],
    }


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


async def _known_sites(user: CurrentUser) -> list:
    """The sites we know: the map's (`account_sites` with a position), from the map's cache."""
    from app.domain.discovery.map_sites import sites as map_sites

    try:
        return (await map_sites(user)).get("sites") or []
    except Exception:  # noqa: BLE001
        return []


@endpoint("discovery")
async def run_turn(
    user: CurrentUser,
    team_id: str,
    session_id: str | None = None,
    query: str = "",
    address_override: str = "",
    view_sites: list | None = None,
    view_place: dict | None = None,
    force_search: bool = False,
    limit: int | None = None,
    auto: bool = False,
) -> dict:
    """One Discover turn: load history, answer (from our sites or a live search), save both
    messages. `view_sites`/`view_place`: the map view, for questions about sites on screen.
    `force_search`: skip our own sites and run the live search. `limit`: most new sites a live
    search returns. `auto`: a background "find more sites" search, saved as FIND_MORE_LABEL
    rather than its question. Progress is reported on the job."""
    text = js_str(query or "").strip()
    if not text:
        raise AppError("Missing query.")
    owner = await chat_owner(user, team_id)
    sid = await find_or_create_discovery_session_db(owner, session_id)
    row = await get_owned_session_row(owner, sid)
    history = public_chat_messages((row or {}).get("messages"))
    context = {"sites": await _known_sites(user), "viewSites": view_sites or [], "viewPlace": view_place or {}}
    try:
        n = int(limit) if limit else None
    except (TypeError, ValueError):
        n = None
    result = await answer(text, address_override, history, context, force_search, max(1, min(n, 25)) if n else None)
    metadata = result_metadata(result)
    now = _now()
    asked = (
        {"role": "user", "content": FIND_MORE_LABEL, "created_at": now, "metadata": {"auto": True}}
        if auto
        else {"role": "user", "content": text, "created_at": now}
    )
    # Saves to one session take turns: a background "find more sites" search and a follow-up
    # can finish together, and each save reads the chat before writing it.
    async with _session_lock(sid):
        await append_messages_db(
            owner,
            sid,
            [asked, {"role": "assistant", "content": result["text"], "created_at": now, **({"metadata": metadata} if metadata else {})}],
        )
    return {**result, "sessionId": sid}


# What a background "find more sites" search is saved as (the question it ran is not shown).
FIND_MORE_LABEL = "Find more sites"
_session_locks: dict[str, asyncio.Lock] = {}


def _session_lock(sid: str) -> asyncio.Lock:
    if len(_session_locks) > 2000:
        for key in [k for k, lock in _session_locks.items() if not lock.locked()]:
            _session_locks.pop(key, None)
    return _session_locks.setdefault(sid, asyncio.Lock())


@endpoint("discovery")
async def save_turn(user: CurrentUser, team_id: str, query: str = "", result: dict | None = None) -> dict:
    """Save a turn that did not come from a question (the map's "Find more warehouses") as a new
    discovery session, so it is in the recent chats and follow-ups can build on it."""
    owner = await chat_owner(user, team_id)
    sid = await find_or_create_discovery_session_db(owner, None)
    res = result or {}
    metadata = result_metadata(res)
    now = _now()
    await append_messages_db(
        owner,
        sid,
        [
            {"role": "user", "content": js_str(query or "").strip(), "created_at": now},
            {"role": "assistant", "content": js_str(res.get("text") or ""), "created_at": now, **({"metadata": metadata} if metadata else {})},
        ],
    )
    return {"sessionId": sid}


@endpoint("discovery")
async def zip_sites(user: CurrentUser, zip_code: str = "", limit: int = 10) -> dict:
    """"Find more warehouses" on the map: up to `limit` new warehouses inside one ZIP. Sites we
    already have are skipped. Each site is added to the job progress as soon as its check passes
    (progress.sites holds all found so far)."""
    # Ours by place id or by street address: many of our sites have no place id saved.
    skip = known_site_test(await _known_sites(user))
    found: list = []

    def on_site(site: dict) -> None:
        found.append(site)
        progress_sites(found)

    try:
        return await find_zip_sites(zip_code, max(1, min(int(limit or 10), 25)), skip, on_site)
    except NeedsSpecificAddress as err:
        raise AppError(ask_for_specific_address(err)) from err


def progress_sites(found: list) -> None:
    from app.core.jobs import report_progress

    report_progress(phase="found", detail=f"{len(found)} sites", sites=list(found))
