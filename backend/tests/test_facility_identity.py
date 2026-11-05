"""Same facility and same company host, without calling out to a model."""

from app.domain.addresses import same_facility_address
from app.domain.domains import domain_match_key
from app.domain.facilities import business_maps_match


def test_street_suffix_and_country_are_the_same_facility():
    assert same_facility_address(
        "123 Main Street, Austin, TX 78701",
        "123 Main St, Austin, TX 78701, USA",
    )
    assert same_facility_address(
        "500 North Ave, Reno, Nevada 89501",
        "500 N Avenue, Reno, NV 89501",
    )


def test_different_number_or_zip_stays_a_different_facility():
    assert not same_facility_address(
        "123 Main St, Austin, TX 78701",
        "456 Main St, Austin, TX 78701",
    )
    assert not same_facility_address(
        "123 Main St, Austin, TX 78701",
        "123 Main Ave, Austin, TX 78701",
    )
    assert not same_facility_address(
        "123 Main St, Austin, TX 78701",
        "123 Main St, Austin, TX 78702",
    )


def test_missing_zip_does_not_merge_a_shorter_address():
    assert not same_facility_address("123 Main St", "123 Main Street, Austin, TX 78701")


def test_business_maps_link_is_kept_only_for_the_same_facility():
    saved = "123 Main St, Austin, TX 78701"
    business = {
        "address": "123 Main Street, Austin, TX 78701, USA",
        "placeId": "business-place",
        "mapsUri": "https://maps.google.com/?cid=17439737649159712992",
    }
    assert business_maps_match(saved, business) == {
        "place_id": "business-place",
        "google_map_url": "https://maps.google.com/?cid=17439737649159712992",
    }
    other_street = {**business, "address": "500 North Ave, Reno, NV 89501"}
    assert business_maps_match(saved, other_street) is None
    assert business_maps_match(saved, {"address": saved}) is None


def test_domain_key_ignores_www_port_and_dot():
    assert domain_match_key("https://www.Target.com/stores") == "target.com"
    assert domain_match_key("target.com:443") == "target.com"
    assert domain_match_key("target.com.") == "target.com"
    assert domain_match_key("shop.target.com") != "target.com"
