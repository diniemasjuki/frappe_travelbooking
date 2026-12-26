import frappe

from travel_booking.api.affiliate.portal_api import get_logged_in_profile


@frappe.whitelist()
def get_products() -> dict:
	"""Senarai Trip yang sah dijual sekarang, SATU baris per Trip
	(bukan per package) — link yang dijana peringkat Trip sahaja,
	customer pilih package + tarikh sailing sendiri dalam booking
	wizard selepas klik link.

	base_url dipulangkan sekali (bukan per-trip) — guna
	frappe.utils.get_url() di sisi server (bukan window.location.origin
	di frontend), supaya link yang dijana tetap betul walaupun affiliate
	portal ni dihoskan di subdomain lain dari booking wizard pada masa
	depan.

	[travel_booking v79 — Fasa 2] Struktur katalog telah berubah sejak
	kod asal ditulis di app "affiliate": Trip Package / Trip Group Date /
	Trip Package Group Date Select LEGASI telah digantikan (cutover F5,
	Nov 2026) oleh Package Offer + Travel Date. Trip boleh dijual bila ia
	mempunyai sekurang-kurangnya SATU Travel Date AKTIF yang akan datang
	(departure_date >= hari ini) — wizard booking pula melayan pilihan
	package Offer per tarikh. Dibina dengan ORM (bukan SQL mentah) supaya
	menghormati field rename & lapisan permission Frappe.
	"""
	get_logged_in_profile()

	today = frappe.utils.today()

	upcoming_dates = frappe.get_all(
		"Travel Date",
		filters={
			"status": "Active",
			"departure_date": [">=", today],
		},
		fields=["name", "trip"],
		limit_page_length=0,
	)
	valid_trips = {
		d.trip
		for d in upcoming_dates
		if d.trip
	}
	if not valid_trips:
		return {"base_url": frappe.utils.get_url(), "products": []}

	trips = frappe.get_all(
		"Trip",
		filters={
			"name": ["in", list(valid_trips)],
			"status": "Active",
			# Hanya Trip yang published boleh dipaut — page detail trip
			# (/<route>) melayan 404 kalau published=0, jadi pautan affiliate
			# ke trip yang belum publish akan putus. published ialah gate yang
			# betul: trip mesti boleh diakses awam sebelum affiliate boleh kongsi.
			"published": 1,
		},
		fields=["name", "trip_name", "trip_image", "route"],
		order_by="trip_name asc",
	)

	products = [
		{
			"name":       t.name,
			"trip_name":  t.trip_name or "",
			"trip_image": t.trip_image or "",
			# route (cth. "trip/percubaan-trip-cruise") — portal bina pautan
			# affiliate ke page detail trip, bukan terus ke wizard booking.
			"route":      t.route or "",
		}
		for t in trips
	]

	return {
		"base_url": frappe.utils.get_url(),
		"products": products,
	}
