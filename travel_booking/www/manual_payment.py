# travel_booking/www/manual_payment.py
#
# Halaman berasingan `/manual-payment` (Item 5 & 6) — cermin aliran `/checkout`
# (Stripe) untuk pembayaran manual: pilih kaedah (Bank Transfer, Cash, Card
# Terminal, Other), muat naik resit, isi tarikh transaksi (WAJIB) & rujukan,
# kemudian kembali ke halaman pengesahan `/booknow` — atau abort dengan
# cadangan Held Booking (persetujuan customer).

import frappe
import frappe.sessions

from travel_booking.api._helpers import sanitize_portal_return_path
from travel_booking.www._json import json_safe
from travel_booking.api.pricing import get_payment_settings
from travel_booking.api.so_helpers import _get_primary_so


def _manual_payment_authorized(booking_number: str, token: str):
    """Sahkan akses ke `/manual-payment` melalui token 24 jam di cache atau
    sesi pemilik/staf booking. Token itu sama samada diperoleh daripada
    wizard (confirm_booking) ATAU portal traveller/onbehalf
    (create_manual_payment_session). Pulangkan (authorized: bool, mp_ctx: dict|None)."""
    if not booking_number:
        return False, None

    cached = frappe.cache().get_value("manual_pay_token_" + booking_number)
    if isinstance(cached, dict) and token and cached.get("token") == token:
        return True, cached

    if frappe.session.user != "Guest":
        bk = frappe.db.get_value(
            "Booking",
            {"booking_number": booking_number},
            ["name", "booked_by", "cust_email"],
            as_dict=True,
        )
        if bk:
            roles = set(frappe.get_roles(frappe.session.user))
            if (roles & {"System Manager", "Tour Manager", "Tour Operator", "Sales User"}
                    or bk.booked_by == frappe.session.user
                    or (bk.cust_email or "").lower() == (frappe.session.user or "").lower()):
                return True, cached if isinstance(cached, dict) else None

    return False, None


def get_context(context):
    ref = (frappe.form_dict.get("ref") or "").strip()
    token = (frappe.form_dict.get("t") or "").strip()
    source = (frappe.form_dict.get("src") or "wizard").strip()
    # `return_to` (portal traveller/onbehalf sahaja): laluan balik butang
    # Back & redirect selepas hantar — disanitize server-side (anti
    # open-redirect) sebelum dibenamkan dalam pageData; wizard tanpa
    # return_to kekal aliran confirmation /booknow.
    return_to = sanitize_portal_return_path(
        (frappe.form_dict.get("return_to") or "").strip())

    authorized, mp_ctx = _manual_payment_authorized(ref, token)
    if not authorized:
        frappe.local.flags.redirect_location = "/"
        raise frappe.Redirect

    bk = frappe.db.get_value(
        "Booking",
        {"booking_number": ref},
        ["name", "booking_number", "status", "trip_title", "trip_name",
         "departure_date", "return_date", "payment_due_amount",
         "voucher_discount", "referral_discount"],
        as_dict=True,
    )
    if not bk or bk.status in ("Cancelled", "Abandoned"):
        frappe.local.flags.redirect_location = "/"
        raise frappe.Redirect

    primary_so = (mp_ctx.get("so") if mp_ctx else None) or _get_primary_so(bk.name)
    so_vals = (
        frappe.db.get_value(
            "Sales Order", primary_so, ["grand_total", "advance_paid", "currency"], as_dict=True
        )
        if primary_so
        else None
    )
    currency = (so_vals.currency if so_vals else None) or (mp_ctx.get("currency") if mp_ctx else None) or "MYR"
    grand_total = float(so_vals.grand_total or 0) if so_vals else 0.0
    outstanding = round(grand_total - float(so_vals.advance_paid or 0), 2) if so_vals else 0.0
    requested_amount = (
        round(float(mp_ctx.get("requested_amount")), 2)
        if (mp_ctx and mp_ctx.get("requested_amount"))
        else round(float(bk.payment_due_amount or outstanding), 2)
    )

    pay_settings = get_payment_settings()
    bank_info = (pay_settings.get("bank_accounts") or {}).get(currency) or None
    manual_methods = pay_settings.get("manual_payment_methods") or []
    # Jika currency tiada maklumat bank, elak tawarkan kaedah yang wajib tunjuk info bank sahaja
    if not bank_info:
        non_bank = [m for m in manual_methods if not m.get("show_bank_details")]
        if non_bank:
            manual_methods = non_bank

    dep_fmt = frappe.utils.formatdate(bk.departure_date, "dd MMM yyyy") if bk.departure_date else ""
    ret_fmt = frappe.utils.formatdate(bk.return_date, "dd MMM yyyy") if bk.return_date else ""
    travel_date_display = (dep_fmt + (" – " + ret_fmt if ret_fmt else "")) if dep_fmt else ""

    context.booking_number = bk.booking_number
    context.trip_name = bk.trip_title or bk.trip_name or ""
    context.travel_date_display = travel_date_display
    context.currency = currency
    context.requested_amount = requested_amount
    context.bank_info = bank_info
    context.manual_methods = manual_methods
    context.cashback_enabled = bool(pay_settings.get("cashback_enabled"))
    context.cashback_percent = float(pay_settings.get("cashback_percent") or 0)
    context.hold_expiry_hours = int(pay_settings.get("hold_expiry_hours") or 0)
    context.today_iso = frappe.utils.today()
    context.no_cache = 1
    context.title = "Manual Payment — Rarecation"

    page_payload = {
        "booking_number": bk.booking_number,
        "token": token,
        "source": source,
        "return_to": return_to,
        "currency": currency,
        "requested_amount": requested_amount,
        "bank_info": bank_info,
        "manual_methods": manual_methods,
        "cashback_enabled": context.cashback_enabled,
        "cashback_percent": context.cashback_percent,
        "hold_expiry_hours": context.hold_expiry_hours,
        "csrf_token": frappe.sessions.get_csrf_token() if frappe.session.user != "Guest" else "",
    }
    context.page_data_json = json_safe(page_payload)
