# travel_booking/api/package_catalog.py
# Endpoint itinerary efektif page detail trip — GUEST, READ-ONLY,
# rate-limited.
#
# [pembersihan] endpoint katalog legacy (get_package_catalog /
# get_package_offers / get_offer_detail / _resolve_package) dibuang
# bersama doctype Travel Package & tabPackage Price Template — katalog
# awam kini melalui utils/new_catalog.py (get_bundle_new).
#
# SECURITY:
# - Semua respons not-found SERAGAM ("Not found.") — tiada oracle.
#
# SUMBER (Stage 2, Nov 2026): tarikh/sailing/ship/port dibaca DARIPADA
# Travel Date induk offer (satu sumber kebenaran) — bukan salinan medan
# offer. total_days/total_nights dikira daripada tarikh (formula TGD:
# nights = return - departure, days = nights + 1).

import frappe
from frappe.rate_limiter import rate_limit
from frappe.utils import date_diff


def _days_nights(departure_date, return_date):
	"""Formula TGD (trip_group_date.validate). Tiada return → 0/0."""
	if departure_date and return_date:
		nights = date_diff(return_date, departure_date)
		return nights + 1, nights
	return 0, 0


@frappe.whitelist(allow_guest=True, methods=["GET", "POST", "PUT", "DELETE"])
@rate_limit(key="itin_effective", limit=30, seconds=60)
def get_effective_itinerary(trip: str, travel_date: str = None,
							offer: str = None) -> dict:
	"""Itinerary efektif bagi pilihan tarikh/pakej pada page detail trip.

	Warisan (model "reuse + checkbox overwrite", Nov 2026):
	Trip ← Travel Date ← Package Offer — resolver utils/itinerary_resolver.
	Dipanggil trip_detail.js bila pengunjung memilih tarikh/pakej pada
	widget booking; render awal page kekal itinerary Trip (SEO). Respons
	`html` dirender dengan include YANG SAMA dengan trip.html
	(includes/itinerary_list.html) supaya swap bertukar 1:1.

	SECURITY: trip WAJIB published; travel_date mesti anak trip berstatus
	Active; offer mesti anak travel_date berstatus Active. Sebarang
	kegagalan → "Not found." seragam (tiada oracle).
	"""
	if not trip or not frappe.db.get_value("Trip", trip, "published"):
		frappe.throw("Not found.")
	td = None
	if travel_date:
		td = frappe.db.get_value(
			"Travel Date", travel_date,
			["trip", "status_editorial", "departure_date"],
			as_dict=True)
		if not td or td.trip != trip or td.status_editorial != "Active":
			frappe.throw("Not found.")
	if offer:
		o = frappe.db.get_value(
			"Package Offer", offer, ["travel_date", "status_editorial"],
			as_dict=True)
		if (not travel_date or not o or o.travel_date != travel_date
				or o.status_editorial != "Active"):
			frappe.throw("Not found.")

	from travel_booking.utils import itinerary_resolver
	out = itinerary_resolver.get_effective_itinerary(
		trip, travel_date=travel_date, offer=offer)
	# [Nov 2026] Tarikh pada Day number — anchor Day 1 = departure
	# Travel Date pilihan; trip-level (tiada travel_date) → departure
	# terawal Travel Date Active trip ini.
	anchor = td.departure_date if td else frappe.db.get_value(
		"Travel Date",
		filters={"trip": trip, "status_editorial": "Active"},
		fieldname="departure_date", order_by="departure_date asc")
	rows = itinerary_resolver.enrich_itinerary_rows(out["rows"], anchor_date=anchor)
	html = frappe.render_template(
		"travel_booking/module_travel_booking/doctype/trip/templates/includes/itinerary_list.html",
		{
			"itinerary": rows,
		},
	)
	return {"source": out["source"], "html": html}
