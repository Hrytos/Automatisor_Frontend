"""Address and Google Maps helpers. Port of frontend/src/utils/{placeAddress,facilityAddress}.js
and the link builders in lib/googleMaps.js."""

from __future__ import annotations

import re
from urllib.parse import quote

from app.domain.research_state import normalize_address


def facilities_address_match(a, b) -> bool:
    na, nb = normalize_address(a), normalize_address(b)
    if not na or not nb:
        return False
    return na == nb or na.startswith(nb) or nb.startswith(na)


STREET_WORDS = {
    "street": "st", "str": "st", "avenue": "ave", "av": "ave", "road": "rd", "boulevard": "blvd",
    "drive": "dr", "lane": "ln", "court": "ct", "place": "pl", "parkway": "pkwy", "pky": "pkwy",
    "highway": "hwy", "terrace": "ter", "circle": "cir", "suite": "ste", "apartment": "apt",
    "north": "n", "south": "s", "east": "e", "west": "w", "northeast": "ne", "northwest": "nw",
    "southeast": "se", "southwest": "sw", "saint": "st",
}
STREET_SUFFIXES = set(STREET_WORDS.values())
STATE_NAMES = {
    "alabama": "al", "alaska": "ak", "arizona": "az", "arkansas": "ar", "california": "ca",
    "colorado": "co", "connecticut": "ct", "delaware": "de", "florida": "fl", "georgia": "ga",
    "hawaii": "hi", "idaho": "id", "illinois": "il", "indiana": "in", "iowa": "ia",
    "kansas": "ks", "kentucky": "ky", "louisiana": "la", "maine": "me", "maryland": "md",
    "massachusetts": "ma", "michigan": "mi", "minnesota": "mn", "mississippi": "ms", "missouri": "mo",
    "montana": "mt", "nebraska": "ne", "nevada": "nv", "newhampshire": "nh", "newjersey": "nj",
    "newmexico": "nm", "newyork": "ny", "northcarolina": "nc", "northdakota": "nd", "ohio": "oh",
    "oklahoma": "ok", "oregon": "or", "pennsylvania": "pa", "rhodeisland": "ri", "southcarolina": "sc",
    "southdakota": "sd", "tennessee": "tn", "texas": "tx", "utah": "ut", "vermont": "vt",
    "virginia": "va", "washington": "wa", "westvirginia": "wv", "wisconsin": "wi", "wyoming": "wy",
    "districtofcolumbia": "dc",
}
STATE_ABBR = set(STATE_NAMES.values())
_ZIP5 = re.compile(r"^\d{5}$")


def _address_tokens(value) -> list[str]:
    text = strip_us_country_suffix(value).lower().replace("&", " and ")
    text = re.sub(r"[#.,/]", " ", text)
    text = re.sub(r"[^a-z0-9\s]", " ", text)
    tokens = []
    for raw in text.split():
        word = STREET_WORDS.get(raw, raw)
        tokens.append(STATE_NAMES.get(word, word))
    folded: list[str] = []
    i = 0
    while i < len(tokens):
        pair = "".join(tokens[i : i + 2])
        triple = "".join(tokens[i : i + 3])
        if triple in STATE_NAMES:
            folded.append(STATE_NAMES[triple])
            i += 3
        elif pair in STATE_NAMES:
            folded.append(STATE_NAMES[pair])
            i += 2
        else:
            folded.append(tokens[i])
            i += 1
    return folded


def _zip5(tokens: list[str]) -> str:
    return next((t for t in tokens if _ZIP5.match(t)), "")


def _street_signature(tokens: list[str]) -> list[str]:
    number = next((t for t in tokens if re.match(r"^\d+[a-z]?$", t)), "")
    if not number:
        return []
    rest = tokens[tokens.index(number) :]
    signature = [rest[0]]
    for i in range(1, len(rest)):
        token = rest[i]
        if _ZIP5.match(token):
            break
        if token in STATE_ABBR and any(_ZIP5.match(t) for t in rest[i + 1 : i + 3]):
            break
        signature.append(token)
        if token in STREET_SUFFIXES and i > 1:
            break
    return signature


def same_facility_address(a, b) -> bool:
    """Same street number, street and ZIP. St and Street are the same. A missing ZIP does not merge.

    Port of sameFacilityAddress in frontend/src/utils/facilityAddress.js.
    """
    left, right = _address_tokens(a), _address_tokens(b)
    if not left or not right:
        return False
    if left == right:
        return True
    left_street, right_street = _street_signature(left), _street_signature(right)
    if not left_street or left_street != right_street:
        return False
    left_zip, right_zip = _zip5(left), _zip5(right)
    if left_zip and right_zip:
        return left_zip == right_zip
    return False


def _component_name(component: dict | None, short: bool = False) -> str:
    if not component:
        return ""
    if short:
        return str(component.get("shortText") or component.get("short_name") or "").strip()
    return str(component.get("longText") or component.get("long_name") or "").strip()


def _find(components: list, kind: str) -> dict | None:
    return next((c for c in components or [] if kind in (c.get("types") or [])), None)


def parse_address_components(components) -> dict:
    """Google Geocoder address_components or Places (New) addressComponents -> parts."""
    lst = components if isinstance(components, list) else []
    street = " ".join(x for x in (_component_name(_find(lst, "street_number")), _component_name(_find(lst, "route"))) if x).strip()
    city = (
        _component_name(_find(lst, "locality"))
        or _component_name(_find(lst, "postal_town"))
        or _component_name(_find(lst, "sublocality"))
        or _component_name(_find(lst, "administrative_area_level_3"))
    )
    parts = {
        "street": street,
        "city": city,
        "state": _component_name(_find(lst, "administrative_area_level_1"), short=True),
        "zip": _component_name(_find(lst, "postal_code")),
        "country": _component_name(_find(lst, "country"), short=True),
    }
    return {k: v for k, v in parts.items() if v}


def strip_us_country_suffix(address) -> str:
    value = re.sub(r",?\s*(United States of America|United States|USA)\s*$", "", str(address or ""), flags=re.I)
    return re.sub(r"\s+", " ", value).strip()


def canonical_full_address(formatted, parts: dict | None = None) -> str:
    p = parts or {}
    street, city, state, zip_ = p.get("street"), p.get("city"), p.get("state"), p.get("zip")
    if street and city and state and zip_:
        return ", ".join([street, f"{city}, {state} {zip_}".strip()])
    if street and city and state:
        return ", ".join([street, f"{city}, {state}".strip()])
    return strip_us_country_suffix(formatted)


def normalize_google_place_id(place_id) -> str:
    raw = str(place_id or "").strip()
    return re.sub(r"^places/", "", raw, flags=re.I) if raw else ""


def place_ids_match(a, b) -> bool:
    na, nb = normalize_google_place_id(a), normalize_google_place_id(b)
    return bool(na and nb and na == nb)


def google_maps_uris_match(a, b) -> bool:
    ua, ub = str(a or "").strip(), str(b or "").strip()
    return bool(ua and ub and ua == ub)


def parse_formatted_us_address(address) -> dict:
    cleaned = strip_us_country_suffix(address)
    m = re.match(r"^(.+),\s*([^,]+),\s*([A-Za-z]{2})\s+(\d{5})(?:-\d{4})?", cleaned)
    if m:
        return {"street": m.group(1).strip(), "city": m.group(2).strip(), "state": m.group(3).strip().upper(), "zip": m.group(4).strip(), "country": "USA"}
    z = re.search(r"\b(\d{5})(?:-\d{4})?\b", cleaned)
    return {"zip": z.group(1), "country": "USA"} if z else {}


def is_account_sites_column_error(err) -> bool:
    """PostgREST / Postgres errors for a missing column."""
    if not err:
        return False
    code = str(getattr(err, "code", "") or "")
    msg = str(getattr(err, "message", "") or getattr(err, "details", "") or getattr(err, "hint", "") or "")
    if code in ("PGRST204", "42703"):
        return True
    return bool(re.search(r"could not find the .* column", msg, re.I) or re.search(r"column .* does not exist", msg, re.I))


def _encode_uri_component(value: str) -> str:
    return quote(value, safe="-_.!~*'()")


def build_google_maps_search_link(address) -> str:
    q = str(address or "").strip()
    return f"https://www.google.com/maps/search/?api=1&query={_encode_uri_component(q)}" if q else ""


def build_google_maps_uri_from_place_id(place_id) -> str:
    pid = re.sub(r"^places/", "", str(place_id or "").strip(), flags=re.I)
    return f"https://www.google.com/maps/search/?api=1&query_place_id={_encode_uri_component(pid)}" if pid else ""


def resolve_google_maps_uri(google_maps_uri=None, place_id=None, address=None) -> str:
    """Prefer the API-provided URI, then the place id, then an address search."""
    direct = str(google_maps_uri or "").strip()
    return direct or build_google_maps_uri_from_place_id(place_id) or build_google_maps_search_link(address)
