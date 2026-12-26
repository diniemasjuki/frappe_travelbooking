"""Patch v77 (POST-PURGE): gugur baki jadual yatim + ghost column selepas
purge kod katalog (pembersihan Dec 2026).

Pra-syarat — rujukan kod LIVE telah dibuang dahulu:
  - tabTravel Package / Package Offer.package / Package Offer
    .legacy_trip_package (kolum digugurkan v74/74-era) → new_catalog.py,
    catalog_extras.py, booking_edit.py, offer_factory.py, package_admin.py
    (generate_offer_from_template) dibersihkan dahulu.
  - tabTrip Destination Point Select (child orphan — SEMUA parent Trip
    telah dipadam) → www/tour.py, www/cruise.py, trip_catalog.py
    (get_filter_options) beralih ke Trip Itinerary.destination_point.
  - tabTrip.trip_categories → trip_catalog.py (get_catalog_trips,
    get_filter_options, _enrich_trips), trip.py (travel_styles,
    _related_tours) beralih ke Travel Date.trip_category.
  - tabVariant Axis / tabVariant Option / tabBooking Room Alias → tiada
    rujukan kod live (audit Dec 2026).

Corak v76 (DROP ber-guard SHOW COLUMNS / SHOW TABLES). Idempoten.
"""

import frappe

TABLES_TO_DROP = (
	"tabTravel Package",
	"tabBooking Room Alias",
	"tabTrip Destination Point Select",
	"tabVariant Axis",
	"tabVariant Option",
)

COLUMNS_TO_DROP = (
	("tabPackage Offer", "package"),
	("tabTrip", "trip_categories"),
)


def _has_column(table, col):
	return bool(frappe.db.sql(f"SHOW COLUMNS FROM `{table}` LIKE %s", (col,)))


def _has_table(table):
	return bool(frappe.db.sql("SHOW TABLES LIKE %s", (table,)))


def execute():
	dropped_tables = []
	for table in TABLES_TO_DROP:
		if _has_table(table):
			frappe.db.sql_ddl(f"DROP TABLE `{table}`")
			dropped_tables.append(table)
			print(f"v77: DROP TABLE {table}")

	dropped_cols = []
	for table, col in COLUMNS_TO_DROP:
		if _has_column(table, col):
			frappe.db.sql_ddl(f"ALTER TABLE `{table}` DROP COLUMN `{col}`")
			dropped_cols.append(f"{table}.{col}")
			print(f"v77: DROP COLUMN {table}.{col}")

	frappe.db.commit()
	print(f"v77 selesai: {len(dropped_tables)} table, "
		  f"{len(dropped_cols)} column digugur "
		  f"(idempoten — tiada = tiada tindakan)")
