"""Discover chat turn: classify, search, answer, save. Port of services/discovery/{chat,runTurn}.js."""

from __future__ import annotations

from datetime import datetime, timezone

from app.core.auth import CurrentUser
from app.core.endpoint import endpoint
from app.core.errors import AppError
from app.core.jsutil import js_str
from app.domain.chats import append_messages_db, chat_owner, find_or_create_discovery_session_db, get_owned_session_row, public_chat_messages
from app.domain.discovery.search import NeedsSpecificAddress, classify, find_area_sites, find_nearby_sites, map_limited, progress, resolve_anchor

LIMIT = 5
MAX_SCREENED = 10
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
            "resolved_address": result.get("resolvedAddress"),
            "zip": result.get("zip"),
            "radius_miles": result.get("radiusMiles"),
            "fallback_used": bool(result.get("fallbackUsed")),
            "sites": [
                {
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
    return None


async def answer(query: str, address_override: str = "", history=None) -> dict:
    text = js_str(query or "").strip()
    if not text:
        return {"kind": "message", "text": "Ask me to find sites near an address."}
    progress("intent", "reading your question")
    intent = await classify(text, history or [])
    if intent["intent"] == "other":
        return {"kind": "message", "text": intent["reply"] or "I can only find warehouse sites near an address right now.", "intent": intent["intent"]}
    chosen = js_str(address_override or "").strip()
    locations = [chosen] if chosen else intent["locations"]
    if not locations:
        return {"kind": "message", "text": "Which address should I search around?", "intent": intent["intent"], "needsAddress": True}
    ftype = intent.get("facilityType") or ""

    if intent["intent"] == "area_sites":
        area = locations[0]
        try:
            found = await find_area_sites(area, LIMIT, ftype)
        except NeedsSpecificAddress as err:
            return {"kind": "message", "intent": intent["intent"], "needsAddress": True, "text": ask_for_specific_address(err)}
        if not found["sites"]:
            return {
                "kind": "message",
                "intent": intent["intent"],
                "needsAddress": True,
                "text": f"I could not confirm any warehouse sites around {area}. Try a street address or a ZIP there and I will search outward from it.",
            }
        narrowed = narrow_to_type(found["sites"], ftype, f"around {found['area']}", noun="confirmed facilities")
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
        result = await find_nearby_sites(address, LIMIT, ftype)
    except NeedsSpecificAddress as err:
        return {"kind": "message", "intent": intent["intent"], "needsAddress": True, "text": ask_for_specific_address(err)}
    if not result["sites"]:
        return {"kind": "message", "text": f"No warehouse sites passed the checks near {result['resolvedAddress']}.{skipped}", "intent": intent["intent"]}
    narrowed = narrow_to_type(result["sites"], ftype, f"within {result['radiusMiles']} miles of {result['resolvedAddress']}", tail=skipped)
    return {
        "kind": "sites", "intent": intent["intent"], "requestedType": ftype, "address": address, "resolvedAddress": result["resolvedAddress"],
        "zip": result["zip"], "radiusMiles": result["radiusMiles"], "radiusBands": result["radiusBands"], "fallbackUsed": result["fallbackUsed"],
        "fetched": result["fetched"], "checked": result["checked"], "sites": narrowed["sites"], "skipped": skipped.strip(), "text": narrowed["text"],
    }


@endpoint("discovery")
async def run_turn(user: CurrentUser, team_id: str, session_id: str | None = None, query: str = "", address_override: str = "") -> dict:
    """One Discover turn: load history, run the search, save both messages. Progress is reported on the job."""
    text = js_str(query or "").strip()
    if not text:
        raise AppError("Missing query.")
    owner = await chat_owner(user, team_id)
    sid = await find_or_create_discovery_session_db(owner, session_id)
    row = await get_owned_session_row(owner, sid)
    history = public_chat_messages((row or {}).get("messages"))
    result = await answer(text, address_override, history)
    metadata = result_metadata(result)
    now = datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
    await append_messages_db(
        owner,
        sid,
        [
            {"role": "user", "content": text, "created_at": now},
            {"role": "assistant", "content": result["text"], "created_at": now, **({"metadata": metadata} if metadata else {})},
        ],
    )
    return {**result, "sessionId": sid}
