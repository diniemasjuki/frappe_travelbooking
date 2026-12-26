"""Patch v76 (POST-MODEL-SYNC): Gugur ghost schema baki (audit Dec 2026).

Sumber senarai: travel_booking.api.audit_schema.get_ghost_report — audit
ghost columns / table yatim merentas SEMUA DocType app (68 diimbas). Corak
v65/v74 (DROP ber-guard SHOW COLUMNS / SHOW TABLES). Idempoten.

Audit kod 0-pembaca telah dijalankan untuk SETIAP item:
  - flight_* Booking  -> maklumat flight kini live pada Booking Reservation
    + JOIN tabFlight (portal_booking.py, manage_trip_booking.py)
  - document_verified -> 0 rujukan kod (491 baris legacy; backup pra-DDL
    20261205_052418 menyimpan data)
  - Trip Cruise Schedule trip_link/trip_name -> pautan per-TRIP dibuang
    Nov 2026 (lihat [BUANG] dalam trip_links.py)
  - Trip Addon / Trip Addon Package currency & harga -> harga kini di
    child Trip Addon Package Rate (RATE_FIELDS)
  - Flight Arrangement remnants dibuang daripada kod (trip_links.py,
    package_admin.py, tm_trip_website.js) sebelum table digugur.

EXCLUDED — masih dirujuk kod LIVE (JANGAN drop):
  - Package Offer.package + tabTravel Package  (new_catalog.py,
    catalog_extras.py, offer_factory.py — purge katalog belum lengkap)
  - Trip.trip_categories                       (trip_catalog.py SQL terus)
  - tabTrip Destination Point Select           (trip_catalog/tour/cruise JOIN)
  - tabBooking Room Alias                      (manage_trip_booking.py)
  - tabVariant Axis / tabVariant Option        (asal tidak dikenali)
"""

import frappe

COLUMNS_TO_DROP = (
	# tabBooking — keluarga flight lama + travel_package (cutover F5)
	("tabBooking", "flight"),
	("tabBooking", "flight_pnr"),
	("tabBooking", "flight_ticket_type"),
	("tabBooking", "flight_airline"),
	("tabBooking", "flight_departure_date"),
	("tabBooking", "flight_from_airport"),
	("tabBooking", "flight_return_arrival_date"),
	("tabBooking", "flight_destination_airport"),
	("tabBooking", "text_editor_logm"),
	("tabBooking", "flight_itinerary"),
	("tabBooking", "travel_package"),
	# child Booking Addon — sales_order kini di Booking Sales Order (parent)
	("tabBooking Addon", "sales_order"),
	# Booking Reservation — snap-shot lama pra-cutover
	("tabBooking Reservation", "trip_package_code"),
	("tabBooking Reservation", "trip_organizer"),
	("tabBooking Reservation", "traveller_document_verified"),
	# Crew / Crew Slot — medan tidak pernah diguna
	("tabCrew", "skills"),
	("tabCrew Slot", "occupancy"),
	# Travel Batch Member — kapasiti kini pada Trip/Travel Date
	("tabTravel Batch Member", "current_participants"),
	("tabTravel Batch Member", "max_participants"),
	# Traveller — flag lama diganti status (v30-era)
	("tabTraveller", "document_verified"),
	# Trip — header itinerary dibuang Nov 2026 (tm_trip_website [BUANG])
	("tabTrip", "logo_organizer"),
	("tabTrip", "domain"),
	("tabTrip", "itinerary_title"),
	("tabTrip", "itinerary_caption"),
	# Trip Addon / Trip Addon Package — harga kini di child Rate
	("tabTrip Addon", "currency"),
	("tabTrip Addon", "base_price"),
	("tabTrip Addon Package", "currency"),
	("tabTrip Addon Package", "price_override"),
	("tabTrip Addon Package", "unit_price"),
	# Trip Cruise Schedule — pautan per-TRIP dibuang Nov 2026
	("tabTrip Cruise Schedule", "trip_link"),
	("tabTrip Cruise Schedule", "trip_name"),
)

TABLES_TO_DROP = (
	"tabAddon",
	"tabAddon Package",
	"tabBooking Addon Order",
	"tabFlight Arrangement",
	"tabFlight Arrangement Via",
	"tabFlight Request",
	"tabOffer Inventory",
	"tabOffer Price",
	"tabPackage Price Template",
	"tabSailing Inventory",
	"tabTravel Date Rooming",
	"tabTrip Package",
)


def _has_column(table, col):
	return bool(frappe.db.sql(f"SHOW COLUMNS FROM `{table}` LIKE %s", (col,)))


def _has_table(table):
	return bool(frappe.db.sql("SHOW TABLES LIKE %s", (table,)))


def execute():
	dropped_cols = []
	for table, col in COLUMNS_TO_DROP:
		if _has_column(table, col):
			frappe.db.sql_ddl(f"ALTER TABLE `{table}` DROP COLUMN `{col}`")
			dropped_cols.append(f"{table}.{col}")
			print(f"v76: DROP COLUMN {table}.{col}")

	dropped_tables = []
	for table in TABLES_TO_DROP:
		if _has_table(table):
			frappe.db.sql_ddl(f"DROP TABLE `{table}`")
			dropped_tables.append(table)
			print(f"v76: DROP TABLE {table}")

	frappe.db.commit()
	print(f"v76 selesai: {len(dropped_cols)} column, "
		  f"{len(dropped_tables)} table digugur "
		  f"(idempoten — tiada = tiada tindakan)")
