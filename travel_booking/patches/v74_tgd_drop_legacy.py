"""Patch v74 (POST-MODEL-SYNC): Cutover F5 — padam Trip Group Date & yatim.

Corak v66 (delete_doc metadata + DROP table eksplisit) dan v65 (DROP kolum
dengan guard SHOW COLUMNS). Idempoten — semua langkah ber-guard.
"""
import frappe

DOCTYPES_TO_DELETE = (
    "Trip Group Date",
    "Trip Package Group Date Select",
)

# Kolum anchor lama yang medannya telah dibuang daripada JSON pada release ini.
COLUMNS_TO_DROP = (
    ("tabBooking", "trip_date"),
    ("tabBooking", "trip_package"),
    ("tabBooking Reservation", "date_selection"),
    ("tabTravel Batch Member", "trip_group_date"),
    ("tabCrew Slot", "trip_group_date"),
    ("tabTravel Inquiry", "trip_group_date"),
    ("tabTravel Price Rule Group Date", "trip_group_date"),
    ("tabTravel Date", "legacy_tgd"),
    ("tabPackage Offer", "legacy_tgd"),
    ("tabPackage Offer", "legacy_trip_package"),
)


def _has_column(table, col):
    return bool(frappe.db.sql(f"SHOW COLUMNS FROM `{table}` LIKE %s", (col,)))


def execute():
    for dt in DOCTYPES_TO_DELETE:
        if frappe.db.exists("DocType", dt):
            frappe.delete_doc("DocType", dt, force=1, ignore_permissions=True)
            print(f"v74: DocType {dt} dipadam")
        if frappe.db.sql("SHOW TABLES LIKE %s", f"tab{dt}"):
            frappe.db.sql_ddl(f"DROP TABLE `tab{dt}`")
            print(f"v74: TABLE tab{dt} digugur")

    for table, col in COLUMNS_TO_DROP:
        if _has_column(table, col):
            frappe.db.sql_ddl(f"ALTER TABLE `{table}` DROP COLUMN `{col}`")
            print(f"v74: DROP COLUMN {table}.{col}")

    # flag cutover — baris singles dibersihkan bersama medan settings
    frappe.db.sql(
        """
        DELETE FROM `tabSingles`
        WHERE doctype = 'Travel Settings'
          AND field = 'use_package_offers'
        """
    )
    frappe.db.commit()
    print("v74: cutover F5 selesai")
