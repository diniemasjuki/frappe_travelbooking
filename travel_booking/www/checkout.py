# travel_booking/www/checkout.py
import frappe

# JSON dibenamkan dalam <script type="application/json"> mesti html-safe —
# Frappe render www dengan autoescape OFF dan json.dumps TIDAK escape < > &,
# jadi "</script>" dalam query param (src/ref) boleh breakout & inject JS.
from travel_booking.www._json import json_safe

_NOTICE_INVALID = (
    "This payment link is no longer valid or has expired. "
    "If you have not paid yet, please request a new link, or log in to "
    "your traveller portal to continue your payment."
)
_NOTICE_EXPIRED = (
    "This payment link has expired. "
    "Please request a new link to continue your payment."
)


def _unauthorized_notice(pr_name, token):
    """Notice bagi pautan checkout yang TIDAK dibenarkan, atau None bila
    dibenarkan (token cache wizard/portal, token bertandatangan pautan desk,
    atau sesi pemilik/staf — rujuk _checkout_authorized).

    Respons SERAGAM, tanpa oracle kewujudan PR: PR tiada / token salah / tiada
    token sebagai Guest → notice 'invalid' yang sama (tingkah laku lama
    redirect "/" — yang membawa Guest ke halaman LOGIN — kini digantikan
    halaman mesej). Hanya token yang TANDATANGANNYA SAH tetapi telah luput
    dibezakan sebagai 'expired' — ia memerlukan token yang benar, jadi tiada
    maklumat bocor."""
    from travel_booking.api.checkout_token import decode_link_token
    from travel_booking.api.stripe_checkout import _checkout_authorized

    if not pr_name or not frappe.db.exists("Payment Request", pr_name):
        frappe.log_error(f"Checkout: Payment Request not found | pr={pr_name}", "Checkout Redirect")
        return {"kind": "invalid", "title": "Payment Link Not Valid", "message": _NOTICE_INVALID}
    if _checkout_authorized(pr_name, token, need="pay"):
        return None
    payload, state = decode_link_token(token)
    if state == "expired" and payload.get("pr") == pr_name:
        return {"kind": "expired", "title": "Payment Link Expired", "message": _NOTICE_EXPIRED}
    return {"kind": "invalid", "title": "Payment Link Not Valid", "message": _NOTICE_INVALID}


def get_context(context):
    pr_name = frappe.form_dict.get("pr")
    source  = frappe.form_dict.get("src", "portal")
    ref     = frappe.form_dict.get("ref", "")
    ret     = frappe.form_dict.get("ret", "")
    # SECURITY FIX (P2/W1 — F9): checkout token dari URL (&t=...) —
    # dijana bersama Payment Intent. Nombor PR boleh diteka; token TIDAK.
    token   = frappe.form_dict.get("t", "")

    # Pautan tidak sah / luput → halaman mesej (render biasa tanpa borang).
    notice = _unauthorized_notice(pr_name, token)
    if notice:
        context.link_notice = notice
        context.no_cache    = 1
        context.title       = "Payment — Rarecation"
        return

    try:
        pr = frappe.get_doc("Payment Request", pr_name)

        # 'ret' — laluan pulangan portal selepas bayar (cth booking_billing
        # ?ref=...). Saniti semula di sini: URL ini datang dari query string
        # yang boleh diubah sesiapa — jangan percaya ia selamat walaupun ia
        # kita yang jana di create_payment_intent().
        from travel_booking.api._helpers import sanitize_portal_return_path, get_company_currency
        ret = sanitize_portal_return_path(ret)

        context.pr_name  = pr_name
        context.source   = source
        context.ref      = ref
        context.ret      = ret
        context.pr_name_json = json_safe(pr_name)
        context.source_json  = json_safe(source)
        context.ref_json     = json_safe(ref)
        context.ret_json     = json_safe(ret)
        context.token_json   = json_safe(token)

        # PENTING: pr.grand_total dicap kepada baki SO TUNGGAL yang dirujuk PR
        # ini (untuk booking gabungan) — jumlah PENUH yang customer sebenarnya
        # dicaj berada dalam Stripe PaymentIntent. Cari intent guna cache
        # pr.name -> intent.id (disimpan di create_payment_intent()), BUKAN
        # stripe.PaymentIntent.search() — nombor siri Payment Request (cth
        # "ACC/PRQ/2026/00037") boleh DIGUNA SEMULA oleh Frappe selepas document
        # lama dipadam, tapi metadata Stripe pada PaymentIntent LAMA (booking/sesi
        # lain yang tak berkaitan) kekal ada nombor PR sama — search() query
        # metadata boleh pulangkan intent yang SALAH (amount dari sejarah lama,
        # tiada jaminan susunan ikut tarikh). Fallback ke pr.grand_total sahaja
        # kalau cache tiada DAN search tak jumpa apa-apa.
        amount = float(pr.grand_total or 0)
        try:
            if not (pr.status == "Paid"):
                from travel_booking.api.stripe_checkout import _get_stripe_settings
                import stripe as _stripe
                # MULTI-ACCOUNT: intent untuk PR ni dicipta oleh akaun Stripe
                # yang dikonfigurasikan untuk currency PR — retrieve dengan API
                # key akaun itu (fallback ke resolution generik untuk PR legacy
                # yang tiada currency).
                ss, _ = _get_stripe_settings(pr.currency or None)
                _stripe.api_key = ss.get_password("secret_key")

                intent = None
                cached_intent_id = frappe.cache().get_value("checkout_intent_" + pr_name)
                if cached_intent_id:
                    try:
                        candidate = _stripe.PaymentIntent.retrieve(cached_intent_id)
                        if (candidate.metadata or {}).get("payment_request") == pr_name:
                            intent = candidate
                    except Exception:
                        intent = None

                if intent:
                    amount = float(intent.amount) / 100.0
        except Exception:
            frappe.log_error(frappe.get_traceback(), "Checkout amount lookup failed")

        context.amount    = amount
        context.currency  = pr.currency or "MYR"
        context.company_currency = get_company_currency()
        context.already_paid = (pr.status == "Paid")
        context.hold_expiry_hours = int(
            frappe.db.get_single_value("Travel Settings", "hold_expiry_hours") or 0
        )
        context.csrf_token = (
            frappe.sessions.get_csrf_token() if frappe.session.user != "Guest" else ""
        )
        context.no_cache = 1
        context.title    = "Payment — Rarecruise"
    except Exception:
        frappe.log_error(frappe.get_traceback(), "Checkout Unexpected Error")
        frappe.local.flags.redirect_location = "/"
        raise frappe.Redirect
