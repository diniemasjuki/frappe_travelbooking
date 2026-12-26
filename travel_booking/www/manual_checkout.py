# travel_booking/www/manual_checkout.py
#
# Halaman Manual Checkout (/manual-checkout?ref=<booking_number>&t=<token>)
# — borang bukti bayaran manual yang berasingan, konsep SAMA dengan
# /checkout untuk Online Payment Stripe. Aliran penuh, token & semakan
# status ada dalam travel_booking/api/manual_checkout.py (build_page_context
# + submit_manual_checkout).

import frappe
import frappe.sessions

from travel_booking.api.manual_checkout import build_page_context


def get_context(context):
    ref = (frappe.form_dict.get("ref") or "").strip()
    token = (frappe.form_dict.get("t") or "").strip()

    ctx = build_page_context(ref, token)
    bank = ctx.get("bank") or {}

    # state: ready / submitted / closed / invalid — template pilih kad
    # ikut nilai ni.
    context.state = ctx.state
    context.booking_number = ctx.get("booking_number") or ""
    context.trip_name = ctx.get("trip_name") or ""
    context.amount_to_pay = ctx.get("amount_to_pay") or 0
    context.currency = ctx.get("currency") or ""
    context.currency_symbol = ctx.get("currency_symbol") or ""
    context.bank_name = bank.get("bank_name") or ""
    context.bank_account_name = bank.get("account_name") or ""
    context.bank_account_number = bank.get("account_number") or ""
    # Pilihan yang sepadan dengan Link field Payment Entry.mode_of_payment.
    context.mode_of_payment_options = ctx.get("mode_of_payment_options") or []

    # CSRF token hanya untuk session authenticated (customer yang login
    # portal dalam browser sama) — Guest di-skip CSRF, corak sama dengan
    # www/booknow.py.
    context.csrf_token = (
        frappe.sessions.get_csrf_token() if frappe.session.user != "Guest" else ""
    )

    context.no_cache = 1
    context.title = "Manual Payment — " + (context.trip_name or "Rarecation")
