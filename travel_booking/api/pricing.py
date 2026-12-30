# travel_booking/api/pricing.py
#
# Bahagian 0, 1 & 6 dari booking.py asal:
#   - Tetapan bayaran + maklumat bank (get_payment_settings)
#   - Butiran trip/kabin untuk wizard (get_wizard_confirmation,
#     get_booking_details, get_sales_persons)
#   - Kiraan harga backend (fmt_currency, _get_pricing_map,
#     _price_selection, _validate_selection_capacity)
#
# Tiada _send_status_email atau penciptaan dokumen di sini — modul ni
# baca sahaja (read-only) terhadap data, jadi selamat dari masalah
# import membulat (circular import).

import frappe

from travel_booking.api._helpers import get_company_currency
from travel_booking.api.constants import get_max_cabins
from travel_booking.api.so_helpers import _get_primary_so, _compute_payment_status


# ══════════════════════════════════════════════
# 0. GET PAYMENT SETTINGS (Bank Account + Cashback)
# ══════════════════════════════════════════════

@frappe.whitelist(allow_guest=True, methods=["GET", "POST"], rate_limit=None)
def get_payment_settings():
    """Bank account & cashback info untuk papar di booking.html.

    MULTI-CURRENCY (rujuk dokumen reka bentuk): dipanggil AWAL wizard
    (page load, SEBELUM customer pilih Trip/Package) — currency booking
    BELUM diketahui pada ketika ni. Jadi pulangkan bank details untuk
    SEMUA currency yang dikonfigurasikan sekaligus (dict keyed currency,
    cth {"MYR": {...}, "SGD": {...}}) — frontend pilih currency yang
    BETUL bila customer sampai Step Payment (ikut currency package yang
    dipilih, rujuk state.trip_package's currency di booking.js).

    PENTING: guna getattr()/get() (bukan attribute access terus) untuk
    field yang mungkin dah dibuang/diubah struktur di doctype — elak
    AttributeError yang boleh crash endpoint ni sepenuhnya untuk customer.
    """
    settings = frappe.get_cached_doc("Travel Settings")

    bank_accounts_by_currency = {}
    # Track per-currency online payment availability: True if
    # payment_gateway_account is configured for that currency row.
    online_payment_by_currency = {}
    for row in (settings.get("currency_accounts") or []):
        if not row.currency:
            continue
        bank_display_name = ""
        account_name = ""
        account_number = ""
        if row.bank_account:
            try:
                ba = frappe.db.get_value(
                    "Bank Account", row.bank_account,
                    ["bank", "account_name", "bank_account_no"], as_dict=True
                )
                if ba:
                    bank_display_name = ba.bank or ""
                    account_name = ba.account_name or ""
                    account_number = ba.bank_account_no or ""
            except Exception:
                pass
        bank_accounts_by_currency[row.currency] = {
            "bank_name":      bank_display_name,
            "account_name":   account_name,
            "account_number": account_number,
        }
        online_payment_by_currency[row.currency] = bool(row.payment_gateway_account)

    # Online payment globally available if ANY currency row has a gateway.
    # Frontend pages that don't know the booking currency yet (wizard page
    # load) use this flag to decide whether to show the Online Payment option.
    # Pages that know the currency should use online_payment_by_currency instead.
    online_payment_enabled = any(online_payment_by_currency.values())

    # Kaedah pembayaran manual yang dikonfigurasi dalam Travel Settings
    manual_methods = []
    for m in (settings.get("manual_payment_methods") or []):
        if not getattr(m, "enabled", 1) or not getattr(m, "mode_of_payment", None):
            continue
        manual_methods.append({
            "mode_of_payment":       m.mode_of_payment,
            "display_label":         (m.display_label or m.mode_of_payment).strip(),
            "show_bank_details":     bool(getattr(m, "show_bank_details", 0)),
            "require_receipt":       bool(getattr(m, "require_receipt", 1)),
            "cashback_eligible":     bool(getattr(m, "cashback_eligible", 0)),
            "reference_placeholder": (getattr(m, "reference_placeholder", "") or "").strip(),
        })
    if not manual_methods:
        manual_methods = [
            {
                "mode_of_payment": "Bank Transfer",
                "display_label": "Bank Transfer / DuitNow",
                "show_bank_details": True,
                "require_receipt": True,
                "cashback_eligible": True,
                "reference_placeholder": "e.g. FPX1234567 / DuitNow Ref",
            },
            {
                "mode_of_payment": "Cash",
                "display_label": "Cash",
                "show_bank_details": False,
                "require_receipt": True,
                "cashback_eligible": False,
                "reference_placeholder": "e.g. Official Receipt No. / Cash Voucher",
            },
            {
                "mode_of_payment": "Card Terminal",
                "display_label": "Card Terminal (EDC)",
                "show_bank_details": False,
                "require_receipt": True,
                "cashback_eligible": False,
                "reference_placeholder": "e.g. Terminal Approval / Trace No.",
            },
            {
                "mode_of_payment": "Other",
                "display_label": "Other Manual Method",
                "show_bank_details": False,
                "require_receipt": True,
                "cashback_eligible": False,
                "reference_placeholder": "e.g. Cheque / Reference No.",
            },
        ]

    return {
        # dict {currency: {bank_name, account_name, account_number}} —
        # KOSONG ({}) untuk currency yang admin belum konfigurasikan
        # Bank Account.
        "bank_accounts":                    bank_accounts_by_currency,
        "cashback_enabled":                 bool(getattr(settings, "manual_transfer_cashback_enabled", 0)),
        "cashback_percent":                 float(getattr(settings, "manual_transfer_cashback_percent", 0) or 0),
        "default_deposit_percent":          float(getattr(settings, "default_deposit_percent", 20) or 20),
        "default_final_payment_days":       int(getattr(settings, "default_final_payment_days", 30) or 0),
        "payment_term_note":                (getattr(settings, "payment_term_note", "") or "").strip(),
        "hold_expiry_hours":                int(getattr(settings, "hold_expiry_hours", 72) or 0),
        "manual_payment_methods":           manual_methods,
        "support_email":                    getattr(settings, "support_email", "") or "",
        "support_phone":                    getattr(settings, "support_phone", "") or "",
        "online_payment_enabled":           online_payment_enabled,
        "online_payment_by_currency":       online_payment_by_currency,
        "online_payment_min_amount":        float(getattr(settings, "online_payment_min_amount", 0) or 0),
    }


@frappe.whitelist()
def get_sales_persons():
    """Senarai Sales Person aktif (staff dalaman RareCruise) untuk pilihan
    salesperson di wizard booking desk — disimpan terus dalam Sales Order
    punya child table 'Sales Team' sahaja (bukan Booking doctype).

    NOTA: 'Sales Person' adalah Tree doctype (macam Item Group/Territory) —
    ada node 'Group' (folder organisasi, cth root 'Sales Team') yang BUKAN
    staff sebenar. is_group=0 elak folder ni tersalah masuk sebagai pilihan.

    SELAMAT: allow_guest DIBUANG — senarai nama staff dalaman tidak boleh
    boleh di-enumerate oleh pelawat tanpa nama (anon). Wizard desk sentiasa
    logged-in; laluan portal /booknow TIDAK panggil fungsi ni (atribusi
    saluran staf kini auto dari session user — rujuk _confirm_booking_impl).
    """
    return frappe.get_all(
        "Sales Person",
        filters={"enabled": 1, "is_group": 0},
        fields=["name", "sales_person_name"],
        order_by="sales_person_name ASC",
    )


@frappe.whitelist()
def get_my_sales_person():
    """Sales Person milik session user semasa (pemetaan standard
    User → Employee.user_id → Sales Person.employee) — wizard desk
    pra-tanda salesperson sendiri supaya atribusi tidak tertinggal bila
    staff lupa tick. Pulang None bila user bukan staf jualan.
    """
    from travel_booking.api.so_helpers import sales_person_for_user
    sp = sales_person_for_user(frappe.session.user)
    if not sp:
        return None
    return frappe.db.get_value("Sales Person", sp,
                               ["name", "sales_person_name"], as_dict=True)


# ══════════════════════════════════════════════
# 1. GET BOOKING DETAILS
# ══════════════════════════════════════════════

def _pr_belongs_to_booking(pr: str, booking_number: str) -> bool:
    """True bila `pr` ialah Payment Request yang wujud dan merujuk Sales Order
    yang didaftarkan pada booking ni (registri Booking.sales_orders — SO
    utama ATAU addon; pautan desk boleh berpaut pada SO mana-mana). Bukan
    endpoint — gate untuk get_wizard_confirmation (allow_guest)."""
    ref = frappe.db.get_value(
        "Payment Request", pr, ["reference_doctype", "reference_name"], as_dict=True)
    if not ref or ref.reference_doctype != "Sales Order" or not ref.reference_name:
        return False
    booking_name = frappe.db.get_value("Booking", {"booking_number": booking_number}, "name")
    if not booking_name:
        return False
    return bool(frappe.db.exists("Booking Sales Order", {
        "parenttype": "Booking", "parent": booking_name,
        "sales_order": ref.reference_name,
    }))


@frappe.whitelist(allow_guest=True, methods=["GET", "POST"], rate_limit=None)
def get_wizard_confirmation(booking_number: str, pr: str = None, token: str = None):
    """Data ringan untuk papar step Confirm selepas redirect dari checkout
    (Stripe `/checkout`), manual payment (`/manual-payment`), atau Held Booking.
    Tiada data sensitif traveller — hanya untuk paparan status booking.
    Disahkan melalui 'pr' (Payment Request), 'token' (confirm/manual token),
    atau sesi pemilik/staf bagi elak sesiapa teka booking_number.

    Halaman ni turut menjadi HALAMAN PULANGAN AWAM pautan bayaran desk
    (Guest tanpa login) — lihat checkout_token.py / manage_trip_booking
    ._paylink_checkout_url()."""
    token = (token or "").strip()
    pr = (pr or "").strip()

    # SECURITY: 'pr' mesti Payment Request yang BENAR-BENAR wujud dan
    # merujuk Sales Order milik booking ni. Sebelum ini mana-mana string
    # `pr` melangkau semakan di bawah — Guest yang tahu booking_number
    # sahaja boleh baca ringkasan booking. Semak AWAL, sebelum sebarang data
    # dibaca.
    if pr and not _pr_belongs_to_booking(pr, booking_number):
        frappe.throw("Invalid or missing payment reference.", frappe.PermissionError)

    token_authorized = False
    if token and booking_number:
        for cache_prefix in ("confirm_token_", "manual_pay_token_"):
            cached = frappe.cache().get_value(cache_prefix + booking_number)
            if isinstance(cached, dict) and cached.get("token") == token:
                token_authorized = True
                break

    session_authorized = False
    if not pr and not token_authorized and frappe.session.user != "Guest":
        bk_auth = frappe.db.get_value(
            "Booking", {"booking_number": booking_number},
            ["booked_by", "cust_email"], as_dict=True
        )
        if bk_auth:
            roles = set(frappe.get_roles(frappe.session.user))
            if (roles & {"System Manager", "Tour Manager", "Tour Operator", "Sales User"}
                    or bk_auth.booked_by == frappe.session.user
                    or (bk_auth.cust_email or "").lower() == (frappe.session.user or "").lower()):
                session_authorized = True

    if not pr and not token_authorized and not session_authorized:
        frappe.throw("Invalid or missing payment reference.", frappe.PermissionError)

    # === STEP 1: Dapatkan Booking record dengan SEMUA field yang diperlukan ===
    try:
        booking = frappe.db.get_value("Booking", {"booking_number": booking_number},
            ["name", "booking_number", "status", "package_offer",
             "travel_date", "package_offer", "trip_name", "trip_title",
             "departure_date", "return_date", "cruise_start", "cruise_end",
             "is_a_cruise_trip", "is_cruise_only", "booked_pax",
             "checkout_method", "hold_expires_on", "cust_email",
             "payment_due_amount", "package_type"],
            as_dict=True)
    except Exception as e:
        frappe.throw(f"Booking not found: {e}")

    if not booking:
        frappe.throw("Booking not found.")

    trip_name = booking.trip_title or booking.trip_name or ""
    group_name = ""
    departure_date = str(booking.departure_date) if booking.departure_date else ""
    return_date = str(booking.return_date) if booking.return_date else ""
    sailing_start = str(booking.cruise_start) if getattr(booking, 'cruise_start', None) else ""
    sailing_end = str(booking.cruise_end) if getattr(booking, 'cruise_end', None) else ""
    is_cruise_trip = bool(booking.is_a_cruise_trip)

    # Anchor tunggal Travel Date (cutover F5) — nama paparan daripada
    # travel_date_name.
    if booking.travel_date:
        try:
            td = frappe.db.get_value("Travel Date", booking.travel_date,
                ["travel_date_name"], as_dict=True)
            if td:
                group_name = td.travel_date_name or ""
        except Exception:
            pass

    package_label = booking.package_type or ""
    # [Cutover F5] identiti pakej = Package Offer (doctype pakej warisan
    # dipadam) — label paparan daripada offer_name.
    if not package_label and booking.package_offer:
        try:
            offer_data = frappe.db.get_value("Package Offer", booking.package_offer,
                                          ["offer_name"],
                                          as_dict=True)
            if offer_data:
                package_label = offer_data.offer_name or ""
        except Exception:
            pass

    primary_so = _get_primary_so(booking.name)

    grand_total = 0
    advance_paid = 0
    so_currency = "MYR"
    manual_payment_method = ""
    manual_payment_amount = 0.0
    if primary_so:
        try:
            so = frappe.db.get_value("Sales Order", primary_so,
                                     ["grand_total", "advance_paid", "currency"], as_dict=True)
            if so:
                grand_total  = float(so.grand_total or 0)
                advance_paid = float(so.advance_paid or 0)
                so_currency  = so.currency or "MYR"
            # Semak Payment Entry manual draft terkini (untuk paparan skrin pengesahan manual)
            draft_pe = frappe.db.sql("""
                SELECT pe.mode_of_payment, pe.paid_amount, pe.reference_no, pe.reference_date
                FROM `tabPayment Entry` pe
                INNER JOIN `tabPayment Entry Reference` per ON per.parent = pe.name
                WHERE per.reference_doctype = 'Sales Order'
                  AND per.reference_name = %s
                  AND pe.docstatus = 0
                ORDER BY pe.creation DESC
                LIMIT 1
            """, primary_so, as_dict=True)
            if draft_pe:
                manual_payment_method = draft_pe[0].mode_of_payment or "Manual Payment"
                manual_payment_amount = float(draft_pe[0].paid_amount or 0)
        except Exception as _so_err:
            frappe.log_error(f"SO lookup failed: {_so_err}", "Wizard Confirmation")

    # ITEM 8: Bilangan keseluruhan bilik/kabin (unik cabin_no daripada Booking Item)
    total_rooms = 0
    try:
        room_rows = frappe.db.sql("""
            SELECT COUNT(DISTINCT cabin_no)
            FROM `tabBooking Item`
            WHERE booking = %s AND IFNULL(status, '') != 'Cancelled'
              AND IFNULL(cabin_no, 0) > 0
        """, booking.name)
        total_rooms = int(room_rows[0][0] or 0) if room_rows else 0
    except Exception:
        total_rooms = 0

    return {
        "booking_number":  booking.booking_number,
        "booking_status":  booking.status,
        "trip_name":       trip_name,
        "group_name":      group_name,
        "departure_date":  departure_date,
        "return_date":     return_date,
        "sailing_start":   sailing_start,
        "sailing_end":     sailing_end,
        "is_cruise_trip":  is_cruise_trip,
        "package_label":   package_label,
        "total_rooms":     total_rooms,
        "total_guests":    int(booking.booked_pax or 0),
        "checkout_method": booking.checkout_method or "",
        "hold_expires_on": str(booking.hold_expires_on) if booking.hold_expires_on else "",
        "cust_email":      booking.cust_email or "",
        "currency":        so_currency,
        "manual_payment_method": manual_payment_method,
        "manual_payment_amount": manual_payment_amount,
        "flight_label":    "",
        "flight":          "",
        "grand_total":     grand_total,
        "advance_paid":    advance_paid,
        "payment_status":  _compute_payment_status(advance_paid, grand_total),
    }


def _get_booking_details_offer(offer_name: str):
    """Mod OFFER (F5 struktur baharu) untuk get_booking_details: baca kabin
    + harga daripada Package Offer — kontrak pulangan SERASI dengan aliran
    wizard (trip / travel_date / cabins) supaya booknow.js Step 1 dan
    trip_detail.js tidak perlu diubah.

    Sumber: tarikh & trip daripada Travel Date (satu sumber kebenaran);
    harga daripada Price Matrix offer; availabiliti kabin daripada kolam
    cabin_rates Trip Cruise Schedule (allotment − occupancy live)."""
    offer = frappe.db.get_value(
        "Package Offer", offer_name,
        ["name", "offer_name", "travel_date", "currency",
         "cruise_schedule", "status_editorial"],
        as_dict=True,
    )
    if not offer:
        frappe.throw("Package Offer not found.")
    if offer.status_editorial != "Active":
        frappe.throw("This package offer is no longer active.")

    td = frappe.db.get_value(
        "Travel Date", offer.travel_date,
        ["name", "trip", "travel_date_name", "departure_date", "return_date",
         "sailing_start", "sailing_end", "ship_name", "ship_code"],
        as_dict=True,
    )
    if not td:
        frappe.throw("Travel Date {0} not found.".format(offer.travel_date))

    trip = frappe.db.get_value(
        "Trip", td.trip,
        ["name", "trip_name", "description", "is_a_cruise_trip", "trip_image"],
        as_dict=True,
    )
    if not trip:
        frappe.throw("Trip not found.")

    # ── Price Matrix offer (child Trip Package Price parenttype=
    # 'Package Offer') + metadata kategori — resolve kod kanonik v47 →
    # docname (corak _get_offer_pricing_map). ──
    rows = frappe.get_all(
        "Trip Package Price",
        filters={"parent": offer_name, "parenttype": "Package Offer",
                 "parentfield": "price_matrix"},
        fields=["pricing_for_class", "price_adult_single", "price_adult",
                "price_upperberth", "price_children", "price_toddler",
                "price_infant"],
        order_by="idx asc",
    )
    if not rows:
        frappe.throw(
            "Offer {0} has no price matrix rows - configure its Price "
            "Matrix before selling.".format(offer_name)
        )

    cat_by_code, cat_by_name = {}, {}
    for c in frappe.get_all(
        "Trip Price Category",
        fields=["name", "category_code", "category_name", "category_group",
                "capacity", "max_capacity", "description", "room_profile",
                "read_more_url", "youtube_url"],
    ):
        if c.category_code:
            cat_by_code[c.category_code] = c
        cat_by_name[c.name] = c

    pricing_rows = []
    for r in rows:
        cat = (cat_by_code.get(r.pricing_for_class)
               or cat_by_name.get(r.pricing_for_class))
        if not cat:
            continue
        row = frappe._dict({
            "room_category": cat.name,
            "category_name": cat.category_name,
            "category_group": cat.category_group,
            "capacity": cat.capacity,
            "max_capacity": cat.max_capacity,
            "description": cat.description,
            "room_profile": cat.room_profile,
            "read_more_url": cat.read_more_url,
            "youtube_url": cat.youtube_url,
            "price_adult_single": r.price_adult_single,
            "price_adult": r.price_adult,
            "price_upperberth": r.price_upperberth,
            "price_children": r.price_children,
            "price_toddler": r.price_toddler,
            "price_infant": r.price_infant,
        })
        pricing_rows.append(row)
    if not pricing_rows:
        frappe.throw(
            "Offer {0} price matrix has no valid room categories.".format(
                offer_name)
        )

    # Gallery kabin — sumber SAMA dengan aliran legacy (Attachment Gallery
    # Trip Price Category, hanya fail imej PUBLIC).
    gallery_map = {}
    cat_names = [r.room_category for r in pricing_rows]
    if cat_names:
        for f in frappe.get_all(
            "File",
            filters={
                "attached_to_doctype": "Trip Price Category",
                "attached_to_name": ["in", cat_names],
                "is_folder": 0,
                "is_private": 0,
            },
            fields=["attached_to_name", "file_url"],
            order_by="creation asc",
            limit_page_length=0,
        ):
            if f.file_url and f.file_url.lower().endswith(
                (".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg", ".avif")
            ):
                gallery_map.setdefault(f.attached_to_name, []).append(f.file_url)

    # Travel Price Rule — ctx daripada Travel Date (scoping trip/tarikh);
    # anchor rule ialah nama Travel Date itu sendiri (cutover F5).
    from travel_booking.api.price_rule import (
        apply_price_rules, dominant_rule_info,
    )
    rule_ctx = {
        "trip": td.trip,
        "travel_date": td.name,
        "package_offer": None,
        "currency": offer.currency,
        "departure_date": td.departure_date,
    }
    eff_map, applied_info = apply_price_rules(
        {r.room_category: r for r in pricing_rows}, rule_ctx
    )

    # ── Surcaj ADDON — Total pakej = promo(base) + Σ addon_price_matrix ──
    # Snapshot harga base asal SEBELUM mutasi: bila tiada rule aktif,
    # apply_price_rules pulangkan map ASAL (eff_map ialah objek row yang
    # sama dengan pricing_rows), jadi snapshot awal menjamin original_
    # pricing like-for-like (base asal + Σ addon) untuk strikethrough.
    addon_totals = _get_offer_addon_totals(offer_name)
    orig_base = {
        r.room_category: {c: float(getattr(r, c) or 0) for c in PRICE_SLOT_COLS}
        for r in pricing_rows
    }
    _apply_addon_totals(eff_map, addon_totals)

    # Availabiliti kabin — kolam cabin_rates schedule (kongsi semua offer
    # satu sailing). cabin_available = allotment − occupancy dipulangkan
    # SEBAGAI ANGKA (pool_cabins_left) supaya wizard boleh hadkan pilihan
    # SEMASA pemilihan bilik — bukan tunggu gate check_offer_capacity di
    # confirm_booking sahaja (customer tak sampai ke checkout baru tau
    # penuh). Inventori mengira KABIN (occupancy = DISTINCT room_id),
    # bukan penumpang. Kategori TIADA dalam kolam:
    #   - offer darat (tiada schedule / schedule terhapus) → tiada had,
    #     jualan terbuka (padan gate: return awal, tiada semakan kolam);
    #   - offer CRUISE ber-schedule tapi kategori tak dikonfigur dalam
    #     cabin_rates → available=0 — gate confirm akan menolaknya
    #     ("tiada dalam kolam kategori sailing"), jadi jangan benarkan
    #     dipilih langsung.
    pool: dict = {}
    has_schedule_pool = bool(offer.cruise_schedule) and frappe.db.exists(
        "Trip Cruise Schedule", offer.cruise_schedule
    )
    if has_schedule_pool:
        for r in frappe.get_all(
            "Trip Package Price",
            filters={
                "parent": offer.cruise_schedule,
                "parenttype": "Trip Cruise Schedule",
            },
            fields=["pricing_for_class", "cabin_available"],
        ):
            pool[r.pricing_for_class] = int(r.cabin_available or 0)

    from frappe.utils import date_diff
    nights = date_diff(td.return_date, td.departure_date) if (
        td.return_date and td.departure_date) else 0

    cabins = []
    for row in pricing_rows:
        available = 1
        pool_left = None
        if has_schedule_pool:
            if row.room_category in pool:
                # Boleh negative (isyarat overbooking utk admin — rujuk
                # refresh_cabin_availability); customer lihat 0.
                pool_left = max(0, pool[row.room_category])
                available = 1 if pool_left > 0 else 0
            else:
                available = 0
        eff = eff_map.get(row.room_category) or row
        applied = applied_info.get(row.room_category)

        cabin = {
            "room_category": row.room_category,
            "room_name":     row.category_name or row.room_category,
            "category_group": row.category_group,
            "capacity":      row.capacity or 2,
            "max_capacity":  row.max_capacity if row.max_capacity is not None else (row.capacity or 2),
            "description":   row.description or "",
            "room_image":    row.room_profile or "",
            "room_gallery":  gallery_map.get(row.room_category, []),
            "read_more_url": row.read_more_url or "",
            "room_video_url": row.youtube_url or "",
            "pricing": {
                "price_adult_single":     float(eff.price_adult_single     or 0),
                "price_adult":            float(eff.price_adult           or 0),
                "price_upperberth": float(eff.price_upperberth or 0),
                "price_children":         float(eff.price_children        or 0),
                "price_infant":           float(eff.price_infant          or 0),
            },
            "available":    available,
            "is_available": available > 0,
            # Baki KABIN kolam kontrak sailing utk kategori ni (allotment
            # − occupancy live — keduanya unit KABIN; dikongsi semua offer
            # satu sailing). null = tiada kolam (offer darat) → wizard tak
            # menghadkan pilihan. Dipakai booknow.js utk had bilangan
            # bilik per kategori + badge "N cabins left".
            "pool_cabins_left": pool_left,
        }
        if applied:
            ob = orig_base[row.room_category]
            cabin["original_pricing"] = {
                "price_adult_single": ob["price_adult_single"] + addon_totals.get("price_adult_single", 0),
                "price_adult":        ob["price_adult"]        + addon_totals.get("price_adult", 0),
                "price_upperberth":   ob["price_upperberth"]   + addon_totals.get("price_upperberth", 0),
                "price_children":     ob["price_children"]     + addon_totals.get("price_children", 0),
                "price_infant":       ob["price_infant"]       + addon_totals.get("price_infant", 0),
            }
            cabin["price_rule"] = dominant_rule_info(applied)
        cabins.append(cabin)

    return {
        "trip": {
            "name":             trip.name,
            "trip_name":        trip.trip_name,
            "description":      trip.description or "",
            "is_a_cruise_trip": bool(trip.is_a_cruise_trip),
            "trip_image":       trip.trip_image or "/assets/travel_booking/img/defaultaroya.jpg",
        },
        "travel_date": {
            "name":             td.name,
            "travel_date_name": td.travel_date_name or offer.offer_name or td.name,
            "departure_date":   str(td.departure_date) if td.departure_date else "",
            "return_date":      str(td.return_date)    if td.return_date    else "",
            "total_days":       (nights + 1) if nights else 0,
            "total_nights":     nights,
            "ship_name":        td.ship_name or "",
            "ship_code":        td.ship_code or "",
        },
        "cabins": cabins,
    }


@frappe.whitelist(allow_guest=True, methods=["GET", "POST"], rate_limit=None)
def get_booking_details(travel_date: str = None, package_offer: str = None):
    """Return trip + sailing info + kategori kabin dengan harga —
    sumber tunggal: Package Offer.price_matrix + kolam cabin_rates
    schedule (cutover F5)."""

    if not package_offer:
        frappe.throw("package_offer is required (cutover F5 — harga warisan Trip Package dihapuskan).")
    return _get_booking_details_offer(package_offer)


def fmt_currency(amount, currency=None):
    """Format amount dengan symbol currency yang BETUL — SENGAJA baca
    terus dari doctype Currency ERPNext (field 'symbol' native), BUKAN
    hardcode "RM " (rujuk dokumen reka bentuk multi-currency, prinsip
    "reka bentuk sebarang currency" — currency baharu terus berfungsi
    tanpa perlu tambah code setiap kali admin cipta rekod Currency baharu).

    Fallback ke "RM" kalau currency tak dibekalkan (backward-compat untuk
    caller lama yang belum diupdate) atau currency tu tiada rekod Currency
    sepadan (data tak konsisten — jarang berlaku, tapi elak crash).
    """
    symbol = "RM"
    if currency:
        symbol = frappe.db.get_value("Currency", currency, "symbol") or currency
    return "{} {:,.2f}".format(symbol, float(amount))


# ══════════════════════════════════════════════
# DISPLAY CURRENCY CONVERTER
#
# Semua transaksi (SO/Stripe/Payment Entry/invoice) dalam COMPANY CURRENCY.
# Currency lain cuma PAPARAN — customer boleh pilih currency di frontend,
# jumlah ditukar guna rate exchange ERPNext (for_selling). Converter ni
# READ-ONLY: tak ubah accounting; cuma sediakan rate + symbol untuk UI.
# ══════════════════════════════════════════════

# Cache rate exchange 5 minit dalam redis — elak query/fetch berulang setiap
# kali page reload. Rate berubah lambat (admin kemaskini Currency Exchange
# secara berkala); 5 minit antara refresh cukup untuk paparan indicative.
_FX_CACHE_TTL = 300


def _currency_symbol(currency):
    """Symbol untuk satu currency (cth 'RM', 'S$'). Fallback ke code currency
    sendiri kalau tiada rekod Currency / tiada symbol."""
    if not currency:
        return "RM"
    return frappe.db.get_value("Currency", currency, "symbol") or currency


@frappe.whitelist(allow_guest=True, methods=["GET", "POST"], rate_limit=None)
def get_display_currencies() -> list:
    """Senarai currency yang boleh DIBELI (paksi currency multi-company).

    Ditulis semula untuk model multi-currency sebenar: sumber senarai
    ialah axis Travel Settings > Multi Currency Account (currency ->
    company), BUKAN rekod Currency Exchange. Setiap currency diisytiharkan
    = booking boleh dibuat & di-bil dalam currency itu oleh company yang
    sepadan. Currency default company sentiasa dihadapan (is_company).

    Currency Exchange (get_currency_rate) masih wujud untuk paparan
    indicative cross-rate sahaja — ia TIDAK lagi menentukan senarai.

    Pulangkan [{code, symbol, name, is_company, company}].
    """
    from travel_booking.api.currency_axis import get_currency_axis

    company_currency = get_company_currency()

    out = []
    seen = set()
    for r in get_currency_axis():
        if r["currency"] in seen:
            continue
        out.append({
            "code": r["currency"],
            "symbol": r["symbol"],
            "name": frappe.db.get_value("Currency", r["currency"], "currency_name")
            or r["currency"],
            "is_company": bool(r["currency"] == company_currency),
            "company": r["company"],
        })
        seen.add(r["currency"])

    # Fallback: axis kosong (belum dikonfigur) — pulangkan currency
    # company sahaja supaya selector frontend masih berfungsi.
    if not out:
        out.append({
            "code": company_currency,
            "symbol": _currency_symbol(company_currency),
            "name": frappe.db.get_value("Currency", company_currency, "currency_name")
            or company_currency,
            "is_company": True,
            "company": frappe.db.get_single_value("Global Defaults", "default_company"),
        })
    return out


@frappe.whitelist(allow_guest=True, methods=["GET", "POST"], rate_limit=None)
def get_currency_rate(from_currency: str, to_currency: str) -> dict:
    """Rate exchange (for_selling) dari -> ke. Wrapper atas
    erpnext.setup.utils.get_exchange_rate dengan cache redis 5 minit.

    Pulangkan {from, to, rate}. rate=None kalau tak boleh resolve (frontend
    tunjuk mesej "rate unavailable" — JANGAN throw, sebab ini paparan sahaja,
    bukan gate kritikal). Jika from==to, rate=1 (cth company->company).
    """
    if not from_currency or not to_currency:
        return {"from": from_currency, "to": to_currency, "rate": None}
    if from_currency == to_currency:
        return {"from": from_currency, "to": to_currency, "rate": 1.0}

    cache = frappe.cache()
    key = "travel_booking:fx:" + from_currency + ":" + to_currency
    cached = cache.get(key)
    if cached:
        try:
            import json as _json
            data = _json.loads(cached)
            import time as _time
            if _time.time() - float(data.get("ts", 0)) < _FX_CACHE_TTL:
                return {
                    "from": from_currency,
                    "to": to_currency,
                    "rate": float(data["rate"]),
                }
        except Exception:
            pass  # cache corrupt — buang & fetch semula

    try:
        from erpnext.setup.utils import get_exchange_rate

        rate = get_exchange_rate(
            from_currency, to_currency, frappe.utils.today(), args="for_selling"
        )
    except Exception:
        rate = None

    if rate:
        import json as _json
        import time as _time
        cache.set(
            key,
            _json.dumps({"rate": float(rate), "ts": _time.time()}),
        )

    return {"from": from_currency, "to": to_currency, "rate": float(rate) if rate else None}


@frappe.whitelist(allow_guest=True, methods=["GET", "POST"], rate_limit=None)
def convert_amount(amount: float, to_currency: str) -> dict:
    """Tukar satu amaun (dalam company currency) ke currency paparan.

    Pulangkan {company_currency, company_symbol, amount, display_currency,
    display_symbol, converted, rate}. converted=None kalau rate tak boleh
    resolve (frontend fallback ke company currency sahaja). Digunakan oleh
    booking wizard / portal / halaman awam untuk paparan dwi-currency.
    """
    company_currency = get_company_currency()
    amount = float(amount or 0)

    if not to_currency or to_currency == company_currency:
        return {
            "company_currency": company_currency,
            "company_symbol": _currency_symbol(company_currency),
            "amount": amount,
            "display_currency": company_currency,
            "display_symbol": _currency_symbol(company_currency),
            "converted": amount,
            "rate": 1.0,
        }

    r = get_currency_rate(company_currency, to_currency)
    rate = r.get("rate")
    return {
        "company_currency": company_currency,
        "company_symbol": _currency_symbol(company_currency),
        "amount": amount,
        "display_currency": to_currency,
        "display_symbol": _currency_symbol(to_currency),
        "converted": round(amount * float(rate), 2) if rate else None,
        "rate": rate,
    }


def _get_offer_pricing_map(offer_name):
	"""MODEL OFFER-MODE (Nov 2026): bina pricing map SAMA bentuk dengan
	_get_pricing_map() — {category_docname: frappe._dict(price_adult,
	price_adult_single, price_upperberth, price_children, price_toddler,
	price_infant)}.

	SUMBER TUNGGAL — Package Offer.price_matrix (child Trip Package
	Price): 1 baris per room category, lajur slot penuh (adult/single/
	upper/child/toddler/infant). [BUANG Nov 2026] fallback Offer Price —
	medan legacy itu telah ditanggalkan daripada Package Offer.

	Kunci = docname Trip Price Category (kod kanonik v47 -> resolve
	docname). Oksidan: offer tanpa baris matrix -> throw jelas (jangan
	jual offer kosong).

	[Rombakan konsep Nov 2026] price_matrix = BASE (Room Category
	sahaja); addons Flight/Hotel/Transport/Meal dikumpulkan dalam
	addon_price_matrix berasingan — rujuk _get_offer_addons_map.
	Total pakej = base (kategori dipilih × slot) + Σ addons."""
	map_ = _matrix_map(offer_name, "price_matrix")
	if not map_:
		frappe.throw(
			"Offer {0} has no price matrix rows - configure its Price "
			"Matrix before selling.".format(offer_name))
	return map_


def _get_offer_addons_map(offer_name):
	"""ADDONS offer (Nov 2026) — Flight/Hotel/Transport/Meal daripada
	Package Offer.addon_price_matrix (child Trip Package Price). Bentuk
	sama dengan map base; total pakej = base + Σ addons. Tiada throw
	bila kosong — pakej boleh dijual tanpa addon."""
	return _matrix_map(offer_name, "addon_price_matrix")


# Lajur harga slot — kunci lajur Trip Package Price yang membawa surcaj
# addon (sama set lajur dengan map base).
PRICE_SLOT_COLS = ("price_adult_single", "price_adult", "price_upperberth",
				   "price_children", "price_toddler", "price_infant")


def _get_offer_addon_totals(offer_name):
	"""Σ surcaj addon per LAJUR slot — jumlah merentasi SEMUA baris
	addon_price_matrix offer (Flight + Hotel + Transport + Meal sekali).

	Kontrak harga pakej (rujuk description addon_price_matrix):
	    Total pakej = base (Room Category × slot) + Σ addons.
	Surcaj ni DITAMBAH SELEPAS harga promo base (Travel Price Rule
	menyasarkan kadar bilik; addon ialah komponen tetap pakej).

	KEMBALI: {"price_adult": Σ, ...} — {} bila offer tiada addon."""
	addons = _get_offer_addons_map(offer_name)
	if not addons:
		return {}
	totals = {c: 0.0 for c in PRICE_SLOT_COLS}
	for a in addons.values():
		for c in PRICE_SLOT_COLS:
			totals[c] += float(getattr(a, c) or 0)
	return totals


def _apply_addon_totals(pricing_map, addon_totals):
	"""Campurkan surcaj addon per lajur kepada SETIAP baris map harga
	(in-place; map = {kategori: row lajur harga}). Dipakai bersama di
	titik paparan (get_booking_details) dan titik caj (confirm_booking)
	supaya paparan laman == jumlah yang dicas."""
	if not addon_totals:
		return pricing_map
	for price in (pricing_map or {}).values():
		for c, v in addon_totals.items():
			setattr(price, c, float(getattr(price, c) or 0) + v)
	return pricing_map


def _matrix_map(offer_name, parentfield):
	cat_by_code, cat_by_name = {}, {}
	for c in frappe.get_all("Trip Price Category",
			fields=["name", "category_code"]):
		if c.category_code:
			cat_by_code[c.category_code] = c.name
		cat_by_name[c.name] = c.name

	rows = frappe.get_all(
		"Trip Package Price",
		filters={"parent": offer_name, "parenttype": "Package Offer",
				 "parentfield": parentfield},
		fields=["pricing_for_class", "price_adult", "price_adult_single",
				"price_upperberth", "price_children", "price_toddler",
				"price_infant"],
		order_by="idx asc")
	map_ = {}
	for r in rows:
		code = r.pricing_for_class
		cat = cat_by_code.get(code) or cat_by_name.get(code)
		if not cat:
			continue
		map_[cat] = frappe._dict(
			price_adult=r.price_adult,
			price_adult_single=r.price_adult_single,
			price_upperberth=r.price_upperberth,
			price_children=r.price_children,
			price_toddler=r.price_toddler,
			price_infant=r.price_infant)
	return map_


# [BUANG cutover F5] _get_pricing_map — harga warisan Trip Package
# dihapuskan; sumber harga tunggal = _get_offer_pricing_map (Price
# Matrix Package Offer).

def _price_selection(price, main_guests, extra_beds, infants, is_cruise=True):
    """Kira harga satu selection.

    Cruise (is_cruise=True) — model SLOT (posisi dalam bilik):
      - main_guests == 1  -> price_adult_single (single occupancy)
      - main_guests >= 2  -> price_adult x setiap org (twin/multi occupancy)
      - extra_beds        -> price_upperberth x setiap org, flat (upper berth)
      - infants           -> price_infant x setiap org

    Non-cruise (is_cruise=False) — model UMUR (flat per pax, tiada single
    supplement): main_guests=Adult (price_adult), extra_beds=Children
    (price_children), infants (price_infant). Field payload sama
    (main_guests/extra_beds/infants) — hanya field harga + label berbeza.
    """
    mg  = int(main_guests or 0)
    eb  = int(extra_beds  or 0)
    inf = int(infants    or 0)

    total = 0.0
    if is_cruise:
        if mg == 1:
            total += float(price.price_adult_single or 0)
        elif mg >= 2:
            total += float(price.price_adult or 0) * mg
        total += float(price.price_upperberth or 0) * eb
    else:
        total += float(price.price_adult or 0) * mg
        total += float(price.price_children or 0) * eb
    total += float(price.price_infant or 0) * inf
    return round(total, 2)


def _validate_selection_capacity(selections, cabin_info_map, is_cruise=True):
    """Sahkan setiap selection ikut had server-side — jangan percaya
    client-side JS je, sebab payload boleh dimanipulasi.

    Cruise (is_cruise=True) — model SLOT:
      - main_guests: 1..capacity
      - extra_beds : 0..(max_capacity - capacity), hanya sah bila
                     main_guests == capacity (bilik penuh Main Guest dulu)
      - infants    : 0..(max_capacity - main_guests - extra_beds), hanya
                     sah bila main_guests >= 1. Had DINAMIK — sepadan tepat
                     dengan capFor() dalam booking.js (frontend).

    Non-cruise (is_cruise=False) — model UMUR:
      - main_guests (Adult)   : 1..max_capacity
      - extra_beds (Children) : 0..(max_capacity - main_guests), bila-bila
                                (TIADA syarat "adult penuh dulu" — bukan slot)
      - infants               : 0..(max_capacity - main_guests - extra_beds),
                                hanya sah bila main_guests >= 1.

    PERATURAN OVERBOOKING (max_capacity == 0 -> UNLIMITED): bila field
    max_capacity diset eksplisit ke 0, cabin dianggap TANPA had — semak
    jumlah total & had extra_bed/infant di-skip (overbooking dibenarkan).
    Rule structural (main_guests >= 1) kekal untuk kedua-dua model.
    max_capacity NULL/kosong -> fallback ke capacity (behavior sedia,
    backward-compat untuk pakej lama yang tak isi max_capacity).
    cabin_info_map: {room_category: {"capacity":.., "max_capacity":..}}
    """
    # PENTING: had maksimum cabin — check DULU sebelum apa-apa, sebab
    # 'selections' terus dari payload customer (boleh dimanipulasi walau
    # frontend dah disable butang "Add another room" bila cecah had).
    # Had dari Travel Settings (get_max_cabins) — 0 = unlimited.
    max_cabins = get_max_cabins()
    if max_cabins and len(selections) > max_cabins:
        frappe.throw(
            "Maximum " + str(max_cabins) +
            " cabins allowed per booking. Please contact us " +
            "directly for larger reservations."
        )

    for sel in selections:
        room_category = sel.get("room_category")
        info = cabin_info_map.get(room_category)
        if not info:
            frappe.throw("Invalid room category: " + str(room_category))

        capacity = int(info.get("capacity") or 0)
        # max_capacity == 0 (eksplisit) -> UNLIMITED. None/kosong -> fallback
        # ke capacity (behavior sedia). Bezakan None daripada 0 supaya pakej
        # lama (max_capacity tak diisi) tak berubah tingkah laku.
        mc = info.get("max_capacity")
        if mc is None:
            max_capacity = capacity
            unlimited = False
        else:
            max_capacity = int(mc)
            unlimited = (max_capacity == 0)

        mg  = int(sel.get("main_guests", 0))
        eb  = int(sel.get("extra_beds", 0))
        inf = int(sel.get("infants", 0))

        # Label ikut model: cruise=slot (Main Guest/Extra Bed), non-cruise=
        # umur (Adult/Children). Mesej ralat dipaparkan ke customer — kena
        # sepadan dengan label yang nampak di wizard.
        adult_lbl = "Main Guest" if is_cruise else "Adult"
        child_lbl = "Extra Bed"  if is_cruise else "Children"

        # main_guests (Adult): minimum 1 sentiasa (kedua-dua model).
        if mg < 1:
            frappe.throw(adult_lbl + " for " + str(room_category) + " must be at least 1.")

        if is_cruise:
            # Model SLOT: extra_bed (upper berth) hanya sah bila main_guest
            # penuh capacity dulu. max_infant DINAMIK (maxCapacity - mg - eb).
            if unlimited:
                max_extra = max_infant = None
            else:
                max_extra  = max(0, max_capacity - capacity)
                max_infant = max(0, max_capacity - mg - eb)
            if capacity > 0 and mg > capacity:
                frappe.throw(adult_lbl + " for " + str(room_category) + " must be between 1 and " + str(capacity) + ".")
            if eb > 0 and capacity > 0 and mg != capacity:
                frappe.throw(child_lbl + " is only allowed when " + adult_lbl + " is full (" + str(capacity) + ") for " + str(room_category) + ".")
            if max_extra is not None and eb > max_extra:
                frappe.throw(child_lbl + " for " + str(room_category) + " exceeds the limit (" + str(max_extra) + ").")
        else:
            # Model UMUR: children dibenarkan bila-bila sehingga
            # (max_capacity - adult). TIADA syarat "adult penuh dulu".
            if unlimited:
                max_children = max_infant = None
            else:
                max_children = max(0, max_capacity - mg)
                max_infant   = max(0, max_capacity - mg - eb)
            if max_children is not None and eb > max_children:
                frappe.throw(child_lbl + " for " + str(room_category) + " exceeds the limit (" + str(max_children) + ").")

        if inf > 0 and mg < 1:
            frappe.throw("Infant is only allowed when " + adult_lbl + " is at least 1 for " + str(room_category) + ".")
        if max_infant is not None and inf > max_infant:
            frappe.throw("Infant for " + str(room_category) + " exceeds the limit (" + str(max_infant) + ").")


# ── ITEMIZED GUESTS (Stage 1 wizard) ──────────────────────────────────────
# Kategori umur sah yang diterima daripada wizard itemized guests.
# "toddler" DIKECUALIKAN buat sekarang — lajur price_toddler belum
# beroperasi (menunggu keputusan harga Fasa B); kontrak ditutup rapat
# supaya payload tak boleh memintas dengan kategori tanpa harga.
_GUEST_CATEGORIES = ("adult", "child", "infant")
_GUEST_SLOTS = ("main", "extra_bed", "infant")


def _validate_guest_list(selections, is_cruise=True):
    """Sahkan medan additive 'guests' (itemized per-guest) pada setiap
    selection — WAJIB konsisten dengan kaunter agregat yang menjadi asas
    harga/kapasiti. Payload TANPA 'guests' (klien lama / panggilan API
    langsung) terus sah — itemization bersifat optional.

    Bentuk: guests: [{slot: "main"|"extra_bed"|"infant",
                      category: "adult"|"child"|"infant"}]

    Cruise (model SLOT): slot diwajibkan — bilangan setiap slot mesti
      sepadan kaunter (main=main_guests, extra_bed=extra_beds,
      infant=infants). Guest PERTAMA mesti slot main + category adult
      (lead guest — selari peraturan wizard di mana Guest 1 dikunci).
    Non-cruise (model UMUR): slot optional (diderive daripada kategori:
      adult->main, child->extra_bed, infant->infant); bilangan kategori
      mesti sepadan kaunter (adult=main_guests, child=extra_beds,
      infant=infants). Guest pertama mesti adult.
    """
    for sel in selections or []:
        if not isinstance(sel, dict):
            frappe.throw("Invalid selection entry.")
        guests = sel.get("guests")
        if guests in (None, []):
            continue  # klien lama — kaunter agregat sahaja, terus sah
        if not isinstance(guests, list):
            frappe.throw("'guests' must be a list for room " + str(sel.get("room_category")) + ".")

        mg  = int(sel.get("main_guests", 0) or 0)
        eb  = int(sel.get("extra_beds", 0) or 0)
        inf = int(sel.get("infants", 0) or 0)
        if len(guests) != mg + eb + inf:
            frappe.throw(
                "Guest list does not match the number of passengers for "
                + str(sel.get("room_category")) + "."
            )

        cats, slots = [], []
        for g in guests:
            if not isinstance(g, dict):
                frappe.throw("Invalid guest entry for " + str(sel.get("room_category")) + ".")
            cat = (g.get("category") or "").strip().lower()
            if cat not in _GUEST_CATEGORIES:
                frappe.throw(
                    "Invalid age category '" + str(cat) + "' for "
                    + str(sel.get("room_category")) + "."
                )
            slot = (g.get("slot") or "").strip().lower()
            if slot:
                if slot not in _GUEST_SLOTS:
                    frappe.throw(
                        "Invalid guest slot '" + str(slot) + "' for "
                        + str(sel.get("room_category")) + "."
                    )
            elif is_cruise:
                frappe.throw("Guest slot is required for cruise rooms.")
            else:
                # Non-cruise: wizard tak hantar slot — derive daripada
                # kategori (pemetaan payload agregat sedia ada).
                slot = {"adult": "main", "child": "extra_bed", "infant": "infant"}[cat]
            cats.append(cat)
            slots.append(slot)

        if is_cruise:
            if (slots.count("main"), slots.count("extra_bed"), slots.count("infant")) != (mg, eb, inf):
                frappe.throw(
                    "Guest slots do not match the passenger counts for "
                    + str(sel.get("room_category")) + "."
                )
        else:
            if (cats.count("adult"), cats.count("child"), cats.count("infant")) != (mg, eb, inf):
                frappe.throw(
                    "Guest age categories do not match the passenger counts for "
                    + str(sel.get("room_category")) + "."
                )
            # Slot (jika dihantar) mesti sepadan kategori — elak konflik
            # antara dua perwakilan pada model umur.
            derived = {"adult": "main", "child": "extra_bed", "infant": "infant"}
            for cat, slot in zip(cats, slots):
                if slot != derived[cat]:
                    frappe.throw(
                        "Guest slot does not match the age category for "
                        + str(sel.get("room_category")) + "."
                    )

        # Lead guest: wajib adult (cruise: juga slot main berth) — selari
        # UI wizard di mana Guest 1 dikunci sebagai adult main berth.
        if cats[0] != "adult" or (is_cruise and slots[0] != "main"):
            frappe.throw(
                "The first guest must be an adult"
                + (" main berth guest" if is_cruise else "")
                + " for " + str(sel.get("room_category")) + "."
            )


# DEPRECATED: Diagnostic test endpoint — should not be in production
@frappe.whitelist(allow_guest=True, methods=["GET", "POST"], rate_limit=None)
def test_endpoint():
	"""DEPRECATED: Remove in next version. For diagnostics only."""
	import warnings
	warnings.warn("test_endpoint is deprecated", DeprecationWarning, stacklevel=2)
	return {"test": "hello", "list": [1, 2, 3]}


@frappe.whitelist(allow_guest=True, methods=["GET", "POST"], rate_limit=None)
def get_price_category_config(trip_type: str = "non_cruise"):
    """
    Return active price category labels untuk trip type tertentu.
    Configurable dalam Travel Settings > Price Category Labels.
    Fallback ke defaults kalau setting kosong atau error.
    """
    # Normalize (hyphen/underscore/space seragam) — selari dengan
    # price_config._norm_trip_type supaya kedua endpoint konsisten.
    from travel_booking.api.price_config import _norm_trip_type
    trip_type = _norm_trip_type(trip_type or "non_cruise")
    
    # Default labels (fallback)
    if trip_type == "cruise":
        defaults = [
            {"price_key": "price_adult", "display_label": "Main Adult", "display_note": "Main Guest must be adult at 12+ years old and above.", "sort_order": 0},
            {"price_key": "price_upperberth", "display_label": "Extra Bed", "display_note": "Extra bed such as sofa bed or upper-berth configuration.", "sort_order": 1},
            {"price_key": "price_infant", "display_label": "Infant", "display_note": "Valid for 0-23 month on embarkation date.", "sort_order": 2},
        ]
    else:
        defaults = [
            {"price_key": "price_adult", "display_label": "Adult", "display_note": "12 years old and above.", "sort_order": 0},
            {"price_key": "price_children", "display_label": "Children", "display_note": "2-11 years old on departure date.", "sort_order": 1},
            {"price_key": "price_infant", "display_label": "Infant", "display_note": "Valid for 0-23 month on embarkation date.", "sort_order": 2},
        ]
    
    # Cuba baca dari Travel Settings
    try:
        settings = frappe.get_doc("Travel Settings", "Travel Settings")
        result = []
        for row in (settings.price_category_labels or []):
            active = row.get("is_active") if hasattr(row, "get") else row.is_active
            if not active:
                continue
            applies = _norm_trip_type(row.get("applies_to") or getattr(row, "applies_to", ""))
            if applies not in (trip_type, "both"):
                continue
            result.append({
                "price_key": str(row.get("price_key") or getattr(row, "price_key", "")),
                "display_label": str(row.get("display_label") or getattr(row, "display_label", "")),
                "display_note": str(row.get("display_note") or getattr(row, "display_note", "")),
                "sort_order": int(row.get("sort_order") or getattr(row, "sort_order", 0) or 0),
            })
        if result:
            result.sort(key=lambda x: x.get("sort_order", 0))
            return result
    except Exception:
        pass
    
    return defaults


# [BUANG cutover F5] search_packages_by_date — helper pakej-per-sailing
# yang JOIN jadual pakej warisan + jadual pilihan tarikh warisan.
# Doctype-doctype itu telah DIPADAM; katalog & pemilihan tarikh kini
# berpaut pada Travel Date + Package Offer
# (rujuk package_catalog.py / pricing._get_booking_details_offer).


@frappe.whitelist(allow_guest=True, methods=["GET", "POST"], rate_limit=None)
def share_trip_link(url: str):
    """Generate a QR code for a trip share URL.

    No shortening — the full URL is used directly. Returns a base64 PNG
    data URI that the client can display in an <img> tag.

    Returns:
        qr_data_uri: base64 PNG data URI of the QR code
        share_url: the original URL (unchanged)
    """
    import io
    import base64
    import qrcode

    url = (url or "").strip()
    if not url:
        frappe.throw("URL is required.")

    qr = qrcode.QRCode(
        version=1, box_size=10, border=2,
        error_correction=qrcode.constants.ERROR_CORRECT_M,
    )
    qr.add_data(url)
    qr.make(fit=True)
    img = qr.make_image(fill_color="black", back_color="white")
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    qr_data_uri = "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode()

    return {
        "share_url": url,
        "qr_data_uri": qr_data_uri,
    }
