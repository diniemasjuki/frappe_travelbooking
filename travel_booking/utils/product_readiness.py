# travel_booking/utils/product_readiness.py
#
# Enjin Kesediaan Produk (P3 — Fasa A).
#
# SATU SUMBER definisi "ready" untuk staff — kondisi READY di sini SENADA
# dengan katalog sebenar (get_bundle_new / utils/new_catalog):
#   Trip.status = 'Active'
#   dan wujud ≥ 1 Travel Date aktif: status_editorial = 'Active'
#       + departure_date >= hari ini (dijual melalui Package Offer).
#
# Nilai tambah berbanding katalog: katalog hanya PAPAR yang ready — enjin
# ini menceritakan KENAPA sesuatu trip TAK ready (senarai isu berperingkat
# error/warning) supaya staf boleh baiki sebelum produk hilang dari jualan.
#
# Semua pertanyaan di-BATCH (satu query per doctype dengan IN clause) —
# selamat untuk senarai ratusan trip.

import frappe
from frappe.utils import today


def _issue(level: str, code: str, message: str) -> dict:
	return {"level": level, "code": code, "message": message}


def _get_declared_currencies():
	"""Currency yang diisytihar dalam Travel Settings (rujuk currency_axis).
	Dipanggil lazy — enjin tak mahu depend pada settings bila tak perlu."""
	from travel_booking.api.currency_axis import get_declared_currencies
	return get_declared_currencies()


def get_trip_readiness(trip_name: str) -> dict:
	"""Kesediaan SATU trip — checklist penuh + senarai isu.

	Kondisi 'ready' senada katalog (rujuk docstring module).
	Warning tidak menyekat 'ready' — ia kualiti paparan (harga kosong,
	tak published), bukan pintu katalog.
	"""
	trip = frappe.db.get_value(
		"Trip", trip_name,
		["name", "trip_name", "status", "published", "is_a_cruise_trip"],
		as_dict=True,
	)
	if not trip:
		frappe.throw("Trip {0} not found".format(trip_name), frappe.DoesNotExistError)

	issues: list = []

	# ── Editorial status (paksi manusia) ──
	if trip.status != "Active":
		issues.append(_issue(
			"error", "TRIP_NOT_ACTIVE",
			"Trip status '{0}' — katalog hanya papar 'Active'.".format(trip.status),
		))
	if not trip.published:
		issues.append(_issue(
			"warning", "TRIP_NOT_PUBLISHED",
			"Trip belum published — tak muncul di website.",
		))

	# ── Pakej Active ──
	packages = frappe.get_all(
		"Package Offer",
		filters={"trip": trip.name, "status_editorial": "Active"},
		fields=["name", "offer_name", "currency"],
	)
	if not packages:
		issues.append(_issue(
			"error", "NO_ACTIVE_PACKAGE",
			"Tiada Package Offer Active untuk trip ini.",
		))

	declared = None
	for p in packages:
		price_count = frappe.db.count("Trip Package Price", {"parent": p.name})
		if not price_count:
			issues.append(_issue(
				"warning", "PKG_NO_PRICE",
				"Package Offer '{0}' tiada baris harga (price_matrix) — "
				"katalog papar offer tanpa harga.".format(p.offer_name or p.name),
			))
		if declared is None:
			declared = _get_declared_currencies()
		if declared and p.currency and p.currency not in declared:
			issues.append(_issue(
				"error", "PKG_CURRENCY_NOT_DECLARED",
				"Package Offer '{0}': currency '{1}' tidak diisytihar dalam Travel Settings "
				"> Multi Currency Account.".format(p.offer_name or p.name, p.currency),
			))

	# ── Tarikh berangkat (kondisi katalog: Travel Date aktif + hadapan) ──
	dates = frappe.get_all(
		"Travel Date",
		filters={
			"trip": trip.name,
			"status_editorial": "Active",
			"departure_date": [">=", today()],
		},
		fields=["name", "travel_date_name", "departure_date"],
		order_by="departure_date asc",
	)
	if not dates:
		issues.append(_issue(
			"error", "NO_ACTIVE_DEPARTURE",
			"Tiada Travel Date 'Active' dengan tarikh berangkat hadapan.",
		))

	# ── Cruise tambahan (info-level) ──
	# Schedule dikesan melalui Travel Date (pautan baharu — schedule
	# tidak lagi link Trip secara langsung).
	if trip.is_a_cruise_trip:
		if not frappe.db.count(
				"Travel Date",
				{"trip": trip.name, "cruise_schedule": ["is", "set"]}):
			issues.append(_issue(
				"warning", "NO_CRUISE_SCHEDULE",
				"Cruise trip tanpa Trip Cruise Schedule pada mana-mana "
				"Travel Date — data operasi kapal (jadual/kadar kabin) "
				"tidak wujud.",
			))

	errors = [i for i in issues if i["level"] == "error"]
	warnings = [i for i in issues if i["level"] == "warning"]

	return {
		"trip": trip.name,
		"trip_name": trip.trip_name,
		"status": trip.status,
		"published": bool(trip.published),
		"is_cruise": bool(trip.is_a_cruise_trip),
		"active_departures": len(dates),
		"active_packages": len(packages),
		# 'ready' = kondisi katalog (error-level kosong)
		"ready": not errors,
		"level": "ready" if not issues else ("warning" if not errors else "error"),
		"error_count": len(errors),
		"warning_count": len(warnings),
		"issues": issues,
	}


def get_batch_readiness(trip_names: list = None, limit: int = 200) -> dict:
	"""Kesediaan BANYAK trip — semua query di-batch (IN clause).

	Kembalikan {trips: {name: ringkasan}, summary: {ready, warning, error}}.
	Ringkasan per-trip cukup untuk badge Command Center; detail isu guna
	get_trip_readiness() untuk satu trip.
	"""
	trip_filters = {}
	if trip_names:
		trip_filters["name"] = ["in", trip_names]

	trips = frappe.get_all(
		"Trip",
		filters=trip_filters,
		fields=["name", "trip_name", "status", "published", "is_a_cruise_trip"],
		order_by="trip_name asc",
		limit=limit,
	)
	if not trips:
		return {"trips": {}, "summary": {"ready": 0, "warning": 0, "error": 0}}

	names = [t.name for t in trips]

	packages = frappe.get_all(
		"Package Offer",
		filters={"trip": ["in", names], "status_editorial": "Active"},
		fields=["name", "trip", "offer_name", "currency"],
	)
	pkg_by_trip: dict = {}
	for p in packages:
		pkg_by_trip.setdefault(p.trip, []).append(p)

	pkg_names = [p.name for p in packages]
	price_counts: dict = {}
	bad_currency_packages: dict = {}
	if pkg_names:
		for r in frappe.db.sql(
			"""SELECT parent, COUNT(*) AS c
			FROM `tabTrip Package Price`
			WHERE parenttype = 'Package Offer'
			  AND parent IN %(pkgs)s GROUP BY parent""",
			{"pkgs": pkg_names}, as_dict=True,
		):
			price_counts[r.parent] = r.c

		declared = _get_declared_currencies()
		if declared:
			for p in packages:
				if p.currency and p.currency not in declared:
					bad_currency_packages.setdefault(p.trip, []).append(p)

	dates = frappe.get_all(
		"Travel Date",
		filters={
			"trip": ["in", names],
			"status_editorial": "Active",
			"departure_date": [">=", today()],
		},
		fields=["name", "trip", "travel_date_name", "departure_date"],
		order_by="departure_date asc",
	)
	dates_by_trip: dict = {}
	for d in dates:
		dates_by_trip.setdefault(d.trip, []).append(d)

	# NOTA: kiraan GROUP BY guna SQL mentah — get_all v17 sekat fungsi SQL
	# dalam fields ("SQL functions are not allowed as strings in SELECT").
	# Cruise schedule dikesan melalui Travel Date (pautan baharu — schedule
	# tidak lagi link Trip secara langsung; tabTrip Cruise Schedule.trip_link
	# telah digugurkan v76).
	schedule_counts: dict = {}
	if names:
		for r in frappe.db.sql(
			"""SELECT trip, COUNT(*) AS c
			FROM `tabTravel Date`
			WHERE trip IN %(names)s
			  AND cruise_schedule IS NOT NULL AND cruise_schedule != ''
			GROUP BY trip""",
			{"names": names}, as_dict=True,
		):
			schedule_counts[r.trip] = r.c

	out: dict = {}
	tally = {"ready": 0, "warning": 0, "error": 0}
	for t in trips:
		pkgs = pkg_by_trip.get(t.name, [])
		tds = dates_by_trip.get(t.name, [])

		errors: list = []
		warnings: list = []

		if t.status != "Active":
			errors.append("TRIP_NOT_ACTIVE")
		if not pkgs:
			errors.append("NO_ACTIVE_PACKAGE")
		else:
			if not any(price_counts.get(p.name) for p in pkgs):
				warnings.append("PKG_NO_PRICE")
			for p in bad_currency_packages.get(t.name, []):
				errors.append("PKG_CURRENCY_NOT_DECLARED")
		if not tds:
			errors.append("NO_ACTIVE_DEPARTURE")
		if t.is_a_cruise_trip and not schedule_counts.get(t.name):
			warnings.append("NO_CRUISE_SCHEDULE")
		if not t.published:
			warnings.append("TRIP_NOT_PUBLISHED")

		ready = not errors
		level = "error" if errors else ("warning" if warnings else "ready")
		tally[level] += 1
		out[t.name] = {
			"trip": t.name,
			"trip_name": t.trip_name,
			"status": t.status,
			"ready": ready,
			"level": level,
			"error_count": len(errors),
			"warning_count": len(warnings),
			"errors": errors,
			"warnings": warnings,
			"active_departures": len(tds),
			"active_packages": len(pkgs),
		}

	return {"trips": out, "summary": tally}


# [pembersihan] cross_check_legacy() dibuang — provenance
# legacy_trip_package telah dihapuskan; tiada sumber lama untuk
# dibandingkan lagi.
