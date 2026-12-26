# travel_booking/www/tour.py
#
# Page homepage tour /tour — landing page utama untuk syarikat travel
# yang menjual pakej travel (tour) ke luar negara. Scope: trip BUKAN cruise
# (is_a_cruise_trip = 0).
#
# Data dari trip_catalog (sumber sama /trips) + enrichment khusus tour.

import frappe

from travel_booking.utils.trip_catalog import get_catalog_trips, get_filter_options
from travel_booking.utils.website_config import get_website_config


def get_context(context):
    """Build context for the tour homepage."""

    # Currency pilihan customer (?currency=SGD / localStorage via JS) —
    # menapis pakej & harga "from" ikut currency itu (paksi multi-company).
    from travel_booking.www.trips import _get_currency_filter
    currency = _get_currency_filter()

    # 1. Get ALL non-cruise trips (cruise=0 filter) as "featured"
    tour_data = get_catalog_trips({"cruise": "0", "sort": "date", "currency": currency})
    all_tours = tour_data["trips"]
    travel_dates = tour_data["travel_dates"]

    # Enrich with tour-specific fields for card display
    featured_tours = _enrich_tour_cards(all_tours[:6], travel_dates)

    # 2. Get popular destinations — only those linked to published, active
    # NON-CRUISE trips, sorted by tour count. options.destinations juga
    # tertapis ke tour (untuk hero search autocomplete).
    options = get_filter_options(cruise=0)
    popular_destinations = _get_popular_destinations()

    # 3. Pass to template
    context.featured_tours = featured_tours
    context.travel_dates = travel_dates  # untuk trip_card.html (gds)
    context.popular_destinations = popular_destinations
    context.options = options
    context.active_nav = "tour"
    context.no_cache = 1
    context.title = "International Travel & Tours — Rarecation"
    # SEO: meta + Open Graph + JSON-LD WebSite (rujuk utils/seo.py).
    # Description default dari hero intro Travel Website (config tour),
    # OG image dari hero background — both sudah dikonfigurasikan per-site.
    from travel_booking.utils.seo import apply_seo, build_website_json_ld

    wc = get_website_config()
    # wc ialah plain dict (attr access hanya berfungsi dalam Jinja) —
    # python guna .get() bersarang.
    hero_cfg = (wc.get("tour") or {}).get("hero") or {}
    apply_seo(
        context,
        title="International Travel & Tours — Rarecation",
        description=(hero_cfg.get("intro") or ""),
        image=(hero_cfg.get("background") or ""),
        json_ld=build_website_json_ld(search_path="/tours"),
    )
    # Meta currency listing (selector + simbol harga)
    context.currency = tour_data["currency"]
    context.currency_symbol = tour_data["currency_symbol"]
    context.currency_options = tour_data["currency_options"]


def _enrich_tour_cards(trips, travel_dates):
    """Enrich trip dicts with tour-card-specific fields."""
    enriched = []
    for t in trips:
        gds = travel_dates.get(t.name, [])
        g = gds[0] if gds else {}

        # Duration label
        total_days = g.get("total_days") or 0
        total_nights = g.get("total_nights") or 0
        days_nights = f"{total_days}D/{total_nights}N" if total_days else ""

        # Organizer / agent name
        organizer = t.get("organizer_name") or ""

        # Route name (destination summary)
        destinations = t.get("destinations") or []
        route_name = ", ".join(
            [d.get("destination_name", "") for d in destinations[:3]]
        )
        if len(destinations) > 3:
            route_name += f" +{len(destinations) - 3}"

        # Short description
        short_desc = t.get("short_description") or ""
        if not short_desc and destinations:
            short_desc = (
                "Discover "
                + " & ".join(
                    [d.get("destination_name", "") for d in destinations[:2]]
                )
                + " with our curated travel experience."
            )

        # Hot sale flag (departure within 60 days AND limited seats)
        is_hot_sale = False
        if g:
            from datetime import date

            dep = g.get("departure_date")
            seats = g.get("seats_left")
            if dep and seats:
                try:
                    dep_date = date.fromisoformat(str(dep))
                    is_hot_sale = (
                        (dep_date - date.today()).days <= 60
                        and seats > 0
                        and seats <= 5
                    )
                except (ValueError, TypeError):
                    pass

        enriched.append(
            {
                **t,
                "days_nights": days_nights,
                "organizer": organizer,
                "route_name": route_name,
                "short_description": short_desc[:150],
                "is_hot_sale": is_hot_sale,
            }
        )

    return enriched


def _get_popular_destinations():
    """Destinasi yang terkait dengan trip Active, published, NON-CRUISE,
    disusun ikut jumlah tour menurun. Self-contained — tak bergantung pada
    get_filter_options() (yang pulangkan semua destinasi termasuk cruise).

    [pembersihan] sumber lama `tabTrip Destination Point Select` (child
    orphan — semua parent Trip telah dipadam) diganti model baharu:
    destinasi daripada Trip Itinerary.destination_point per trip.
    """
    try:
        rows = frappe.db.sql(
            """
            SELECT dp.name, dp.destination_name, dp.destination_country,
                   dp.destination_image, COUNT(DISTINCT t.name) AS tour_count
            FROM `tabTrip Destination Point` dp
            JOIN `tabTrip Itinerary` it ON it.destination_point = dp.name
            JOIN `tabTrip` t ON t.name = it.parent
            WHERE it.parenttype = 'Trip'
              AND it.destination_point IS NOT NULL
              AND it.destination_point != ''
              AND t.status = 'Active'
              AND t.is_a_cruise_trip = 0
              AND t.published = 1
            GROUP BY dp.name
            ORDER BY tour_count DESC
            LIMIT 8
            """,
            as_dict=True,
        )
    except Exception:
        return []

    return [
        {
            "name": r.name,
            "destination_name": r.destination_name or r.name,
            "destination_country": r.destination_country or "",
            "image": r.destination_image or "",
            "tour_count": r.tour_count or 0,
        }
        for r in rows
    ]
