# travel_booking/utils/trip_catalog.py
#
# Lapisan data KONGSI untuk "ready trip" — sumber kebenaran tunggal
# antara wizard booking (/booknow) dan katalog awam (www/trips.py).
#
# "Ready" = Trip Active DAN ada sekurang-kurangnya SATU Travel Date
# aktif (status_editorial = 'Active') tarikhnya akan datang dengan
# Package Offer Active yang jual. Trip yang belum lengkap disetup
# SENGAJA tak dipapar — elak dead-end di step seterusnya (booking) /
# card kosong (katalog).
#
# Cutover F5: katalog TUNGGAL ialah utils/new_catalog (Travel Date +
# Package Offer). Fungsi di sini kekal sebagai pintu masuk lama
# (get_catalog_trips / get_trip_detail) — delegasi terus ke
# get_bundle_new / get_trip_detail_new di bawah.

import frappe
from frappe.utils import cint

from travel_booking.utils.website_config import web_date
from travel_booking.api._helpers import get_company_currency


def _enrich_trips(trips: list) -> None:
	"""Tambah medan paparan (in-place) ke setiap trip dict: trip_image,
	route, trip_organizer, destinations (nama + negara + bendera).
	Dipanggil get_catalog_trips() sahaja — bukan booking wizard.
	[pembersihan] Trip.trip_categories dibuang — kategori trip diisi
	get_catalog_trips daripada Travel Date.trip_category."""
	if not trips:
		return
	names = [t.name for t in trips]
	meta = frappe.db.sql(
		"""
		SELECT name, trip_image, route, trip_organizer, published
		FROM `tabTrip`
		WHERE name IN %(names)s
		""",
		{"names": names},
		as_dict=True,
	)
	by_trip = {m.name: m for m in meta}
	for t in trips:
		m = by_trip.get(t.name, {})
		t["trip_image"] = m.get("trip_image") or "/assets/travel_booking/img/defaultaroya.jpg"
		t["route"] = m.get("route") or ""
		t["trip_organizer"] = m.get("trip_organizer") or ""
		t["published"] = bool(m.get("published"))

	# Destinasi per-trip: ambil terus dari destination yang tersenarai
	# dalam itinerary (Trip Itinerary.destination_point -> master Trip
	# Destination Point, nama + negara) — sumber sama dengan section
	# Destination pada page detail /trip/<slug>. Destination yang sama
	# boleh muncul beberapa hari (cth: pulang ke port asal) — dedup dan
	# kekal kemunculan HARI TERAWAL supaya urutan pada trip card =
	# urutan lawatan sebenar ikut itinerary.
	dest_rows = frappe.db.sql(
		"""
		SELECT it.parent AS trip, dp.name AS dest_name,
		       dp.destination_name, dp.destination_country,
		       MIN(it.day) AS first_day
		FROM `tabTrip Itinerary` it
		JOIN `tabTrip Destination Point` dp ON dp.name = it.destination_point
		WHERE it.parent IN %(names)s AND it.parenttype = 'Trip'
		  AND it.destination_point IS NOT NULL AND it.destination_point != ''
		GROUP BY it.parent, dp.name, dp.destination_name, dp.destination_country
		ORDER BY it.parent, first_day
		""",
		{"names": names},
		as_dict=True,
	)
	dest_map: dict = {}
	for r in dest_rows:
		dest_map.setdefault(r.trip, []).append(
			{
				"name": r.dest_name,
				"destination_name": r.destination_name or r.dest_name,
				"country": r.destination_country or "",
			}
		)
	for t in trips:
		t["destinations"] = dest_map.get(t.name, [])


def _add_next_departure(trips: list, travel_dates: dict) -> None:
	"""Tarikh keberangkatan terdekat setiap trip (tarikh pertama,
	ikut susunan yang dah dibina oleh get_bundle_new)."""
	for t in trips:
		groups = travel_dates.get(t.name) or []
		if not groups:
			t["next_departure"] = ""
			t["next_departure_label"] = ""
			continue
		g = groups[0]
		# Cruise papar sailing_start; lain-lain departure_date.
		base = g.get("sailing_start") or g.get("departure_date")
		t["next_departure"] = base or ""
		# label: sailing utk cruise, departure utk bukan. Tarikh diformat
		# ikut konfigurasi Travel Website (web_date) — bukan ISO mentah.
		t["next_departure_label"] = (
			("Sail " if t.get("is_a_cruise_trip") else "Departs ") + web_date(base)
		)


def get_catalog_trips(filters: dict | None = None) -> dict:
	"""Katalog awam: ready trips DIPERKAYA + ditapis ikut `filters`.

	KEMBALI dict:
	    {trips, travel_dates, trip_packages, trip_is_cruise,
	     company_currency, company_symbol}

	`filters` (semua opsyenal, dari query string /trips):
	    q            — carian teks atas trip_name
	    destination  — nama Trip Destination Point (filter destinasi)
	    item_group   — nama Item Group (filter kategori)
	    cruise       — "1" cruise-sahaja | "0" non-cruise-sahaja | "" semua
	    date_from    — tarikh mula (YYYY-MM-DD)
	    date_to      — tarikh tamat (YYYY-MM-DD)
	    month        — bulan pelayaran 1–12 (match bebas: bulan itu pada
	                   mana-mana tahun — ganti from/to date pada bar penapis
	                   katalog cruise)
	    year         — tahun pelayaran (cth 2026; match bebas ikut tahun)
	    sort         — "date" | "price" | "duration" (default "date")
	    currency     — currency pilihan customer (paksi multi-currency):
	                   trip yang TIADA pakej Active dalam currency ini
	                   DITAPIS KELUAR (keputusan product: filter, bukan
	                   badge). Default: currency company default
	                   (behavior hari ini).
	"""
	filters = filters or {}

	# Currency listing: default = currency company default (axis). Bukan
	# rahsia — selector awam menghantar ?currency=SGD dsb.
	from travel_booking.api.currency_axis import get_default_currency, get_currency_options
	currency = (filters.get("currency") or "").strip().upper()
	declared = {o["currency"] for o in get_currency_options()}
	if not currency or currency not in declared:
		currency = get_default_currency()

	# ── Katalog TUNGGAL (cutover F5): struktur baharu Travel Date +
	# Package Offer melalui get_bundle_new (utils/new_catalog). ──
	from travel_booking.utils.new_catalog import (
		get_bundle_new, _add_starting_price_from_offers,
	)
	trips, travel_dates, trip_packages, trip_is_cruise = get_bundle_new()
	# _enrich_trips + _add_starting_price_from_offers guna akses
	# ATRIBUT (t.name) — bungkus item bundle (dict biasa) dengan
	# frappe._dict yang menyokong kedua-dua akses attr + item.
	trips = [frappe._dict(t) for t in trips]
	_enrich_trips(trips)
	_add_starting_price_from_offers(trips, currency)
	_add_next_departure(trips, travel_dates)

	q = (filters.get("q") or "").strip()
	destination = (filters.get("destination") or "").strip()
	item_group = (filters.get("item_group") or "").strip()
	cruise = (filters.get("cruise") or "").strip()
	date_from = (filters.get("date_from") or "").strip()
	date_to = (filters.get("date_to") or "").strip()
	# Bulan/tahun pelayaran (bar penapis katalog cruise): match bebas atas
	# sailing date — bulan tanpa tahun bermakna bulan itu pada mana-mana
	# tahun. cint elak 500 pada query string tak sah (cth ?month=abc).
	month = cint(filters.get("month"))
	year = cint(filters.get("year"))
	sort = (filters.get("sort") or "date").strip()

	# --- Penapis destinasi + item_group + carian + cruise/normal ---
	# Kategori trip (model baharu) — nama Trip Category daripada
	# Travel Date.trip_category setiap tarikh trip [pembersihan:
	# Trip.trip_categories dibuang].
	cat_names_by_doc = {
		c.name: (c.category_name or c.name)
		for c in frappe.get_all("Trip Category", fields=["name", "category_name"])
	}
	cats_by_trip: dict = {}
	for trip_name, groups in travel_dates.items():
		cats = cats_by_trip.setdefault(trip_name, set())
		for g in groups:
			cn = cat_names_by_doc.get(g.get("trip_category") or "")
			if cn:
				cats.add(cn)
	# Lekatkan kategori (nama, dipisah koma) — pelanggan kad katalog
	# (cruise_schedule dsb.) masih baca t["trip_categories"].
	for t in trips:
		t["trip_categories"] = ", ".join(sorted(cats_by_trip.get(t.name, set())))

	def _trip_matches(t: dict) -> bool:
		if q and q.lower() not in (t.get("trip_name") or "").lower():
			return False
		if item_group and item_group not in cats_by_trip.get(t.get("name") or "", set()):
			return False
		if cruise in ("1", "0") and str(int(t.get("is_a_cruise_trip") or 0)) != cruise:
			return False
		if destination:
			names = {d["name"] for d in t.get("destinations") or []}
			if destination not in names:
				return False
		return True

	# --- Penapis julat/bulan/tahun tarikh pada travel dates setiap trip ---
	def _date_in_range(g: dict) -> bool:
		base = g.get("sailing_start") or g.get("departure_date")
		if not base:
			return True
		# base ISO "YYYY-MM-DD" (sailing_start/departure_date di-str() di
		# get_bundle_new) — slice terus ikut kedudukan aksara.
		if month and int(base[5:7]) != month:
			return False
		if year and int(base[:4]) != year:
			return False
		if date_from and base < date_from:
			return False
		if date_to and base > date_to:
			return False
		return True

	# Travel Date yang ada sekurang-kurangnya satu pakej Active dalam
	# currency pilihan — polisi yang sama dengan get_trip_detail ("tarikh
	# tanpa pakej currency itu dikeluarkan"): sailing yang tak boleh dibayar
	# dalam currency listing tidak dipapar (kad / modal / next departure).
	tds_with_currency_pkg = {
		p["travel_date"]
		for pkgs in trip_packages.values()
		for p in pkgs
		if p.get("currency") == currency
	}

	keep = []
	for t in trips:
		# Katalog awam: jangan papar trip tidak published — elak card link ke
		# detail 404. (Booking wizard guna get_bundle_new terus, tak ditapis
		# di sini — operator masih boleh tempah trip pre-launch via wizard.)
		if not t.get("published"):
			travel_dates.pop(t.name, None)
			continue
		if not _trip_matches(t):
			travel_dates.pop(t.name, None)
			continue
		# Penapis currency (paksi multi-currency): trip tanpa pakej Active
		# dalam currency pilihan DISEMBUNYIKAN — harga "from" tiada makna
		# dalam currency itu dan booking tak boleh jana SO company betul.
		if currency and t.get("starting_from_price") is None:
			travel_dates.pop(t.name, None)
			continue
		# tapis travel dates ikut julat/bulan/tahun + kewujudan pakej currency
		gs = [
			g for g in (travel_dates.get(t.name) or [])
			if _date_in_range(g) and g["name"] in tds_with_currency_pkg
		]
		if not gs:
			# tiada sailing yang boleh dibayar dalam currency ini (dalam
			# julat tarikh dipilih) -> buang trip (elak dead-end)
			travel_dates.pop(t.name, None)
			continue
		travel_dates[t.name] = gs
		# next_departure ikut travel dates yang tinggal
		g = gs[0]
		base = g.get("sailing_start") or g.get("departure_date")
		t["next_departure"] = base or ""
		t["next_departure_label"] = (
			("Sail " if t.get("is_a_cruise_trip") else "Departs ") + web_date(base)
		)
		keep.append(t)
	trips = keep

	# Pakej dipapar juga HANYA dalam currency terpilih — untuk Travel Date
	# yang masih kekal (konsisten dengan penapis tarikh di atas; modal
	# pemilihan pakej & template lain yang guna trip_packages auto ikut).
	trip_packages = {
		g["name"]: [
			p for p in (trip_packages.get(g["name"]) or [])
			if p.get("currency") == currency
		]
		for t in trips
		for g in (travel_dates.get(t.name) or [])
	}

	# --- Susunan ---
	if sort == "price":
		trips.sort(key=lambda t: (t.get("starting_from_price") is None, t.get("starting_from_price") or 0))
	elif sort == "duration":
		trips.sort(
			key=lambda t: -(
				((travel_dates.get(t.name) or [{}])[0]).get("total_days") or 0
			)
		)
	else:  # "date"
		trips.sort(key=lambda t: t.get("next_departure") or "9")

	# Meta currency listing — currency yang DIPILIH (paksi), bukan company
	# currency global. trip_card / template guna ni untuk simbol harga.
	currency_symbol = (
		frappe.db.get_value("Currency", currency, "symbol") or currency
	)
	company_currency = get_company_currency()

	# (Flag pakej khas per tarikh TIDAK lagi di-attach di sini — chips
	# tarikh kad trip telah dibuang; page detail trip attach sendiri
	# melalui get_trip_detail / new_catalog.)

	return {
		"trips": trips,
		"travel_dates": travel_dates,
		"trip_packages": trip_packages,
		"trip_is_cruise": trip_is_cruise,
		"company_currency": company_currency,
		"company_symbol": (
			frappe.db.get_value("Currency", company_currency, "symbol") or company_currency
		),
		# Currency listing aktif (pilihan customer) + pilihan tersedia untuk
		# selector (semua currency diisytiharkan dalam axis).
		"currency": currency,
		"currency_symbol": currency_symbol,
		"currency_options": get_currency_options(),
	}


def get_filter_options(cruise: int | None = None) -> dict:
	"""Pilihan dropdown untuk bar penapis katalog: destinasi (master) +
	item group (yang dipakai oleh Trip) + senarai negara. Data kecil,
	dipanggil sekali setiap render /trips.

	cruise: 1 = destinasi yang dipakai trip cruise aktif sahaja (homepage
	        /cruise); 0 = destinasi tour/bukan-cruise aktif (homepage /tour);
	        None (default) = semua destinasi mana-mana trip (gunaan /trips).

	[pembersihan] sumber lama `tabTrip Destination Point Select` (child
	orphan — semua parent Trip telah dipadam) diganti sumber model baharu:
	destinasi daripada Trip Itinerary.destination_point, kategori daripada
	Travel Date.trip_category.
	"""
	cond_cruise = ""
	params = {}
	if cruise is not None:
		cond_cruise = "AND t.is_a_cruise_trip = %(cruise)s"
		params["cruise"] = cruise

	destinations = frappe.db.sql(
		f"""
		SELECT DISTINCT dp.name, dp.destination_name, dp.destination_country
		FROM `tabTrip Destination Point` dp
		JOIN `tabTrip Itinerary` it ON it.destination_point = dp.name
		JOIN `tabTrip` t ON t.name = it.parent
		WHERE it.parenttype = 'Trip'
		  AND it.destination_point IS NOT NULL AND it.destination_point != ''
		  AND t.status = 'Active'
		  AND t.published = 1
		  {cond_cruise}
		ORDER BY dp.destination_name
		""",
		params,
		as_dict=True,
	)
	item_groups = frappe.db.sql(
		f"""
		SELECT DISTINCT tc.category_name AS name
		FROM `tabTrip Category` tc
		JOIN `tabTravel Date` td ON td.trip_category = tc.name
		JOIN `tabTrip` t ON t.name = td.trip
		WHERE td.status_editorial = 'Active'
		  AND td.departure_date >= CURDATE()
		  AND t.status = 'Active'
		  AND t.published = 1
		  {cond_cruise}
		ORDER BY tc.category_name
		""",
		params,
		as_dict=True,
	)
	return {
		"destinations": destinations,
		"item_groups": [g.name for g in item_groups if g.name],
	}


def get_trip_detail(trip_name: str, currency: str | None = None) -> dict:
	"""Data untuk page DETAIL trip /trip/<slug>. SCOPE ke satu trip sahaja
	(page detail dipanggil per-trip — elak overhead merentasi trip lain).

	currency (opsyenal, model multi-currency): currency pilihan customer.
	Pakej ditapis ikut currency ni (tarikh tanpa pakej currency itu
	dikeluarkan). Kalau trip tiada langsung pakej dalam currency itu,
	fallback papar SEMUA pakej native (currency_native_only — template
	papar badge currency pakej). Default: currency company default.

	Cutover F5: SATU SUMBER = utils/new_catalog.get_trip_detail_new
	(Travel Date + Package Offer). Delegasi terus — kontrak pulangan
	( group_dates, trip_packages, starting_from_price, destinations,
	is_cruise, currency, ... ) dikekalkan.
	"""
	from travel_booking.utils.new_catalog import get_trip_detail_new
	return get_trip_detail_new(trip_name, currency=currency)
