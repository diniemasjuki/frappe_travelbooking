# travel_booking/api/reservation_admin.py
#
# API DIREKTORI RESERVATION (Travel Manager > Booking Management):
#   • get_reservations — direktori SEMUA Booking Reservation (satu baris
#     setiap pencarters/traveller atas booking) — menu "All Booking
#     Reservations".
#   • get_addon_reservations — direktori SEMUA Booking Addon Item (baris
#     tempahan addon aras-booking/reservation) — menu "All Addon
#     Reservation" (tiada doctype berasingan; "reservation" addon ialah
#     baris Booking Addon Item di bawah order Booking Addon).
#
# [Dec 2026] DOKTRIN (selari customer_admin.py / manage_trip_booking.py):
#   • Bacaan = 4 role desk (MANAGE_TRIP_ROLES) — halaman memaparkan PII
#     traveller (nama/IC), gate wajib.
#   • Agregat ikut status SEKALI panggilan (GROUP BY) — bukan N+1.
#   • Baris deep-link ke Booking Order view sedia ada (JS: booking/<BK>)
#     dan halaman tarikh — TIADA tulis di sini (rooming/flight edit kekal
#     di halaman tarikh & booking-group).

import frappe
from frappe import _
from frappe.utils import cint

RESERVATION_STATUSES = (
	"Waiting Document", "Document Completed", "Document Expired",
	"Preparation Completed", "Trip On Progress", "Completed", "Cancelled",
)
ADDON_ITEM_STATUSES = ("Pending", "Confirmed", "Cancelled")


def _require_access():
	"""Gate permission — PII traveller; selari manage_trip_booking."""
	from travel_booking.api.manage_trip_booking import _require_access
	_require_access()


# ══════════════════════════════════════════════
# ALL BOOKING RESERVATIONS
# ══════════════════════════════════════════════

@frappe.whitelist()
def get_reservations(search: str = "", status: str = "", travel_date: str = "",
                     trip_cruise_schedule: str = "", flight: str = "",
                     package_offer: str = "", limit: int = 500) -> dict:
	"""Direktori SEMUA Booking Reservation — halaman Booking Reservations
	(Travel Manager, Dec 2026): datatable (carian SERVER-SIDE + penapis;
	sort/pagination client-side tmDataTable).

	Carian: nama reservation, nombor booking, nama traveller, guest_label.
	Penapis: status, travel_date, trip_cruise_schedule, flight,
	package_offer. Agregat ikut status SEKALI panggilan.
	"""
	_require_access()
	limit = max(1, min(cint(limit) or 500, 1000))

	conds = []
	params: dict = {"limit": limit}
	if (search or "").strip():
		params["search"] = "%{}%".format(search.strip())
		conds.append("""(r.name LIKE %(search)s
			OR IFNULL(r.booking_number, '') LIKE %(search)s
			OR IFNULL(r.booking, '') LIKE %(search)s
			OR IFNULL(t.full_name, '') LIKE %(search)s
			OR IFNULL(r.guest_label, '') LIKE %(search)s)""")
	if (status or "").strip():
		params["status"] = status.strip()
		conds.append("r.status = %(status)s")
	if (travel_date or "").strip():
		params["travel_date"] = travel_date.strip()
		conds.append("r.travel_date = %(travel_date)s")
	if (trip_cruise_schedule or "").strip():
		params["sched"] = trip_cruise_schedule.strip()
		conds.append("r.trip_cruise_schedule = %(sched)s")
	if (flight or "").strip():
		params["flight"] = flight.strip()
		conds.append("r.flight = %(flight)s")
	if (package_offer or "").strip():
		params["pkg"] = package_offer.strip()
		conds.append("r.package_offer = %(pkg)s")
	where = ("WHERE " + " AND ".join(conds)) if conds else ""

	rows = frappe.db.sql(
		"""
		SELECT
			r.name,
			r.booking,
			r.booking_number,
			r.status,
			r.traveller,
			t.full_name AS traveller_name,
			r.guest_label,
			r.pax_type,
			r.room_category,
			r.stateroom_no,
			r.cabin_no,
			r.flight,
			f.flight_title,
			r.travel_date,
			r.departure_date,
			r.trip_cruise_schedule,
			r.package_offer,
			r.modified
		FROM `tabBooking Reservation` r
		LEFT JOIN `tabTraveller` t ON t.name = r.traveller
		LEFT JOIN `tabFlight` f ON f.name = r.flight
		{where}
		ORDER BY r.modified DESC
		LIMIT %(limit)s
		""".format(where=where),
		params,
		as_dict=True,
	)
	total = frappe.db.sql(
		"SELECT COUNT(*) AS c FROM `tabBooking Reservation` r {where}".format(where=where),
		params,
		as_dict=True,
	)[0].c

	by_status = {
		r.status: r.c
		for r in frappe.db.sql(
			"SELECT status, COUNT(*) AS c FROM `tabBooking Reservation` "
			"GROUP BY status",
			as_dict=True,
		)
	}

	return {
		"rows": rows,
		"total": total,
		"truncated": total > len(rows),
		"by_status": {s: by_status.get(s, 0) for s in RESERVATION_STATUSES},
	}


# ══════════════════════════════════════════════
# ALL ADDON RESERVATIONS (baris Booking Addon Item)
# ══════════════════════════════════════════════

@frappe.whitelist()
def get_addon_reservations(search: str = "", status: str = "",
                           order_status: str = "", addon: str = "",
                           limit: int = 500) -> dict:
	"""Direktori SEMUA Booking Addon Item — halaman Addon Reservation
	(Travel Manager, Dec 2026): SATU baris setiap tempahan addon
	(aras-booking/reservation) merentas SEMUA order, terkini dahulu.

	Status baris = medan status Booking Addon Item sendiri
	(Pending/Confirmed/Cancelled); status ORDER pula dari Booking Addon
	induk (join) — penapis `order_status` membezakan kedua-duanya.
	"""
	_require_access()
	limit = max(1, min(cint(limit) or 500, 1000))

	conds = []
	params: dict = {"limit": limit}
	if (search or "").strip():
		params["search"] = "%{}%".format(search.strip())
		conds.append("""(i.name LIKE %(search)s
			OR IFNULL(i.booking, '') LIKE %(search)s
			OR IFNULL(o.booking_number, '') LIKE %(search)s
			OR IFNULL(i.addon_title, '') LIKE %(search)s
			OR IFNULL(i.traveller_name, '') LIKE %(search)s
			OR IFNULL(i.addon_order, '') LIKE %(search)s)""")
	if (status or "").strip():
		params["status"] = status.strip()
		conds.append("i.status = %(status)s")
	if (order_status or "").strip():
		params["order_status"] = order_status.strip()
		conds.append("o.status = %(order_status)s")
	if (addon or "").strip():
		params["addon"] = addon.strip()
		conds.append("i.addon = %(addon)s")
	where = ("WHERE " + " AND ".join(conds)) if conds else ""

	rows = frappe.db.sql(
		"""
		SELECT
			i.name,
			i.addon_order,
			i.booking,
			o.booking_number,
			i.customer,
			i.status AS item_status,
			o.status AS order_status,
			o.payment_status,
			o.currency,
			i.addon,
			i.addon_title,
			i.addon_package,
			i.scope,
			i.qty,
			i.amount,
			i.traveller_name,
			i.booking_reservation,
			i.travel_date,
			i.departure_date,
			i.modified
		FROM `tabBooking Addon Item` i
		LEFT JOIN `tabBooking Addon` o ON o.name = i.addon_order
		{where}
		ORDER BY i.modified DESC
		LIMIT %(limit)s
		""".format(where=where),
		params,
		as_dict=True,
	)
	total = frappe.db.sql(
		"SELECT COUNT(*) AS c FROM `tabBooking Addon Item` i {where}".format(where=where),
		params,
		as_dict=True,
	)[0].c

	by_status = {
		r.status: r.c
		for r in frappe.db.sql(
			"SELECT status, COUNT(*) AS c FROM `tabBooking Addon Item` "
			"GROUP BY status",
			as_dict=True,
		)
	}

	return {
		"rows": rows,
		"total": total,
		"truncated": total > len(rows),
		"by_status": {s: by_status.get(s, 0) for s in ADDON_ITEM_STATUSES},
	}
