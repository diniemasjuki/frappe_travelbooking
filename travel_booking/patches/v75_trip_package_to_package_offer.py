"""Patch v75 (POST-MODEL-SYNC): Trip Package → Package Offer — buang kolum
yatim medan `trip_package` selepas field tersebut direname kepada
`package_offer` dalam JSON doctype (renaman mencipta kolum baharu; kolum
lama kekal sebagai yatim kerana Frappe migrate tidak auto-drop).

Nilai scope lama (nama Trip Package) pada baris child TIDAK dapat
dimigrasi — doctype sumber telah dipadam sebelum renaman ini. Admin perlu
memilih semula Package Offer pada baris voucher/price rule/B2B discount
yang berasaskan scope pakej lama.

Corak v65: guard SHOW COLUMNS, idempoten."""
import frappe

COLUMNS_TO_DROP = (
    ("tabBooking Reservation", "trip_package"),
    ("tabVoucher Applicable Package", "trip_package"),
    ("tabTravel Price Rule Package", "trip_package"),
    ("tabTravel B2B Package Discount", "trip_package"),
    ("tabTravel Inquiry", "trip_package"),
)


def _has_column(table, col):
    return bool(frappe.db.sql(f"SHOW COLUMNS FROM `{table}` LIKE %s", (col,)))


def execute():
    for table, col in COLUMNS_TO_DROP:
        if _has_column(table, col):
            frappe.db.sql_ddl(f"ALTER TABLE `{table}` DROP COLUMN `{col}`")
            print(f"v75: DROP COLUMN {table}.{col}")
    frappe.db.commit()
    print("v75: selesai")
