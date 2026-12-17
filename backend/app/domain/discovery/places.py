"""Google Places text search and address helpers. Port of services/discovery/places.js."""

from __future__ import annotations

import math
import re
from urllib.parse import quote, urlparse

from app.core.config import get_settings
from app.core.db import http_client
from app.core.jsutil import js_str

TEXT_SEARCH_URL = "https://places.googleapis.com/v1/places:searchText"
FIELD_MASK = ",".join(
    [
        "places.id",
        "places.displayName",
        "places.formattedAddress",
        "places.location",
        "places.businessStatus",
        "places.types",
        "places.websiteUri",
        "places.googleMapsUri",
        "places.photos",
    ]
)
METERS_PER_MILE = 1609.344
MAX_BIAS_METERS = 50_000
MAX_BIAS_MILES = MAX_BIAS_METERS / METERS_PER_MILE


class PlacesError(Exception):
    pass


async def search_places(text_query: str, location_bias: dict | None = None, max_result_count: int = 20) -> list[dict]:
    key = get_settings().google_maps_server_key.strip()
    if not key:
        raise PlacesError("GOOGLE_MAPS_SERVER_KEY is not configured on the backend")
    body: dict = {"textQuery": text_query, "maxResultCount": max_result_count}
    if location_bias:
        body["locationBias"] = location_bias
    res = await http_client().post(
        TEXT_SEARCH_URL, headers={"Content-Type": "application/json", "X-Goog-Api-Key": key, "X-Goog-FieldMask": FIELD_MASK}, json=body
    )
    try:
        payload = res.json()
    except ValueError:
        payload = {}
    if res.status_code >= 400:
        raise PlacesError(((payload or {}).get("error") or {}).get("message") or f"Google Places failed ({res.status_code})")
    places = (payload or {}).get("places")
    return places if isinstance(places, list) else []


# Hosts that are never a company's own website: maps, social and review sites, and website
# builders / listing hosts that give a business a page on their own domain
# (m-w-distribution.keeq.io). Port of NOT_COMPANY_SITES in services/discovery/relevance.js.
NOT_COMPANY_SITES = re.compile(
    r"(^|\.)("
    + "|".join(
        [
            r"google\.[a-z.]+", r"goo\.gl", r"business\.site", r"facebook\.com", r"linkedin\.com", r"yelp\.com",
            r"mapquest\.com", r"bbb\.org", r"instagram\.com", r"x\.com", r"twitter\.com", r"keeq\.io",
            r"wixsite\.com", r"wix\.com", r"godaddysites\.com", r"square\.site", r"weebly\.com", r"carrd\.co",
            r"webflow\.io", r"squarespace\.com", r"wordpress\.com", r"blogspot\.com", r"site123\.me",
            r"jimdosite\.com", r"strikingly\.com", r"mystrikingly\.com", r"myshopify\.com", r"linktr\.ee",
            r"yellowpages\.com", r"manta\.com",
        ]
    )
    + r")$",
    re.I,
)


def clean_domain(raw) -> str:
    """A bare company domain ("kroger.com"), or '' for anything that is not one."""
    text = str(raw or "").strip()
    if not text:
        return ""
    try:
        host = urlparse(text if re.match(r"^https?:", text, re.I) else f"https://{text}").hostname or ""
    except ValueError:
        return ""
    host = re.sub(r"^www\.", "", host, flags=re.I).lower()
    if not re.match(r"^[a-z0-9-]+(\.[a-z0-9-]+)+$", host) or NOT_COMPANY_SITES.search(host):
        return ""
    return host


def is_company_website(raw) -> bool:
    """True when the link is the company's own website, not a map, social, directory or builder page."""
    return bool(clean_domain(raw))


PLACE_DETAILS_FIELDS = "id,displayName,formattedAddress,location,viewport,businessStatus,types,primaryType,websiteUri,googleMapsUri,photos"


async def get_place_details(place_id: str, fields: str = PLACE_DETAILS_FIELDS) -> dict:
    """One place by its Google id. The compact shape plus primaryType and viewport."""
    pid = str(place_id or "").strip()
    if not pid:
        raise PlacesError("Missing place id.")
    key = get_settings().google_maps_server_key.strip()
    if not key:
        raise PlacesError("GOOGLE_MAPS_SERVER_KEY is not configured on the backend")
    res = await http_client().get(
        f"https://places.googleapis.com/v1/places/{quote(pid, safe='')}",
        headers={"X-Goog-Api-Key": key, "X-Goog-FieldMask": fields},
    )
    try:
        payload = res.json()
    except ValueError:
        payload = {}
    if res.status_code >= 400:
        raise PlacesError(((payload or {}).get("error") or {}).get("message") or f"Google Places failed ({res.status_code})")
    vp = (payload or {}).get("viewport") or {}
    low, high = vp.get("low"), vp.get("high")
    return {
        **compact_place(payload or {}),
        "primaryType": (payload or {}).get("primaryType") or "",
        "viewport": {"south": low["latitude"], "west": low["longitude"], "north": high["latitude"], "east": high["longitude"]}
        if low and high
        else None,
    }


def compact_place(place: dict) -> dict:
    loc = place.get("location") or {}
    lat, lng = loc.get("latitude"), loc.get("longitude")
    return {
        "placeId": place.get("id") or "",
        "name": (place.get("displayName") or {}).get("text") or "",
        "address": place.get("formattedAddress") or "",
        "lat": lat if isinstance(lat, (int, float)) and not isinstance(lat, bool) else None,
        "lng": lng if isinstance(lng, (int, float)) and not isinstance(lng, bool) else None,
        # Only the company's own site. A Facebook, directory or website-builder page counts as none.
        "website": place.get("websiteUri") if is_company_website(place.get("websiteUri")) else "",
        "businessStatus": place.get("businessStatus") or "",
        "types": place.get("types") or [],
        "mapsUri": place.get("googleMapsUri") or "",
        "photoName": ((place.get("photos") or [{}])[0] or {}).get("name") or "",
    }


def location_bias(origin: dict, radius_miles: float) -> dict:
    return {"circle": {"center": {"latitude": origin["lat"], "longitude": origin["lng"]}, "radius": min(radius_miles * METERS_PER_MILE, MAX_BIAS_METERS)}}


def haversine_miles(a: dict, b: dict) -> float:
    r = 3958.7613
    d_lat = math.radians(b["lat"] - a["lat"])
    d_lng = math.radians(b["lng"] - a["lng"])
    h = math.sin(d_lat / 2) ** 2 + math.cos(math.radians(a["lat"])) * math.cos(math.radians(b["lat"])) * math.sin(d_lng / 2) ** 2
    return r * 2 * math.atan2(math.sqrt(h), math.sqrt(1 - h))


def zip_of(address) -> str:
    matches = re.findall(r"\b(\d{5})(?:-\d{4})?\b", js_str(address or ""))
    return matches[-1][:5] if matches else ""


def _normalize_domain(raw) -> str:
    value = js_str(raw or "").strip().lower()
    if not value:
        return ""
    if "://" in value:
        try:
            value = urlparse(value).hostname or value.split("://")[1].split("/")[0]
        except ValueError:
            value = value.split("://")[1].split("/")[0]
    else:
        value = value.split("/")[0]
    value = re.sub(r"^\.+|\.+$", "", value.split("@")[-1].split(":")[0])
    if value.startswith("www."):
        value = value[4:]
    return re.sub(r"\.+", ".", value)


def normalize_website(raw) -> str:
    d = _normalize_domain(raw)
    return f"www.{d}" if d else ""


def address_key(address) -> str:
    t = js_str(address or "").lower()
    street = re.sub(r"\s+", " ", re.sub(r"[^a-z0-9 ]+", " ", t)).strip()
    return f"{street} | {zip_of(t)}"
