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
        return {"street": m.group(1).strip(), "city": m.group(2).strip(), "state": m.group(3).strip().upper(), "zip": m.group(4).strip(), "country": "US"}
    z = re.search(r"\b(\d{5})(?:-\d{4})?\b", cleaned)
    return {"zip": z.group(1), "country": "US"} if z else {}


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
