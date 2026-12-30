# travel_booking/api/portal_payment.py
# Payment & Invoice — Portal (ERPNext-native: Payment Request + Payment Entry)
# ─────────────────────────────────────────────────────────────────────────

import frappe
from travel_booking.api.portal_booking import (
    _booking_accessible,
    _get_customer,
    _portal_access,
    _price_hidden_for,
    _so_action_allowed,
)
from travel_booking.api._helpers import (
    get_on_behalf_access_level,
    sanitize_portal_return_path,
)
from travel_booking.api.constants import PRINT_FORMAT_RECEIPT
from travel_booking.utils.upload_normalize import _decode_and_normalize_upload


# ══════════════════════════════════════════════
# GET ALL PAYMENTS (per Sales Order)
# ══════════════════════════════════════════════

@frappe.whitelist()
def _payment_schedule_rows(booking_name: str):
    """Fasa A (G1): baris jadual bayaran SO booking (Deposit / Balance
    Payment / Full Payment — dibina confirm_booking ikut deposit % + hari
    final payment offer/Settings). Dikongsi oleh get_all_so_payments()
    (mod self) dan get_booking_so_payments() (mod onbehalf/staff) supaya
    kedua-dua mode portal papar tarikh akhir baki yang sama — selari emel
    reminder T-30/T-7/T-1."""
    rows = frappe.db.sql("""
        SELECT ps.description, ps.due_date, ps.payment_amount,
               ps.outstanding, so.currency
        FROM `tabPayment Schedule` ps
        INNER JOIN `tabSales Order` so ON so.name = ps.parent
        INNER JOIN `tabBooking Sales Order` reg
            ON reg.sales_order = so.name AND reg.parenttype = 'Booking'
        WHERE reg.parent = %s AND so.docstatus = 1
          AND ps.parenttype = 'Sales Order'
          AND ps.description IS NOT NULL AND ps.description != ''
        ORDER BY so.creation ASC, ps.idx ASC
    """, booking_name, as_dict=True)
    return [
        {
            "description": r.description,
            "due_date": str(r.due_date) if r.due_date else "",
            "payment_amount": float(r.payment_amount or 0),
            "outstanding": float(r.outstanding or 0),
            "currency": r.currency or "",
        }
        for r in rows
    ]


@frappe.whitelist()
def get_all_so_payments(booking_number: str = None):
    """Sejarah bayaran customer — baca Payment Entry (bukan RPE) + Sales Invoice.
    SO Cancelled (docstatus=2) TETAP disertakan (transparency di UI, badge
    'Cancelled') tapi dikecualikan dari kiraan Total/Balance di frontend
    (renderMergedBookingCard filters is_cancelled sebelum jumlah).
    """
    frappe.flags.ignore_permissions = True
    customer_name = _get_customer()

    # Currency fallback axis (bukan hardcoded MYR) untuk SO rekod lama
    # yang currency-nya kosong.
    from travel_booking.api.currency_axis import get_default_currency
    default_currency = get_default_currency()

    # Penapis booking (opsyenal): hadkan kepada SO yang didaftarkan pada
    # registri Booking.sales_orders ([Nov 2026] SO tidak lagi memegang
    # link custom_booking ke Booking) bagi booking_number berkenaan.
    so_rows = frappe.db.sql("""
        SELECT so.name, so.grand_total, so.advance_paid, so.status, so.docstatus,
               so.currency, so.transaction_date, so.custom_booking_addon,
               cur.symbol AS currency_symbol
        FROM `tabSales Order` so
        LEFT JOIN `tabCurrency` cur ON cur.name = so.currency
        {booking_join}
        WHERE so.customer = %(customer)s AND so.docstatus IN (1, 2)
          {booking_filter}
        ORDER BY so.creation DESC
    """.format(
        booking_join=(
            "INNER JOIN `tabBooking Sales Order` reg "
            "ON reg.sales_order = so.name AND reg.parenttype = 'Booking'"
            if booking_number else ""
        ),
        booking_filter=(
            "AND reg.parent = (SELECT name FROM `tabBooking` WHERE booking_number = %(bno)s)"
            if booking_number else ""
        )),
        {"customer": customer_name, "bno": booking_number}, as_dict=True)

    orders = _build_orders(so_rows, customer_name)

    payload = {"orders": orders}
    # Fasa A (G1): billing page mod self kini hantar booking_number —
    # sertakan jadual Deposit/Balance untuk booking itu (mode onbehalf
    # dapatnya melalui get_booking_so_payments).
    if booking_number:
        booking_name = frappe.db.get_value(
            "Booking", {"booking_number": booking_number}, "name")
        if booking_name:
            payload["payment_schedule"] = _payment_schedule_rows(booking_name)
    return payload


def _build_orders(so_rows, customer_name, booking_name=None):
    """Serialize baris Sales Order → payload billing portal (items, payment
    entries, invoices, proformas). Dipakai oleh get_all_so_payments() (semua
    SO milik customer) DAN get_booking_so_payments() (SO satu booking —
    termasuk konteks on-behalf).

    `booking_name` bila ditetapkan: SO ni TELAH disahkan boleh diakses
    pemanggil (milik sendiri / managed on-behalf), jadi query booking di
    bawah padankan terus melalui b.name — BUKAN b.customer (manager
    on-behalf bukan customer booking 3rd party yang diurusnya).
    """
    # Currency fallback axis (bukan hardcoded MYR) untuk SO rekod lama
    # yang currency-nya kosong.
    from travel_booking.api.currency_axis import get_default_currency
    default_currency = get_default_currency()

    orders = []
    for so in so_rows:
        so_name = so.name

        # Booking (nama trip sebenar) untuk SO ini — SO boleh jadi SO utama
        # ATAU SO addon; KEDUA-DUANYA didaftar pada registri
        # Booking.sales_orders ([Nov 2026] menggantikan rujukan
        # Sales Order.custom_booking), jadi JOIN terus melalui registri
        # tersebut.
        if booking_name:
            bk_rows = frappe.db.sql("""
                SELECT b.name, b.booking_number, tm.trip_name AS trip_label, td.travel_date_name
                FROM `tabSales Order` so
                JOIN `tabBooking Sales Order` reg
                    ON reg.sales_order = so.name AND reg.parenttype = 'Booking'
                JOIN `tabBooking` b ON b.name = reg.parent
                LEFT JOIN `tabTravel Date`   td ON td.name = b.travel_date
                LEFT JOIN `tabTrip` tm ON tm.name = td.trip
                WHERE so.name = %s AND b.name = %s
            """, (so_name, booking_name), as_dict=True)
        else:
            bk_rows = frappe.db.sql("""
                SELECT b.name, b.booking_number, tm.trip_name AS trip_label, td.travel_date_name
                FROM `tabSales Order` so
                JOIN `tabBooking Sales Order` reg
                    ON reg.sales_order = so.name AND reg.parenttype = 'Booking'
                JOIN `tabBooking` b ON b.name = reg.parent
                LEFT JOIN `tabTravel Date`   td ON td.name = b.travel_date
                LEFT JOIN `tabTrip` tm ON tm.name = td.trip
                WHERE so.name = %s AND b.customer = %s
            """, (so_name, customer_name), as_dict=True)
        booking_names   = []
        booking_numbers = []
        for b in bk_rows:
            label = b.trip_label or b.name
            if b.travel_date_name:
                label = label + " · " + b.travel_date_name
            booking_names.append(label)
            booking_numbers.append(b.booking_number or b.name)

        # Item lines
        item_rows = frappe.db.sql("""
            SELECT item_name, qty, rate, amount, description
            FROM `tabSales Order Item`
            WHERE parent = %s ORDER BY idx ASC
        """, so_name, as_dict=True)
        items = [{
            "item_name":   r.item_name,
            "description": r.description or "",
            "qty":         r.qty,
            "rate":        float(r.rate),
            "amount":      float(r.amount)
        } for r in item_rows]

        # Payment Entry references ke SO ini (draft + submitted).
        #
        # PENTING: Payment Entry boleh rujuk terus ke Sales Order (kes
        # biasa) ATAU ke Sales Invoice yang dijana DARI SO ni (kes bila
        # admin cipta Sales Invoice secara manual dan guna "Get Advances
        # Received" ERPNext untuk reconcile bayaran sedia ada — mekanisme
        # ni SECARA LITERAL menukar reference_doctype pada Payment Entry
        # Reference dari 'Sales Order' kepada 'Sales Invoice', mengalihkan
        # rujukan Payment Entry YANG SAMA ke dokumen invois baharu).
        # Kalau kita cuma check reference_doctype='Sales Order', payment
        # yang dah "dialihkan" ni akan senyap HILANG dari portal walaupun
        # bayaran tu masih sah — inilah punca "payment history hilang
        # bila dah create Sales Invoice".
        #
        # PENTING JUGA: guna SUM(per.allocated_amount) — BUKAN pe.paid_amount.
        # Admin boleh cipta SATU Payment Entry (dari Desk) yang allocate ke
        # BANYAK Sales Order sekaligus (customer bayar borong beberapa trip
        # dalam satu transaksi bank) — pe.paid_amount ialah jumlah PENUH
        # Payment Entry tu (cth RM15,000 untuk 3 SO), BUKAN jumlah yang
        # betul-betul di-allocate ke SO NI sahaja (cth RM5,000). Guna
        # pe.paid_amount di sini akan papar jumlah PENUH yang mengelirukan
        # pada senarai payment history SETIAP SO (nampak macam overpayment/
        # bayaran salah), walhal advance_paid (jumlah agregat, di bawah)
        # sendiri betul (ERPNext kira allocated_amount dengan tepat).
        # GROUP BY + SUM elakkan double-count kalau satu PE ada >1 baris
        # reference untuk SO/SI yang sama (jarang, tapi selamat).
        pe_rows = frappe.db.sql("""
            SELECT pe.name, SUM(per.allocated_amount) AS allocated_amount,
                   pe.reference_date, pe.mode_of_payment, pe.reference_no,
                   pe.docstatus, pe.creation,
                   CASE pe.docstatus
                     WHEN 1 THEN 'Verified'
                     WHEN 2 THEN 'Cancelled'
                     ELSE 'Pending'
                   END AS status
            FROM `tabPayment Entry` pe
            JOIN `tabPayment Entry Reference` per ON per.parent = pe.name
            WHERE (per.reference_doctype = 'Sales Order' AND per.reference_name = %(so_name)s)
               OR (per.reference_doctype = 'Sales Invoice' AND per.reference_name IN (
                     SELECT DISTINCT sii.parent
                     FROM `tabSales Invoice Item` sii
                     WHERE sii.sales_order = %(so_name)s
                   ))
            GROUP BY pe.name, pe.reference_date, pe.mode_of_payment,
                     pe.reference_no, pe.docstatus, pe.creation
            ORDER BY pe.creation DESC
        """, {"so_name": so_name}, as_dict=True)

        payments = []
        for r in pe_rows:
            proof = frappe.db.get_value(
                "File",
                {"attached_to_doctype": "Payment Entry", "attached_to_name": r.name},
                "file_url"
            ) or ""

            # Saluran bayaran (manual upload vs payment gateway):
            # - ONLINE: PE ciptaan ERPNext set_as_paid() (dipanggil webhook
            #   Stripe) SENTIASA menulis reference_no = nama Payment Request
            #   (rujuk payment_request.py create_payment_entry) — jadi
            #   kewujudan PR dengan nama itu adalah penanda muktamad.
            # - MANUAL: PE ciptaan portal submit_manual_payment() (customer
            #   upload resit → fail bukti terlampir). PE desk tanpa bukti
            #   dilabel ikut mode_of_payment admin, fallback "Bank Transfer".
            #   (mode_of_payment kosong untuk kedua-dua laluan portal.)
            is_online = bool(
                r.reference_no and frappe.db.exists("Payment Request", r.reference_no)
            )
            if is_online:
                channel, channel_label = "online", "Online Payment"
            else:
                channel = "manual"
                channel_label = r.mode_of_payment or ("Manual Bank Transfer" if proof else "Bank Transfer")

            payments.append({
                "name":             r.name,
                "paid_amount":      float(r.allocated_amount or 0),
                "payment_date":     str(r.reference_date) if r.reference_date else "",
                "mode_of_payment":  r.mode_of_payment or "",
                "channel":          channel,
                "channel_label":    channel_label,
                "reference_no":     r.reference_no or "",
                "status":           r.status,
                "docstatus":        r.docstatus,
                "proof_of_payment": proof,
            })

        # Sales Invoice (kalau admin dah generate). SI biasanya dalam currency
        # yang sama dengan SO (ERPNext cipta daripada SO), tapi baca terus
        # currency SI supaya frontend papar simbol yang BETUL walau SI
        # dicipta manual dalam currency lain.
        inv_rows = frappe.db.sql("""
            SELECT DISTINCT sii.parent, si.posting_date,
                   si.grand_total, si.status, si.currency,
                   cur.symbol AS currency_symbol
            FROM `tabSales Invoice Item` sii
            JOIN `tabSales Invoice` si ON si.name = sii.parent
            LEFT JOIN `tabCurrency` cur ON cur.name = si.currency
            WHERE sii.sales_order = %s AND si.docstatus = 1
        """, so_name, as_dict=True)
        invoices = [{
            "name":            r.parent,
            "posting_date":    str(r.posting_date) if r.posting_date else "",
            "grand_total":     float(r.grand_total or 0),
            "status":          r.status,
            "currency":        r.currency or so.currency or default_currency,
            "currency_symbol": r.currency_symbol or r.currency or so.currency or default_currency,
        } for r in inv_rows]

        # Proforma Invoice sebenar (ERPNext doctype, dipaut ke SO melalui
        # field `sales_order`). Hanya SO submitted (docstatus=1) yang
        # layak punya proforma issued; SO Cancelled dikecualikan. Frontend
        # guna senarai ni untuk papar + download PDF sebenar (proforma_pdf)
        # menggantikan cetakan SO semula yang lama (lihat get_document_pdf
        # branch "Proforma Invoice").
        proformas = []
        if so.docstatus == 1:
            pf_rows = frappe.db.sql("""
                SELECT name, proforma_date, grand_total, proforma_pdf,
                       status, currency
                FROM `tabProforma Invoice`
                WHERE sales_order = %s AND docstatus = 1
                ORDER BY creation DESC
            """, so_name, as_dict=True)
            proformas = [{
                "name":          r.name,
                "proforma_date": str(r.proforma_date) if r.proforma_date else "",
                "grand_total":   float(r.grand_total or 0),
                "proforma_pdf":   r.proforma_pdf or "",
                "status":         r.status or "",
                "currency":       r.currency or so.currency or default_currency,
            } for r in pf_rows]

        # NOTA: "Disable Rounded Total" kini global (Selling Settings,
        # terpakai untuk Sales Order & Sales Invoice) — standardize ke
        # grand_total sahaja, konsisten dengan create_payment_request()'s
        # outstanding calc.
        effective_total = float(so.grand_total or 0)

        orders.append({
            "name":            so_name,
            "grand_total":     effective_total,
            "advance_paid":    float(so.advance_paid or 0),
            "status":          so.status,
            "transaction_date": str(so.transaction_date) if so.transaction_date else "",
            "is_cancelled":    so.docstatus == 2,
            "bookings":        booking_names,
            "booking_numbers": booking_numbers,
            "items":           items,
            "payments":        payments,
            "invoices":        invoices,
            "proformas":       proformas,
            # MULTI-CURRENCY: rujuk dokumen reka bentuk — setiap SO boleh
            # currency BERBEZA (utama MYR, addon SGD, dsb — sepatutnya
            # jarang, guardrail "single currency per booking" masih
            # berkuatkuasa DALAM satu booking, tapi across booking BERBEZA
            # customer boleh ada currency lain-lain). Frontend guna field
            # ni untuk papar simbol yang BETUL untuk card SO ni.
            "currency":        so.currency or default_currency,
            "currency_symbol": so.currency_symbol or (so.currency or default_currency),
            "has_booking_addon": bool(so.custom_booking_addon),
        })

    return orders


# ══════════════════════════════════════════════
# GET BOOKING PAYMENTS (SATU booking — pemilik ATAU manager on-behalf)
# ══════════════════════════════════════════════

@frappe.whitelist()
def get_booking_so_payments(booking_number: str = None):
    """Billing data SATU booking — endpoint page billing portal (pemilik)
    dan /traveller/onbehalf-billing (manager on-behalf).

    Bezanya dari get_all_so_payments() (semua SO milik customer session):
    di sini SO DISARING KEPADA SATU booking (melalui registri
    Booking.sales_orders) DAN akses disahkan melalui _booking_accessible()
    — customer pemilik booking ATAU manager on-behalf (booked_by = user,
    booking_channel != Direct).

    Payload tambahan untuk mod on-behalf (page papar blok customer akhir +
    kawal butang ikut tahap akses, selari dengan get_booking_data()):
      - on_behalf             — True bila akses melalui hak manager
      - end_customer_name     — nama customer akhir (booking 3rd party)
      - on_behalf_access_level — View/Docs/Full (role tertinggi user)
    """
    frappe.flags.ignore_permissions = True
    _user, customer_name, managed = _portal_access()

    if not booking_number:
        frappe.throw("Booking number is required.")

    booking = frappe.db.get_value(
        "Booking", {"booking_number": booking_number},
        ["name", "customer", "booking_channel", "end_customer"], as_dict=True
    )
    if not booking:
        frappe.throw("Booking not found.")

    if not _booking_accessible(booking, customer_name, managed):
        frappe.throw("Access denied.", frappe.PermissionError)

    # B2B: end-customer tempahan partner TIADA hak paparan billing —
    # Sales Order/resit/invois semuanya atas Customer partner. Pulangkan
    # payload kosong + flag (frontend papar notis "diuruskan oleh agen").
    if _price_hidden_for(booking, customer_name):
        return {
            "orders":             [],
            "booking_number":     booking_number,
            "price_hidden":       True,
            "on_behalf":          False,
            "end_customer_name":  "",
            "on_behalf_access_level": "",
        }

    so_rows = frappe.db.sql("""
        SELECT so.name, so.grand_total, so.advance_paid, so.status, so.docstatus,
               so.currency, so.transaction_date, so.custom_booking_addon,
               cur.symbol AS currency_symbol
        FROM `tabSales Order` so
        LEFT JOIN `tabCurrency` cur ON cur.name = so.currency
        INNER JOIN `tabBooking Sales Order` reg
            ON reg.sales_order = so.name AND reg.parenttype = 'Booking'
        WHERE reg.parent = %s AND so.docstatus IN (1, 2)
        ORDER BY so.creation DESC
    """, booking.name, as_dict=True)

    orders = _build_orders(so_rows, customer_name, booking_name=booking.name)

    # Fasa A (G1): jadual bayaran SO (helper dikongsi dengan mod self).
    payment_schedule = _payment_schedule_rows(booking.name)

    on_behalf = not (customer_name and booking.customer == customer_name)
    end_customer = None
    if on_behalf:
        end_customer = frappe.db.get_value(
            "Customer", booking.customer, "customer_name"
        )
        access_level = get_on_behalf_access_level() or "View"
    else:
        # Pemilik booking — hak penuh. (Manager yang KEBETULAN juga pemilik
        # customer booking — contact sama — layak hak pemilik; payload mesti
        # tetap bawa tahap muktamad supaya frontend tak tersilap gate UI.)
        access_level = "Full"

    return {
        "orders":                orders,
        "payment_schedule":      payment_schedule,
        "booking_number":        booking_number,
        "on_behalf":             on_behalf,
        "end_customer_name":     end_customer or "",
        "on_behalf_access_level": access_level,
    }


# ══════════════════════════════════════════════
# CREATE PAYMENT REQUEST (Stripe / online)
# ══════════════════════════════════════════════

@frappe.whitelist()
def create_payment_request(booking_number: str = None, amount: float = None,
                           sales_order: str = None, return_to: str = None):
    """Cipta Payment Request + Stripe PaymentIntent (checkout.html custom kita
    sendiri, Stripe Elements — BUKAN pr.get_payment_url() ERPNext standard).
    Open amount: min = deposit 20% kalau belum bayar apa-apa, selepas itu bebas; max = baki.

    'return_to' (opsyenal): laluan portal untuk Stripe hantar customer
    BALIK selepas bayar (cth "/traveller/booking_billing?ref=RC-X"
    — page asal customer datang). Disahkan dengan
    sanitize_portal_return_path(); kosong/tidak sah → fallback lalai
    (/traveller/transactions).

    NOTA PENTING: fungsi ni SEBELUM ini guna pr.get_payment_url() (payment_
    gateway_account diisi terus pada Payment Request) — itu punca checkout
    customer terpapar sebagai halaman hosted-checkout generik "payments" app
    (branding/company salah, contoh "WargaPrihatin"/"None" sebagai title),
    BUKAN checkout.html custom kita dengan Stripe Elements + branding
    Rarecruise. Kini disatukan guna create_payment_intent() (sama fungsi
    yang dipakai wizard booking baru dalam booking.py/_create_payment_url),
    supaya SEMUA online payment (wizard DAN portal per-SO) laluan sama:
    checkout.html + webhook kita sendiri.
    """
    from travel_booking.api.stripe_checkout import create_payment_intent

    frappe.flags.ignore_permissions = True
    # ON-BEHALF: manager (booked_by) dibenarkan bayar untuk SO booking
    # yang diurusnya — rujuk _so_accessible_by().
    _user, customer_name, managed = _portal_access()

    so_name = sales_order
    if not so_name and booking_number:
        from travel_booking.api.booking import _get_primary_so
        booking_name_lookup = frappe.db.get_value("Booking", {"booking_number": booking_number}, "name")
        so_name = _get_primary_so(booking_name_lookup) if booking_name_lookup else None
    if not so_name:
        frappe.throw("Sales Order not found for this booking.")

    # Derive booking_number dari SO (arah SEBALIKNYA) kalau caller cuma
    # hantar sales_order sahaja (macam portal_payment.js — klik "Pay Now"
    # pada kad SO individu cuma hantar {sales_order, amount}, tiada
    # booking_number terus). Tanpa ni, metadata PaymentIntent Stripe
    # ("booking_number") kekal KOSONG, dan get_payment_result() (dipanggil
    # selepas redirect balik dari Stripe) gagal padankan balik ke Booking —
    # customer nampak "Couldn't confirm payment status" walaupun bayaran
    # itu sendiri (Stripe) berjaya/gagal seperti biasa.
    from travel_booking.api.so_helpers import _resolve_booking_from_so
    if not booking_number:
        booking_name_from_so = _resolve_booking_from_so(so_name)
        if booking_name_from_so:
            booking_number = frappe.db.get_value("Booking", booking_name_from_so, "booking_number")

    so = frappe.db.get_value("Sales Order", so_name,
                             ["customer", "grand_total", "advance_paid", "currency"], as_dict=True)
    if not _so_action_allowed(so_name, customer_name, managed, "Full"):
        frappe.throw("Access denied.", frappe.PermissionError)

    # Fasa 1 (1f): booking Cancelled/Abandoned tidak menerima bayaran
    # baharu — SO booking terbiar kekal submitted & berbaki, jadi semakan
    # baki semata-mata tidak mencukupi.
    from travel_booking.api.booking_engine import _assert_booking_payable
    _assert_booking_payable(_resolve_booking_from_so(so_name))

    # NOTA: "Disable Rounded Total" kini global (Selling Settings) — semua
    # SO tak lagi ada rounded_total berlainan dari grand_total (dan ERPNext
    # punya validate_payment_request_amount() turut fallback ke grand_total
    # secara automatik di sisi dia untuk SO sebegini). Standardize terus ke
    # grand_total sahaja (rujuk juga nota lengkap di
    # stripe_checkout.create_payment_intent()).
    grand_total = float(so.grand_total or 0)
    paid        = float(so.advance_paid or 0)
    outstanding = grand_total - paid
    if outstanding <= 0:
        frappe.throw("No balance to pay.")

    req_amount = float(amount) if amount else outstanding

    # ITEM 1 (Split Payment): kadar deposit Payment Term TIDAK menyekat jumlah
    # bayaran minima di portal — hanya kuatkuasakan online_payment_min_amount
    # (minimum gateway Stripe) atau RM 1.00 supaya customer boleh buat split payment.
    settings = frappe.get_cached_doc("Travel Settings")
    online_min = float(getattr(settings, "online_payment_min_amount", 0) or 0)
    min_amount = min(max(1.0, online_min), outstanding)
    if req_amount < min_amount - 0.01:
        from travel_booking.api.booking import fmt_currency
        frappe.throw(
            "Minimum online payment amount is {}.".format(
                fmt_currency(min_amount, so.currency)
            )
        )
    if req_amount > outstanding + 0.01:
        from travel_booking.api.booking import fmt_currency
        frappe.throw("Amount exceeds the outstanding balance ({}).".format(fmt_currency(outstanding, so.currency)))

    result = create_payment_intent(
        sales_order=so_name,
        amount=req_amount,
        source="portal",
        booking_number=booking_number,
        return_to=sanitize_portal_return_path(return_to),
    )

    return {
        "status":          result.get("status", "ok"),
        "payment_request":  result.get("payment_request"),
        "amount":          req_amount,
        "min_amount":      min_amount,
        "outstanding":     outstanding,
        "payment_url":     result.get("checkout_url", ""),
        "message":         "Please proceed to payment.",
    }

# ══════════════════════════════════════════════
# MANUAL PAYMENT SESSION — token halaman /manual-payment
# ══════════════════════════════════════════════

@frappe.whitelist()
def create_manual_payment_session(booking_number: str, amount: float,
                                  sales_order: str = None, return_to: str = ""):
    """Konsep wizard booknow di portal traveller/onbehalf — minta sesi
    bayaran manual untuk halaman berasingan `/manual-payment` (aliran sama
    dengan confirm_booking(payment_method="Manual Transfer")).

    Cipta token sesi 24 jam (`manual_pay_token_<booking_number>`) yang
    DIBACA oleh manual_payment.py + submit_wizard_manual_payment() yang
    sama — tiada laluan pengesahan baharu diperkenalkan. Token membawa:
      - `so`                 SO sasaran (booking multi-SO bayar SO betul)
      - `requested_amount`   amaun customer pilih di page billing (split
                             payment disokong — page /manual-payment papar
                             amaun tetap ini)
    Token penting untuk manager ON-BEHALF yang mungkin bukan booked_by /
    cust_email dan tiada role staff — kebenaran DISEMAK DI SINI melalui
    gate "Full" yang sama dengan submit_manual_payment /
    create_payment_request (milik sendiri ATAU managed booking).

    `return_to`: laluan portal untuk butang Back & redirect selepas
    hantar (cth "/traveller/billing?ref=RC-X") — disanitize dengan
    sanitize_portal_return_path() (anti open-redirect); kosong/tak sah →
    page /manual-payment guna fallback wizard.

    Pulangkan `manual_payment_url` untuk redirect client."""
    from urllib.parse import quote

    from travel_booking.api.booking import _get_primary_so
    from travel_booking.api.booking_engine import _assert_booking_payable

    booking_number = (booking_number or "").strip()

    # Akses portal — customer pemilik ATAU manager on-behalf (managed)
    _user, customer_name, managed = _portal_access()

    booking_name = frappe.db.get_value(
        "Booking", {"booking_number": booking_number}, "name")
    if not booking_name:
        frappe.throw("Booking not found.")

    # SO sasaran — eksplisit ATAU SO utama booking (arah sama dengan
    # create_payment_request / submit_manual_payment)
    so_name = sales_order or _get_primary_so(booking_name)
    if not so_name or not frappe.db.exists("Sales Order", so_name):
        frappe.throw("Sales Order not found for this booking.")
    if not _so_action_allowed(so_name, customer_name, managed, "Full"):
        frappe.throw("Access denied.", frappe.PermissionError)

    # Fasa 1 (1f): booking Cancelled/Abandoned tidak menerima bayaran baharu
    _assert_booking_payable(booking_name)

    so = frappe.db.get_value(
        "Sales Order", so_name,
        ["currency", "grand_total", "advance_paid"], as_dict=True)
    outstanding = round(
        float(so.grand_total or 0) - float(so.advance_paid or 0), 2)
    if outstanding <= 0:
        frappe.throw("No balance to pay.")

    # Amaun bebas (split payment) — semak atas/baki sahaja; had minimum
    # deposit wizard TIDAK dikenakan di portal (polisi sama dengan
    # submit_manual_payment / create_payment_request).
    try:
        req_amount = round(float(amount), 2)
    except (TypeError, ValueError):
        frappe.throw("Please enter a valid payment amount.")
    if req_amount <= 0:
        frappe.throw("Please enter a valid payment amount.")
    if req_amount > outstanding + 0.01:
        from travel_booking.api.booking import fmt_currency
        frappe.throw("Amount exceeds the outstanding balance ({}).".format(
            fmt_currency(outstanding, so.currency)))

    token = frappe.generate_hash(length=32)
    frappe.cache().set_value(
        "manual_pay_token_" + booking_number,
        {
            "token": token,
            "booking": booking_name,
            "booking_number": booking_number,
            "so": so_name,
            "customer": customer_name or so.customer,
            "currency": so.currency or "MYR",
            "requested_amount": req_amount,
            "source": "portal",
        },
        expires_in_sec=86400,
    )

    url = ("/manual-payment?ref=" + booking_number +
           "&t=" + token + "&src=portal")
    safe_return = sanitize_portal_return_path(return_to)
    if safe_return:
        url += "&return_to=" + quote(safe_return, safe="")

    return {
        "status": "ok",
        "manual_payment_url": url,
        "amount": req_amount,
        "outstanding": outstanding,
    }


# ══════════════════════════════════════════════
# SUBMIT MANUAL PAYMENT (customer upload bukti)
# ══════════════════════════════════════════════

@frappe.whitelist()
def submit_manual_payment(amount: float, payment_date: str,
                          reference_no: str, notes: str = "", filedata: str = "", filename: str = "",
                          sales_order: str = None, booking_number: str = None,
                          mode_of_payment: str = None):
    """Manual payment (portal) — cipta Payment Entry DRAFT + attach bukti.
    Tarikh transaksi (payment_date) WAJIB diisi. Menyokong `mode_of_payment`
    (Link ke Mode of Payment standard ERPNext: Bank Transfer, Cash, Card
    Terminal, Other) dengan resolusi akaun `paid_to` automatik."""
    from erpnext.accounts.party import get_party_account

    from travel_booking.api.so_helpers import (
        _resolve_cashback_deduction,
        _resolve_manual_paid_to_account,
        _build_discount_deduction_rows,
        _get_absorbed_order_discount,
        _get_booking_discount_snapshot,
        _resolve_booking_from_so,
        _safe_date,
    )

    # --- Verify customer DULU (keselamatan) ---
    _user, customer_name, managed = _portal_access()

    # ── Normalisasi & validasi input ──
    try:
        amount = round(float(amount), 2)
    except (TypeError, ValueError):
        frappe.throw("Please enter a valid payment amount.")
    if amount <= 0:
        frappe.throw("Please enter a valid payment amount.")
    payment_date = _safe_date(payment_date)
    if not payment_date:
        frappe.throw("Transaction date is required.", title="Missing Transaction Date")
    reference_no = str(reference_no or "").strip()
    notes = str(notes or "").strip()[:500]

    resolved_mop = None
    if mode_of_payment and str(mode_of_payment).strip():
        mop_clean = str(mode_of_payment).strip()
        if not frappe.db.exists("Mode of Payment", {"name": mop_clean, "enabled": 1}):
            frappe.throw("Selected payment method '{}' is not valid.".format(mop_clean))
        resolved_mop = mop_clean
    elif frappe.db.exists("Mode of Payment", {"name": "Bank Transfer", "enabled": 1}):
        resolved_mop = "Bank Transfer"

    target_so = sales_order
    if not target_so and booking_number:
        from travel_booking.api.booking import _get_primary_so
        booking_name_lookup = frappe.db.get_value("Booking", {"booking_number": booking_number}, "name")
        target_so = _get_primary_so(booking_name_lookup) if booking_name_lookup else None
    if not target_so:
        frappe.throw("Sales Order not found.")

    so = frappe.db.get_value("Sales Order", target_so,
                             ["customer", "company", "currency", "grand_total",
                              "advance_paid"], as_dict=True)
    if not _so_action_allowed(target_so, customer_name, managed, "Full"):
        frappe.throw("Access denied.", frappe.PermissionError)

    # Fasa 1 (1f): bukti transfer untuk booking Cancelled/Abandoned
    # ditolak — bayaran baharu tidak lagi diterima.
    from travel_booking.api.booking_engine import _assert_booking_payable
    _assert_booking_payable(_resolve_booking_from_so(target_so))

    # ON-BEHALF: bila manager (bukan pemilik SO) yang hantar resit, PE
    # mesti direkodkan terhadap customer SO (end customer) — bukan
    # customer manager (yang mungkin tiada rekod Customer langsung).
    party_customer = (
        customer_name
        if (customer_name and so.customer == customer_name)
        else so.customer
    )

    # --- Cipta Payment Entry dengan hak sistem (customer dah verified atas) ---
    #
    # PENTING: JANGAN guna frappe.set_user() — set_user() MEMADAM
    # frappe.local.session.data dan menulis-ganti session.sid (rujuk
    # frappe/__init__.py). Session.update() yang Frappe panggil di hujung
    # SETIAP request (frappe/app.py) kemudian menulis data sesi yang telah
    # dikosongkan itu ke cache di bawah sid sebenar customer — request
    # berikutnya membaca sesi rosak → dianggap tamat → "User None not
    # found" / terlogout selepas hantar resit.
    #
    # flags.ignore_permissions SAHAJA TIDAK CUKUP: ERPNext
    # get_party_account() (party.py) dan PaymentEntry.validate() (laluan
    # advance-payment bila references-nya Sales Order) melakukan SEMAKAN
    # KECHENARAN Account secara eksplisit — frappe.has_permission() versi
    # semasa TIDAK menghormati flags.ignore_permissions — jadi sesi portal
    # tanpa role Accounts gagal "User don't have permissions to
    # select/read this account". Corak yang terbukti (sama dengan
    # _create_manual_payment_entry() dalam so_helpers.py): tukar user
    # session SEMENTARA ke Administrator semasa membina dokumen, pulihkan
    # dalam finally.
    frappe.flags.ignore_permissions = True

    company = so.company or frappe.db.get_single_value("Global Defaults", "default_company")
    paid_to = _resolve_manual_paid_to_account(company, so.currency, resolved_mop)

    _original_user = frappe.local.session.user
    frappe.local.session.user = "Administrator"
    try:
        party_account = get_party_account("Customer", party_customer, company)
        # MULTI-CURRENCY — DIRINGKASKAN, sama dengan _create_manual_payment_entry()
        # (api/so_helpers.py): akaun Debtors DEFAULT company selamat diguna
        # terus untuk apa-apa currency SO, sejak Accounts Settings "Allow
        # multi-currency invoices against single party account" dihidupkan.

        # CASHBACK + DISKAUN ORDER-LEVEL Manual Transfer — Booking SO ni
        # layak cashback bila checkout_method == "Manual Transfer" DAN
        # promosi masih aktif di Travel Settings (benefit transaksional —
        # dibaca semasa bayaran, tiada snapshot; SO kekal GROSS), dan
        # boleh membawa baki diskaun voucher/referral (voucher_discount +
        # referral_discount pada Booking) yang belum diserap mana-mana PE
        # terdahulu (deposit wizard manual dah serap; deposit Stripe
        # tidak). Cash yang customer transfer ialah NET; PE diterjemah
        # balik ke bahagian GROSS SO untuk allocation, dengan beza tu
        # sebagai DEDUCTION ke akaun Marketing Expenses company tersebut
        # (received + deductions = allocated → PE seimbang). SO lama /
        # bukan cashback tanpa baki diskaun: allocated = cash penuh
        # (behavior lama).
        cash = round(float(amount), 2)
        allocated = cash
        _b_voucher_disc, _b_ref_disc, cashback_percent = _get_booking_discount_snapshot(target_so)
        pct = cashback_percent / 100.0 if cashback_percent > 0 else 0.0
        cashback_row = None
        disc_rows = None
        outstanding = round(float(so.grand_total or 0) - float(so.advance_paid or 0), 2)
        order_discount = round(_b_voucher_disc + _b_ref_disc, 2)
        residue = 0.0
        if order_discount > 0 and outstanding > 0:
            residue = round(order_discount - _get_absorbed_order_discount(
                target_so, company, so.currency), 2)
            residue = max(0.0, min(residue, outstanding))
        if outstanding > 0 and cash <= outstanding and (residue > 0 or pct > 0):
            # Cash yang melengkapkan SEKALI baki gross (selepas diserap
            # baki diskaun & cashback % atas baki gross).
            net_full = round(outstanding - residue - (outstanding * pct), 2)
            if cash >= net_full - 0.01:
                # Customer bayar (hampir) keseluruhan baki net — allocate
                # baki gross penuh supaya SO settle sekali.
                allocated = outstanding
            elif pct > 0:
                allocated = min(outstanding,
                                round((cash + residue) / (1 - pct), 2))
            else:
                allocated = min(outstanding, cash + residue)
            if allocated < cash:
                allocated = cash
            # Bahagian deduction = allocated − cash: agih BAKI DISKAUN
            # dahulu, cashback pula bakinya (di-clamp ikut ruang supaya PE
            # kekal seimbang).
            ded_space = round(allocated - cash, 2)
            residue_used = min(residue, ded_space)
            disc_rows, disc_used = _build_discount_deduction_rows(
                company, so.currency, target_so,
                [("Voucher/Referral balance", residue_used)])
            if disc_rows is None:
                # Akaun marketing expenses company tiada — fallback behavior
                # lama (allocate cash penuh, tiada deduction); error di-log
                # oleh _build_discount_deduction_rows untuk admin. Baki
                # diskaun kekal untuk bayaran seterusnya.
                allocated = cash
            else:
                if cashback_percent > 0:
                    cashback_row = _resolve_cashback_deduction(
                        company, so.currency, target_so, cashback_percent,
                        cash, allocated, other_deductions=disc_used)

        pe = frappe.new_doc("Payment Entry")
        pe.payment_type    = "Receive"
        pe.company         = company
        if resolved_mop:
            pe.mode_of_payment = resolved_mop
        pe.posting_date    = payment_date
        pe.party_type      = "Customer"
        pe.party           = party_customer
        pe.party_account   = party_account
        pe.paid_from       = party_account
        pe.paid_to         = paid_to
        pe.paid_amount     = cash
        pe.received_amount = cash
        pe.reference_no    = reference_no or target_so
        pe.reference_date  = payment_date

        pe.append("references", {
            "reference_doctype": "Sales Order",
            "reference_name":    target_so,
            "allocated_amount":  allocated,
        })
        if disc_rows:
            for _row in disc_rows:
                pe.append("deductions", _row)
        if cashback_row:
            pe.append("deductions", cashback_row)

        pe.remarks = notes or ("Manual transfer for " + target_so + ". Pending verification.")
        if disc_rows:
            pe.remarks += (" Order discount balance " + str(round(allocated - cash - (cashback_row["amount"] if cashback_row else 0), 2)) + " " + str(so.currency) +
                           " deducted to Marketing Expenses (" +
                           disc_rows[0]["account"] + ").")
        if cashback_row:
            pe.remarks += (" Cashback " + str(cashback_percent) + "% (" +
                           str(cashback_row["amount"]) + " " + str(so.currency) +
                           ") deducted to Marketing Expenses (" +
                           cashback_row["account"] + ").")
        pe.insert(ignore_permissions=True)   # draft

        if filedata and filename:
            # STANDARDISASI UPLOAD (sama seperti passport/visa traveller):
            # jenis fail disahkan via magic bytes; PDF automatik di-render
            # halaman 1 ke PNG supaya resit sentiasa tersimpan sebagai
            # imej (preview <img> & paparan Desk konsisten di merata form).
            file_content, filename = _decode_and_normalize_upload(filedata, filename, label="receipt")
            frappe.get_doc({
                "doctype":             "File",
                "file_name":           filename,
                "attached_to_doctype": "Payment Entry",
                "attached_to_name":    pe.name,
                "is_private":          1,
                "content":             file_content
            }).insert(ignore_permissions=True)

        frappe.db.commit()
        pe_name = pe.name
    finally:
        frappe.local.session.user = _original_user

    return {
        "status":     "ok",
        "submission": pe_name,
        "message":    "Payment proof received. Admin will verify shortly."
    }


def _manual_method_config_map():
    """Pulangkan dict {mode_of_payment: config} daripada Travel Settings
    (sumber tunggal daripada pricing.get_payment_settings)."""
    from travel_booking.api.pricing import get_payment_settings
    methods = get_payment_settings().get("manual_payment_methods") or []
    return {m["mode_of_payment"]: m for m in methods if m.get("mode_of_payment")}


@frappe.whitelist(allow_guest=True, methods=["POST"], rate_limit=None)
def submit_wizard_manual_payment(
    booking_number: str,
    t: str = "",
    mode_of_payment: str = "",
    reference_no: str = "",
    payment_date: str = "",
    notes: str = "",
    receipt: str = "",
    amount: float = None,
):
    """ITEM 5 & 6: Endpoint penghantaran borang halaman `/manual-payment`.
    Disahkan melalui token sesi 24 jam (`manual_pay_token_<booking_number>`)
    atau sesi pemilik/staf.

    - `payment_date` (Transaction Date) adalah WAJIB — ditolak jika kosong/tak sah.
    - `mode_of_payment` direkod pada Payment Entry (`Bank Transfer`, `Cash`,
      `Card Terminal`, `Other`, dsb.) dan akaun `paid_to` diselesaikan secara
      automatik.
    - Cashback hanya diterapkan jika promosi aktif DAN kaedah bertanda
      `cashback_eligible=1` dalam Travel Settings.
    - Selesai disimpan → hantar emel 'Booking Pending' (dengan PDF Proforma)
      dan pulangkan `confirm_url` ke halaman pengesahan `/booknow`.
    """
    from travel_booking.api.so_helpers import (
        _create_manual_payment_entry,
        _get_primary_so,
        _safe_date,
    )
    from travel_booking.api.email_service import _send_status_email
    from travel_booking.api.booking_engine import _assert_booking_payable

    booking_number = (booking_number or "").strip()
    t = (t or "").strip()
    mode_of_payment = (mode_of_payment or "").strip()
    reference_no = (reference_no or "").strip()
    notes = (notes or "").strip()[:500]
    parsed_date = _safe_date(payment_date)

    if not booking_number:
        frappe.throw("Missing booking reference.")
    if not parsed_date:
        frappe.throw("Transaction date is required.", title="Missing Transaction Date")
    if not reference_no:
        frappe.throw("Reference number is required.", title="Missing Reference Number")

    # Sahkan kebenaran melalui token manual payment atau sesi pemilik/staf
    cached = frappe.cache().get_value("manual_pay_token_" + booking_number)
    mp_ctx = cached if (isinstance(cached, dict) and t and cached.get("token") == t) else None
    authorized = bool(mp_ctx)

    bk = frappe.db.get_value(
        "Booking",
        {"booking_number": booking_number},
        ["name", "booking_number", "customer", "status", "cust_email", "booked_by",
         "voucher_discount", "referral_discount", "payment_due_amount", "voucher", "affiliate"],
        as_dict=True,
    )
    if not bk:
        frappe.throw("Booking not found.")

    if not authorized and frappe.session.user != "Guest":
        roles = set(frappe.get_roles(frappe.session.user))
        if (roles & {"System Manager", "Tour Manager", "Tour Operator", "Sales User"}
                or bk.booked_by == frappe.session.user
                or (bk.cust_email or "").lower() == (frappe.session.user or "").lower()):
            authorized = True

    if not authorized:
        frappe.throw("Invalid or expired manual payment session.", frappe.PermissionError)

    _assert_booking_payable(bk.name)

    # Sahkan kaedah bayaran manual terhadap konfigurasi Travel Settings + ERPNext
    cfg_map = _manual_method_config_map()
    if not mode_of_payment:
        mode_of_payment = next(iter(cfg_map.keys()), "Bank Transfer")
    method_cfg = cfg_map.get(mode_of_payment)
    if not method_cfg:
        frappe.throw(
            "Selected manual payment method '{}' is not allowed.".format(mode_of_payment),
            title="Invalid Payment Method",
        )
    if not frappe.db.exists("Mode of Payment", {"name": mode_of_payment, "enabled": 1}):
        frappe.throw(
            "Mode of Payment '{}' is not active in ERPNext.".format(mode_of_payment),
            title="Invalid Payment Method",
        )
    if method_cfg.get("require_receipt") and not receipt:
        frappe.throw(
            "Please upload your payment receipt before submitting.",
            title="Receipt Required",
        )

    primary_so = (mp_ctx.get("so") if mp_ctx else None) or _get_primary_so(bk.name)
    if not primary_so:
        frappe.throw("Sales Order not found for this booking.")

    so_vals = frappe.db.get_value(
        "Sales Order", primary_so, ["grand_total", "advance_paid", "currency"], as_dict=True
    )
    grand_total = float(so_vals.grand_total or 0)
    outstanding = round(grand_total - float(so_vals.advance_paid or 0), 2)
    voucher_discount = float((mp_ctx or {}).get("voucher_discount", bk.voucher_discount) or 0)
    referral_discount = float((mp_ctx or {}).get("referral_discount", bk.referral_discount) or 0)
    net_total = round(max(0.0, grand_total - voucher_discount - referral_discount), 2)

    # Amaun net yang pelanggan bayar pada transaksi ini (split payment dibenarkan)
    if amount is not None and str(amount).strip() != "":
        try:
            pay_base = round(float(amount), 2)
        except (TypeError, ValueError):
            frappe.throw("Please enter a valid payment amount.")
    elif mp_ctx and mp_ctx.get("requested_amount"):
        pay_base = round(float(mp_ctx.get("requested_amount")), 2)
    else:
        pay_base = round(float(bk.payment_due_amount or outstanding), 2)

    if pay_base <= 0:
        frappe.throw("Please enter a valid payment amount.")
    max_payable = min(outstanding, net_total) if float(so_vals.advance_paid or 0) <= 0.01 else outstanding
    if pay_base > max_payable + 0.01:
        frappe.throw("Payment amount exceeds the payable balance.")
    pay_base = min(pay_base, max_payable)

    # Semak kelayakan cashback ikut kaedah dipilih (cth hanya Bank Transfer)
    settings = frappe.get_cached_doc("Travel Settings")
    cashback_enabled = bool(getattr(settings, "manual_transfer_cashback_enabled", 0))
    cashback_percent = (
        float(getattr(settings, "manual_transfer_cashback_percent", 0) or 0)
        if (cashback_enabled and method_cfg.get("cashback_eligible"))
        else 0.0
    )
    cashback_pe_amount = round(pay_base * (cashback_percent / 100.0), 2) if cashback_percent > 0 else 0.0
    cash_due = round(pay_base - cashback_pe_amount, 2)
    gross_allocated_pe = round(min(
        grand_total,
        pay_base + (voucher_discount + referral_discount if float(so_vals.advance_paid or 0) <= 0.01 else 0.0),
    ), 2)

    voucher_code = (mp_ctx or {}).get("voucher_code") or (bk.voucher or "")
    affiliate_code = (mp_ctx or {}).get("affiliate_code") or (bk.affiliate or "")
    discount_components = None
    if float(so_vals.advance_paid or 0) <= 0.01 and (voucher_discount > 0 or referral_discount > 0):
        discount_components = [
            ("Voucher " + str(voucher_code), voucher_discount),
            ("Referral " + str(affiliate_code), referral_discount),
        ]

    pe_name = _create_manual_payment_entry(
        so_name=primary_so,
        customer_name=bk.customer,
        amount=cash_due,
        receipt_data=receipt or "",
        label="receipt-" + bk.booking_number,
        bank_transfer_ref=reference_no,
        payment_date=parsed_date,
        note=notes,
        mode_of_payment=mode_of_payment,
        cashback_percent=cashback_percent,
        allocated_amount=gross_allocated_pe,
        discount_components=discount_components,
    )

    # Kemas kini snapshot payment_due_amount agar sepadan dengan jumlah sebenar diserahkan
    frappe.db.set_value("Booking", bk.name, "payment_due_amount", cash_due, update_modified=False)

    # Jika ada SO Addon dari sesi wizard yang sama, cipta PE draft juga pada resit/ref yang sama
    addon_so = (mp_ctx or {}).get("addon_so")
    if addon_so and frappe.db.exists("Sales Order", addon_so):
        addon_total = float(frappe.db.get_value("Sales Order", addon_so, "grand_total") or 0)
        if addon_total > 0:
            try:
                _create_manual_payment_entry(
                    so_name=addon_so,
                    customer_name=bk.customer,
                    amount=addon_total,
                    receipt_data=receipt or "",
                    label="receipt-addon-" + bk.booking_number,
                    bank_transfer_ref=reference_no,
                    payment_date=parsed_date,
                    note=notes,
                    mode_of_payment=mode_of_payment,
                )
            except Exception:
                frappe.log_error(frappe.get_traceback(), "Wizard Manual Payment Addon PE Failed")

    # Token pengesahan untuk skrin Step 5 `/booknow`
    confirm_token = t or frappe.generate_hash(length=32)
    frappe.cache().set_value(
        "confirm_token_" + booking_number,
        {"token": confirm_token, "booking": bk.name, "mode": "manual", "pe": pe_name},
        expires_in_sec=86400,
    )
    frappe.cache().delete_value("manual_pay_token_" + booking_number)

    frappe.db.commit()

    # Hantar emel Booking Pending (dengan Proforma Invoice PDF terlampir)
    try:
        email_target = (mp_ctx or {}).get("email") or bk.cust_email or ""
        _send_status_email(bk.name, "Pending", email_override=email_target)
    except Exception:
        frappe.log_error(frappe.get_traceback(), "Manual Payment Pending Email Failed")

    return {
        "status": "ok",
        "payment_entry": pe_name,
        "booking_number": booking_number,
        "mode_of_payment": mode_of_payment,
        "amount_paid": cash_due,
        "confirm_url": "/booknow?ref=" + booking_number + "&step=confirm&t=" + confirm_token + "&mp=1",
    }


# ══════════════════════════════════════════════
# DOWNLOAD DOCUMENT PDF
# ══════════════════════════════════════════════

# PRINT_FORMAT_RECEIPT diimport dari constants.py (sumber tunggal).
# PRINT_FORMAT_INVOICE kekal di sini sebab ia cuma dipakai di portal_payment
# sahaja buat masa ni (belum dikongsi dengan modul lain).
PRINT_FORMAT_INVOICE = "Rarecation Invoice"


@frappe.whitelist()
def get_document_pdf(doctype: str, docname: str):
    frappe.flags.ignore_permissions = True
    # ON-BEHALF: manager (booked_by) dibenarkan muat turun resit/invois
    # untuk booking yang diurusnya — pemilikan disemak ikut customer ATAU
    # SO booking on-behalf (rujuk setiap cabang di bawah).
    _user, customer_name, managed = _portal_access()

    if doctype == "Payment Entry":
        # PE milik customer user, ATAU PE merujuk SO booking on-behalf
        # yang diurus (PE references → Sales Order).
        pe = frappe.db.sql("""
            SELECT pe.name
            FROM `tabPayment Entry` pe
            WHERE pe.name = %s AND pe.party = %s AND pe.docstatus = 1
        """, (docname, customer_name), as_dict=True) if customer_name else None
        if not pe:
            ref_so = frappe.get_all(
                "Payment Entry Reference",
                filters={"parent": docname, "reference_doctype": "Sales Order"},
                pluck="reference_name",
            )
            pe = (
                {"name": docname}
                if any(_so_action_allowed(so, customer_name, managed, "Full") for so in ref_so)
                else None
            )
        if not pe:
            frappe.response["http_status_code"] = 403
            return {"status": "error", "message": "Document not found."}
        print_format = PRINT_FORMAT_RECEIPT

    elif doctype == "Sales Invoice":
        inv = frappe.db.sql("""
            SELECT DISTINCT si.name
            FROM `tabSales Invoice` si
            JOIN `tabSales Invoice Item` sii ON sii.parent = si.name
            JOIN `tabSales Order` so ON so.name = sii.sales_order
            WHERE si.name = %s AND so.customer = %s AND si.docstatus = 1
        """, (docname, customer_name), as_dict=True) if customer_name else None
        if not inv:
            # ON-BEHALF: invois merujuk SO booking yang diurus manager.
            inv_so = frappe.get_all(
                "Sales Invoice Item",
                filters={"parent": docname, "sales_order": ["is", "set"]},
                pluck="sales_order",
            )
            inv = (
                {"name": docname}
                if any(_so_action_allowed(so, customer_name, managed, "Full") for so in inv_so)
                else None
            )
        if not inv:
            frappe.response["http_status_code"] = 403
            return {"status": "error", "message": "Document not found."}
        print_format = PRINT_FORMAT_INVOICE

    elif doctype == "Proforma Invoice":
        # Proforma Invoice sebenar (ERPNext doctype) — PDF dijana on_submit
        # dan disimpan pada field `proforma_pdf` (private file). Pemilikan
        # disahkan melalui SO yang dipautkan (proforma.sales_order) milik
        # customer portal, bukan semak terus ke field customer proforma
        # (selari dengan corak ownership Sales Invoice di atas). PDF diserv
        # di sini supaya file private tak terdedah terus ke laluan awam.
        # ON-BEHALF: SO milik customer ATAU booking yang diurus manager.
        proforma = frappe.db.get_value(
            "Proforma Invoice", docname,
            ["sales_order", "proforma_pdf"], as_dict=True
        )
        if not proforma or not proforma.sales_order or not proforma.proforma_pdf:
            frappe.response["http_status_code"] = 404
            return {"status": "error", "message": "Proforma PDF not available."}

        if not _so_action_allowed(proforma.sales_order, customer_name, managed, "Full"):
            frappe.response["http_status_code"] = 403
            return {"status": "error", "message": "Document not found."}

        file_name = frappe.db.get_value(
            "File",
            {"file_url":          proforma.proforma_pdf,
             "attached_to_doctype": "Proforma Invoice",
             "attached_to_name":    docname},
            "name"
        )
        if not file_name:
            frappe.response["http_status_code"] = 404
            return {"status": "error", "message": "Proforma PDF not available."}

        try:
            pdf_data = frappe.get_doc("File", file_name).get_content()
        except Exception:
            frappe.log_error(frappe.get_traceback(), "get_document_pdf proforma error")
            frappe.response["http_status_code"] = 500
            return {"status": "error", "message": "PDF could not be read."}

        frappe.response.update({
            "filename":     docname.replace("/", "-") + ".pdf",
            "filecontent":   pdf_data,
            "type":         "download",
            "content_type": "application/pdf"
        })
        return

    elif doctype == "Sales Order":
        # PROFORMA — download SO sebagai "proforma invoice" dari page
        # Billing portal (sebelum Sales Invoice rasli wujud). Ownership
        # check terus ikut SO.customer; docstatus 0/1 dibenarkan (draft
        # pun boleh dipapar sebagai proforma — ia belum dokumen accounting).
        from travel_booking.api.constants import PRINT_FORMAT_PROFORMA
        so_owner = frappe.db.get_value("Sales Order", docname, "customer")
        so_status = frappe.db.get_value("Sales Order", docname, "docstatus")
        if not so_owner or so_owner != customer_name or so_status == 2:
            frappe.response["http_status_code"] = 403
            return {"status": "error", "message": "Document not found."}
        print_format = PRINT_FORMAT_PROFORMA

    else:
        frappe.response["http_status_code"] = 400
        return {"status": "error", "message": "Invalid document type."}

    # Try primary print format, fallback to Standard if fails
    print_formats_to_try = [print_format]
    if print_format == PRINT_FORMAT_INVOICE:
        print_formats_to_try.append("Standard")

    last_error = None
    for pf_name in print_formats_to_try:
        try:
            pf = frappe.db.get_value(
                "Print Format", pf_name,
                ["html", "custom_format"], as_dict=True
            )
            if not pf or not pf.get("html"):
                continue

            doc       = frappe.get_doc(doctype, docname)
            html      = frappe.render_template(pf["html"], {"doc": doc, "frappe": frappe})
            full_html = ("""<!DOCTYPE html><html><head>
<meta charset="utf-8">
<style>@page{margin:0}body{margin:0;padding:0}</style>
</head><body>""" + html + """</body></html>""")

            pdf_data = frappe.utils.pdf.get_pdf(full_html)

            # Success - return PDF
            frappe.response.update({
                "filename":     docname.replace("/", "-") + ".pdf",
                "filecontent":  pdf_data,
                "type":         "download",
                "content_type": "application/pdf"
            })
            return
        except Exception as e:
            last_error = str(e)
            frappe.log_error(frappe.get_traceback(), f"get_document_pdf error for format {pf_name}")
            continue  # Try next format

    # All formats failed - return file_url fallback for invoices if available
    if doctype == "Sales Invoice":
        try:
            # Try to get file URL from Print Format HTML or default location
            file_url = None
            si = frappe.get_doc("Sales Invoice", docname)
            # Check if there's an attached PDF file
            files = frappe.get_all("File", filters={
                "attached_to_doctype": "Sales Invoice",
                "attached_to_name": docname,
                "file_name": ["like", "%.pdf%"]
            }, fields=["file_url", "name"])
            if files:
                file_url = files[0].get("file_url")
                if file_url:
                    return {
                        "status": "ok",
                        "file_url": file_url,
                        "message": "Invoice downloaded from attached file."
                    }
        except Exception:
            pass

    frappe.response["http_status_code"] = 500
    return {
        "status": "error",
        "message": f"PDF generation failed. Please contact support. ({last_error or 'Unknown error'})"
    }