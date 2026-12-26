# travel_booking/api/manual_checkout.py
#
# MANUAL CHECKOUT — halaman bukti bayaran manual yang berasingan. Konsep
# SAMA dengan checkout Stripe untuk Online Payment:
#
#   Step 3 wizard (Manual Payment)
#     → confirm_booking() cipta SO + Booking (Pending), pulangkan
#       payment_url = /manual-checkout?ref=<booking_number>&t=<token>
#     → halaman Manual Checkout (www/manual_checkout.py): amaun bayaran,
#       butiran bank, Mode of Payment, muat naik resit (+ OCR)
#     → submit_manual_checkout() cipta Payment Entry DRAFT + resit
#     → redirect balik ke /booknow?ref=<booking_number>&step=confirm&manual=1
#
# Token 't' ialah HMAC atas booking_number dengan kunci site. Halaman dan
# endpoint ni allow_guest (customer wizard kebiasaannya Guest) — tanpa
# token, sesiapa yang tahu nombor booking boleh lampirkan resit palsu
# pada booking orang lain. Token bukan satu kali guna (customer boleh
# refresh halaman); "satu hantaran setiap booking" dijaga oleh semakan
# PE draf dalam endpoint itu sendiri.

import hashlib
import hmac
import inspect
from urllib.parse import quote

import frappe
from frappe import _
from frappe.rate_limiter import rate_limit

from travel_booking.api import constants as _constants
from travel_booking.api.email_service import _send_status_email
from travel_booking.api.pricing import get_payment_settings
from travel_booking.api.so_helpers import (
    _create_manual_payment_entry,
    _get_booking_discount_snapshot,
    _get_primary_so,
    _safe_date,
)

# getattr + nilai lalai: modul ni boleh di-import oleh worker web yang masih
# memegang `constants` VERSI LAMA di memori (sebelum restart) — import nama
# terus gagal di worker tu dan halaman /manual-checkout terus 500.
MIN_PAYMENT_AMOUNT = getattr(_constants, "MIN_PAYMENT_AMOUNT", 1.0)

# Worker lama memegang _create_manual_payment_entry tanpa parameter
# mode_of_payment — hantar hanya bila fungsi yang dimuatkan menyokongnya.
_PE_ACCEPTS_MODE = "mode_of_payment" in inspect.signature(_create_manual_payment_entry).parameters

MANUAL_CHECKOUT_ROUTE = "/manual-checkout"

# Sempadan data-URL resit yang diterima — selari had frontend (imej input
# 20MB, PDF 5MB); base64 mengembang ~4/3.
MAX_RECEIPT_CHARS = 28 * 1024 * 1024

_TOKEN_PURPOSE = "travel_booking:manual_checkout:v1"


# ══════════════════════════════════════════════
# TOKEN
# ══════════════════════════════════════════════

def _signing_key() -> bytes:
    """Kunci HMAC diterbitkan daripada rahsia site (conf.secret, fallback
    encryption key) + label kegunaan — token halaman lain (cth signed file
    URL) tak boleh dipakai semula sebagai token manual checkout."""
    from frappe.utils.verified_command import get_secret

    return hashlib.sha256((_TOKEN_PURPOSE + ":" + get_secret()).encode()).digest()


def make_token(booking_number: str) -> str:
    return hmac.new(_signing_key(), booking_number.encode(), hashlib.sha256).hexdigest()


def verify_token(booking_number: str, token: str) -> bool:
    if not booking_number or not token:
        return False
    try:
        return hmac.compare_digest(make_token(booking_number), str(token))
    except Exception:
        return False


def checkout_url(booking_number: str) -> str:
    """Laluan (root-relative) halaman Manual Checkout — dipulangkan
    confirm_booking() sebagai payment_url (medan yang SAMA dengan checkout
    Stripe, jadi wizard redirect ikut laluan yang sama untuk kedua-dua
    kaedah).

    Root-relative supaya customer kekal di DOMAIN yang sama dengan wizard:
    wizard state (sessionStorage) ialah per-origin, jadi butang "Back" di
    halaman ni boleh memulihkan Step 3 — get_url() akan paksa host_name
    site (satu domain untuk semua vertical)."""
    return (
        MANUAL_CHECKOUT_ROUTE
        + "?ref=" + quote(booking_number, safe="")
        + "&t=" + make_token(booking_number)
    )


# ══════════════════════════════════════════════
# SNAPSHOT BOOKING (kongsi halaman + endpoint)
# ══════════════════════════════════════════════

def _has_draft_payment_entry(so_name: str) -> bool:
    return bool(frappe.db.sql("""
        SELECT per.name
        FROM `tabPayment Entry Reference` per
        JOIN `tabPayment Entry` pe ON pe.name = per.parent
        WHERE per.reference_doctype = 'Sales Order' AND per.reference_name = %s
          AND pe.docstatus = 0
        LIMIT 1
    """, so_name))


def _booking_checkout_snapshot(booking_number: str):
    """Booking + SO utama → amaun yang perlu dibayar sekarang. Pulangkan
    None bila booking tiada.

    cash_to_pay ialah amaun TUNAI yang customer komit bayar di Step 3
    (snapshot Booking.payment_due_amount), di-cap ke baki tunai semasa.
    Cashback Manual Transfer dibaca SEMASA bayaran (transaksional —
    Booking.checkout_method + Travel Settings), corak sama dengan portal.
    """
    booking = frappe.db.get_value(
        "Booking", {"booking_number": booking_number},
        ["name", "booking_number", "status", "customer", "checkout_method",
         "payment_due_amount", "cust_email", "trip_name"],
        as_dict=True,
    )
    if not booking:
        return None

    so_name = _get_primary_so(booking.name)
    so = frappe.db.get_value(
        "Sales Order", so_name,
        ["name", "currency", "grand_total", "advance_paid", "docstatus"],
        as_dict=True,
    ) if so_name else None

    outstanding = 0.0
    cashback_percent = 0.0
    if so:
        outstanding = round(float(so.grand_total or 0) - float(so.advance_paid or 0), 2)
        _v, _r, cashback_percent = _get_booking_discount_snapshot(so_name)
    outstanding_cash = round(
        outstanding - round(outstanding * (cashback_percent / 100), 2), 2
    )

    committed = float(booking.payment_due_amount or 0)
    cash_to_pay = round(min(committed or outstanding_cash, outstanding_cash), 2)
    return frappe._dict(
        booking=booking,
        so=so,
        so_name=so_name,
        outstanding=outstanding,
        outstanding_cash=outstanding_cash,
        cashback_percent=cashback_percent,
        cash_to_pay=cash_to_pay,
        is_full=bool(outstanding_cash > 0 and abs(cash_to_pay - outstanding_cash) <= 0.01),
        draft_pe_exists=bool(so_name and _has_draft_payment_entry(so_name)),
    )


def _snapshot_state(snap):
    """Status aliran untuk snapshot: ready / submitted / closed."""
    if snap.draft_pe_exists:
        return "submitted"
    if snap.booking.status != "Pending" or not snap.so or snap.so.docstatus != 1:
        return "closed"
    if snap.outstanding_cash < MIN_PAYMENT_AMOUNT:
        return "closed"
    return "ready"


def get_mode_of_payment_options() -> list:
    """Senarai Mode of Payment yang AKTIF — pilihan yang sepadan dengan Link
    field Payment Entry.mode_of_payment (ERPNext menolak PE yang guna mod
    dinyahaktif: validate_enabled_mode_of_payment)."""
    return frappe.get_all(
        "Mode of Payment", filters={"enabled": 1}, pluck="name", order_by="name asc"
    )


def build_page_context(ref: str, token: str) -> dict:
    """Context untuk www/manual_checkout.py. state: invalid / closed /
    submitted / ready."""
    ctx = frappe._dict({"state": "invalid", "booking_number": ref or ""})
    if not verify_token(ref, token):
        return ctx

    snap = _booking_checkout_snapshot(ref)
    if not snap:
        return ctx

    ctx.state = _snapshot_state(snap)
    ctx.booking_number = snap.booking.booking_number
    ctx.trip_name = snap.booking.trip_name or ""
    ctx.checkout_method = snap.booking.checkout_method or ""
    ctx.amount_to_pay = snap.cash_to_pay
    ctx.mode_of_payment_options = get_mode_of_payment_options()

    so = snap.so or frappe._dict(currency=None)
    ctx.currency = so.currency or ""
    ctx.currency_symbol = (
        frappe.db.get_value("Currency", ctx.currency, "symbol") or ctx.currency
    ) if ctx.currency else ""

    # Butiran bank ikut CURRENCY SO (axis Travel Settings > Multi Currency
    # Account) — sumber yang sama dengan wizard/portal.
    ctx.bank = (get_payment_settings().get("bank_accounts") or {}).get(ctx.currency)
    return ctx


# ══════════════════════════════════════════════
# SUBMIT BUKTI BAYARAN
# ══════════════════════════════════════════════

@frappe.whitelist(methods=["POST"], allow_guest=True)
@rate_limit(key="manual_checkout_submit", limit=6, seconds=600)
def submit_manual_checkout(booking_number: str, token: str, receipt: str,
                           payment_reference: str, mode_of_payment: str = "",
                           payment_date: str = "", note: str = "") -> dict:
    """Terima resit + butiran bayaran dari halaman Manual Checkout dan
    cipta Payment Entry DRAFT (menunggu admin verify).

    Amaun TIDAK dihantar client — sentiasa dari snapshot booking
    (payment_due_amount yang customer komit di Step 3), di-cap ke baki.
    Resit yang dibaca OCR tak pernah menukar amaun ni.
    """
    if not verify_token(booking_number, token):
        frappe.throw(
            _("This payment link is invalid or has expired. Please return to the "
              "booking page and try again."),
            title="Invalid Link",
        )

    snap = _booking_checkout_snapshot(booking_number)
    if not snap:
        frappe.throw(_("Booking not found."))

    state = _snapshot_state(snap)
    if state == "submitted":
        frappe.throw(
            _("A payment proof has already been submitted for this booking — "
              "our team will verify it shortly."),
            title="Payment Proof Received",
        )
    if state != "ready":
        frappe.throw(
            _("This booking is no longer awaiting payment. Please log in to your "
              "portal to view its status."),
            title="Booking Not Payable",
        )

    mode_of_payment = (mode_of_payment or "").strip()
    if not mode_of_payment or not frappe.get_cached_value(
        "Mode of Payment", mode_of_payment, "enabled"
    ):
        frappe.throw(_("Please select a valid mode of payment."))

    payment_reference = str(payment_reference or "").strip()[:140]
    if not payment_reference:
        frappe.throw(_("Please enter your payment reference number."))

    receipt = str(receipt or "")
    if not receipt:
        frappe.throw(_("Please upload your payment receipt."))
    if len(receipt) > MAX_RECEIPT_CHARS:
        frappe.throw(_("File too large. Maximum 20MB for images and 5MB for PDF."))

    payment_date = _safe_date(payment_date)
    note = str(note or "").strip()[:500]

    # Bahagian GROSS SO yang dibetulkan: cash + cashback. Cashback hanya
    # pada bahagian tunai (deduction PE ke akaun Marketing Expenses).
    if snap.is_full:
        allocated_amount = snap.outstanding
    elif snap.cashback_percent > 0:
        allocated_amount = min(
            snap.outstanding,
            round(snap.cash_to_pay / (1 - snap.cashback_percent / 100), 2),
        )
    else:
        allocated_amount = snap.cash_to_pay

    pe_kwargs = dict(
        so_name=snap.so_name,
        customer_name=snap.booking.customer,
        amount=snap.cash_to_pay,
        receipt_data=receipt,
        label="receipt-" + snap.booking.booking_number,
        bank_transfer_ref=payment_reference,
        payment_date=payment_date,
        note=note,
        cashback_percent=snap.cashback_percent,
        allocated_amount=allocated_amount,
    )
    if _PE_ACCEPTS_MODE:
        pe_kwargs["mode_of_payment"] = mode_of_payment
    pe_name = _create_manual_payment_entry(**pe_kwargs)
    frappe.db.commit()

    # Emel "Booking Pending" dihantar SEKARANG (bukan semasa booking
    # dicipta) — konsep yang sama dengan checkout Stripe: emel keluar bila
    # checkout selesai/gagal/tamat masa. Booking yang ditinggalkan tanpa
    # resit kekal Pending dan diurus oleh mark_abandoned_pending_bookings().
    _send_status_email(snap.booking.name, "Pending")

    return {
        "status": "ok",
        "booking_number": snap.booking.booking_number,
        "payment_entry": pe_name,
        "amount": snap.cash_to_pay,
    }
