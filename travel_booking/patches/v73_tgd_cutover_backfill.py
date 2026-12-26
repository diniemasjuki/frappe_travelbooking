"""Patch v73 (PRE-MODEL-SYNC): Cutover F5 — anchor tunggal Travel Date.

WAJIB berjalan SEBELUM sync doctype kerana kolum pemetaan masih wujud dalam DB
ketika ini (medan `legacy_tgd` telah dibuang daripada JSON; sync mengikuti patch
ini akan membuangnya).

Langkah (semua idempoten / guarded — corak v48/v51/v55/v65):
  1. Pastikan setiap Trip Group Date ada Travel Date (cipta jika tiada).
  2. Bina peta TGD→TD: `tabPackage Offer.legacy_tgd → travel_date` dahulu,
     fallback natural key (trip, departure_date, cruise_schedule).
  3. ADD COLUMN anchor baharu yang diperlukan backfill (guard SHOW COLUMNS):
     Booking Reservation / Crew Slot / Travel Inquiry / Travel Price Rule Group
     Date — `travel_date`.
  4. Backfill anchor baharu + `Booking.travel_date` fill-if-empty +
     `Travel Date.is_cruise_only` & `status` dari TGD.
  5. `Travel Settings.use_package_offers = 1` (cutover penuh).

Jika jadual Trip Group Date tiada (site telah dimigrasi dahulu), langkah
bergantung TGD dilangkau — hanya ADD COLUMN & flag dijalankan.
"""
import frappe

TD_STATUS_MAP = {
    "Active": "Active",
    "Pending Review": "Active",
    "Running": "Running",
    "Sailing": "Running",
    "Full": "Active",
    "Closed": "Active",
    "Completed": "Completed",
    "Cancelled": "Cancelled",
}


def _has_column(table, col):
    return bool(frappe.db.sql(f"SHOW COLUMNS FROM `{table}` LIKE %s", (col,)))


def _add_column(table, col, ddl):
    if not _has_column(table, col):
        frappe.db.sql_ddl(f"ALTER TABLE `{table}` ADD COLUMN `{col}` {ddl}")
        print(f"v73: ADD COLUMN {table}.{col}")


def _ensure_travel_dates():
    """Cipta Travel Date bagi TGD yang belum ada (corak v48)."""
    existing = {
        (td.trip, td.departure_date, td.cruise_schedule or "")
        for td in frappe.get_all(
            "Travel Date",
            fields=["trip", "departure_date", "cruise_schedule"],
        )
    }
    created = 0
    for tgd in frappe.get_all(
        "Trip Group Date",
        fields=[
            "name", "trip", "departure_date", "return_date",
            "cruise_schedule", "is_cruise_only", "days_before_closure",
        ],
    ):
        key = (tgd.trip, tgd.departure_date, tgd.cruise_schedule or "")
        if key in existing:
            continue
        try:
            doc = frappe.get_doc({
                "doctype": "Travel Date",
                "trip": tgd.trip,
                "departure_date": tgd.departure_date,
                "return_date": tgd.return_date,
                "cruise_schedule": tgd.cruise_schedule or None,
                "is_cruise_only": tgd.is_cruise_only,
                "days_before_closure": tgd.days_before_closure or 0,
                "status_editorial": "Active",
                "status": TD_STATUS_MAP.get("Active", "Active"),
            })
            doc.insert(ignore_permissions=True)
            existing.add(key)
            created += 1
        except Exception:
            frappe.log_error(
                f"v73: gagal cipta Travel Date untuk TGD {tgd.name}",
                "v73_tgd_cutover_backfill",
            )
    print(f"v73: {created} Travel Date dicipta bagi TGD tanpa pasangan")


def _build_map():
    """Peta TGD → Travel Date: offer legacy_tgd dahulu, fallback natural key."""
    mapping = {}
    if _has_column("tabPackage Offer", "legacy_tgd"):
        for row in frappe.db.sql(
            """
            SELECT po.legacy_tgd AS tgd, po.travel_date AS td
            FROM `tabPackage Offer` po
            WHERE po.legacy_tgd IS NOT NULL AND po.legacy_tgd != ''
              AND po.travel_date IS NOT NULL AND po.travel_date != ''
            """,
            as_dict=True,
        ):
            mapping.setdefault(row.tgd, row.td)
    for tgd in frappe.get_all(
        "Trip Group Date",
        fields=["name", "trip", "departure_date", "cruise_schedule"],
    ):
        if tgd.name in mapping:
            continue
        # carian eksplisit: (trip, departure, schedule) kemudian (trip, departure)
        match = frappe.get_all(
            "Travel Date",
            filters=[
                ["trip", "=", tgd.trip],
                ["departure_date", "=", tgd.departure_date],
            ],
            fields=["name", "cruise_schedule"],
            order_by="creation ASC",
        )
        exact = [m for m in match if (m.cruise_schedule or "") == (tgd.cruise_schedule or "")]
        chosen = (exact or match)
        if chosen:
            mapping[tgd.name] = chosen[0].name
    return mapping


def execute():
    tgd_exists = frappe.db.table_exists("Trip Group Date")

    # 3. ADD COLUMN anchor baharu (sebelum sync doctype menambah secara rasmi —
    #    frappe sync akan langkau kolum yang sudah wujud).
    for table in (
        "tabBooking Reservation",
        "tabCrew Slot",
        "tabTravel Inquiry",
        "tabTravel Price Rule Group Date",
    ):
        _add_column(table, "travel_date", "VARCHAR(140)")
    # Kolum medan baharu Travel Date (dicipta rasmi oleh sync selepas ini —
    # diperlukan awal untuk backfill is_cruise_only/status daripada TGD).
    _add_column("tabTravel Date", "is_cruise_only", "INT(1) NOT NULL DEFAULT 0")
    _add_column("tabTravel Date", "status", "VARCHAR(140) NOT NULL DEFAULT 'Active'")

    if not tgd_exists:
        print("v73: jadual Trip Group Date tiada — langkah migrasi dilangkau")
    else:
        _ensure_travel_dates()
        mapping = _build_map()
        print(f"v73: {len(mapping)} TGD dipetakan ke Travel Date")

        # 4a. Booking.travel_date fill-if-empty
        n = 0
        for tgd, td in mapping.items():
            n += frappe.db.sql(
                """
                SELECT COUNT(*) FROM `tabBooking`
                WHERE trip_date = %(tgd)s
                  AND (travel_date IS NULL OR travel_date = '')
                """,
                {"tgd": tgd},
            )[0][0]
            frappe.db.sql(
                """
                UPDATE `tabBooking`
                SET travel_date = %(td)s
                WHERE trip_date = %(tgd)s
                  AND (travel_date IS NULL OR travel_date = '')
                """,
                {"td": td, "tgd": tgd},
            )
        print(f"v73: Booking.travel_date di-backfill ({n} baris)")

        # 4b. Booking Reservation.travel_date (dari peta date_selection, kemudian booking)
        n = 0
        for tgd, td in mapping.items():
            n += frappe.db.sql(
                """
                SELECT COUNT(*) FROM `tabBooking Reservation`
                WHERE date_selection = %(tgd)s
                  AND (travel_date IS NULL OR travel_date = '')
                """,
                {"tgd": tgd},
            )[0][0]
            frappe.db.sql(
                """
                UPDATE `tabBooking Reservation`
                SET travel_date = %(td)s
                WHERE date_selection = %(tgd)s
                  AND (travel_date IS NULL OR travel_date = '')
                """,
                {"td": td, "tgd": tgd},
            )
        frappe.db.sql(
            """
            UPDATE `tabBooking Reservation` br
            INNER JOIN `tabBooking` b ON b.name = br.booking
            SET br.travel_date = b.travel_date
            WHERE (br.travel_date IS NULL OR br.travel_date = '')
              AND b.travel_date IS NOT NULL AND b.travel_date != ''
            """
        )
        print(f"v73: Booking Reservation.travel_date di-backfill ({n} + join booking)")

        # 4c. Crew Slot / Travel Batch Member / Travel Inquiry / Price Rule scope
        for table, col in (
            ("tabCrew Slot", "trip_group_date"),
            ("tabTravel Batch Member", "trip_group_date"),
            ("tabTravel Inquiry", "trip_group_date"),
            ("tabTravel Price Rule Group Date", "trip_group_date"),
        ):
            n = 0
            for tgd, td in mapping.items():
                n += frappe.db.sql(
                    f"""
                    SELECT COUNT(*) FROM `{table}`
                    WHERE {col} = %(tgd)s
                      AND (travel_date IS NULL OR travel_date = '')
                    """,
                    {"tgd": tgd},
                )[0][0]
                frappe.db.sql(
                    f"""
                    UPDATE `{table}`
                    SET travel_date = %(td)s
                    WHERE {col} = %(tgd)s
                      AND (travel_date IS NULL OR travel_date = '')
                    """,
                    {"td": td, "tgd": tgd},
                )
            print(f"v73: {table}.travel_date di-backfill ({n} baris)")

        # 4d. Travel Date.is_cruise_only & status dari TGD
        for tgd in frappe.get_all(
            "Trip Group Date",
            fields=["name", "is_cruise_only", "status"],
        ):
            td = mapping.get(tgd.name)
            if not td:
                continue
            frappe.db.set_value(
                "Travel Date",
                td,
                {
                    "is_cruise_only": tgd.is_cruise_only,
                    "status": TD_STATUS_MAP.get(tgd.status, "Active"),
                },
                update_modified=False,
            )
        print("v73: Travel Date is_cruise_only/status disegerak dari TGD")

    # 5. Cutover penuh — katalog/jualan sentiasa struktur baharu
    frappe.db.sql(
        """
        UPDATE `tabSingles`
        SET value = '1'
        WHERE doctype = 'Travel Settings'
          AND field = 'use_package_offers'
        """
    )
    frappe.db.commit()
    print("v73: Travel Settings.use_package_offers = 1 (cutover F5)")
