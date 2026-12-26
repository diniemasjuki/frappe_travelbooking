# travel_booking/api/flight_admin.py
#
# API DIREKTORI FLIGHT SCHEDULE (Travel Manager > Product Management >
# Flight Schedule) — STAF SAHAJA.
#
# [Dec 2026] Direktori SEMUA dokumen Flight (jadual penerbangan ikut PNR
# — doctype Flight, autoname field:pnr) untuk admin: senarai datatable
# (carian server-side + penapis status/airline), strip ringkasan agregat
# ikut status, dan cek muatan tempat duduk (seats_occupied / max_seat).
#
# DOKTRIN (selari customer_admin.py / cruise_schedule_admin.py):
#   • Bacaan = 4 role desk (MANAGE_TRIP_ROLES); tiada tulis dalam fasa
#     ini — jadual Flight diurus melalui borang doctype standard (deep-
#     link) dan pengesahan terbang melalui halaman tarikh sedia ada.
#   • Agregat SEKALI panggilan (GROUP BY), bukan N+1 (corak
#     get_customers_directory).
#   • PII tiada di dokumen Flight — gate ringkas _require_access cukup.

import frappe
from frappe import _
from frappe.utils import cint

FLIGHT_STATUSES = ("Open", "Full", "Closed", "Completed")


def _require_access():
	"""Gate permission — selari manage_trip_booking._require_access
	(4 role desk Travel Manager)."""
	from travel_booking.api.manage_trip_booking import _require_access
	_require_access()


# ══════════════════════════════════════════════
# DIREKTORI — senarai semua Flight + agregat
# ══════════════════════════════════════════════

@frappe.whitelist()
def get_flights(search: str = "", status: str = "", airline: str = "",
                limit: int = 500) -> dict:
	"""Direktori SEMUA Flight (jadual penerbangan) — halaman Flight
	Schedule (Travel Manager, Dec 2026): datatable (carian SERVER-SIDE +
	penapis; sort/pagination client-side tmDataTable).

	Carian: PNR, tajuk penerbangan, nama syarikat penerbangan, kod
	lapangan terbang asal/destinasi. Penapis status + airline.
	Agregat ikut status SEKALI panggilan (GROUP BY).
	"""
	_require_access()
	limit = max(1, min(cint(limit) or 500, 1000))

	conds = []
	params: dict = {"limit": limit}
	if (search or "").strip():
		params["search"] = "%{}%".format(search.strip())
		conds.append("""(f.name LIKE %(search)s
			OR IFNULL(f.flight_title, '') LIKE %(search)s
			OR IFNULL(al.airline_name, '') LIKE %(search)s
			OR IFNULL(f.home_airport, '') LIKE %(search)s
			OR IFNULL(f.destination_airport, '') LIKE %(search)s)""")
	if (status or "").strip():
		params["status"] = status.strip()
		conds.append("f.status = %(status)s")
	if (airline or "").strip():
		params["airline"] = airline.strip()
		conds.append("f.airline = %(airline)s")
	where = ("WHERE " + " AND ".join(conds)) if conds else ""

	rows = frappe.db.sql(
		"""
		SELECT
			f.name,
			f.flight_title,
			f.status,
			f.airline,
			al.airline_name,
			f.home_airport,
			f.destination_airport,
			f.departure_date,
			f.arrival_date,
			f.ticket_type,
			f.flight_class,
			f.seats_occupied,
			f.min_seat,
			f.max_seat,
			(SELECT COUNT(*) FROM `tabBooking Reservation` br
			 WHERE br.flight = f.name) AS reservation_count
		FROM `tabFlight` f
		LEFT JOIN `tabFlight Airline` al ON al.name = f.airline
		{where}
		ORDER BY f.departure_date DESC, f.modified DESC
		LIMIT %(limit)s
		""".format(where=where),
		params,
		as_dict=True,
	)
	total = frappe.db.sql(
		"SELECT COUNT(*) AS c FROM `tabFlight` f {where}".format(where=where),
		params,
		as_dict=True,
	)[0].c

	# Agregat ikut status + syarikat penerbangan (satu panggilan setiap
	# kumpulan — corak get_customers_directory).
	by_status = {
		r.status: r.c
		for r in frappe.db.sql(
			"SELECT status, COUNT(*) AS c FROM `tabFlight` GROUP BY status",
			as_dict=True,
		)
	}
	airlines = frappe.get_all(
		"Flight Airline",
		fields=["name", "airline_name", "enabled"],
		order_by="airline_name asc",
	)

	return {
		"rows": rows,
		"total": total,
		"truncated": total > len(rows),
		"by_status": {s: by_status.get(s, 0) for s in FLIGHT_STATUSES},
		"airlines": airlines,
	}
