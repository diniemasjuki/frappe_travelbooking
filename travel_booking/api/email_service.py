# travel_booking/api/email_service.py
#
# Semua fungsi berkaitan e-mel: pautan set-password, status booking
# (Pending/Accepted/Processing/Confirmed/Completed), dan resit bayaran.
#
# Pemisahan dari booking.py asal supaya stripe_checkout.py boleh import
# _send_status_email terus dari sini (bukan dari booking.py / booking_engine
# yang bergantung pada stripe_checkout — elak import membulat/circular import).

import frappe

from travel_booking.api.constants import PRINT_FORMAT_RECEIPT
from travel_booking.api._helpers import get_customer_email
from travel_booking.api.pricing import fmt_currency
from travel_booking.api.so_helpers import (
    _get_all_booking_sales_orders,
    _get_or_create_proforma_attachment,
    _get_primary_so,
    _resolve_booking_from_so,
    _compute_payment_status,
)
from travel_booking.api.terms import get_active_terms_record


# ══════════════════════════════════════════════
# EMAIL NOTIFICATION SETTINGS (Travel Settings)
# ══════════════════════════════════════════════

def _email_notification_config(key):
    """Baca konfigurasi satu notifikasi dari tab "Email Notifications"
    (Travel Settings > child table Travel Email Notification, baris di-seed
    oleh install.py / patch).

    Pulangkan dict {"enabled", "email_template", "traveller_email_template"}
    untuk baris `key`, atau None jika baris tiada / senarai dikosongkan —
    pemanggil mesti treat None sebagai "guna tingkah laku lalai asal"
    (template default, sentiasa hantar) supaya site lama & settings kosong
    kekal berfungsi macam sebelum ada tab ni.

    EMEL KESELAMATAN TIDAK dilalui function ni: OTP (otp.py), magic-link
    portal (portal_auth.py) dan jemputan passport (portal_traveller.py)
    sentiasa dihantar — tiada toggle, elak customer terkunci daripada login.
    """
    rows = frappe.get_all(
        "Travel Email Notification",
        filters={
            "parent": "Travel Settings",
            "parenttype": "Travel Settings",
            "notification_key": key,
        },
        fields=["enabled", "email_template", "traveller_email_template"],
        limit=1,
    )
    return rows[0] if rows else None


# ══════════════════════════════════════════════
# SITE URL + SET-PASSWORD URL
# ══════════════════════════════════════════════

def get_site_url():
    """Domain untuk pautan emel.

    SECURITY FIX (v2): Guna frappe.utils.get_url() (site_config) sebagai default.
    Elak host-header poisoning — attacker boleh spoof Host header untuk inject
    domain berbahaya ke dalam link reset password.
    """
    # Selalu guna site config URL — lebih selamat dari request.host
    return frappe.utils.get_url()


def _generate_set_password_url(email):
    """Reuse mekanisme reset_password_key sedia ada (forgot_password()) untuk
    pautan "Set Your Password" pertama kali — bukan sistem token berasingan.
    Tiada mode= dalam URL supaya set-password.html papar mod "first" (default).
    """
    reset_key = frappe.generate_hash(length=32)
    frappe.db.set_value("User", email, "reset_password_key", reset_key)
    site_url = get_site_url()
    return site_url + "/set-password?key=" + reset_key + "&email=" + email


# ══════════════════════════════════════════════
# SET-PASSWORD EMAIL
# ══════════════════════════════════════════════

def _send_set_password_email(email, first_name):
    """Emel BERASINGAN "Set Your Password" — dihantar SEKALI SAHAJA, terus
    selepas User portal baru dicipta (_ensure_portal_user() pulangkan True),
    TAK KIRA payment method atau status booking pertama customer tu.

    KESELAMATAN KEGAGALAN: jika emel set-password gagal dihantar (cth emel
    masuk spam, SMTP bounce, template hilang), customer TERKUNCI tanpa
    cara set password — akaun mereka wujud tapi password random tidak
    diketahui. Sebelum ni, kegagalan cuma diam log (frappe.log_error)
    yang admin jarang semak, jadi customer komplen "tak boleh login"
    tanpa siapa-siapa tahu punca sebenar. Sekarang: (a) cipta TODO utk
    admin supaya nampak kegagalan dalamDesk, dan (b) log dh dengan tahap
    lebih ketara.
    """
    try:
        cfg = _email_notification_config("set_password")
        if cfg and not cfg.enabled:
            # Dinyahaktif di Travel Settings > Email Notifications — bukan
            # kegagalan penghantaran (pemanggil tak semak nilai pulangan).
            return True

        context = {
            "first_name":       first_name,
            "set_password_url": _generate_set_password_url(email),
        }
        template_name = "Set Your Password"
        if cfg and cfg.email_template and frappe.db.exists("Email Template", cfg.email_template):
            template_name = cfg.email_template
        email_template = frappe.get_doc("Email Template", template_name)
        message = email_template.get_formatted_response(context)
        subject = frappe.render_template(email_template.subject, context)

        frappe.sendmail(
            recipients=[email],
            # Sender TIDAK di-hardcode — biar Frappe guna default Outgoing
            # Email Account, sama macam send_otp(). Hardcode domain lain
            # dari domain sebenar site punca email silently gagal/masuk
            # spam (SPF/DKIM mismatch).
            subject=subject,
            message=message,
            now=True
        )
        return True
    except Exception as e:
        # Kegagalan dihantar emel set-password = customer berkemungkinan
        # TERKUNCI (User wujud, password random tak diketahui, tiada link
        # set-password sampai). Ini perlu perhatian admin SEGERA, bukan
        # sekadar log tersorok.
        frappe.log_error(
            "Set Your Password email FAILED for {0}: {1}\n"
            "Customer may be unable to log in to the portal. "
            "Alternative: send a manual magic link or set a new reset_password_key."
            .format(email, str(e)),
            "Booking Set-Password Email FAILED"
        )
        # Cipta TODO utk admin supaya nampak dalam Desk daily check.
        try:
            todo = frappe.get_doc({
                "doctype":  "ToDo",
                "status":   "Open",
                "priority": "High",
                "subject":  "Set Password email failed for {0}".format(email),
                "description": (
                    "The 'Set Your Password' email failed to send after a new booking.\n"
                    "Email: {0}\nError: {1}\n\n"
                    "Action: Contact the customer, or generate a magic link / "
                    "new reset_password_key from the portal forgot-password page."
                ).format(email, str(e)),
            })
            todo.flags.ignore_permissions = True
            todo.insert()
        except Exception:
            # Kalau TODO pun gagal, jangan crash booking — log_error di
            # atas dah cukup sebagai fallback record.
            pass
        return False


# ══════════════════════════════════════════════
# BOOKING STATUS EMAIL
# ══════════════════════════════════════════════

def _booking_email_context(booking_name):
    b = frappe.db.get_value("Booking", booking_name,
                            ["booking_number", "customer", "travel_date",
                             "booking_channel", "b2b_partner", "end_customer",
                             "cust_email", "terms_reference", "terms_accepted_at"],
                            as_dict=True)
    if not b:
        return None
    trip_name = ""
    group_name = ""
    # Anchor tunggal Travel Date (cutover F5) — nama paparan daripada
    # travel_date_name.
    if b.travel_date:
        td = frappe.db.get_value("Travel Date", b.travel_date, ["trip", "travel_date_name"], as_dict=True)
        if td:
            group_name = td.travel_date_name or ""
            trip_name = frappe.db.get_value("Trip", td.trip, "trip_name") or ""
    # NOTA: "Disable Rounded Total" kini global — standardize ke grand_total.
    grand_total   = 0
    advance_paid  = 0
    # MULTI-CURRENCY: SUM merentasi SEMUA SO untuk booking (utama + addon)
    # ni SELAMAT sebab guardrail reka bentuk — SEMUA SO untuk SATU booking
    # WAJIB currency yang sama (rujuk dokumen reka bentuk Seksyen 3), jadi
    # currency SO PERTAMA yang dijumpai dijadikan wakil untuk booking ni.
    currency = None
    for so_name in _get_all_booking_sales_orders(booking_name):
        so_vals = frappe.db.get_value("Sales Order", so_name,
                                      ["grand_total", "advance_paid", "currency"], as_dict=True)
        if so_vals:
            grand_total  += float(so_vals.grand_total or 0)
            advance_paid += so_vals.advance_paid or 0
            if not currency:
                currency = so_vals.currency
    # B2B: nama partner (paparan "urusan bayaran diuruskan oleh <agent>")
    b2b_partner_name = ""
    if b.b2b_partner:
        b2b_partner_name = frappe.db.get_value(
            "Travel B2B Partner", b.b2b_partner, "partner_name"
        ) or ""
    return {
        "email":           get_customer_email(b.customer),
        "full_name":       frappe.db.get_value("Customer", b.customer, "customer_name") or "Customer",
        "booking_number":  b.booking_number,
        "trip_name":       trip_name,
        "group_name":      group_name,
        "grand_total":     grand_total,
        "advance_paid":    advance_paid,
        "currency":        currency or "MYR",
        "payment_status":  _compute_payment_status(advance_paid, grand_total),
        # B2B — penerima kedua (traveller) + maklumat partner
        "booking_channel":     b.booking_channel or "Direct",
        "end_customer":        b.end_customer,
        "end_customer_email":  b.cust_email,
        "b2b_partner_name":    b2b_partner_name,
        # T&C — dokumen yang mengikat booking ni (untuk blok penghantaran
        # + vars Jinja yang boleh dirujuk Email Template di Desk).
        "terms_reference":   b.terms_reference or "",
        "terms_accepted_at": b.terms_accepted_at,
    }


# Sufiks template varian TRAVELLER (tanpa harga) untuk saluran B2B —
# dicipta dalam install.py / patch. Kalau varian tiada (site lama), fallback
# ke template asas dengan nilai harga None (baris harga kosong).
_TRAVELLER_TEMPLATE_SUFFIX = " (Traveller)"


def _terms_delivery_block(booking_name, site_url):
    """Blok HTML "Terms & Conditions" dilampir pada SETIAP emel status
    booking — saluran penghantaran formal T&C yang DITETAPKAN kepada
    pelanggan.

    Wizard /booknow memang papar + gate T&C semasa checkout (Booking
    merekod terms_accepted / terms_reference / terms_accepted_at), tapi
    "disampaikan" bermakna customer juga MENERIMA rujukan T&C tersebut
    selepas booking. Emel status ialah satu-satu saluran yang pasti sampai
    ke tangan customer, jadi setiap emel status bawa: nama dokumen T&C
    yang mengikat booking, masa persetujuan (bila direkod), dan pautan ke
    dokumen penuh di /booking-terms (page awam yang membaca pilihan
    Travel Website per-vertikal — boleh dibuka tanpa login).

    Gaya inline-style dipadankan dengan Email Template sedia ada
    (hr #EAE7E0, teks #7D7A70, link #C9A84C). Tiada harga dalam blok —
    SELAMAT untuk varian traveller B2B yang tidak boleh nampak billing.
    """
    terms_ref, accepted_at = frappe.db.get_value(
        "Booking", booking_name, ["terms_reference", "terms_accepted_at"]
    ) or (None, None)

    if terms_ref:
        terms_title = frappe.db.get_value(
            "Terms and Conditions", terms_ref, "title") or terms_ref
    else:
        # Booking lama (sebelum gate wujud) — rujuk T&C aktif semasa emel
        # dihantar supaya blok tetap bermakna. Tiada T&C dipilih = tiada
        # blok (penghantaran hanya berlaku bila T&C memang ditetapkan).
        row = get_active_terms_record()
        if not row:
            return ""
        terms_title = row.title or row.name

    accepted_clause = ""
    if accepted_at:
        accepted_clause = (
            ', accepted at the time of booking on <strong>{}</strong>'.format(
                frappe.utils.format_datetime(accepted_at))
        )

    # Tajuk dokumen selalunya sudah mengandungi "TERMS AND CONDITIONS" —
    # elak pengulangan "…TERMS AND CONDITIONS Terms & Conditions".
    if "terms" in terms_title.lower():
        governed = "<strong>{}</strong>".format(terms_title)
    else:
        governed = "<strong>{}</strong> Terms &amp; Conditions".format(terms_title)

    terms_url = site_url.rstrip("/") + "/booking-terms"
    return (
        '<hr style="border:none;border-top:1px solid #EAE7E0;margin:24px 0"/>'
        '<div style="font-size:12px;color:#7D7A70;line-height:1.7">'
        '<p style="margin:0 0 6px;font-weight:700;color:#4A4740;'
        'text-transform:uppercase;letter-spacing:.08em;font-size:11px">'
        'Terms &amp; Conditions</p>'
        '<p style="margin:0 0 6px">This booking is governed by our '
        '{governed}{accepted}.</p>'
        '<p style="margin:0">Read the full document: '
        '<a href="{url}" style="color:#C9A84C;text-decoration:underline">{url}</a></p>'
        '</div>'
    ).format(governed=governed, accepted=accepted_clause, url=terms_url)


def _status_email_context(ctx, status, first_name, site_url, include_prices=True):
    """Bina context Jinja untuk emel status. include_prices=False (varian
    traveller B2B): angka & payment status = string kosong (Jinja render
    None sebagai teks "None" — string kosong lebih selamat untuk template
    lama yang tiada guard {% if %}) supaya tiada maklumat billing terlepas
    kepada pelanggan end-customer partner."""
    return {
        "booking_number":   ctx["booking_number"],
        "first_name":       first_name,
        "trip_name":        ctx["trip_name"],
        "group_name":       ctx["group_name"],
        "total_fmt":        (fmt_currency(ctx["grand_total"] or 0, ctx.get("currency"))
                              if include_prices else ""),
        # Pending: payment belum masuk, tak perlu papar Amount Paid/Payment
        # Status (dah jelas dari konteks) — kekalkan kosong untuk status ni.
        "amount_paid_fmt":  (fmt_currency(ctx.get("advance_paid") or 0, ctx.get("currency"))
                              if (include_prices and status != "Pending") else ""),
        "payment_status":   (ctx["payment_status"] if (include_prices and status != "Pending")
                              else ""),
        # B2B traveller — nama agen + penanda varian (template boleh guna
        # syarat {% if b2b_traveller %}).
        "agent_name":       ctx.get("b2b_partner_name") or "your travel agent",
        "b2b_traveller":    not include_prices,
        "booking_url":      site_url + "/traveller",
        # T&C delivery — vars untuk Email Template di Desk (cth.
        # {% if has_terms %} ... {{ terms_title }} ... {% endif %}). Blok
        # standard tetap dilampir automatik dalam _send_status_email(),
        # jadi template TIDAK perlu guna vars ni.
        "terms_url":     site_url.rstrip("/") + "/booking-terms",
        "terms_title":   (frappe.db.get_value(
                            "Terms and Conditions", ctx.get("terms_reference"), "title")
                          if ctx.get("terms_reference") else ""),
        "has_terms":     bool(ctx.get("terms_reference")),
    }


def _send_status_email(booking_name, status, email_override=None):
    """Email status: Pending / Accepted / Processing / Confirmed / Completed.
    Kandungan (subject + HTML lengkap termasuk shell/logo/footer) DITARIK
    dari Email Template doctype ("Booking Pending", "Booking Accepted", dsb.)
    — boleh diedit terus di Frappe Desk (Settings > Email Template) tanpa
    perlu sentuh kod. Function ni cuma sediakan context (data) dan hantar.

    Pautan portal disertakan untuk SEMUA status (bukan lagi booking_view+PIN).
    Emel "Set Your Password" untuk customer BAHARU dihantar BERASINGAN
    (rujuk _send_set_password_email(), dipanggil terus di confirm_booking()
    bila User baru dicipta) — bukan lagi disertakan bersyarat ke dalam
    emel status ni ikut flag is_new_user.

    B2B: DUA emel berasingan bagi setiap status —
      1. Partner (entiti bil, contact Booking.customer): template asas
         LENGKAP dengan jumlah/payment status.
      2. End customer/traveller (Booking.cust_email): template varian
         "<Status> (Traveller)" TANPA sebarang angka harga/billing —
         pemakluman status & perjalanan sahaja (fallback ke template asas
         dengan harga None kalau varian belum wujud).
    email_override (cth notifikasi pembayaran gagal ke email pembayar)
    mematikan mod kembar — satu emel ke override sahaja, seperti lama.
    """
    STATUS_TEMPLATE_MAP = {
        "Pending":    "Booking Pending",
        "Accepted":   "Booking Accepted",
        "Processing": "Booking Processing",
        "Confirmed":  "Booking Confirmed",
        "Completed":  "Booking Completed",
    }
    template_name = STATUS_TEMPLATE_MAP.get(status)
    if not template_name:
        return

    cfg = _email_notification_config("booking_status_" + status.lower())
    if cfg and not cfg.enabled:
        # Dinyahaktif di Travel Settings > Email Notifications — tiada emel
        # untuk status ni (partner B2B & traveller B2B sama-sama di-skip).
        return
    if cfg and cfg.email_template and frappe.db.exists("Email Template", cfg.email_template):
        # Template gantian yang dipilih admin (fallback ke default jika
        # template tersebut sudah dipadam dari Desk).
        template_name = cfg.email_template

    def _render(template, context):
        email_template = frappe.get_doc("Email Template", template)
        message = email_template.get_formatted_response(context)
        subject = frappe.render_template(email_template.subject, context)
        return subject, message

    try:
        ctx = _booking_email_context(booking_name)
        if not ctx:
            return
        site_url = get_site_url()

        is_b2b = (ctx.get("booking_channel") == "B2B" and ctx.get("end_customer"))

        # Lampir PDF Proforma Invoice pada emel "Booking Pending" (bukan untuk
        # varian traveller B2B yang tiada harga/billing).
        pending_attachments = []
        if status == "Pending":
            try:
                _primary_so = _get_primary_so(booking_name)
                if _primary_so:
                    pending_attachments = _get_or_create_proforma_attachment(_primary_so)
            except Exception as _pf_err:
                frappe.log_error(
                    "Proforma attachment for Pending email failed (" + str(booking_name) + "): " + str(_pf_err),
                    "Booking Email Proforma Error",
                )

        if is_b2b and not email_override:
            # (1) PARTNER — penerima bil, template penuh dengan harga.
            partner_email = ctx["email"]
            if partner_email:
                first_name = ctx["full_name"].split()[0] if ctx["full_name"] else "Customer"
                context = _status_email_context(ctx, status, first_name, site_url,
                                                include_prices=True)
                subject, message = _render(template_name, context)
                # Lampir blok penghantaran T&C — saluran formal dokumen
                # yang ditetapkan (rujuk _terms_delivery_block).
                message += _terms_delivery_block(booking_name, site_url)
                frappe.sendmail(
                    recipients=[partner_email],
                    # Sender TIDAK di-hardcode — rujuk nota di _send_set_password_email().
                    subject=subject,
                    message=message,
                    attachments=pending_attachments or None,
                    now=True
                )

            # (2) END CUSTOMER / TRAVELLER — status & perjalanan sahaja,
            # TIADA harga/billing (keperluan utama model B2B).
            traveller_email = ctx.get("end_customer_email")
            if traveller_email:
                # Keutamaan varian traveller B2B: template yang dipilih dalam
                # Travel Settings → varian default "<Status> (Traveller)" →
                # template asas (fallback site lama). Jangan guna template
                # PARTNER yang di-override tadi — walaupun context B2B
                # memang kosongkan harga, varian traveller patut kekal
                # berdikari supaya tak terlalu bergantung pada guard Jinja.
                t_default = STATUS_TEMPLATE_MAP[status] + _TRAVELLER_TEMPLATE_SUFFIX
                if cfg and cfg.traveller_email_template and frappe.db.exists(
                        "Email Template", cfg.traveller_email_template):
                    t_template = cfg.traveller_email_template
                elif frappe.db.exists("Email Template", t_default):
                    t_template = t_default
                else:
                    t_template = template_name  # fallback site lama
                end_name = frappe.db.get_value(
                    "Customer", ctx["end_customer"], "customer_name"
                ) or "Customer"
                t_first = end_name.split()[0] if end_name else "Customer"
                t_context = _status_email_context(ctx, status, t_first, site_url,
                                                  include_prices=False)
                subject, message = _render(t_template, t_context)
                # Traveller B2B pun perlu T&C (dokumen mengikat booking;
                # blok tiada harga — selamat untuk varian tanpa billing).
                message += _terms_delivery_block(booking_name, site_url)
                frappe.sendmail(
                    recipients=[traveller_email],
                    subject=subject,
                    message=message,
                    now=True
                )
            return

        email = email_override or ctx["email"]
        if not email:
            return

        first_name  = ctx["full_name"].split()[0] if ctx["full_name"] else "Customer"

        context = _status_email_context(ctx, status, first_name, site_url,
                                        include_prices=True)

        subject, message = _render(template_name, context)
        # Lampir blok penghantaran T&C (saluran langsung / override).
        message += _terms_delivery_block(booking_name, site_url)

        frappe.sendmail(
            recipients=[email],
            # Sender TIDAK di-hardcode — rujuk nota di _send_set_password_email().
            subject=subject,
            message=message,
            attachments=pending_attachments or None,
            now=True
        )
    except Exception as e:
        frappe.log_error("Status email (" + status + ") failed: " + str(e), "Booking Email Error")


def _send_payment_reminder_email(booking_name, due_date, balance_amount, days_left):
    """FASA A (G4): emel peringatan bayaran baki — dihantar oleh scheduler
    send_payment_schedule_reminders() pada T-30/T-7/T-1 sebelum due date
    baris 'Balance Payment' SO (amalan cruise line: final payment reminder).

    Context asas datang dari _booking_email_context (supaya template boleh
    guna vars sama seperti emel status: {{ first_name }}, {{ trip_name }},
    {{ grand_total }}, {{ currency }}, dsb.) + vars khusus peringatan:
    {{ due_date }}, {{ balance_amount }}, {{ days_left }}, {{ portal_url }}.

    Penerima: contact BIL (partner untuk saluran B2B) — peringatan ni
    kewangan, bukan pemakluman perjalanan; varian traveller tidak wajar.

    Baki yang dipapar = amaun baris jadual DITOLAK apa yang sudah dibayar
    (jadual ialah TERMA, bukan lejar) — elak sampaikan nombor lebih tinggi
    dari hutang sebenar. Skip senyap bila tiada baki (bayaran masuk antara
    query scheduler dan pemprosesan) atau template belum di-seed."""
    ctx = _booking_email_context(booking_name)
    if not ctx or not ctx.get("email"):
        return
    if not frappe.db.exists("Email Template", "Final Payment Reminder"):
        return

    # Baki SEBENAR semasa emel dihantar — bukan amaun jadual statik.
    advance = float(ctx.get("advance_paid") or 0)
    outstanding = max(0.0, round(float(balance_amount or 0) - advance, 2))
    if outstanding <= 0.01:
        return  # sudah settle antara query & hantar — jangan kelirukan customer

    site_url = get_site_url()
    template = frappe.get_doc("Email Template", "Final Payment Reminder")
    context = dict(ctx)
    context.update({
        "first_name": ctx["full_name"].split()[0] if ctx["full_name"] else "Customer",
        "due_date": frappe.utils.format_date(due_date),
        "balance_amount": outstanding,
        "days_left": days_left,
        "portal_url": site_url.rstrip("/") + "/traveller/billing",
    })
    subject = frappe.render_template(template.subject, context)
    message = template.get_formatted_response(context)
    frappe.sendmail(recipients=[ctx["email"]], subject=subject,
                    message=message, now=True)


# ══════════════════════════════════════════════
# RECEIPT EMAIL
# ══════════════════════════════════════════════

def _receipt_pdf(pe_name):
    """Jana PDF resit dari Payment Entry guna Print Format 'Rarecation Receipt'.
    Sumber SAMA dengan portal (get_document_pdf) — resit email & portal align.
    """
    pf = frappe.db.get_value("Print Format", PRINT_FORMAT_RECEIPT, ["html"], as_dict=True)
    if not pf or not pf.get("html"):
        return None
    doc  = frappe.get_doc("Payment Entry", pe_name)
    html = frappe.render_template(pf["html"], {"doc": doc, "frappe": frappe})
    full_html = ('<!DOCTYPE html><html><head><meta charset="utf-8">'
                 '<style>@page{margin:0}body{margin:0;padding:0}</style></head><body>'
                 + html + '</body></html>')
    return frappe.utils.pdf.get_pdf(full_html)


def _booking_trip_context(booking_name):
    """Maklumat pembelian untuk resit — trip/pakej/group date daripada
    snapshot Booking; jumlah/baki/currency daripada property live Booking
    (jumlah SEMUA SO utama + addon, ikut currency SO utama).

    Semua nilai ada fallback kosong supaya template boleh guard {% if %}
    bila maklumat tak lengkap (contoh: booking lama sebelum field wujud).
    """
    booking = frappe.get_doc("Booking", booking_name)
    currency = booking.currency or ""
    return {
        "trip_title":      booking.trip_title or booking.trip_name or "",
        # Identiti pakej = offer (cutover F5 — doctype pakej warisan
        # dipadam); nama paparan tarikh daripada travel_date_name TD.
        "package_title":   (frappe.db.get_value("Package Offer", booking.package_offer, "offer_name") or "")
                           if booking.package_offer else "",
        "group_date_name": (frappe.db.get_value("Travel Date", booking.travel_date, "travel_date_name") or "")
                           if booking.travel_date else "",
        "departure_fmt":   frappe.utils.format_date(booking.departure_date) if booking.departure_date else "",
        "return_fmt":      frappe.utils.format_date(booking.return_date) if booking.return_date else "",
        "total_fmt":       fmt_currency(booking.total_amount, currency),
        "balance_fmt":     fmt_currency(booking.balance_amount, currency),
        "payment_status":  booking.payment_status or "",
    }


def _send_receipt_email(pe_doc):
    """Email resit untuk satu Payment Entry (setiap bayaran = satu resit).
    Kandungan (subject + HTML) ditarik dari Email Template "Payment Receipt"
    — boleh diedit terus di Frappe Desk tanpa perlu sentuh kod.

    Context turut membawa maklumat pembelian (trip/pakej/group date/jumlah/
    baki) daripada Booking yang dipaut melalui SO — template boleh papar
    melalui trip_title, package_title, group_date_name, departure_fmt,
    return_fmt, total_fmt, balance_fmt, payment_status.
    """
    try:
        cfg = _email_notification_config("payment_receipt")
        if cfg and not cfg.enabled:
            return
        if pe_doc.party_type != "Customer" or not pe_doc.party:
            return
        email = get_customer_email(pe_doc.party)
        if not email:
            return
        full_name  = frappe.db.get_value("Customer", pe_doc.party, "customer_name") or "Customer"
        first_name = full_name.split()[0] if full_name else "Customer"
        # MULTI-CURRENCY: pe_doc.paid_to_account_currency ialah currency
        # SEBENAR paid_amount ni direkodkan (field standard Payment Entry,
        # ditentukan oleh akaun 'paid_to' — currency-aware sejak fix
        # _create_manual_payment_entry()/create_payment_intent() rujuk
        # dokumen reka bentuk multi-currency) — sumber paling authoritative,
        # elak query tambahan ke Sales Order.
        amount_fmt = fmt_currency(pe_doc.paid_amount or 0, pe_doc.get("paid_to_account_currency"))

        so_name = ""
        for ref in (pe_doc.references or []):
            if ref.reference_doctype == "Sales Order":
                so_name = ref.reference_name
                break
        booking_number = ""
        booking_name = ""
        if so_name:
            booking_name = _resolve_booking_from_so(so_name) or ""
            if booking_name:
                booking_number = frappe.db.get_value("Booking", booking_name, "booking_number") or ""

        if not booking_number:
            return  # PE bukan berkaitan booking — jangan hantar resit Rarecation

        context = {
            "booking_number": booking_number or pe_doc.name,
            "first_name":     first_name,
            "amount_fmt":     amount_fmt,
        }
        if booking_name:
            # Maklumat pembelian gagal dikumpul → resit TETAP dihantar
            # tanpa blok trip (template guard {% if trip_title %}).
            try:
                context.update(_booking_trip_context(booking_name))
            except Exception as e:
                frappe.log_error("Receipt trip info failed: " + str(e), "Booking Email Error")

        template_name = "Payment Receipt"
        if cfg and cfg.email_template and frappe.db.exists("Email Template", cfg.email_template):
            template_name = cfg.email_template
        email_template = frappe.get_doc("Email Template", template_name)
        message = email_template.get_formatted_response(context)
        subject = frappe.render_template(email_template.subject, context)

        attachments = []
        pdf = _receipt_pdf(pe_doc.name)
        if pdf:
            attachments = [{"fname": "Receipt-" + pe_doc.name.replace("/", "-") + ".pdf", "fcontent": pdf}]

        frappe.sendmail(
            recipients=[email],
            # Sender TIDAK di-hardcode — rujuk nota di _send_set_password_email().
            subject=subject,
            message=message,
            attachments=attachments,
            now=True
        )
    except Exception as e:
        frappe.log_error("Receipt email failed: " + str(e), "Booking Email Error")
