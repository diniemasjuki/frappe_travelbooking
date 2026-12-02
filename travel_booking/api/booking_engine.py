# travel_booking/api/booking_engine.py
#
# "Orchestrator" utama: confirm_booking (the big one), status engine
# (_recompute_booking_status), cascade cancel, scheduled tasks, doc event
# hooks (Payment Entry submit/cancel, Booking update), dan helper-helper
# berkaitan nombor booking & pengguna portal.
#
# Modul ni import dari hampir semua modul lain (pricing, so_helpers,
# email_service, voucher, constants, _helpers) — tapi TIADA modul lain
# yang import balik dari booking_engine (kecuali booking.py re-export layer),
# jadi tiada risiko circular import.

import frappe
from frappe import _
from frappe.rate_limiter import rate_limit
from frappe.utils import add_days, add_to_date, cint, flt, getdate, now_datetime
import json
import random
from datetime import date as datetime_date  # untuk delivery date comparison
from datetime import datetime
import string

from travel_booking.api._helpers import (
    get_customer_by_email,
    get_company_currency,
    get_own_affiliate_code,
    resolve_booking_actor,
    standardize_phone_to_hyphen,
    _as_bool,
)
from travel_booking.api.pricing import (
    _get_pricing_map,
    _get_offer_pricing_map,
    _get_offer_addon_totals,
    _apply_addon_totals,
    _price_selection,
    _validate_selection_capacity,
    _validate_guest_list,
)
from travel_booking.api.price_rule import (
    apply_price_rules,
    resolve_ctx,
    rule_snapshot,
)
from travel_booking.api.so_helpers import (
    _create_customer,
    _upsert_customer_billing_address,
    _build_so_items,
    _build_item_specs,
    _so_items_from_specs,
    _write_booking_items,
    _get_or_create_travel_item,
    _create_manual_payment_entry,
    _create_payment_url,
    _resolve_booking_from_so,
    _get_all_booking_sales_orders,
    _link_booking_sales_order,
    _unlink_booking_sales_order,
    _get_primary_so,
    _compute_payment_status,
    _activate_booking,
    _maybe_auto_invoice_so,
    sales_person_for_user,
    _resolve_so_currency_and_rate,
    _resolve_cashback_discount_account,
    _safe_date as _safe_transfer_date,
)
from travel_booking.api.email_service import (
    _send_status_email,
    _send_set_password_email,
    _send_receipt_email,
)
from travel_booking.api.voucher import (
    validate_voucher,
    validate_affiliate_code,
    _use_voucher,
    _release_voucher_for_booking,
)
from travel_booking.api.terms import get_active_terms_record
from travel_booking.api.cabin_sharing import _activate_share_traveller_reservation
from travel_booking.api.constants import TRAVEL_ITEM_CODE


# ══════════════════════════════════════════════
# 7. CONFIRM BOOKING
# ══════════════════════════════════════════════

def _resolve_b2b_discount_percent(partner_name, trip_package):
    """Diskaun % partner untuk satu pakej — harga net B2B (deducted
    price). Override khusus pakej (Travel B2B Package Discount) mengatasi
    default partner. Pulang 0 kalau tiada konfigurasi (harga penuh).
    Bukan endpoint — helper dalaman confirm_booking().
    """
    override = frappe.db.get_value(
        "Travel B2B Package Discount",
        {"parent": partner_name, "parenttype": "Travel B2B Partner",
         "trip_package": trip_package},
        "discount_percent",
    )
    if override is not None:
        return float(override or 0)
    return float(
        frappe.db.get_value(
            "Travel B2B Partner", partner_name, "default_discount_percent"
        ) or 0
    )


@frappe.whitelist()
def get_b2b_discount_percent(trip_package: str):
    """Peratus harga net B2B untuk session user (staf partner) bagi SATU
    pakej — untuk PAPARAN ringkasan harga di wizard sahaja (supaya staf
    partner nampak jumlah net, bukan harga runcit). Angka sebenar diresolusi
    SEMULA secara authoritative dalam confirm_booking() — nilai client tidak
    pernah dipercayai. Pulang {"discount_percent": 0} untuk user bukan
    partner (customer biasa/Guest) supaya wizard kekal papar harga penuh.
    """
    actor = resolve_booking_actor()
    if not actor or actor.get("channel") != "B2B" or not trip_package:
        return {"discount_percent": 0, "partner_name": ""}
    return {
        "discount_percent": _resolve_b2b_discount_percent(
            actor["partner"], trip_package
        ),
        "partner_name": actor.get("partner_name") or "",
    }


# ══════════════════════════════════════════════
# FASA A (G1): TERMA BAYARAN DEPOSIT/BAKI
# ══════════════════════════════════════════════

def _effective_payment_terms(package_offer=None):
    """Fasa A (G1): deposit % + hari final payment BERKESAN untuk satu booking.

    Keutamaan: medan Package Offer (kawalan komersial per-departure — selari
    amalan cruise line: deposit & final-payment due berbeza ikut sailing)
    → fallback Travel Settings (global). Medan offer kosong/0 TIDAK
    mematikan fallback global (offer ialah override, bukan pintu mati).

    Kembali (deposit_percent: float, final_payment_days: int)."""
    deposit_pct = 0.0
    final_days = 0
    if package_offer and frappe.db.exists("Package Offer", package_offer):
        vals = frappe.db.get_value(
            "Package Offer", package_offer,
            ["deposit_percent", "final_payment_days"], as_dict=True,
        )
        if vals:
            deposit_pct = float(vals.deposit_percent or 0)
            final_days = cint(vals.final_payment_days)
    if deposit_pct <= 0:
        deposit_pct = float(
            frappe.db.get_single_value("Travel Settings", "default_deposit_percent") or 0
        )
    if final_days <= 0:
        final_days = cint(frappe.db.get_single_value(
            "Travel Settings", "default_final_payment_days") or 0)
    return deposit_pct, final_days


def _compute_schedule_rows(grand_total, deposit_pct, final_days,
                           departure_date, transaction_date):
    """Fasa A (G1): kira baris payment_schedule SO (PURE — ujian hermetik,
    tiada akses DB).

    Peraturan industri cruise (RCI/MSC/NCL/Costa/Disney — rujuk dokumen
    reka bentuk §1.2): deposit semasa booking; BAKI lengkap N hari sebelum
    berlepas; booking yang dibuat DALAM tetingkap final payment
    (departure − N ≤ hari ni) = bayar penuh serta-merta (satu baris).

    Kembali senarai dict {description, due_date, payment_amount}:
      []                    → terma tidak lengkap (deposit 0% = ciri mati,
                              kelakuan pra-Fasa A: SO kekal jadual single
                              immediate ERPNext)
      [Full Payment]        → dalam tetingkap final / deposit ≥ jumlah
      [Deposit, Balance]    → normal

    Kekangan ERPNext yang dihormati di sini (PaymentScheduleService):
      - jumlah payment_amount MESTI == grand_total (validate_payment_
        schedule_amount, toleransi 0.1) → baris baki = grand − deposit,
        bukan pembundaran bebas;
      - due_date ≥ transaction_date (validate_payment_schedule_dates);
      - tiada due_date pendua (guard cantum baris)."""
    grand_total = float(grand_total or 0)
    deposit_pct = float(deposit_pct or 0)
    final_days = cint(final_days)
    if grand_total <= 0 or deposit_pct <= 0:
        return []
    today = getdate(transaction_date)
    deposit = flt(round(grand_total * deposit_pct / 100.0, 2), 2)

    full_row = [{"description": "Full Payment", "due_date": str(today),
                 "payment_amount": flt(grand_total, 2)}]
    if deposit >= grand_total:
        return full_row

    departure = getdate(departure_date) if departure_date else None
    if not departure or final_days <= 0:
        # Tarikh berlepas tiada / terma baki tidak dikonfigur — deposit
        # sahaja tak cukup untuk menjamin tarikh akhir; kekal bayar penuh.
        return full_row
    balance_due = add_days(departure, -final_days)
    if getdate(balance_due) <= today:
        # Dalam tetingkap final payment — industri: full payment semasa
        # booking (elak baris baki berdue hari yang sama / terlepas).
        return full_row
    return [
        {"description": "Deposit", "due_date": str(today),
         "payment_amount": deposit},
        {"description": "Balance Payment", "due_date": str(balance_due),
         "payment_amount": flt(round(grand_total - deposit, 2), 2)},
    ]


def _deposit_or_full(deposit_pct: float, final_days: int,
                     departure_date, amount: float) -> float:
    """Fasa 1 (1c/1d): deposit minimum ATAU bayaran penuh, mengikut
    peraturan _compute_schedule_rows (satu sumber kebenaran terma):

      - deposit dimatikan (0%) / deposit ≥ jumlah → PENUH (jadual SO
        kembali kepada single immediate ERPNext yang menuntut penuh
        serta-merta);
      - terma baki tidak lengkap (tiada tarikh berlepas / final days 0)
        → PENUH;
      - DALAM tetingkap final payment (departure − N ≤ hari ini) →
        PENUH serta-merta (peraturan industri cruise);
      - selain itu → deposit.

    `amount` ialah asas kiraan laluan panggil (net payable di checkout,
    gross/net SO di laluan bayaran) — hanya peratusan & tetingkap yang
    disatukan di sini, bukan asas gross-vs-net (kekalan per laluan).
    """
    amount = round(float(amount or 0), 2)
    if amount <= 0:
        return 0.0
    deposit_pct = float(deposit_pct or 0)
    deposit = round(amount * (deposit_pct / 100), 2)
    if deposit_pct <= 0 or deposit >= amount:
        return amount
    if not departure_date or not int(final_days or 0):
        # Terma baki tidak lengkap (tiada tarikh berlepas / final days 0)
        # — deposit sahaja tak cukup menjamin tarikh akhir; kekal penuh
        # (selari _compute_schedule_rows).
        return amount
    balance_due = add_days(getdate(departure_date), -int(final_days))
    if getdate(balance_due) <= getdate(frappe.utils.today()):
        return amount
    return deposit


def _minimum_first_payment_amount(booking_name: str,
                                  base_amount: float) -> float | None:
    """Fasa 1 (1c): deposit minimum BERKESAN bagi bayaran PERTAMA booking
    — satukan gate yang sebelum ini berbeza antara laluan (confirm_booking
    guna global sahaja, portal guna global, Stripe guna global pada setiap
    intent, admin tiada gate langsung).

    Terma di-resolve daripada Booking: Package Offer (override komersial
    per-departure) → Travel Settings (global), melalui _effective_payment_
    terms; peraturan tetingkap final payment menyusut _deposit_or_full.
    Pulangkan None bila booking tidak dijumpai — caller kekal dengan
    tingkah lalu lamanya.
    """
    if not booking_name or not frappe.db.exists("Booking", booking_name):
        return None
    b = frappe.db.get_value("Booking", booking_name,
                            ["package_offer", "departure_date"], as_dict=True)
    if not b:
        return None
    deposit_pct, final_days = _effective_payment_terms(b.get("package_offer"))
    return _deposit_or_full(deposit_pct, final_days, b.get("departure_date"),
                            base_amount)


def _assert_booking_payable(booking_name: str) -> None:
    """Fasa 1 (1f): halang cipta bayaran baharu untuk booking yang sudah
    tamat hayatnya — 'Cancelled' / 'Abandoned'.

    Sebelum ini laluan portal, Stripe dan pay-link admin hanya menyemak
    baki SO + pemilikan; SO booking terbiar/terbatal kekal submitted &
    berbaki, jadi customer masih boleh membayar (dan auto-invoice boleh
    tercetus melalui _maybe_auto_invoice_so yang hanya menyemak SO) untuk
    booking yang tidak lagi sah. booking_name kosong / Booking tak wujud
    (SO luar aplikasi) tidak disekat.
    """
    if not booking_name:
        return
    status = frappe.db.get_value("Booking", booking_name, "status")
    if status in ("Cancelled", "Abandoned"):
        frappe.throw(
            _("This booking is {0}. New payments are no longer accepted.").format(status),
            title="Booking Not Active",
        )



# [BUANG Nov 2026] _release_offer_quota — kapasiti kini kolam
# cabin_rates schedule (occupancy = kiraan live Booking Reservation
# disegerak hooks); cancel reservasi mengosongkan kuota automatik.
def _price_rules_json(applied_price_info, rule_ctx):
	"""Snapshot JSON Travel Price Rule yang menang, untuk field Booking
	.applied_price_rules (audit trail promosi pada masa booking)."""
	snap = rule_snapshot(applied_price_info, rule_ctx.get("currency"))
	return frappe.as_json(snap) if snap else None


@frappe.whitelist(allow_guest=True)
@rate_limit(key="ip", limit=15, seconds=3600)
def confirm_booking(trip_group_date: str, selections: str, billing: str,
                    payment_type: str = "Full Payment", payment_method: str = "Online Payment",
                    receipt: str = None, voucher_code: str = "", affiliate_code: str = "", amount_paid: float = None,
                    trip_package: str = None, sales_persons: str = None, bank_transfer_ref: str = None,
                    bank_transfer_date: str = "", bank_transfer_note: str = "",
                    booking_number: str = None, on_behalf: bool = False,
                    terms_accepted: bool = False, terms_reference: str = "",
                    customer_message: str = "",
                    travel_package: str = None, package_offer: str = None,
                    addons: str = ""):
    """Endpoint portal /booknow (allow_guest + rate limit per-IP).

    Delegasi penuh kepada _confirm_booking_impl() — corak _impl yang sama
    dengan stripe_checkout.py (create_payment_intent → _impl). Endpoint
    desk (travel_booking.api.desk_booking.create_desk_booking, role-gated)
    juga memanggil impl yang sama TANPA rate-limit per-IP: staf pejabat
    berkongsi IP awam, jadi had 15 booking/jam per-IP portal tidak sesuai
    untuk laluan dalaman. Satu sumber kebenaran — seluruh pengiraan harga,
    kapasiti & diskaun kekal di dalam impl.
    """
    return _confirm_booking_impl(
        trip_group_date=trip_group_date, selections=selections, billing=billing,
        payment_type=payment_type, payment_method=payment_method,
        receipt=receipt, voucher_code=voucher_code,
        affiliate_code=affiliate_code, amount_paid=amount_paid,
        trip_package=trip_package, sales_persons=sales_persons,
        bank_transfer_ref=bank_transfer_ref, bank_transfer_date=bank_transfer_date,
        bank_transfer_note=bank_transfer_note, booking_number=booking_number,
        on_behalf=on_behalf, terms_accepted=terms_accepted,
        terms_reference=terms_reference, customer_message=customer_message,
        travel_package=travel_package, package_offer=package_offer,
        addons=addons,
    )


def _confirm_booking_impl(trip_group_date: str, selections: str, billing: str,
                    payment_type: str = "Full Payment", payment_method: str = "Online Payment",
                    receipt: str = None, voucher_code: str = "", affiliate_code: str = "", amount_paid: float = None,
                    trip_package: str = None, sales_persons: str = None, bank_transfer_ref: str = None,
                    bank_transfer_date: str = "", bank_transfer_note: str = "",
                    booking_number: str = None, on_behalf: bool = False,
                    terms_accepted: bool = False, terms_reference: str = "",
                    customer_message: str = "",
                    travel_package: str = None, package_offer: str = None,
                    addons: str = ""):
    """Pipelines penuh penciptaan booking — panggilan dalaman TANPA
    decorator (dipanggil oleh confirm_booking portal & endpoint desk).
    Lihat docstring confirm_booking untuk konteks endpoint."""
    if isinstance(selections, str):
        selections = json.loads(selections)
    if isinstance(billing, str):
        billing = json.loads(billing)
    # ── WIZARD ADDONS (Step 2 /booknow) ──────────────────────────────────
    # lines = JSON [{"addon_package": "AP-xxx", "qty": 2}] — pilihan addon
    # customer semasa wizard. Di-re-price + re-validate SEPENUHNYA
    # server-side di bawah (harga/qty client tak pernah dipercayai);
    # layak hanya untuk pax bukan-infant (main_guests + extra_beds).
    if isinstance(addons, str) and addons.strip():
        addons = json.loads(addons)
    addons = addons or []
    if not isinstance(addons, list):
        addons = []

    # Bilangan pax LAYAK untuk addon per-pax: pax bayar penuh + pax katil
    # tambahan (cruise: Main Guest + Extra Bed; tour: Adult + Children —
    # kedua-duanya dipetakan ke main_guests/extra_beds dalam SO). Infant
    # dilangkau — selari _assign_unassigned_addon_items().
    _eligible_pax = sum(
        int(s.get("main_guests", 0) or 0) + int(s.get("extra_beds", 0) or 0)
        for s in (selections or [])
    )

    # ── F5: STRUKTUR BAHARU (flag use_package_offers) ────────────────────
    # Bila flag ON + travel_package/package_offer dihantar: RESOLVE ke nama
    # warisan melalui provenance (legacy_tgd / legacy_trip_package) supaya
    # SELURUH aliran lama di bawah (kapasiti TGD, harga Trip Package Price,
    # SO, rooming, perakaunan) berjalan TANPA diubah. Gate kapasiti offer
    # (FOR UPDATE) dijalankan dahulu. Medan baharu Booking.travel_package/
    # package_offer + potongan Offer Inventory di-stamp SELEPAS booking
    # berjaya (rujuk sebelum return). Flag OFF → laluan 100% lama.
    # [Nov 2026] package_offer sahaja memadai untuk cabang struktur baharu —
    # offer identiti-sendiri (standalone) TIADA travel_package (Travel
    # Package deprecated); offer warisan tetap menghantarnya. Client lama
    # (tanpa package_offer) terus laluan legacy.
    #
    # [Fasa 0 — stabilisasi] offer_mode/offer_identity WAJIB di-init untuk
    # SEMUA laluan: client legacy (tanpa package_offer) / flag OFF tidak
    # melalui blok struktur baharu di bawah, tetapi kedua-dua pemboleh ubah
    # dirujuk tanpa syarat kemudian (Trip info, pricing, price rule,
    # kapasiti, currency pakej). Tanpa init ini laluan legacy crash
    # UnboundLocalError pada rujukan pertama offer_mode.
    offer_identity = None
    offer_mode = False
    use_new_structure = bool(package_offer)
    if use_new_structure:
        from travel_booking.utils.flags import use_package_offers
        use_new_structure = use_package_offers()
    if use_new_structure:
        from travel_booking.utils.offer_factory import check_offer_capacity
        # OFFER-MODE (Nov 2026 — Travel Package deprecated): offer dengan
        # currency = harga TERUS pada Price Matrix (tiada Trip Package).
        # Offer warisan (tanpa currency) kekal pricing legacy.
        offer_identity = frappe.db.get_value(
            "Package Offer", package_offer,
            ["currency", "offer_name", "legacy_tgd", "legacy_trip_package",
             "travel_date"],
            as_dict=True)
        offer_mode = bool(offer_identity and offer_identity.currency)
        if offer_mode:
            # OFFER-MODE: td dibina daripada Travel Date di blok Trip info
            # di bawah (tiada resolusi legacy pakej). NORMALISASI
            # trip_group_date kepada anchor warisan supaya rantaian legacy
            # kekal sah: Booking.trip_date → reservasi date_selection →
            # trip_cruise_schedule → kolam cabin_rates (occupancy).
            # Anchor = legacy_tgd OFFER (offer migrasi v40) ATAU legacy_tgd
            # TRAVEL DATE (shadow TGD offer identiti-sendiri); kosong bila
            # kedua-duanya tiada (field tak wajib).
            trip_group_date = (offer_identity.legacy_tgd or frappe.db.get_value(
                "Travel Date", offer_identity.travel_date, "legacy_tgd") or "")
            # trip_package (Link Trip Package pada Booking) MESTI nama
            # warisan yang sah — nilai client untuk offer identiti-sendiri
            # ialah nama OFF-... yang akan gagal validasi Link. Nilai
            # server-authoritative dari provenance offer; None bila tiada.
            trip_package = (offer_identity.legacy_trip_package or None)
        else:
            from travel_booking.utils.offer_factory import resolve_legacy_from_offer
            trip_group_date, trip_package = resolve_legacy_from_offer(
                package_offer, travel_package
            )
        # Fasa C: kuota partner — baris inventori yang di-reserve untuk
        # partner lain tidak boleh dimakan oleh booking saluran ini.
        # Actor di-resolve awal UNTUK GATE sahaja (idempoten, berasaskan
        # sesi — resolve semula di bawah jalan biasa). PENTING: normalize
        # on_behalf di sini juga (form POST hantar "true"/"false" string —
        # kedua-duanya truthy mentah; mirror semantik resolve di bawah).
        gate_actor = resolve_booking_actor() if _as_bool(on_behalf) else None
        check_offer_capacity(
            package_offer, selections,
            partner=(gate_actor.get("partner") if gate_actor else None),
        )

    email = billing.get("email", "").strip().lower()

    # ── BILLING ADDRESS — WAJIB untuk tujuan bil/invois ──────────────────
    # Wizard /booknow (Step 2) menghantar 5 medan alamat; disahkan semula
    # di sini supaya panggilan terus ke API (memintas frontend) tidak boleh
    # cipta booking tanpa alamat billing. Nilai di-trim dan ditulis balik
    # supaya Address 'Billing' customer di bawah sentiasa terima data bersih.
    address_labels = {
        "address_line1": "Street Address",
        "city":          "City",
        "postcode":      "Postcode",
        "state":         "State",
        "country":       "Country",
    }
    for _field in address_labels:
        billing[_field] = (billing.get(_field) or "").strip()
    _missing_address = [
        label for _field, label in address_labels.items() if not billing[_field]
    ]
    if _missing_address:
        frappe.throw(
            "Please complete your billing address: "
            + ", ".join(_missing_address) + "."
        )

    bank_transfer_ref = (bank_transfer_ref or "").strip()
    # Tarikh transaksi bank (YYYY-MM-DD — format internal sistem) + nota
    # customer tentang transaksi. Tarikh disahkan getdate (input date HTML
    # sudah ISO, tapi panggilan API terus boleh hantar apa-apa); nota
    # dihad 500 aksara selari medan portal billing.
    bank_transfer_date = _safe_transfer_date(bank_transfer_date)
    bank_transfer_note = (bank_transfer_note or "").strip()[:500]
    # Form-encoded POST menghantar boolean sebagai string "true"/"false" —
    # Python merawat KEDUA-DUA string tu sebagai truthy, jadi WAJIB
    # normalize sebelum diguna (rujuk _as_bool di _helpers.py).
    on_behalf = _as_bool(on_behalf)

    # ── TERMS & CONDITIONS (gate + snapshot persetujuan) ─────────────────
    # Wizard /booknow memaparkan dokumen T&C yang dipilih dalam Travel
    # Settings (doctype standard "Terms and Conditions") di Step 3 dan
    # memaksa tick persetujuan sebelum Pay Now. Di sini gate disahkan SEMULA
    # server-side supaya panggilan terus ke API (memintas frontend) tak
    # boleh cipta booking tanpa persetujuan, dan supaya dokumen T&C yang
    # diterima sentiasa dokumen yang DIPILIH semasa confirm (bukan dokumen
    # lain/lapuk). Bila tiada pilihan di Travel Settings (atau dokumen
    # di-disabled), gate dilangkau — rollout berperingkat tanpa mematikan
    # booking.
    terms_accepted = _as_bool(terms_accepted)
    terms_reference = (terms_reference or "").strip()
    customer_message = (customer_message or "").strip()[:2000]
    active_terms = get_active_terms_record()
    if active_terms:
        if not terms_accepted:
            frappe.throw(
                _("Please read and accept the Terms & Conditions before confirming your booking."),
                title="Terms Not Accepted",
            )
        if terms_reference != active_terms.name:
            frappe.throw(
                _("The Terms & Conditions have changed. Please refresh the page and accept the latest version before continuing."),
                title="Terms Version Outdated",
            )

    if payment_method == "Manual Transfer" and not bank_transfer_ref:
        # Nombor rujukan transaksi DARI BANK CUSTOMER SENDIRI (bukan rujukan
        # booking kami) — perlu untuk admin padankan bayaran ni dengan
        # penyata bank semasa verify manual. Wajib diisi di frontend
        # (booking.html/js), tapi disahkan semula di sini supaya panggilan
        # terus ke API (skip frontend) tak boleh langkau keperluan ni.
        frappe.throw("Please enter your bank transfer reference number.")

    # PENTING: gate OTP ni MESTI konsisten dengan send_otp()'s logic
    # (check User/akaun portal, bukan Customer) — kalau tidak, boleh
    # berlaku kes frontend skip OTP (sebab send_otp() kata verified=True
    # ikut User wujud) tapi backend di sini masih throw sebab Customer
    # tak wujud (cth booking pertama customer tu, User belum dicipta lagi
    # tapi dia baru sahaja verify OTP dalam sesi ni — is_verified cache
    # akan cover kes tu). existing_customer (rekod Customer, kalau ada)
    # kekal diguna BERASINGAN semata-mata untuk elak cipta Customer
    # berganda — bukan untuk tentukan sama ada OTP diperlukan.
    #
    # DESYNC DIENDALI: dua sumber "sahkan email" yang boleh putus:
    #   (a) is_verified cache (TTL 30 min dari email_verified_session_minutes)
    #   (b) has_portal_user (User wujud — bermaksud customer PERNAH verify
    #       email pada booking terdahulu, rekod kekal dalam DB)
    # Customer yang ada akaun portal (b) TIDAK perlu OTP lagi — dia dah
    # disahkan sekali sewaktu pendaftaran. Hanya customer BARU (tiada
    # User) yang perlu OTP segar (a) dalam tetingkap 30 minit. Jika cache
    # (a) dah tamat untuk customer baru, mesej jelas suruh re-verify
    # (bukan "email belum disahkan" yang mengelirukan — seolah-olah
    # customer tak pernah verify langsung, padahal verify, cuma tamat).
    is_verified       = frappe.cache().get_value("booking_email_verified_" + email)
    has_portal_user   = bool(frappe.db.exists("User", email))
    existing_customer = get_customer_by_email(email)

    # ── BOOKING ON BEHALF (fasa 1 — modul booking-channel) ──────────────
    # Session user dengan role Affiliate / Sales User yang menanda
    # on_behalf=True di wizard BOLEH langkau OTP email customer — 3rd
    # party ter-authenticate inilah yang "vouch" email tersebut. Nilai
    # on_behalf dari client TIDAK dipercayai begitu sahaja: IANYA hanya
    # berkesan bila resolve_booking_actor() mengesahkan session semasa
    # benar-benar memiliki role yang layak. Guest / user biasa yang
    # menghantar on_behalf=true secara manual akan terus jatuh kepada
    # gate OTP biasa di bawah — tiada pintu belakang.
    booking_actor = resolve_booking_actor() if on_behalf else None
    session_user  = frappe.session.user if frappe.session.user != "Guest" else None

    # ── SALURAN B2B (agen / reseller) ────────────────────────────────────
    # Staf partner (Travel B2B Partner User) tempah bagi pihak pelanggan
    # mereka: Sales Order & billing KESELURUHANNYA atas Customer partner
    # (harga net — diskaun % partner), end-customer hanya dapat akses
    # portal traveller (status/dokumen, tanpa harga). Rujuk _helpers.
    is_b2b = bool(booking_actor and booking_actor.get("channel") == "B2B")
    if is_b2b:
        # Harga net partner ialah harga kontrak — voucher / referral
        # discount TIDAK BOLEH ditindankan atasnya.
        if voucher_code:
            frappe.throw(
                _("Voucher codes cannot be applied to B2B partner bookings.")
            )
        if affiliate_code:
            frappe.throw(
                _("Referral codes cannot be applied to B2B partner bookings.")
            )

    # ── PRE-AKTIVASI AFFILIATE (profil affiliate session user) ──────────
    # User yang melengkapkan order di wizard /booknow yang didapati ada
    # profil affiliate yang SAH (Affiliate Profile status "Verified"
    # milik session user sendiri — rujuk get_own_affiliate_code())
    # booking-nya di-PRA-AKTIFKAN dengan kod referral DIA SENDIRI:
    # attribution sales_partner di bawah (SO + Booking.affiliate) dan
    # automation komisen app 'affiliate' berjalan tanpa dia perlu taip
    # kod itu manual di wizard.
    # Dikecualikan:
    #   - kod EKSPLISIT dari client (URL ?sp= / cookie rc_aff / taipan
    #     manual — kod affiliate lain sentiasa diutamakan; pre-aktivasi
    #     ini cuma DEFAULT, bukan override), dan
    #   - saluran B2B — kod referral memang dilarang atas harga net
    #     kontrak partner (guard throw di atas).
    if not affiliate_code and not is_b2b and session_user:
        affiliate_code = get_own_affiliate_code(session_user) or ""

    if not booking_actor and not has_portal_user and not is_verified:
        frappe.throw(
            "Your email verification session has expired (30 minutes). "
            "Please request a new OTP code and verify again to continue your booking."
        )

    # ════════════════════════════════════════════════════════════
    # CANCEL BOOKING LAMA (re-confirm selepas "Back" dari checkout)
    # ════════════════════════════════════════════════════════════
    # booking_number datang dari wizard state yang di-restored — customer
    # tekan "Back" di checkout.html, kembali ke wizard, tukar kaedah
    # bayaran, dan re-confirm. Cancel booking lama (Pending, tiada bayaran)
    # supaya tidak berlaku duplicate booking. Hanya cancel jika status
    # masih "Pending" (belum dibayar) — booking yang dah dibayar perlukan
    # refund manual oleh admin, tidak boleh di-auto-cancel.
    # PENTING: `booking_number` ialah FIELD berasingan (cth "RTEOU462609"),
    # BUKAN docname Booking (dijana naming_series cth "BK-xxx"). Lookup
    # mesti guna field booking_number — frappe.db.exists("Booking", bn)
    # semak docname sahaja dan sentiasa return False (bug lama: seluruh
    # cancel-on-re-confirm path tak pernah berjalan, menyebabkan redundant
    # booking bertinduk bila customer Back dari checkout & tukar kaedah).
    _old_booking_name = None
    if booking_number:
        _old_booking_name = frappe.db.get_value(
            "Booking", {"booking_number": booking_number}, "name"
        )
    if _old_booking_name:
        _old_status = frappe.db.get_value("Booking", _old_booking_name, "status")
        if _old_status == "Pending":
            # Cancel Payment Request Stripe dahulu untuk SETIAP SO booking
            # lama — PR yang masih "Requested" (customer Back dari checkout)
            # perlu dibersihkan supaya SO baharu tidak tersekat oleh PR yatim.
            for _old_so in _get_all_booking_sales_orders(_old_booking_name):
                _cancel_payment_requests_for_so(_old_so)
            _old_doc = frappe.get_doc("Booking", _old_booking_name)
            _old_doc.status = "Cancelled"
            _old_doc.save(ignore_permissions=True)
            frappe.db.commit()
        # Jika booking lama bukan Pending (cth dah dibayar di tab lain),
        # biarkan sahaja — booking baharu akan dicipta, overbooking check
        # di bawah akan tangkap konflik jika ada.

    if is_b2b:
        # BIL KEPADA PARTNER — Customer pada SO/Booking ialah Customer
        # partner (entiti bil). End-customer tetap direkod sebagai
        # Customer sendiri (dari borang billing wizard) semata-mata
        # untuk akses portal traveller + linkage Contact, TANPA sebarang
        # dokumen kewangan atas namanya.
        customer_name = booking_actor["customer"]
        end_customer_name = existing_customer or _create_customer(billing)
        if end_customer_name == customer_name:
            # Partner guna email billing sendiri sebagai contact —
            # end_customer dikosongkan supaya tiada identiti berganda.
            end_customer_name = None
    else:
        customer_name = existing_customer or _create_customer(billing)
        end_customer_name = None

    # Alamat billing wajib (guard di atas) — disimpan sebagai Address
    # 'Billing' (primary) Customer supaya dokumen bil (SO/invois) ada
    # alamat lengkap. B2B: alamat wizard milik END CUSTOMER (bukan
    # partner — partner dibilkan atas alamat mereka sendiri); langkau
    # bila end_customer tiada rekod sendiri (partner guna email sendiri).
    _address_customer = end_customer_name if is_b2b else customer_name
    if _address_customer:
        _upsert_customer_billing_address(_address_customer, billing)

    # NOTA: _ensure_customer_company_currency() dihentikan penggunaannya —
    # model multi-company baharu tidak lagi memaksa Customer.default_currency
    # kepada satu company currency (customer boleh berurusan dengan company
    # berbeza ikut currency pakej yang ditempah). Customer.default_currency
    # dibiarkan sebagaimana ada.

    # Trip info — OFFER-MODE: sumber = Travel Date (offer travel_date) +
    # Trip; legacy: Trip Group Date. (Travel Package deprecated Nov 2026 —
    # offer baharu tiada legacy_tgd lagi.)
    if offer_mode:
        # [Nov 2026] max_pax/current_pax dibuang patch v55 — kapasiti =
        # kolam cabin_rates schedule (td.max_participants=0 → unlimited).
        offer_row = frappe.db.get_value("Package Offer", package_offer,
                                 ["travel_date", "offer_name",
                                  "departure_date", "return_date",
                                  "sailing_start", "sailing_end",
                                  "cruise_schedule"],
                                 as_dict=True)
        if not offer_row:
            frappe.throw("Package Offer not found.")
        # Tarikh & trip datang DARIPADA Travel Date — bukan salinan medan
        # offer (satu sumber kebenaran, selari dengan Package
        # Offer.validate yang mewarisi medan yang sama).
        td_info = frappe.db.get_value(
            "Travel Date", offer_row.travel_date,
            ["trip", "departure_date"], as_dict=True)
        if not td_info:
            frappe.throw("Travel Date {0} not found.".format(
                offer_row.travel_date))
        td = frappe._dict(
            trip=td_info.trip,
            trip_group_name=offer_row.offer_name or offer_row.travel_date,
            departure_date=td_info.departure_date,
            # Gate peringkat trip = unlimited — penghad sebenar ialah kolam
            # cabin_rates schedule (check_offer_capacity, FOR UPDATE).
            max_participants=0,
            current_participants=0,
            status="Active",
        )
    else:
        td = frappe.db.get_value("Trip Group Date", trip_group_date,
                                 ["trip", "trip_group_name", "departure_date",
                                  "return_date", "sailing_start", "sailing_end",
                                  "is_cruise_only", "is_a_cruise_trip",
                                  "max_participants", "current_participants", "status"],
                                 as_dict=True)
        if not td:
            frappe.throw("Trip Group Date not found.")
    _trip = frappe.db.get_value("Trip", td.trip, ["trip_name", "is_a_cruise_trip"], as_dict=True) or {}
    trip_name = _trip.trip_name or ""
    # is_cruise: model harga/kapasiti bercabang slot (cruise) vs umur (non-cruise)
    # di _validate_selection_capacity, _build_so_items, validate_voucher & pax_type.
    is_cruise = bool(_trip.is_a_cruise_trip)

    if not trip_package and not offer_mode:
        frappe.throw("Please select a package first.")

    # Backend pricing — offer-mode: dari OFFER PRICE (harga terus pada
    # offer); legacy: dari Trip Package Price.
    pricing_map = (_get_offer_pricing_map(package_offer)
                   if offer_mode else _get_pricing_map(trip_package))

    # Travel Price Rule (promosi price-slash): harga jualan berkesan =
    # harga promo. SO dibina atas harga NET (promo) — harga runcit asal
    # di-snapshot sebagai retail_total/price_rule_discount pada Booking
    # (selari model "SO net rate" yang dipilih untuk feature ni). B2B %
    # dan voucher/referral dikira ATAS harga promo (eff map).
    if offer_mode:
        # ctx daripada Travel Date + identiti offer (scoping pakej/tarikh
        # legacy tidak terpakai untuk offer identiti-sendiri).
        rule_ctx = {
            "trip": td.trip,
            "trip_group_date": None,
            "trip_package": None,
            "currency": offer_identity.currency,
            "departure_date": td.departure_date,
        }
    else:
        rule_ctx = resolve_ctx(trip_package, trip_group_date)
    eff_pricing_map, applied_price_info = apply_price_rules(pricing_map, rule_ctx)

    # ── Surcaj ADDON (offer-mode) — Total pakej = promo(base) + Σ addon ──
    # Kedua-dua map dibawa surcaj supaya like-for-like:
    #   grand_total (SO)  = Σ (promo(base) + addon) × qty   — harga dicaj
    #   retail_total      = Σ (base asal  + addon) × qty    — snapshot pra-
    #   promo; price_rule_discount kekal = simpanan rule SAHAJA.
    # GUARD aliasing: bila tiada rule aktif, apply_price_rules pulangkan
    # objek map YANG SAMA — tambah sekali sahaja (elok surcaj dobel).
    if offer_mode:
        _addon_totals = _get_offer_addon_totals(package_offer)
        if _addon_totals:
            if eff_pricing_map is not pricing_map:
                _apply_addon_totals(eff_pricing_map, _addon_totals)
            _apply_addon_totals(pricing_map, _addon_totals)

    # Sahkan had kapasiti server-side sebelum kira harga — cruise guna model
    # SLOT (Main Guest/Extra Bed/Infant), non-cruise guna model UMUR
    # (Adult/Children/Infant). cabin_info_map dari Trip Price Category.
    if offer_mode:
        # [Nov 2026] sumber kategori = Price Matrix offer (baris Offer
        # Price legacy telah dibuang patch v55) — resolve kod kanonik v47
        # → docname, corak yang sama dengan _get_offer_pricing_map.
        cabin_info_rows = frappe.db.sql("""
            SELECT DISTINCT tpc.name AS room_category,
                   tpc.capacity, tpc.max_capacity
            FROM `tabTrip Package Price` tpp
            JOIN `tabTrip Price Category` tpc
              ON tpc.name = COALESCE(
                  (SELECT tc.name FROM `tabTrip Price Category` tc
                   WHERE tc.category_code = tpp.pricing_for_class),
                  tpp.pricing_for_class)
            WHERE tpp.parent = %s AND tpp.parenttype = 'Package Offer'
              AND tpp.parentfield = 'price_matrix'
        """, package_offer, as_dict=True)
    else:
        cabin_info_rows = frappe.db.sql("""
            SELECT tpp.pricing_for_class AS room_category,
                   tpc.capacity, tpc.max_capacity
            FROM `tabTrip Package Price` tpp
            JOIN `tabTrip Price Category` tpc ON tpc.name = tpp.pricing_for_class
            WHERE tpp.parent = %s AND tpp.parenttype = 'Trip Package'
        """, trip_package, as_dict=True)
    cabin_info_map = {r.room_category: r for r in cabin_info_rows}
    _validate_selection_capacity(selections, cabin_info_map, is_cruise)
    # Itemized guests (Stage 1 wizard — additive): kalau dihantar, mesti
    # konsisten dengan kaunter agregat di atas. Klien lama tanpa 'guests'
    # langsung tidak terkesan (konsistensi di-skip dalam validator).
    _validate_guest_list(selections, is_cruise)

    # Jumlah pax booking NI (Main Guest + Extra Bed + Infant) — diguna untuk
    # (a) gate overbooking trip-level di bawah, dan (b) di-set sebagai
    # 'booked_pax' pada rekod Booking (sumber kebenaran gate untuk booking
    # lain kemudian). Infants DIKIRA — sepadan dengan refresh_bookings()
    # yang COUNT semua Booking Reservation row tak kira pax_type.
    incoming_pax = sum(
        int(s.get("main_guests", 0) or 0)
        + int(s.get("extra_beds", 0) or 0)
        + int(s.get("infants", 0) or 0)
        for s in selections
    )

    # Gate overbooking PERINGKAT TRIP — Trip Group Date.max_participants.
    # Peraturan: max_participants == 0 -> UNLIMITED (overbooking dibenarkan,
    # sesuai cruise tanpa had tempat duduk tetap). max_participants > 0 ->
    # jumlah pax SEMUA booking tak-cancelled untuk tarikh ni + booking semasa
    # TIDAK boleh melebihi max.
    #
    # SECURITY FIX (v2): Gunakan SELECT ... FOR UPDATE untuk lock row Trip Group Date
    # sebelum check — elak race condition (TOCTOU) di mana dua request serentak
    # membaca existing_pax yang sama, kedua-dua lulus check, dan overbooking berlaku.
    max_pax = int(td.max_participants or 0)
    if max_pax > 0:
        # Lock Trip Group Date row untuk serialise concurrent bookings
        frappe.db.sql("""
            SELECT name FROM `tabTrip Group Date`
            WHERE name = %s FOR UPDATE
        """, trip_group_date)

        existing_pax = frappe.db.sql("""
            SELECT COALESCE(SUM(b.booked_pax), 0)
            FROM `tabBooking` b
            WHERE b.trip_date = %s
              AND b.status NOT IN ('Cancelled', 'Abandoned')
        """, trip_group_date)[0][0] or 0
        seats_left = max_pax - int(existing_pax or 0)
        if incoming_pax > seats_left:
            if seats_left <= 0:
                frappe.throw(
                    "This trip date is fully booked. Please select another date."
                )
            frappe.throw(
                "Only " + str(seats_left) + " seat(s) left on this trip date for "
                + str(incoming_pax) + " traveller(s). Please reduce your group "
                "size or select another date."
            )

    # Room privacy — checkbox wizard untuk cabin cruise SOLO (total penghuni
    # main_guests + extra_beds + infants = 1 orang sahaja). "Open Sharing" =
    # customer minta padankan roommate; kosong/"Private" = tak minta. Mirror
    # guard frontend (renderRooms + payload). Whitelist + context check di
    # sini supaya payload client tak boleh suntik nilai luar jangka ke SO
    # Item (field custom_room_privacy).
    for s in selections:
        _privacy = (s.get("room_privacy") or "").strip()
        _pax = (int(s.get("main_guests", 0) or 0)
                + int(s.get("extra_beds", 0) or 0)
                + int(s.get("infants", 0) or 0))
        if is_cruise and _pax == 1 and _privacy in ("Private", "Open Sharing"):
            s["room_privacy"] = _privacy
        else:
            s["room_privacy"] = ""

    # ── FASA 0 (booking-centric): specs per-traveller = SUMBER STRUKTUR
    # TUNGGAL ── SO items dijana daripadanya (agregat pax_type + qty,
    # output seragam dengan _build_so_items asal) dan baris Booking Item
    # ditulis selepas booking.insert() — dua representasi yang sama
    # sentiasa sepadan. Kaunter kuota/seat kekal baca Booking Reservation.
    item_specs = _build_item_specs(selections, eff_pricing_map, is_cruise)
    so_items   = _so_items_from_specs(item_specs, trip_name, td.trip_group_name)
    grand_total = sum(float(it["rate"]) * int(it["qty"]) for it in so_items)  # NET — harga promo

    # Harga runcit asal (sebelum price rule) — snapshot untuk komisen
    # affiliate/margin partner. Bila tiada rule berkesan, retail == net.
    retail_total = round(sum(
        _price_selection(
            pricing_map.get(s.get("room_category")),
            int(s.get("main_guests", 0) or 0),
            int(s.get("extra_beds", 0) or 0),
            int(s.get("infants", 0) or 0),
            is_cruise,
        )
        for s in selections
    ), 2)
    price_rule_discount = round(retail_total - grand_total, 2)
    # snapshot BEFORE any price-rule/voucher/referral discount — used for affiliate commission calc later
    pre_discount_total = retail_total

    # ── HARGA NET B2B (deducted price, BUKAN komisen) ────────────────────
    # Diskaun % partner atas harga runcit pakej (override per pakej >
    # default partner). Dilaksana sebagai ADDITIONAL DISCOUNT standard
    # ERPNext pada SO (apply_discount_on = "Grand Total", blok so_payload
    # di bawah) — BUKAN baris rate negatif, jadi tiada pergantungan pada
    # Selling Settings > Allow Negative Rates. pre_discount_total kekal
    # menyimpan harga runcit → margin partner = pre_discount_total − net.
    b2b_percent = 0
    if is_b2b:
        b2b_percent = _resolve_b2b_discount_percent(
            booking_actor["partner"], trip_package
        )

    # Voucher — hantar selections + trip_package supaya diskaun dikira ikut
    # scope (subtotal cabin yang match sahaja), bukan grand_total keseluruhan.
    #
    # MODEL BARU (PE deduction): SO kekal GROSS — diskaun TIDAK lagi
    # ditolak daripada grand_total dan TIADA baris item rate negatif.
    # Jumlah diskaun disimpan pada Booking (voucher_discount) dan
    # diserap sebagai deduction ke akaun Marketing Expenses pada Payment
    # Entry (corak sama dengan cashback Manual Transfer).
    voucher_discount = 0
    if voucher_code:
        vr = validate_voucher(voucher_code, trip_group_date, grand_total,
                              billing.get("email", ""), json.dumps(selections), trip_package, is_cruise)
        if vr.get("valid"):
            voucher_discount = float(vr.get("discount_amount", 0))

    # Referral / Affiliate — Tier B: dikira dari baki SELEPAS voucher (sepadan
    # dengan UI). Discount % kepada CUSTOMER tetap sama untuk semua trip
    # (Travel Settings). sales_partner (bukan "Affliate" — doctype tu tak
    # wujud) di-link terus ke SO di bawah, supaya hook automation app
    # 'affiliate' (create_commission_if_eligible di Sales Order.on_update)
    # dapat cipta Affiliate Commission untuk affiliate ni secara automatik.
    referral_discount = 0
    sales_partner      = None
    if affiliate_code:
        ar = validate_affiliate_code(affiliate_code, trip_group_date)
        if ar.get("valid"):
            # PENTING: sales_partner di-set di SINI SEBAIK SAHAJA kod sah
            # (tak kira discount_percent > 0 atau tidak) — attribution
            # affiliate untuk commission MESTI berlaku serta-merta bila
            # kod referral sah, berasingan sepenuhnya dari sama ada
            # customer dapat extra discount.
            sales_partner     = ar.get("sales_partner")
            referral_percent  = float(ar.get("discount_percent", 0))
            # Tier B: % atas BAKI selepas voucher — sepadan dengan paparan
            # wizard (calcGrandTotal − voucher, kemudian % referral).
            referral_discount = round((grand_total - voucher_discount) * (referral_percent / 100), 2)

    # Manual Transfer cashback — KEKAL GROSS pada SO, dicatat sebagai
    # DEDUCTION dalam Payment Entry manual (debit ke akaun Marketing
    # Expenses company tersebut). Model lama (additional discount pada SO)
    # dibuang: dengan SO net, tiada gap untuk deduction menyerap dan
    # Payment Entry mesti tidak seimbang (ERPNext mewajibkan
    # received + deductions = allocated). Kelayakan cashback TIDAK lagi
    # di-snapshot ke Booking — ia TRANSAKSIONAL: dibaca semasa bayaran
    # daripada Booking.checkout_method (kaedah bayaran semasa checkout) +
    # Travel Settings semasa (rujuk so_helpers._get_booking_discount_snapshot()).
    # B2B: TIDAK layak cashback promo runcit — slot Additional Discount SO
    # digunakan untuk harga net partner (kontrak), bukan promosi.
    settings = frappe.get_cached_doc("Travel Settings")
    cashback_percent = 0
    if (payment_method == "Manual Transfer"
            and settings.manual_transfer_cashback_enabled and not is_b2b):
        cashback_percent = float(settings.manual_transfer_cashback_percent or 0)

    # Kaedah checkout untuk Booking — cermin pilihan bayaran wizard ni
    # (satu-satu penanda SALURAN bayaran pada booking; jadi sumber rujukan
    # kelayakan cashback Manual Transfer di semua pembaca Payment Entry).
    checkout_method = {
        "Online Payment":  "Online Payment Gateway",
        "Manual Transfer": "Manual Transfer",
        "Pay Later":       "Held Booking",
    }.get(payment_method, "")

    # Delivery Date = sehari SEBELUM tarikh berlepas — SO "kena complete"
    # (dari segi expected fulfilment ERPNext) sebelum trip bermula. Fallback
    # ke hari ini kalau departure_date somehow kosong (elak SO gagal insert).
    #
    # FIXED: Pastikan delivery_date tidak kurang dari hari ini (same-day booking)
    if td.departure_date:
        calculated_delivery = frappe.utils.add_days(td.departure_date, -1)
        # frappe.utils.today() returns string 'YYYY-MM-DD', convert to date for comparison
        today_str = frappe.utils.today()
        today_date = datetime_date(
            int(today_str[:4]), int(today_str[5:7]), int(today_str[8:10])
        )
        # Delivery date mesti >= hari ini (elak "before SO date" error ERPNext)
        delivery_date = max(calculated_delivery, today_date)
    else:
        delivery_date = frappe.utils.today()

    # Model multi-company: currency NATIVE pakej (dari DB — sumber
    # kebenaran, bukan payload) menentukan company yang mengeluarkan
    # SO/bil. SO tetap dalam company currency company berkenaan dengan
    # conversion_rate=1.0 — tiada conversion accounting. Kalau pakej
    # tiada currency (data lama), fallback company default.
    package_currency = (offer_identity.currency if offer_mode else
                        frappe.db.get_value("Trip Package", trip_package, "currency"))
    if not package_currency:
        package_currency = get_company_currency()
    so_currency, so_company, so_price_list, so_conversion_rate = \
        _resolve_so_currency_and_rate(package_currency)

    # Sales Order — insert & submit sebagai Administrator (elak isu permission
    # customer terhadap Link field dalaman seperti Account semasa validate SO).
    _original_user = frappe.local.session.user
    frappe.local.session.user = "Administrator"
    try:
        so_payload = {
            "doctype":            "Sales Order",
            "customer":           customer_name,
            "transaction_date":   frappe.utils.today(),
            "delivery_date":      delivery_date,
            "order_type":         "Sales",
            "items":              so_items,
            # Company yang mengeluarkan SO ditentukan oleh currency native
            # pakej (paksi currency multi-company). Price list per-currency
            # dari axis; rate item sentiasa di-set eksplisit dari Trip
            # Package Price, jadi price list di sini mekanikal.
            "company":            so_company,
            "selling_price_list": so_price_list,
            "currency":           so_currency,
            "conversion_rate":    so_conversion_rate,
            # PENTING: matikan pembundaran ke ringgit-penuh untuk SO booking.
            # Tanpa ni, ERPNext boleh bundar grand_total (cth RM9.50) ke
            # rounded_total (cth RM10.00) — sedangkan jumlah SEBENAR yang
            # dicaj/dibayar customer (Stripe/manual transfer/Payment Entry)
            # sentiasa ikut grand_total tepat. Jurang ni punca SO kekal
            # "ada baki" (Rounding Adjustment) walaupun booking dah settle
            # penuh dari segi bisnes. Bayaran kita semua elektronik (Stripe/
            # bank transfer) — tiada keperluan bundar ringgit-penuh macam
            # transaksi tunai fizikal.
            #
            # NOTA: "Disable Rounded Total" kini turut dihidupkan SECARA
            # GLOBAL di Selling Settings — flag di sini kekal (defence-in-
            # depth untuk SO ni khusus, tak bergantung semata-mata pada
            # setting global yang admin boleh terlupa/tersilap toggle),
            # tapi puncanya sekarang global — semua SO (termasuk addon
            # yang admin cipta manual di Desk) turut terjamin
            # rounded_total=0, jadi seluruh app boleh standardize terus
            # ke grand_total sahaja (rujuk juga booking.py properties,
            # portal_booking.py, portal_payment.py, stripe_checkout.py).
            "disable_rounded_total": 1,
            # DISKAUN ORDER-LEVEL (model PE deduction) — SO kekal GROSS;
            # jumlah diskaun voucher/referral disimpan pada Booking (bukan
            # SO) sebagai sumber rujukan pencipta Payment Entry
            # (wizard/portal/Stripe) untuk menyerapnya sebagai deduction ke
            # akaun Marketing Expenses. Rujuk _build_discount_deduction_rows().
        }
        if sales_partner:
            so_payload["sales_partner"] = sales_partner
        # ── ATRIBUSI SALESPERSON (SO.sales_team → diwarisi Sales Invoice) ──
        # Sumber senarai (urutan keutamaan):
        #   1. Pilihan eksplisit wizard (sales_persons) — HANYA dipercayai
        #      bila booking_actor SAH (resolve_booking_actor mengesahkan
        #      session user betul-betul ber-role on-behalf). Param dari
        #      Guest/user biasa DIABAikan — elak forgery attribution.
        #      Staff dalaman boleh pilih lebih dari SATU (customer tambah
        #      melalui "+ Add another" di wizard).
        #   2. AUTO: saluran "Staff" (on-behalf oleh staf) → Sales Person
        #      milik session user — pemetaan standard ERPNext (User →
        #      Employee.user_id → Sales Person.employee, rujuk
        #      sales_person_for_user). Coverage penuh walaupun wizard
        #      tertinggal tick — setiap booking staf mesti beratribusi.
        # Saluran Direct/Affiliate/B2B tanpa pilihan → SO tanpa sales_team
        # (memang tiada salesperson terlibat — affiliate dah diatributkan
        # pada sales_partner di atas).
        sp_list = []
        if booking_actor and sales_persons:
            sp_list = sales_persons
        if isinstance(sp_list, str):
            try:
                sp_list = json.loads(sp_list)
            except (ValueError, TypeError):
                sp_list = []
        sp_list = [sp for sp in (sp_list or []) if sp]  # buang kosong/duplikat
        sp_list = list(dict.fromkeys(sp_list))
        if not sp_list:
            _channel_now = (booking_actor.get("channel") if booking_actor else None) or "Direct"
            if _channel_now == "Staff":
                _sp_auto = sales_person_for_user(session_user)
                if _sp_auto:
                    sp_list = [_sp_auto]
        if sp_list:
            # Disimpan terus dalam SO's child table 'Sales Team' sahaja
            # (bukan Booking doctype) supaya ERPNext standard — reporting
            # "Sales Person-wise Transaction Summary" & kopy mapper SO→SI
            # berfungsi tanpa kod tambahan.
            #
            # NOTA PENTING: ERPNext ENFORCE "Total allocated percentage for
            # sales team should be 100" semasa simpan Sales Order — kita
            # TAK BOLEH biarkan allocated_percentage kosong/0 macam rancangan
            # asal (admin tak boleh isi sendiri lepas ni sebab SO gagal
            # simpan dari awal). Jadi kita auto-bahagi SAMA RATA merentasi
            # semua sales person dipilih — customer tak nampak/isi peratus
            # ni langsung, cuma teknikal untuk penuhi validation ERPNext.
            # Admin boleh edit manual di Desk kemudian kalau nak nisbah lain.
            n = len(sp_list)
            base_pct = round(100.0 / n, 2)
            rows = []
            for i, sp in enumerate(sp_list):
                # Baris terakhir dapat baki supaya jumlah TEPAT 100.00
                # (elak ralat float, cth 3 orang: 33.33+33.33+33.34=100).
                pct = base_pct if i < n - 1 else round(100.0 - base_pct * (n - 1), 2)
                rows.append({"sales_person": sp, "allocated_percentage": pct})
            so_payload["sales_team"] = rows
        if cashback_percent > 0:
            # CASHBACK — SO kekal GROSS (tiada additional discount). Kelayakan
            # dicatat pada Booking.checkout_method ("Manual Transfer") untuk
            # deduction per-Payment Entry (wizard + bayaran baki manual
            # portal). Akaun Marketing Expenses company mesti sedia ada —
            # kalau tidak, cashback dipromosi ke customer tapi tak boleh
            # dicatat dalam akaun: gagalkan awal SEBELUM SO/booking dicipta
            # (config error yang jelas).
            if not _resolve_cashback_discount_account(so_company, so_currency):
                frappe.throw(
                    "Cashback Discount Account (Marketing Expenses) is not configured "
                    "for company '{0}' / currency '{1}' in Travel Settings. "
                    "Configure it in Travel Settings > Multi Currency Account "
                    "(or the global fallback) before enabling Manual Transfer cashback.".format(
                        so_company or "-", so_currency or "-")
                )
        elif b2b_percent > 0:
            # HARGA NET B2B — diskaun standard ERPNext atas Grand Total.
            # Tiada baris rate negatif & tiada akaun diwajibkan; potongan
            # mengurangkan pendapatan semula jadi (admin boleh set
            # additional_discount_account di Desk kemudian jika mahu
            # posting berasingan). Deposit/bayaran dikira dari grand_total
            # net SO selepas ini (rujuk grand_total = so.grand_total).
            so_payload.update({
                "apply_discount_on":              "Grand Total",
                "additional_discount_percentage": b2b_percent,
            })

        # PENTING: item 'TRAVEL-PKG' dikongsi untuk SEMUA jenis pax (Main
        # Guest/Extra Bed/Infant/Voucher/Referral) dengan rate berbeza-beza
        # setiap baris — ERPNext punya insert_item_price() automatik
        # "kemaskini" Item Price pada Price List "Standard Selling" setiap
        # kali rate SO Item tak sepadan dengan rate tersimpan, dan
        # frappe.msgprint() sekali untuk setiap baris ("Item Price updated
        # for TRAVEL-PKG..."). Mesej ni TIDAK BERBAHAYA (bukan error), tapi
        # ia bocor masuk response API sebagai _server_messages, dan boleh
        # disalah anggap sebagai error oleh sebarang caller yang tak teliti
        # (rujuk fix di public/js/booking.js apiCall()). Kita redakan
        # sepenuhnya di sini — simpan panjang frappe.message_log SEBELUM,
        # pangkas balik ke panjang asal SELEPAS — supaya msgprint yang
        # timbul dalam window insert/submit ni tak sampai ke response,
        # tanpa ganggu logik ERPNext sendiri (Item Price tetap dikemaskini
        # macam biasa, cuma notifikasi visualnya yang disekat).
        _msg_log_len_before = len(frappe.message_log)

        so = frappe.get_doc(so_payload)
        so.insert(ignore_permissions=True)

        # FASA A (G1): jadual bayaran deposit/baki — baris dibina SELEPAS
        # insert (grand_total hanya muktamad selepas kira cukai/diskaun B2B)
        # tetapi SEBELUM submit (PaymentScheduleService ERPNext menghormati
        # baris sedia ada — ia hanya bina bila jadual kosong; validate jumlah
        # baris == grand_total dipenuhi oleh _compute_schedule_rows).
        # Due date baki berpaut tarikh berlepas TGD (departure − N hari) —
        # sesuatu yang Payment Terms Template ERPNext TIDAK dapat models
        # (termanya berpaut tarikh invois, bukan tarikh acara).
        # deposit_pct=0 (settings & offer) → baris kosong → SO kekal
        # kelakuan lama (single immediate row auto ERPNext).
        try:
            _deposit_pct, _final_days = _effective_payment_terms(
                package_offer if use_new_structure else None)
            _sched = _compute_schedule_rows(
                so.grand_total, _deposit_pct, _final_days,
                td.departure_date, so.transaction_date)
            if _sched:
                # Kosongkan baris immediate auto-ERPNext dari insert()
                # validate (set_payment_schedule bina 1 baris penuh bila
                # jadual kosong + tiada template) — kalau tidak, jumlah
                # baris jadi 2× grand_total dan submit ditolak.
                so.payment_schedule = []
                for _row in _sched:
                    so.append("payment_schedule", _row)
        except Exception as e:
            # Jadual ialah nilai tambah, bukan gate — kegagalan bina jadual
            # TIDAK patut gagalkan booking (SO submit terus tanpa jadual,
            # kelakuan pra-Fasa A). Log untuk semakan.
            frappe.log_error(
                title="SO Payment Schedule Build Error",
                message="Failed to build payment schedule for SO " +
                        str(so.name) + ": " + str(e),
            )

        so.flags.ignore_permissions = True
        so.submit()

        del frappe.message_log[_msg_log_len_before:]
    finally:
        frappe.local.session.user = _original_user

    # Guna grand_total SEBENAR dari SO (selepas additional discount, jika ada)
    # supaya deposit/full-payment dikira dari jumlah yang betul-betul perlu
    # dibayar. "Disable Rounded Total" kini global (Selling Settings) — SO
    # ni (dan semua SO lain dalam app) tak lagi ada rounded_total berlainan
    # dari grand_total, jadi guna grand_total terus tanpa fallback.
    grand_total = float(so.grand_total or 0)

    # NET PAYABLE — gross SO ditolak diskaun order-level (voucher/referral)
    # yang kini diserap sebagai PE deduction, BUKAN ditolak pada SO (SO
    # kekal GROSS). Semua pengiraan jumlah BAYARAN customer (deposit/full/
    # cashback base) kekal atas nilai NET ini — sama math yang customer
    # nampak di wizard.
    net_total = round(grand_total - voucher_discount - referral_discount, 2)

    # ══════════════════════════════════════════════
    # SECURITY FIX (v2): Deposit calc server-side sahaja
    # amount_paid dari client DIABAIKAN — compute deposit dari settings
    # ══════════════════════════════════════════════
    # Fasa 1 (1c): terma deposit BERKESAN — Package Offer (override
    # komersial per-departure) → Travel Settings (global), SELARI jadual
    # SO yang dibina _compute_schedule_rows. Sebelum ini caj pertama
    # sentiasa peratusan GLOBAL walaupun jadual SO offer menyatakan
    # peratusan berbeza — deposit ditcaj tidak sepadan dengan jadual.
    deposit_percent, final_payment_days = _effective_payment_terms(package_offer)
    std_deposit    = round(net_total * (deposit_percent / 100), 2)
    online_min = float(getattr(settings, "online_payment_min_amount", 0) or 0)

    # Online Payment mustahil bila jumlah penuh trip sendiri < min gateway
    # (mustahil caj Stripe mencukupi walau bayar full) — reject awal, elak
    # booking dicipta dengan kaedah yang tak boleh dibayar.
    if payment_method == "Online Payment" and online_min and net_total < online_min:
        frappe.throw(
            _("Online payment requires a minimum total of {0}. Please choose Manual Transfer or Held Booking.").format(
                frappe.utils.fmt_currency(online_min, currency=so.currency or "MYR")
            ),
            title="Below Online Payment Minimum"
        )

    # Ignore client-supplied amount_paid — compute server-side based on payment_type
    if payment_type == "Deposit":
        # Fasa 1 (1d): tetingkap final payment — booking DALAM N hari
        # sebelum berlepas mesti bayar PENUH serta-merta (selari
        # _compute_schedule_rows yang melipat jadual SO kepada satu baris
        # Full Payment). Sebelum ini checkout masih terima deposit sahaja
        # walaupun jadual SO offer sudah menyatakan full payment.
        deposit_amount = _deposit_or_full(
            deposit_percent, final_payment_days,
            td.departure_date, net_total)
        # Online Payment: Stripe ada min charge per currency — bila jumlah
        # (deposit / full) lebih rendah dari min gateway, angkat ke min
        # gateway (di-cap pada net payable) supaya caj Stripe mencukupi dan
        # guard di create_payment_intent tak reject.
        if payment_method == "Online Payment" and online_min and deposit_amount < online_min:
            deposit_amount = min(online_min, net_total)
    else:
        deposit_amount = net_total  # Full Payment

    # Validate: deposit mesti antara min_deposit dan net payable
    if deposit_amount < std_deposit and abs(deposit_amount - net_total) > 0.01:
        frappe.throw(
            _("Minimum deposit is {0}% ({1}) of total ({2}).").format(
                deposit_percent,
                frappe.utils.fmt_currency(std_deposit),
                frappe.utils.fmt_currency(net_total)
            ),
            title="Invalid Payment Amount"
        )

    # CASHBACK Manual Transfer — deposit_amount ialah bahagian NET yang
    # dibetulkan (sebelum diskaun order-level & cashback diangkat ke GROSS
    # dalam PE). Cash sebenar yang customer transfer = net DITOLAK cashback;
    # bahagian cashback + diskaun voucher/referral masuk Payment Entry
    # sebagai DEDUCTION ke akaun Marketing Expenses company (received +
    # deductions = allocated → PE seimbang).
    cashback_pe_amount = 0
    if cashback_percent > 0:
        cashback_pe_amount = round(deposit_amount * (cashback_percent / 100), 2)
    cash_due = round(deposit_amount - cashback_pe_amount, 2)
    # Bahagian GROSS SO untuk allocation PE manual = net deposit DITAMBAH
    # semula diskaun order-level yang diserap pada PE ni (di-cap ke gross SO
    # — kes edge: diskaun melebihi net deposit).
    gross_allocated_pe = round(min(
        grand_total,
        deposit_amount + voucher_discount + referral_discount,
    ), 2)

    # Semua booking mula sebagai "Pending" (belum bayar langsung). Status
    # auto-tukar ke "Accepted" SEBAIK BAYARAN MELAMPAUI DEPOSIT MINIMA
    # (paid >= deposit % × total — rujuk _recompute_booking_status()). Reservation TIDAK
    # dicipta di sini — dicipta bila payment_status jadi "Paid" (melalui
    # hook Payment Entry). Flight & stateroom di-assign admin secara manual
    # kemudian (isian tu yang trigger status "Processing").
    # Tarikh ringkas untuk kiraan snapshot total_days/night di payload.
    _dep = (offer_row.departure_date if offer_mode else td.departure_date)
    _ret = (offer_row.return_date if offer_mode else td.return_date)
    departure_d, return_d = _dep, _ret

    booking = frappe.get_doc({
        "doctype":        "Booking",
        "trip_date":      trip_group_date,
        "trip_package":   trip_package,
        # Sambungan penuh Booking → Trip (link + tajuk paparan). Dahulu
        # hanya diisi oleh kod versi lama — booking struktur baharu (F5
        # offer-mode) kekal kosong, jadual Booking "tak connected" pada
        # Desk. td.trip sah kedua-dua mod (offer-mode resolve dari Travel
        # Date — satu sumber kebenaran).
        "trip_name":      td.trip,
        "trip_title":     trip_name,
        # ── SNAPSHOT OPERASIONAL (dahulu fetch_from TGD/Trip Package —
        # medan legasi kini deprecated/disorok, jadi nilai di-stamp
        # eksplisit di sini supaya booking baharu kedua-dua mod sentiasa
        # lengkap & tak bergantung pada fetch rantaian legasi).
        # offer-mode: terus daripada OFFER (satu sumber kebenaran tarikh/
        # sailing — synced Travel Date.sync_to_offers). legacy: TGD.
        "departure_date": (offer_row.departure_date if offer_mode else td.departure_date),
        "return_date":    (offer_row.return_date if offer_mode else td.return_date),
        "is_a_cruise_trip": bool(_trip.is_a_cruise_trip),
        # is_cruise_only: TGD satu-satunya sumber (Travel Date/offer tiada
        # medan ni) — offer-mode guna TGD ANCHOR (trip_group_date telah
        # dinormalisasi kepada anchor warisan di atas).
        "is_cruise_only": bool(frappe.db.get_value(
            "Trip Group Date", trip_group_date, "is_cruise_only") or 0),
        "cruise_start":   (offer_row.sailing_start if offer_mode else td.sailing_start),
        "cruise_end":     (offer_row.sailing_end if offer_mode else td.sailing_end),
        "package_type":   (offer_row.offer_name if offer_mode else
                           (frappe.db.get_value("Trip Package", trip_package,
                                                "package_type") if trip_package else "")),
        # total_days/night dikira daripada tarikh (tahan terhadap medan
        # sumber kosong) — hari termasuk hari kedua-dua belah, malam
        # = beza tarikh.
        "total_days":     ((frappe.utils.date_diff(return_d, departure_d) + 1)
                           if (return_d and departure_d) else 0),
        "total_night":    (frappe.utils.date_diff(return_d, departure_d)
                           if (return_d and departure_d) else 0),
        "customer":       customer_name,
        "status":         "Pending",
        "payment_status": "Pending",
        "booking_number": _generate_booking_number(),
        "booked_pax":     incoming_pax,
        # Company pengeluar SO utama (dari paksi currency — currency native
        # pakej menentukan company). Snapshot untuk filter/reporting; SO
        # tetap sumber kebenaran accounting.
        "company":        so_company,
        # PENTING: attribution affiliate (untuk commission) TAK bergantung
        # pada referral_discount > 0 — sales_partner dah sah (atau None)
        # ditentukan di atas terus dari validate_affiliate_code(), jadi
        # guna terus di sini tanpa syarat tambahan.
        "affiliate":            sales_partner,
        "pre_discount_total":   pre_discount_total,
        # SNAPSHOT promosi Travel Price Rule (price slash) — jumlah jimat
        # (retail − net) + senarai rule yang menang. SO sendiri dibina atas
        # harga promo (net), jadi diskaun ini TIDAK diserap sebagai Payment
        # Entry deduction (beza daripada voucher/referral di bawah).
        "price_rule_discount":  round(price_rule_discount or 0, 2),
        "applied_price_rules":  _price_rules_json(applied_price_info, rule_ctx),
        # SNAPSHOT diskaun order-level — sumber kebenaran untuk semua
        # pencipta Payment Entry (wizard manual, portal, Stripe settlement)
        # menyerap diskaun sebagai deduction ke akaun Marketing Expenses,
        # sementara SO kekal GROSS (rujuk so_helpers.
        # _get_booking_discount_snapshot()). Nilai dah dikira di awal —
        # sebelum SO wujud — jadi selamat ditulis terus di sini. Kelayakan
        # cashback pula TIDAK di-snapshot di sini — ia dibaca semasa
        # bayaran daripada checkout_method + Travel Settings semasa
        # (benefit transaksional, rujuk _get_booking_discount_snapshot()).
        "voucher_discount":     round(voucher_discount or 0, 2),
        "referral_discount":    round(referral_discount or 0, 2),
        # Kaedah bayaran semasa checkout — di-set SEKALI (set_only_once)
        # dan menentukan kelayakan cashback Manual Transfer semasa
        # bayaran baki dibuat kemudian.
        "checkout_method":      checkout_method,
        # FASA A (G2): tarikh akhir HOLD untuk "Held Booking" (Pay Later) —
        # industri cruise: courtesy hold 24-72 jam, tamat tempoh = option
        # ditarik (job harian expire_held_bookings cancel booking + pulang
        # kuota offer). Kosong untuk kaedah lain / ciri dimatikan
        # (hold_expiry_hours=0). Boleh dilanjutkan admin di Desk.
        "hold_expires_on": (
            add_to_date(now_datetime(), hours=cint(
                frappe.db.get_single_value("Travel Settings", "hold_expiry_hours")
            )) if (checkout_method == "Held Booking" and cint(
                frappe.db.get_single_value("Travel Settings", "hold_expiry_hours")
            ) > 0) else None
        ),
        # SNAPSHOT email & phone pada masa booking dicipta — SENGAJA bukan
        # field virtual/live (beza dari property get_cust_phone yang
        # live-compute dari Contact). Nilai diambil TERUS dari borang
        # billing wizard (phone di-validate frontend sebelum step 3, jadi
        # sentiasa ada) — salinan sejarah/audit trail masa booking dibuat,
        # bukan rujukan "terkini" kalau customer kemudian tukar Contact.
        "cust_email":           email,
        "get_cust_booking_phone": standardize_phone_to_hyphen(billing.get("phone")),
        # SNAPSHOT alamat billing (street/city/postcode/state/country) —
        # salinan sejarah masa booking dicipta, corak sama dengan cust_email
        # di atas: booking tidak berubah bila admin/edit alamat Customer
        # kemudian. Nilai sudah di-trim & divalidate wajib di awal fungsi.
        # Alamat operasional (invois/SO) kekal pada doctype Address yang
        # di-link ke Customer (rujuk _upsert_customer_billing_address()).
        "cust_address_line1":   billing.get("address_line1"),
        "cust_city":            billing.get("city"),
        "cust_postcode":        billing.get("postcode"),
        "cust_state":           billing.get("state"),
        "cust_country":         billing.get("country"),
        # SNAPSHOT jumlah yang perlu dibayar SEMASA booking dicipta — nilai
        # yang sama dipulangkan wizard ("amount_due"): deposit (atau full
        # payment, atau cash selepas cashback untuk Manual Transfer).
        # Property virtual Booking tak boleh derive nilai ni (payment_type
        # Deposit/Full tidak disimpan pada Booking), jadi ia disimpan sebagai
        # salinan sejarah masa checkout (corak sama cust_email/
        # pre_discount_total) — dipapar notifikasi Telegram "NEW TRIP
        # BOOKING" & memudahkan rujukan Desk/laporan.
        "payment_due_amount":   round(cash_due or 0, 2),
        # Modul booking-channel (fasa 1): rekod SIAPA/SALURAN mana booking
        # ni dibuat. booking_channel "Direct" untuk customer sendiri;
        # "Staff"/"Affiliate" bila checkbox on-behalf aktif DAN session
        # user mempunyai role yang layak (booking_actor di atas). booked_by
        # sentiasa merakam session user ter-authenticate (audit trail),
        # kosong untuk Guest.
        "booking_channel":      (booking_actor["channel"] if booking_actor else "Direct"),
        "booked_by":            session_user,
        # SALURAN B2B: partner yang dibilkan + end-customer pemilik akses
        # portal. Kosong (None) untuk saluran Direct/Staff/Affiliate —
        # behavior lama tidak berubah.
        "b2b_partner":          (booking_actor["partner"] if is_b2b else None),
        "end_customer":         end_customer_name,
        # ── T&C + pesanan customer (snapshot persetujuan masa checkout) ──
        # Nilai telah disahkan melalui gate di atas: bila dokumen dipilih di
        # Travel Website (per-vertikal), terms_accepted WAJIB true dan
        # terms_reference WAJIB padan dokumen tu — jadi rekod di bawah
        # sentiasa konsisten. Link ke DOKUMEN T&C (bukan salinan teks)
        # supaya audit boleh rujuk dokumen tepat yang dipaparkan semasa
        # customer tick; lihat disiplin versi di Travel Website →
        # section "Booking Terms & Conditions".
        "terms_accepted":       1 if (active_terms and terms_accepted) else 0,
        "terms_reference":      (active_terms.name if (active_terms and terms_accepted) else None),
        "terms_accepted_at":    (frappe.utils.now_datetime() if (active_terms and terms_accepted) else None),
        "customer_message":     (customer_message or None),
    })
    booking.insert(ignore_permissions=True)

    # ── PIC DALAMAN CUSTOMER (first-writer-wins) ──
    # Sales Person pertama yang berjaya meng-attribute booking ni menjadi
    # pemilik akaun Customer di ERPNext (custom_sales_person) — prestasi
    # jualan boleh dibaca terus dari profil Customer, bukan sekadar SO/SI.
    # TIDAK menindan nilai sedia ada (customer sedia ada milik salesperson
    # lain kekal) — admin boleh ubah manual di Desk / tm_customer.
    # Feature-detect macam rc_display_currency — selamat bila field belum
    # di-migrate.
    if (sp_list and customer_name
            and frappe.get_meta("Customer").has_field("custom_sales_person")
            and not frappe.db.get_value("Customer", customer_name,
                                        "custom_sales_person")):
        frappe.db.set_value("Customer", customer_name, "custom_sales_person",
                            sp_list[0], update_modified=False)

    # SO utama didaftarkan pada REGISTRI Booking.sales_orders ([Nov 2026]
    # menggantikan Sales Order.custom_booking — arah rujukan dibalikkan:
    # Booking memiliki senarai SO-nya; SO bebas daripada link ke Booking).
    # SO dicipta SEBELUM Booking wujud, jadi baru boleh didaftarkan sekarang
    # selepas booking.name ada.
    # PENTING: registri MESTI ditulis SEBELUM _ensure_portal_user() di bawah —
    # fungsi tu frappe.db.commit() (cipta User baru), jadi jika langkah lewat
    # gagal & rollback (cth Payment Entry), booking yang dah ter-commit kerana
    # commit separa tu akan kekal TANPA SO berdaftar (booking yatim,
    # order_summary/total_amount jadi kosong). Dengan urutan ni, link tersimpan
    # dalam commit separa yang sama.
    _link_booking_sales_order(booking.name, so.name, "Main Booking")

    # ── FASA 0 (booking-centric): baris Booking Item per traveller ──
    # Ditulis dalam transaksi yang sama dengan booking.insert() (commit
    # pertama selepas ini ialah _ensure_portal_user di bawah). Link
    # room_category tervalidasi DI SINI — masalah data (kategori direname
    # terus di DB) gagal lebih awal & jelas semasa confirm, bukan senyap
    # semasa aktivasi reservation (rujuk guard _activate_booking).
    _write_booking_items(booking.name, so.name, item_specs, so_currency)

    # Portal access — cipta User serentak dengan Booking (bukan lazy-created
    # bila customer minta login link). Kalau email ni dah ada User (returning
    # customer), tak buat apa-apa — reuse User sedia ada. B2B: User portal
    # diambil dari nama END CUSTOMER (bukan partner — partner tiada akaun
    # portal traveller; mereka guna akaun sendiri yang dikonfigur dalam
    # Travel B2B Partner User).
    is_new_user = _ensure_portal_user(email, end_customer_name or customer_name)
    if is_new_user:
        # Emel "Set Your Password" BERASINGAN, dihantar SEKALI SAHAJA di
        # sini — tak kira payment method atau status booking pertama
        # customer (Pending/Accepted/dsb). Lebih mudah & selamat dari
        # cuba sertakan pautan ni ke dalam emel status pertama (yang mana
        # laluan trigger emel status pertama berbeza-beza ikut payment
        # method/hasil bayaran — mudah tersasar, rujuk sejarah bug).
        full_name  = billing.get("full_name") or "Customer"
        first_name = full_name.split()[0] if full_name else "Customer"
        _send_set_password_email(email, first_name)

    res_created = 0  # dicipta bila Confirmed (hook Payment Entry)

    if voucher_code and voucher_discount > 0:
        # PENTING: 'voucher_usage' TIDAK disimpan pada Booking — field ni
        # dah dibuang dari schema Booking (rujukan cepat lama, sebelum
        # Voucher Usage jadi doctype standalone). Rekod Voucher Usage
        # sebenar masih wujud (dicipta oleh _use_voucher() di bawah,
        # dikesan semula melalui filter {"booking": booking_name} bila
        # perlu — rujuk _release_voucher_for_booking()) — cuma Booking
        # sendiri tak simpan Link terus ke rekod tu lagi.
        used_voucher_name, _used_voucher_usage_name = _use_voucher(
            voucher_code, customer_name, booking.name, voucher_discount
        )
        if used_voucher_name:
            frappe.db.set_value("Booking", booking.name, {"voucher": used_voucher_name})

    # Online Payment → jana Stripe payment URL (bayar ikut payment_type: deposit/full)
    # PENTING: emel "Pending" TIDAK dihantar di sini untuk Online Payment.
    # Kalau bayaran berjaya serta-merta, webhook terus hantar emel "Accepted"
    # (lompat terus, elak customer dapat 2 emel berturut-turut untuk satu
    # tindakan). Emel "Pending" untuk Online Payment hanya dihantar oleh:
    #   (a) webhook payment_intent.payment_failed (Stripe confirm gagal), atau
    #   (b) checkout.html punya timeout 5 minit (customer tak siapkan bayaran)
    # — kedua-dua di stripe_checkout.py, guna _send_status_email() yang sama.
    payment_url = ""
    payment_error = None
    if payment_method == "Online Payment":
        # Caj Stripe atas NET payable (SO gross, diskaun diserap kemudian
        # oleh _create_discount_settlement_entry() lewat webhook).
        pay_amount = deposit_amount if payment_type == "Deposit" else net_total
        payment_url, payment_error = _create_payment_url(
            customer_name = customer_name,
            so_name       = so.name,
            amount        = pay_amount,
            booking_number = booking.booking_number,
        )
    elif payment_method == "Manual Transfer" and receipt and cash_due > 0:
        # PE manual: cash = net deposit tolak cashback; bahagian GROSS SO
        # yang diallocate = cash + cashback + diskaun order-level — beza tu
        # masuk sebagai baris deduction ke akaun Marketing Expenses.
        # cash_due <= 0 (diskaun meliputi keseluruhan deposit): tiada cash
        # untuk ditransfer — PE dig_SKIP; diskaun kekal untuk diserap pada
        # bayaran seterusnya melalui portal.
        _create_manual_payment_entry(
            so_name       = so.name,
            customer_name = customer_name,
            amount        = cash_due,
            receipt_data  = receipt,
            label         = "receipt-" + booking.booking_number,
            bank_transfer_ref = bank_transfer_ref,
            payment_date  = bank_transfer_date,
            note          = bank_transfer_note,
            cashback_percent  = cashback_percent,
            allocated_amount  = gross_allocated_pe,
            discount_components = [
                ("Voucher " + voucher_code, voucher_discount),
                ("Referral " + (affiliate_code or ""), referral_discount),
            ] if (voucher_discount > 0 or referral_discount > 0) else None,
        )
    elif payment_method == "Pay Later":
        # Tiada bayaran cuba dibuat sekarang — SO + Booking dah cipta
        # (grand_total penuh, advance_paid=0) macam biasa di atas, cuma
        # SKIP terus penciptaan Payment Entry/Stripe URL. Customer bayar
        # KEMUDIAN melalui portal (mekanisme sedia ada — tab Payment &
        # Invoice, "Pay Now" — tiada perubahan diperlukan di situ).
        # Booking Reservation TIDAK dicipta serta-merta (rujuk
        # _recompute_booking_status(): trigger bergantung payment_status
        # mula ada bayaran — kekal begitu, keputusan sengaja).
        pass

    frappe.db.commit()

    # ── WIZARD ADDONS (Step 2 /booknow) ──────────────────────────────────
    # Order addon (Booking Addon + SO addon + baris) dicipta SELEPAS
    # booking utama & pembayaran utama settle, dalam currency SO utama
    # (company paksi currency yang sama). Kegagalan di sini TIDAK BOLEH
    # gugurkan booking yang dah berjaya — rollback transaksi addon sahaja
    # (booking utama dah commit di atas), log, dan maklum kepada customer
    # melalui addons_error (paparan warning di skrin confirmation wizard).
    #
    # Kaedah bayaran:
    #   Manual Transfer → PE DRAFT atas resit/ref yang SAMA (admin verify
    #                     kedua-dua PE sekali); Pay Later / Online → SO
    #                     addon kekal Pending, boleh dibayar kemudian
    #                     melalui portal (sesi Stripe hanya tutup SO utama
    #                     — lipat addon ke dalam sesi sama akan
    #                     over-allocate SO utama & rosak rekonsiliasi
    #                     webhook).
    if use_new_structure:
        # F5: stamp rujukan struktur baharu + tolak stok Offer Inventory
        # [Nov 2026] tiada lagi tolak stok Offer Inventory / snapshot —
        # kapasitas = kolam cabin_rates schedule (occupancy dikira semula
        # daripada Booking Reservation oleh hooks sync_cabin_availability;
        # cancel mengosongkan kuota automatik melalui kiraan semula).
        # DIPINDAH SEBELUM blok addon — Booking Addon.package_offer
        # fetch dari Booking.package_offer semasa insert; tanpa stamp awal
        # order addon wizard akan tercatat tanpa identiti offer.
        frappe.db.set_value("Booking", booking.name, {
            "travel_package": travel_package,
            "package_offer": package_offer,
            # Link terus ke Travel Date struktur baharu (offer-mode).
            # Booking.offer → offer.travel_date melalui medan ni — tak
            # perlu lompat shadow TGD (trip_date) untuk rujukan tarikh.
            "travel_date": (offer_identity.travel_date if offer_mode else None),
        })

    addons_created = False
    addon_order_name = None
    addon_total = 0.0
    addons_error = ""
    if addons:
        if is_b2b:
            # Selari gate portal (_price_hidden_for): SO addon dibilkan
            # kepada Customer partner — end-customer B2B tidak boleh
            # menempah addon sendiri.
            addons_error = ("Add-ons for this booking are managed by your "
                            "travel agent. Please contact your agent to add extras.")
        else:
            try:
                from travel_booking.api.addon_manager import (
                    _validate_addon_lines, _create_addon_order,
                )
                # Konteks offer untuk scoping addon (RECONDITION Nov 2026):
                # Booking.package_offer sebenar baru di-stamp di PENGHUJUNG
                # confirm_booking (selepas blok ni), jadi salinan dict
                # diperkaya dengan offer semasa supaya
                # _booking_offer_context() nampak identiti offer pada
                # laluan struktur baharu — terutama offer identiti-sendiri
                # (tiada provenance warisan untuk fallback).
                _addon_ctx = frappe._dict(booking.as_dict())
                if package_offer:
                    _addon_ctx.package_offer = package_offer
                if travel_package:
                    _addon_ctx.travel_package = travel_package
                _validated_addon_lines = _validate_addon_lines(
                    _addon_ctx, addons, so_currency, eligible_pax=_eligible_pax,
                )
                if _validated_addon_lines:
                    _addon_result = _create_addon_order(
                        _addon_ctx, _validated_addon_lines,
                        payment_method=payment_method,
                        receipt=receipt,
                        bank_transfer_ref=bank_transfer_ref,
                    )
                    addons_created = True
                    addon_order_name = _addon_result.get("addon_order")
                    addon_total = float(_addon_result.get("grand_total") or 0)
            except Exception as _addon_err:
                # Order + SO utama sudah commit — rollback hanya buang
                # kerja separuh siap order addon (jika ada).
                frappe.db.rollback()
                addons_error = str(_addon_err) or "Add-on order could not be created."
                frappe.log_error(
                    title="Wizard Addon Order Failed",
                    message=("Booking " + str(booking.name) + " (booking_number " +
                             str(booking.booking_number) + "): " + str(_addon_err)),
                )

    # Telegram "NEW TRIP BOOKING" — trigger EKSPLISIT di sini, BUKAN event
    # after_insert standard. Punca: SO utama dicipta DAHULU tanpa pautan
    # (booking.name belum wujud masa tu), dan pendaftaran SO pada registri
    # Booking.sales_orders hanya berlaku SELEPAS booking.insert() selesai —
    # jadi hook after_insert (yang berlaku DALAM insert()) terbakar ketika
    # order_summary/total_amount (property yang resolve SO melalui registri)
    # masih kosong/0, dan notifikasi terhantar data tak
    # lengkap. Notifikasi dikonfigur dengan event Method =
    # "booking_created" supaya hook standard tak fire; ia hanya fire di
    # sini — selepas registri ditulis & SEMUA transaksi committed
    # (stripe URL / PE manual / voucher), jadi booking yang gagal di
    # langkah lewat tak sempat diumumkan.
    try:
        from erpnext_telegram_integration.erpnext_telegram_integration.doctype.telegram_notification.telegram_notification import (
            run_telegram_notifications,
        )
        run_telegram_notifications(
            frappe.get_doc("Booking", booking.name), "booking_created"
        )
    except Exception:
        # Notifikasi TIDAK boleh gagalkan booking yang dah berjaya — log
        # sahaja untuk semakan admin.
        frappe.log_error(
            frappe.get_traceback(), "Telegram NEW TRIP BOOKING trigger failed"
        )

    if payment_method in ("Manual Transfer", "Pay Later"):
        # Manual Transfer — booking betul-betul "Pending" (menunggu admin
        # verify resit). Pay Later — booking "Pending" sebab memang belum
        # ada bayaran langsung. Kedua-dua kongsi mesej/template EMAIL yang
        # sama ("Booking Pending") — keputusan sengaja, elak template
        # baharu buat masa ni. (Wizard memaksa upload resit untuk Manual
        # Transfer sebelum submit, tapi check ni tak bergantung pada
        # 'receipt' supaya tetap selamat kalau dipanggil terus via API.)
        _send_status_email(booking.name, "Pending",
                           email_override=billing.get("email", ""))

    # NOTE: stamp travel_package/package_offer (use_new_structure) dibuat
    # lebih awal — sebelum blok WIZARD ADDONS — supaya Booking Addon yang
    # dicipta membawa identiti offer dari mula (field package_offer pada
    # Booking Addon fetch dari Booking.package_offer semasa insert).

    return {
        "success":        True,
        "booking":        booking.name,
        "booking_number": booking.booking_number,
        "sales_order":    so.name,
        "grand_total":    grand_total,
        "net_total":      net_total,
        "amount_due":     cash_due,
        "reservations_created": res_created,
        "booking_status": booking.status,
        "payment_status": _compute_payment_status(0, grand_total),
        "advance_paid":   0,
        "payment_type":   payment_type,
        "payment_method": payment_method,
        "payment_url":    payment_url,
        "payment_setup_failed": bool(payment_error),
        "payment_error":  payment_error,
        "cashback_percent": cashback_percent,
        "cashback_amount":  round(net_total * (cashback_percent / 100), 2) if cashback_percent > 0 else 0,
        "voucher_discount":  round(voucher_discount, 2),
        "referral_discount": round(referral_discount, 2),
        # ── Wizard addons (Step 2 /booknow) ── addons_created=True bila
        # order addon berjaya dicipta bersama booking; addons_error
        # diisi (dan addons_created=False) bila order gagal — booking
        # utama KEKAL sah, wizard papar warning + pautan portal.
        "addons_created":    addons_created,
        "addon_order":       addon_order_name,
        "addon_total":       round(addon_total, 2),
        "addons_error":      addons_error,
    }


# ══════════════════════════════════════════════
# STATUS ENGINE
# ══════════════════════════════════════════════

# Status bayaran refund — dikekalkan walaupun booking Cancelled/Abandoned
# (cermin Booking.REFUND_PAYMENT_STATES doctype controller).
_REFUND_PAYMENT_STATES = ("Request Refund", "Pending Refund", "Refunded")


def _recompute_booking_status(so_name, exclude_current=False, fire_flows=True):
    """Kira semula field STORED booking (payment_status, prog_payment,
    pre_discount_total, booked_pax) dari GABUNGAN SEMUA SO yang berkaitan
    booking (SO utama + SO addon seperti excursion/servis tambahan yang admin
    create berasingan, didaftarkan pada registri Booking.sales_orders).

    Dipanggil dari hook Payment Entry (submit/cancel) DAN hook Sales Order
    (on_update/on_update_after_submit/on_cancel/on_trash — rujuk
    on_sales_order_change()) supaya snapshot booking sentiasa selari dengan
    SO — walaupun admin edit SO terus di Desk selepas booking dicipta
    (ubah pax/rate, tambah item, cancel, dsb).

    Semantik pre_discount_total (live-sync): jumlah GROSS semua SO —
    grand_total + additional discount SO (harga runcit sebelum diskaun
    B2B yang dibawa pada SO itu sendiri). Diskaun voucher/referral TIDAK
    ditolak di sini kerana model baharu SO kekal GROSS (diskaun diserap
    sebagai PE deduction) — jadi untuk booking runcit biasa
    pre_discount_total == jumlah grand_total (sama dengan total_amount);
    hanya B2B yang berbeza (grand_total = net). Ini kekal makna asal
    snapshot (harga runcit → margin partner = pre_discount_total − net)
    tetapi tak lagi stale bila SO diedit.

    PENTING (flow status baharu):
    - "Pending" -> "Accepted": auto, SEBAIK BAYARAN MELAMPAUI DEPOSIT
      MINIMA (paid >= deposit % × total — offer → fallback Travel
      Settings; deposit 0% → bayaran pertama memadai). Booking baru mula
      sebagai "Pending"; bayaran kecil BAWAH deposit kekal Pending.
    - "Accepted" -> "Processing"/"Confirmed": TIDAK berlaku di sini —
      peralihan ni kini MANUAL sepenuhnya (admin pilih terus value baharu
      di field status Booking di Desk; rujuk on_booking_update()).
    - "Cancelled" tetap sticky (status di-skip, tapi payment_status tetap
      dikemaskini supaya rekod bayaran refund/partial kekal tepat).

    'exclude_current': set True bila dipanggil dari event on_cancel/on_trash
    SO — semasa event tu berjalan, row SO dalam DB masih berdocstatus 1
    (on_cancel) atau masih wujud (on_trash), jadi _get_all_booking_sales_orders()
    masih akan memasukkannya; buang secara eksplisit supaya agregat tak
    mengira SO yang sedang dibatalkan/dipadam.

    'fire_flows': False = KIRA & TULIS field snapshot SAHAJA — skip semua
    aliran sampingan (email status, activation reservation, auto-invoice,
    refresh Booking Addon, activation share traveller). Untuk patch
    migration/skrip resync bulk supaya data betul TANPA hantar email ke
    customer atau cipta dokumen perakaunan secara senyap. Default True
    (behavior hook runtime).
    """
    booking_name = _resolve_booking_from_so(so_name)
    if not booking_name:
        return

    all_so_names = _get_all_booking_sales_orders(booking_name)
    if exclude_current and so_name in all_so_names:
        all_so_names = [n for n in all_so_names if n != so_name]
    if not all_so_names:
        if exclude_current:
            # Semua SO booking dah dibatalkan/dipadam — kosongkan snapshot
            # supaya booking tak kekal baki/total/pax palsu. (Tiada SO untuk
            # activation/auto-invoice — berhenti di sini.) Payment status
            # ikut syarat 4 — 'Canceled' bila booking Cancelled/Abandoned.
            _st = frappe.db.get_value("Booking", booking_name, "status")
            frappe.db.set_value("Booking", booking_name, {
                "pre_discount_total": 0,
                "prog_payment": 0,
                "payment_status": "Canceled" if _st in ("Cancelled", "Abandoned")
                    else "Pending",
                "booked_pax": 0,
            })
        return

    # NOTA: "Disable Rounded Total" kini global (Selling Settings) — semua
    # SO berkaitan booking tak lagi ada rounded_total berlainan dari
    # grand_total, jadi standardize ke grand_total sahaja.
    total = 0
    paid  = 0
    gross = 0
    for name in all_so_names:
        so = frappe.db.get_value(
            "Sales Order", name,
            ["grand_total", "advance_paid", "apply_discount_on", "discount_amount"],
            as_dict=True)
        if so:
            grand = float(so.grand_total or 0)
            total += grand
            paid  += so.advance_paid or 0
            # Additional discount standard ERPNext pada SO (laluan B2B /
            # edit admin) — kembalikan untuk dapat harga gross runcit.
            if so.apply_discount_on and float(so.discount_amount or 0):
                grand += float(so.discount_amount)
            gross += grand

    new_payment_status = _compute_payment_status(paid, total)

    # Syarat 4 — booking Cancelled/Abandoned → payment_status 'Canceled'
    # (kecuali aliran refund sedang berjalan — Request Refund/Pending
    # Refund/Refunded dikekalkan kerana maklumat refund lebih spesifik).
    # Syarat 1-3 di atas kekal dikira supaya rekod bayaran kekal tepat.
    booking_status, cur_pay_status = frappe.db.get_value(
        "Booking", booking_name, ["status", "payment_status"]) or (None, None)
    if booking_status in ("Cancelled", "Abandoned") and (
            cur_pay_status or "Pending") not in _REFUND_PAYMENT_STATES:
        new_payment_status = "Canceled"

    # pre_discount_total di-sync di sini (bukan dikira on-the-fly) kerana
    # field STORED — dipakai laporan & kiraan komisen affiliate. Tanpa sync
    # ni, snapshot masa booking dicipta kekal stale bila SO diedit (punca
    # paparan Booking vs Sales Order tak sepadan).
    b = frappe.db.get_value(
        "Booking", booking_name,
        ["name", "status", "payment_status", "prog_payment", "pre_discount_total",
         "booked_pax"],
        as_dict=True)
    if not b:
        return

    if float(b.pre_discount_total or 0) != round(gross, 2):
        frappe.db.set_value("Booking", b.name, "pre_discount_total", round(gross, 2))

    # booked_pax — jumlah pax SEBENAR booking ni: SUM qty baris TRAVEL-PKG
    # pada SEMUA SO aktif (baris addon TRAVEL-ADDON/TRAVEL-INSURANCE tidak
    # terlibat). Sama corak pre_discount_total: field STORED yang menjadi
    # sumber gate overbooking (SUM(booked_pax) per trip date) & seat count
    # trip catalog — tanpa sync ni, edit pax pada SO (draft mahupun
    # update-after-submit) meninggalkan booked_pax stale sedangkan
    # order_summary (virtual, kira live dari SO) terus betul.
    so_pax = int(round(frappe.db.sql("""
        SELECT COALESCE(SUM(soi.qty), 0)
        FROM `tabSales Order Item` soi
        WHERE soi.parent IN %s AND soi.item_code = %s
    """, (tuple(all_so_names), TRAVEL_ITEM_CODE))[0][0] or 0))
    if int(b.booked_pax or 0) != so_pax:
        frappe.db.set_value("Booking", b.name, "booked_pax", so_pax)

    # prog_payment: peratusan kemajuan bayaran, formula (1 - (balance/total))
    # * 100 — field STORED sebenar (bukan @property macam total_amount/
    # balance_amount), jadi WAJIB ditulis eksplisit di sini setiap kali
    # payment data SO berkaitan berubah (bukan dikira on-the-fly semasa
    # baca), supaya sentiasa terkini untuk paparan List View/laporan.
    balance = max(0, total - paid)
    new_prog_payment = round((1 - (balance / total)) * 100) if total > 0 else 0

    if b.prog_payment != new_prog_payment:
        frappe.db.set_value("Booking", b.name, "prog_payment", new_prog_payment)

    # Reservation dicipta sebaik payment_status mula ada sebarang bayaran
    # (Partially Paid ATAU Paid) — bukan perlu tunggu Paid penuh. Ini
    # sepadan dengan _activate_booking() sendiri idempotent (check dulu
    # kalau Reservation dah wujud), jadi selamat panggil berulang.
    had_any_payment = b.payment_status in ("Partially Paid", "Paid")

    if b.payment_status != new_payment_status:
        frappe.db.set_value("Booking", b.name, "payment_status", new_payment_status)

    if b.status == "Cancelled":
        return  # sticky — status tak berubah walau bayaran berubah

    # Pending -> Accepted: auto, SEBAIK BAYARAN MELAMPAUI DEPOSIT MINIMA
    # (Nov 2026 — keputusan produk): transisi hanya bila jumlah dibayar
    # >= deposit % × total booking. Deposit % daripada offer booking →
    # fallback Travel Settings (SAMA sumber dengan jadual Deposit pada
    # Payment Schedule yang confirm_booking jana — jadi had status
    # sentiasa sepadan dengan "Deposit" yang customer lihat di billing).
    # Deposit % 0/tiada ditetapkan → kekal behavior lama: bayaran pertama
    # sahaja sudah memadai.
    # Email "Accepted" dihantar HANYA pada transisi sebenar (bila status
    # memang "Pending" sebelum ni) — bukan setiap kali _recompute dipanggil.
    if new_payment_status in ("Partially Paid", "Paid") and b.status == "Pending":
        deposit_pct, _final_days = _effective_payment_terms(
            frappe.db.get_value("Booking", b.name, "package_offer"))
        deposit_due = 0.0
        if deposit_pct and total > 0:
            deposit_due = min(round(total * float(deposit_pct) / 100, 2), total)
        if paid + 0.005 >= deposit_due:
            frappe.db.set_value("Booking", b.name, "status", "Accepted")
            if fire_flows:
                _send_status_email(b.name, "Accepted")

    # Reservation dicipta sebaik payment_status mula ada sebarang bayaran —
    # TIDAK bergantung pada status booking (Processing/Confirmed kini
    # ditetapkan admin secara manual, bukan auto dari sini).
    #
    # PENTING: _activate_booking dipanggil dari hook on_payment_entry_submit
    # (semasa Payment Entry submit). Jika ia throw (cth room_category lapuk,
    # rujuk _activate_booking), exception akan mengroll-back seluruh submit
    # Payment Entry → bayaran customer tak direkodkan walhal Stripe dah berjaya.
    # Tangkap exception di sini supaya bayaran SENTIASA direkodkan; reservation
    # boleh dicipta/dibaiki admin kemudian (rujuk Error Log).
    if fire_flows and new_payment_status in ("Partially Paid", "Paid") and not had_any_payment:
        try:
            _activate_booking(b.name)
        except Exception as e:
            frappe.log_error(
                title="Booking Activation Error",
                message="_activate_booking gagal untuk " + str(b.name) + " (SO " +
                str(so_name) + "): " + str(e) + ". Bayaran tetap direkodkan; "
                "reservation perlu dibuat/dibaiki manual.",
            )

    if not fire_flows:
        # Patch/skrip resync — snapshot dah ditulis, berhenti di sini
        # (tiada email/invois/dokumen sampingan).
        return

   # Auto-invoice — SENGAJA berasingan dari new_payment_status di atas.
    # new_payment_status tu peringkat BOOKING (agregat SEMUA SO berkaitan
    # booking — utama + addon). Auto-invoice pula per-SO INDEPENDENT (satu
    # SO addon settle tak tunggu SO utama settle juga, atau sebaliknya) —
    # jadi perlu check terus status bayaran SO ni SENDIRI, bukan agregat.
    _maybe_auto_invoice_so(so_name)

    # Booking Addon — kalau SO ni ialah SO addon (bukan SO cabin
    # utama), refresh payment_status/status order tu SENDIRI (per-SO,
    # BUKAN agregat booking — rujuk nota reka bentuk addon/insurance:
    # order addon yang dah fully paid tak patut nampak "belum paid" sebab
    # baki SO cabin lain belum settle). Guard frappe.db.exists() elak
    # error kalau addon feature belum di-deploy (doctype belum wujud lagi
    # semasa migration progresif).
    if frappe.db.exists("DocType", "Booking Addon"):
        addon_order_name = frappe.db.get_value("Booking Addon", {"sales_order": so_name}, "name")
        if addon_order_name:
            frappe.get_doc("Booking Addon", addon_order_name).refresh_payment_status()

    # Room sharing — traveller tambahan (rujuk api/cabin_sharing.py):
    # bila SO traveller tambahan (SO bukan primary booking + item
    # TRAVEL-PKG, didaftarkan pada registri booking sahaja) dibayar PENUH,
    # cipta slot Booking Reservation dalam cabin sasaran. Bukan SO
    # traveller tambahan → no-op. Exception ditangkap supaya Payment
    # Entry tetap direkodkan (corak sama dengan _activate_booking di atas).
    try:
        _activate_share_traveller_reservation(so_name)
    except Exception as e:
        frappe.log_error(
            title="Share Traveller Activation Error",
            message="Share traveller activation gagal untuk SO " + str(so_name) +
            ": " + str(e) + ". Bayaran tetap direkodkan; slot reservation "
            "perlu dibuat/dibaiki manual.")


# ══════════════════════════════════════════════
# CANCEL CASCADE
# ══════════════════════════════════════════════

def _cancel_booking_cascade(booking_doc):
    """Bila booking Cancelled: reservation -> Inactive, lepas voucher,
    cancel SEMUA SO berkaitan (utama + addon) yang belum bayar (kalau dah
    bayar, log utk refund manual — SO tu KEKAL, tak di-cancel). Kalau ada
    bayaran sedia ada, payment_status ditukar ke "Request Refund" supaya
    admin nampak booking ni perlukan proses refund (Pending Refund/Refunded
    ditetapkan admin secara manual selepas refund diproses melalui bank/Stripe).

    Payment Request Stripe juga di-cancel untuk setiap SO — tanpa ni,
    PR "Requested" yang ditinggalkan customer (Back dari checkout) kekal
    aktif dan boleh menghalang PR baharu untuk SO yang sama (ERPNext
    validate_payment_request_amount mengumpul SEMUA PR submitted).
    """
    for r in frappe.get_all("Booking Reservation",
                            filters={"booking": booking_doc.name, "status": ["!=", "Cancelled"]},
                            fields=["name"]):
        res = frappe.get_doc("Booking Reservation", r.name)
        # Cancelled ditetapkan EKSPLISIT (bukan compute) — status Booking
        # dalam save ni belum commit; pengiraan auto baca DB boleh tengok
        # nilai lama. apply_auto_status dalam validate() menghormatinya:
        # reservation Cancelled ialah terminal (rujuk guard terminal
        # compute_auto_status), rule #1 pun mengesahkan nilai yang sama.
        res.status = "Cancelled"
        res.save(ignore_permissions=True)

    _release_voucher_for_booking(booking_doc.name)

    total_paid = 0
    for so_name in _get_all_booking_sales_orders(booking_doc.name):
        so = frappe.db.get_value("Sales Order", so_name,
                                 ["advance_paid", "docstatus"], as_dict=True)
        if not so:
            continue
        total_paid += so.advance_paid or 0
        if (so.advance_paid or 0) <= 0 and so.docstatus == 1:
            # Cancel Payment Request Stripe untuk SO ni dahulu —
            # PR yang masih aktif menghalang pembatalan SO di ERPNext
            # (atau meninggalkan PR yatim yang mengganggu PR baharu).
            _cancel_payment_requests_for_so(so_name)
            try:
                so_doc = frappe.get_doc("Sales Order", so_name)
                so_doc.flags.ignore_permissions = True
                so_doc.cancel()
            except Exception as e:
                frappe.log_error(title="Booking Cancel", message="Cancel SO failed " + so_name + ": " + str(e))
        elif (so.advance_paid or 0) > 0:
            frappe.log_error(
                title="Booking Cancel - Refund Needed",
                message="Booking " + booking_doc.name + " cancelled but SO " + so_name +
                " has payment RM" + str(so.advance_paid) + ". Refund & cancel SO requires manual action.")

    # Booking Addon order (dicipta bersama wizard /booknow) — cancel order
    # + baris yang belum dibayar supaya kuota stok & had per-booking dikira
    # semula untuk booking pengganti (re-confirm wizard). SO addon sudah
    # di-cancel oleh loop SO di atas. Import lazily — addon_manager
    # bergantung pada modul api yang bergantung pada modul ini.
    try:
        from travel_booking.api.addon_manager import _cancel_addon_orders_for_booking
        _cancel_addon_orders_for_booking(booking_doc.name)
    except Exception as e:
        frappe.log_error(
            title="Booking Cancel - Addon Orders",
            message="Gagal cancel addon orders untuk booking " +
                    booking_doc.name + ": " + str(e),
        )

    # Booking Item (Fasa 0 booking-centric) — baris komersial per traveller
    # ditutup supaya pembaca (katalog addon, edit state) tak lagi mengira
    # booking ini. Status Cancelled = terminal untuk pembaca sedia ada.
    try:
        for item in frappe.get_all(
                "Booking Item",
                filters={"booking": booking_doc.name, "status": ["!=", "Cancelled"]},
                pluck="name"):
            frappe.db.set_value("Booking Item", item, "status", "Cancelled",
                                update_modified=False)
    except Exception as e:
        frappe.log_error(
            title="Booking Cancel - Booking Items",
            message="Gagal cancel Booking Items untuk booking " +
                    booking_doc.name + ": " + str(e),
        )

    # Permohonan pembatalan terbuka (portal) — tutup automatik: booking
    # dibatalkan melalui saluran lain (Desk / cascade ini sendiri).
    try:
        if frappe.db.exists("DocType", "Booking Cancellation Request"):
            for req_name in frappe.get_all(
                    "Booking Cancellation Request",
                    filters={"booking": booking_doc.name, "status": "Requested"},
                    pluck="name"):
                frappe.db.set_value("Booking Cancellation Request", req_name, {
                    "status": "Closed",
                    "decided_by": frappe.session.user,
                    "decision_reason":
                        "Booking was cancelled through another channel.",
                })
    except Exception as e:
        frappe.log_error(
            title="Booking Cancel - Close Cancellation Requests",
            message="Gagal tutup permohonan pembatalan untuk booking " +
                    booking_doc.name + ": " + str(e),
        )

    if total_paid > 0:
        frappe.db.set_value("Booking", booking_doc.name, "payment_status", "Request Refund")

    # [BUANG Nov 2026] release kuota offer — cancel reservasi
    # mengosongkan kuota automatik melalui hook kiraan semula.


def _cancel_payment_requests_for_so(so_name: str) -> None:
    """Cancel semua Payment Request (docstatus=1, belum Paid) untuk satu SO.

    Dipanggil oleh _cancel_booking_cascade sebelum SO di-cancel — PR Stripe
    yang ditinggalkan customer (Back dari checkout) perlu dibersihkan
    supaya: (a) tidak menghalang pembatalan SO, dan (b) tidak mengumpul
    jumlah yang menyebabkan validate_payment_request_amount() throw
    untuk PR baharu pada SO yang sama.
    """
    old_prs = frappe.get_all(
        "Payment Request",
        filters={
            "reference_doctype": "Sales Order",
            "reference_name":    so_name,
            "docstatus":         1,
            "status":            ["not in", ["Paid", "Cancelled"]],
        },
        pluck="name",
    )
    for pr_name in old_prs:
        try:
            pr = frappe.get_doc("Payment Request", pr_name)
            pr.flags.ignore_permissions = True
            pr.cancel()
        except Exception as e:
            frappe.log_error(
                title="Booking Cancel - PR Cleanup Error",
                message="Failed to cancel Payment Request " + pr_name + " for " + so_name + ": " + str(e),
            )


# ══════════════════════════════════════════════
# DOC EVENT HOOKS (dipanggil oleh hooks.py doc_events)
# ══════════════════════════════════════════════

def on_payment_entry_submit(doc, method=None):
    """Hook: Payment Entry submit → resit + kemas kini status booking + cipta reservation.
    Berfungsi untuk Payment Entry terhadap SO UTAMA mahupun SO ADDON — kedua-dua
    diselesaikan balik ke Booking yang sama melalui _resolve_booking_from_so().
    """
    _send_receipt_email(doc)  # resit setiap bayaran (runcit-runcit pun dapat bukti)
    for ref in (doc.references or []):
        if ref.reference_doctype == "Sales Order" and ref.reference_name:
            _recompute_booking_status(ref.reference_name)


def on_payment_entry_cancel(doc, method=None):
    """Hook: Payment Entry cancel → kira semula status booking."""
    for ref in (doc.references or []):
        if ref.reference_doctype == "Sales Order" and ref.reference_name:
            _recompute_booking_status(ref.reference_name)


def on_sales_order_trash(doc, method=None):
    """Hook Sales Order on_trash — buang SO daripada registri
    Booking.sales_orders SEBELUM recompute snapshot (row yatim pada child
    table menghalang padam Booking & mengotorkan kiraan). Selepas unlink,
    jalankan semakan yang sama dengan perubahan SO lain.
    """
    booking_name = _resolve_booking_from_so(doc.name)
    if booking_name:
        _unlink_booking_sales_order(booking_name, doc.name)
    on_sales_order_change(doc, method)


def on_sales_order_change(doc, method=None):
    """Hook: Sales Order on_update / on_update_after_submit / on_cancel /
    on_trash (rujuk hooks.py doc_events) — pastikan Booking yang dipaut
    (melalui registri Booking.sales_orders — [Nov 2026] menggantikan
    Sales Order.custom_booking) SENTIASA selari dengan SO bila
    admin edit terus di Desk: ubah pax/rate item, tambah/kurang item,
    apply diskaun tambahan, cancel atau padam SO.

    Tanpa hook ni, field snapshot booking (pre_discount_total, dan
    payment_status/prog_payment bila total berubah) hanya dikira SEKALI
    semasa booking dicipta — paparan Booking jadi tak sepadan dengan SO
    selepas edit (kes sebenar: booking RIUQRXL2610 — SO dikurangkan 2 pax
    → 1 pax tapi Pre-Discount Total kekal harga lama).

    SO yang tak berdaftar pada mana-mana booking (SO biasa bukan booking
    travel) → balik awal, kosong sifar. Pada on_cancel/on_trash, SO
    disingkirkan secara eksplisit daripada agregat (row masih docstatus 1 /
    masih wujud semasa event berjalan — rujuk _recompute_booking_status
    exclude_current).
    """
    if not _resolve_booking_from_so(doc.name):
        return
    _recompute_booking_status(
        doc.name,
        exclude_current=(method in ("on_cancel", "on_trash")),
    )


@frappe.whitelist()
def sync_booking_payment_status(booking: str):
    """API umum — kira semula payment_status SATU booking (guna semula
    enjin _recompute_booking_status: Pending / Partially Paid / Paid dari
    agregat semua SO booking) dan terapkan syarat 4 — 'Canceled' bila
    status booking Cancelled/Abandoned (kecuali aliran refund berjalan).
    Untuk webhook pembayaran, integrasi luar, penyelarasan manual, atau
    aliran lain yang perlukan peraturan payment status yang sama. Akses
    disegerakkan dengan page Manage Booking (peranan pengurusan).
    Return {booking, status, payment_status}.
    """
    from travel_booking.api.manage_trip_booking import _require_access
    _require_access()
    if not booking or not frappe.db.exists("Booking", booking):
        frappe.throw(_("Booking {0} not found").format(booking))
    so_names = _get_all_booking_sales_orders(booking)
    if so_names:
        _recompute_booking_status(so_names[0])
    status, ps = frappe.db.get_value(
        "Booking", booking, ["status", "payment_status"]) or (None, None)
    if status in ("Cancelled", "Abandoned") and (
            ps or "Pending") not in _REFUND_PAYMENT_STATES:
        frappe.db.set_value("Booking", booking, "payment_status", "Canceled")
        ps = "Canceled"
    return {"booking": booking, "status": status, "payment_status": ps}


def on_booking_update(doc, method=None):
    """Hook: Booking.on_update — kesan peralihan status yang dibuat MANUAL
    oleh admin di Desk (pilih value baharu terus di field 'status'), dan
    hantar email sepadan. Turut kesan peralihan ke 'Cancelled' untuk
    jalankan cascade dan ke 'Completed' untuk sebar status ke reservation.

    PENTING: "Pending" -> "Accepted" TIDAK dikesan di sini — peralihan tu
    automatik ikut bayaran (rujuk _recompute_booking_status(), dipanggil
    dari hook Payment Entry). "Completed" auto ikut tarikh trip (rujuk
    mark_completed_trips()) juga TIDAK lalui sini — scheduler itu sync
    reservation sendiri; cabang Completed di bawah liput peralihan MANUAL
    sahaja (Desk / Booking Hub update_booking_status).
    """
    old = doc.get_doc_before_save()
    if not old or old.status == doc.status:
        return  # tiada perubahan status — tak perlu buat apa-apa

    if doc.status in ("Cancelled", "Abandoned"):
        # Fasa 1 (1e): 'Abandoned' turut menjalankan cascade — booking
        # terbiar mesti menarik SO/PR belum bayar dan melepaskan voucher,
        # sama seperti pembatalan. Selamat untuk Abandoned kerana ia
        # bermaksud tiada bayaran langsung (payment_status Pending):
        # semua SO adalah unpaid → dibatalkan, tiada laluan refund.
        _cancel_booking_cascade(doc)
    elif doc.status == "Completed":
        # Sebar ke reservation (Booking Completed → reservation Completed;
        # reservation terminal tak diketuk ke belakang — rujuk
        # sync_status_for_booking).
        from travel_booking.module_travel_booking.doctype.booking_reservation.booking_reservation import (
            sync_status_for_booking,
        )
        sync_status_for_booking(doc.name)
    elif doc.status == "Processing" and old.status != "Processing":
        _send_status_email(doc.name, "Processing")
    elif doc.status == "Confirmed" and old.status != "Confirmed":
        _send_status_email(doc.name, "Confirmed")


# ══════════════════════════════════════════════
# SCHEDULED TASK
# ══════════════════════════════════════════════

def mark_completed_trips(booking_name=None):
    """Scheduled task (harian, rujuk hooks.py scheduler_events) — auto-tukar
    status booking "lapuk" ke 'Completed'. Booking lapuk = tarikh hari ini
    sudah melepasi return_date trip (bukan departure — cruise masih berjalan
    sehingga return date). Booking yang layak: Confirmed, Processing DAN
    Accepted — peralihan ke Processing/Confirmed kini manual (admin pilih
    di Desk), jadi tanpa status-status ni booking yang tak sempat
    di-confirm sebelum trip berlalu kekal lapuk selama-lamanya (kes
    sebenar: BK2609009/16/22 — trip RTRC2602/2604 kembali 10 Okt tapi
    kekal 'Processing' sampai admin complete manual 15 Okt). 'Pending'
    dikecualikan (belum pernah bayar/aktif — calon 'Abandoned', bukan
    'Completed'). return_date diambil dari Trip Group Date, fallback ke
    field return_date Booking sendiri. booking_name (opsyenal) untuk
    test/panggil manual terhadap satu booking sahaja.
    """
    today = frappe.utils.today()
    params = {"today": today}
    extra_filter = ""
    if booking_name:
        extra_filter = "AND b.name = %(booking_name)s"
        params["booking_name"] = booking_name

    # Gunakan frappe.get_all untuk consistency dan keselamatan SQL
    bookings = frappe.db.sql("""
        SELECT b.name
        FROM `tabBooking` b
        INNER JOIN `tabTrip Group Date` td ON td.name = b.trip_date
        WHERE b.status IN ('Confirmed', 'Processing', 'Accepted')
          AND COALESCE(td.return_date, b.return_date) IS NOT NULL
          AND DATE(COALESCE(td.return_date, b.return_date)) < DATE(%(today)s)
          {extra}
    """.format(extra=extra_filter), params, as_dict=True)

    count_completed = 0
    for b in bookings:
        try:
            frappe.db.set_value("Booking", b.name, "status", "Completed")
            _send_status_email(b.name, "Completed")
            # Sebar ke reservation: Booking Completed → reservation
            # Completed (reservation terminal tak diketuk ke belakang).
            from travel_booking.module_travel_booking.doctype.booking_reservation.booking_reservation import (
                sync_status_for_booking,
            )
            sync_status_for_booking(b.name)
            count_completed += 1
        except Exception as e:
            frappe.log_error(
                title="Booking Auto-Complete Error",
                message="Failed to auto-complete booking " + b.name + ": " + str(e),
            )

    if bookings:
        frappe.db.commit()

    return {"completed": count_completed, "total": len(bookings)}


def mark_abandoned_pending_bookings(booking_name=None):
    """Scheduled task (harian, rujuk hooks.py scheduler_events) — auto-tukar
    status booking "Pending" yang terbiar ke 'Abandoned' (rujuk deskripsi
    status Booking: "Abandoned = Pending Payment Too Long"). Booking terbiar
    = masih 'Pending' dengan payment_status 'Pending' (tiada bayaran langsung
    — sebaik Payment Entry masuk, _recompute_booking_status() naikkan status
    ke 'Accepted', jadi booking yang pernah bayar takkan tersentuh) DAN
    tarikh cipta sudah sampai had `pending_abandoned_days` di Travel
    Settings. Had 0 / kosong = ciri dimatikan — scheduler balik awal tanpa
    sentuh apa-apa (lalai selamat untuk site baharu).

    'Abandoned' tiada Email Template sendiri (tiada dalam STATUS_TEMPLATE_MAP
    di email_service.py) — tiada emel dihantar. Fasa 1 (1e): status
    dikemas kini melalui save() supaya on_booking_update menjalankan
    _cancel_booking_cascade (cancel SO/PR belum bayar + lepas voucher) —
    laluan sama dengan expire_held_bookings. booking_name (opsyenal)
    untuk test/panggil manual terhadap satu booking sahaja.
    """
    days = frappe.utils.cint(
        frappe.db.get_single_value("Travel Settings", "pending_abandoned_days")
    )
    if days <= 0:
        return {"abandoned": 0, "total": 0, "disabled": True}

    today = frappe.utils.today()
    params = {"today": today, "days": days}
    extra_filter = ""
    if booking_name:
        extra_filter = "AND b.name = %(booking_name)s"
        params["booking_name"] = booking_name

    # Anchor umur ialah tarikh cipta: booking yang dicipta pada hari
    # (today - N) atau lebih awal masih Pending → sudah "lebih dari N hari".
    bookings = frappe.db.sql("""
        SELECT b.name
        FROM `tabBooking` b
        WHERE b.status = 'Pending'
          AND b.payment_status = 'Pending'
          AND DATE(b.creation) <= DATE_SUB(%(today)s, INTERVAL %(days)s DAY)
          {extra}
    """.format(extra=extra_filter), params, as_dict=True)

    count_abandoned = 0
    for b in bookings:
        try:
            # Fasa 1 (1e): Abandoned melalui save() supaya doc_events
            # on_booking_update menjalankan _cancel_booking_cascade —
            # laluan SAMA dengan cancel manual admin & expire_held_
            # bookings. Sebelum ini db.set_value sahaja: SO kekal
            # submitted tanpa bayaran, Payment Request Stripe yatim
            # kekal aktif, voucher tidak dilepaskan, dan gate TGD legacy
            # masih mengira pax booking terbiar.
            doc = frappe.get_doc("Booking", b.name)
            if doc.status != "Pending" or doc.payment_status != "Pending":
                continue  # bayaran masuk antara query & proses — hormati
            doc.status = "Abandoned"
            doc.save(ignore_permissions=True)
            # Syarat 4 — Abandoned → payment_status 'Canceled' (validate()
            # Booking turut memaksa nilai ini semasa save; set semula di
            # sini selari corak expire_held_bookings).
            frappe.db.set_value("Booking", b.name, "payment_status", "Canceled")
            count_abandoned += 1
        except Exception as e:
            frappe.log_error(
                title="Booking Auto-Abandon Error",
                message="Failed to auto-abandon booking " + b.name + ": " + str(e),
            )

    if count_abandoned:
        frappe.db.commit()

    return {"abandoned": count_abandoned, "total": len(bookings)}


def expire_held_bookings():
    """Scheduled task (harian, rujuk hooks.py scheduler_events) — FASA A (G2):
    tamatkan tempahan "Held Booking" (Pay Later) yang sudah lepas tarikh
    akhir pegangannya (Booking.hold_expires_on — di-set semasa confirm_booking
    ikut Travel Settings.hold_expiry_hours, industri cruise: courtesy hold
    24-72 jam).

    Kenapa job berasingan dari mark_abandoned_pending_bookings: hold adalah
    PEGANGAN TEMPAT BERHARGA — tamat tempoh mesti menarik option SEPENUHNYA,
    bukan sekadar tukar status: status -> 'Cancelled' melalui save() supaya
    on_booking_update menjalankan _cancel_booking_cascade (cancel SO belum
    bayar + Payment Request Stripe yatim). [Nov 2026] kuota kabin dikira
    live daripada Booking Reservation — cancel mengosongkan tempat
    automatik melalui hook kiraan semula.

    Booking yang sudah ada bayaran TIDAK tersentuk — _recompute_booking_
    status telah menaikkannya ke 'Accepted' sebelum tempoh hold tamat.
    Ciri dimatikan bila hold_expiry_hours = 0/kosong (booking Pay Later tanpa
    stamp hanya akan ter-abandon oleh mark_abandoned_pending_bookings
    seperti kelakuan lama)."""
    hours = cint(frappe.db.get_single_value("Travel Settings", "hold_expiry_hours"))
    if hours <= 0:
        return {"expired": 0, "total": 0, "disabled": True}

    now = now_datetime()
    bookings = frappe.get_all("Booking", filters={
        "status": "Pending",
        "payment_status": "Pending",
        "checkout_method": "Held Booking",
        "hold_expires_on": ["<=", now],
    }, pluck="name")

    count = 0
    for name in bookings:
        try:
            b = frappe.get_doc("Booking", name)
            if b.status != "Pending" or b.payment_status != "Pending":
                continue  # bayaran masuk antara query & proses — hormati
            # Pending -> Cancelled melalui save() supaya doc_events
            # on_booking_update menjalankan cascade (SO/PR/voucher/reservasi)
            # — laluan yang SAMA dengan cancel manual admin di Desk.
            b.status = "Cancelled"
            b.save(ignore_permissions=True)
            frappe.db.set_value("Booking", name, "payment_status", "Canceled")
            count += 1
        except Exception as e:
            frappe.log_error(
                title="Booking Hold-Expire Error",
                message="Failed to expire held booking " + name + ": " + str(e),
            )

    if count:
        frappe.db.commit()

    return {"expired": count, "total": len(bookings)}


def send_payment_schedule_reminders():
    """Scheduled task (harian, rujuk hooks.py scheduler_events) — FASA A (G4):
    peringatan bayaran BAKI ikut baris 'Balance Payment' pada Sales Order
    payment_schedule (dibina oleh _compute_schedule_rows semasa
    confirm_booking — deposit + baki berdue N hari sebelum berlepas).

    Ambang amalan cruise: T-30 / T-7 / T-1 hari sebelum due date baki.
    SATU emel sahaja bagi setiap ambang per booking — dedup melalui
    Booking.payment_reminders_sent ({days_left: tarikh hantar}), jadi job
    harian tidak spam. SO yang sudah settle (advance_paid >= grand_total),
    booking terminal (Cancelled/Abandoned/Completed), dan baris single
    full-payment (idx=1, tiada baki berjadual) dilangkau.

    Gate: Travel Settings.enable_payment_reminders (lalai aktif)."""
    if not frappe.db.get_single_value("Travel Settings", "enable_payment_reminders"):
        return {"sent": 0, "total": 0, "disabled": True}

    today = frappe.utils.today()
    rows = frappe.db.sql("""
        SELECT b.name AS booking, ps.due_date, ps.payment_amount
        FROM `tabPayment Schedule` ps
        INNER JOIN `tabSales Order` so ON so.name = ps.parent
        INNER JOIN `tabBooking Sales Order` reg
          ON reg.sales_order = so.name AND reg.parenttype = 'Booking'
        INNER JOIN `tabBooking` b ON b.name = reg.parent
        WHERE so.docstatus = 1
          AND ps.parenttype = 'Sales Order'
          AND ps.idx > 1
          AND ps.due_date IS NOT NULL
          AND b.status NOT IN ('Cancelled', 'Abandoned', 'Completed')
          AND b.payment_status NOT IN ('Paid', 'Canceled', 'Refunded')
          AND (so.advance_paid + 0.1) < so.grand_total
          AND DATEDIFF(ps.due_date, %(today)s) IN (30, 7, 1)
    """, {"today": today}, as_dict=True)

    sent = 0
    for r in rows:
        days_left = (getdate(r.due_date) - getdate(today)).days
        key = str(days_left)
        raw_log = frappe.db.get_value("Booking", r.booking, "payment_reminders_sent")
        try:
            sent_log = json.loads(raw_log) if raw_log else {}
        except (ValueError, TypeError):
            sent_log = {}
        if key in sent_log:
            continue
        try:
            from travel_booking.api.email_service import _send_payment_reminder_email
            _send_payment_reminder_email(
                r.booking, r.due_date, float(r.payment_amount or 0), days_left)
            sent_log[key] = today
            frappe.db.set_value("Booking", r.booking,
                                "payment_reminders_sent", json.dumps(sent_log))
            sent += 1
        except Exception as e:
            frappe.log_error(
                title="Payment Reminder Error",
                message="Reminder failed for booking " + r.booking + ": " + str(e),
            )

    if sent:
        frappe.db.commit()

    return {"sent": sent, "candidates": len(rows)}


def reconcile_missing_invoices():
    """Scheduled task (harian, rujuk hooks.py scheduler_events) — jaring
    (sweep) SO booking yang dah dibayar PENUH tapi masih tiada Sales Invoice
    aktif, dan jana invois melalui _maybe_auto_invoice_so(). Auto-invoice
    biasa hanya dicetuskan SEKALI dalam hook Payment Entry submit — kalau ia
    gagal masa itu (error sekejap, kod lapuk, worker restart, dsb.), invois
    takkan terhasil selama-lamanya tanpa jaringan ni (kes sebenar: 3 SO
    fully-paid sejak Sep/Okt 2026 tertinggal invois).

    Idempotent — _maybe_auto_invoice_so sendiri langkau SO yang dah ada
    invois aktif dan SO tak fully-paid, jadi selamat jalan setiap hari.
    """
    rows = frappe.db.sql("""
        SELECT so.name
        FROM `tabSales Order` so
        INNER JOIN `tabBooking Sales Order` reg
          ON reg.sales_order = so.name AND reg.parenttype = 'Booking'
        WHERE so.docstatus = 1
          AND so.advance_paid >= so.grand_total - 0.001
          AND NOT EXISTS (
              SELECT 1 FROM `tabSales Invoice Item` sii
              JOIN `tabSales Invoice` si ON si.name = sii.parent
              WHERE sii.sales_order = so.name AND si.docstatus != 2
          )
    """, as_dict=True)

    count_invoiced = 0
    for r in rows:
        try:
            before = frappe.db.sql("""
                SELECT COUNT(*) FROM `tabSales Invoice Item` sii
                JOIN `tabSales Invoice` si ON si.name = sii.parent
                WHERE sii.sales_order = %s AND si.docstatus != 2
            """, r.name)[0][0]
            _maybe_auto_invoice_so(r.name)
            after = frappe.db.sql("""
                SELECT COUNT(*) FROM `tabSales Invoice Item` sii
                JOIN `tabSales Invoice` si ON si.name = sii.parent
                WHERE sii.sales_order = %s AND si.docstatus != 2
            """, r.name)[0][0]
            if after > before:
                count_invoiced += 1
        except Exception as e:
            frappe.log_error(
                title="Booking Invoice Reconcile Error",
                message="Reconcile invoice failed for SO " + r.name + ": " + str(e),
            )

    if rows:
        frappe.db.commit()

    if rows:
        frappe.logger("booking").info(
            {"event": "reconcile_missing_invoices", "found": len(rows), "invoiced": count_invoiced}
        )

    return {"found": len(rows), "invoiced": count_invoiced}


# ══════════════════════════════════════════════
# BOOKING NUMBER + PORTAL USER
# ══════════════════════════════════════════════

def _generate_booking_number():
    while True:
        suffix = ''.join(random.choices(string.ascii_uppercase + string.digits, k=6))
        year_month = frappe.utils.now_datetime().strftime("%y%m")  # site-TZ (P2/W2 — bukan server clock)
        booking_number = "R" + suffix + year_month
        if not frappe.db.exists("Booking", {"booking_number": booking_number}):
            return booking_number


def _ensure_portal_user(email, customer_name):
    """Cipta User portal serentak dengan Booking (kalau belum wujud untuk
    email ni). Password diisi random placeholder — TIDAK PERNAH didedahkan
    kepada customer secara langsung (tiada raw password dalam emel).
    Customer sentiasa masuk portal melalui pautan "Set Your Password"
    (reset_password_key, hantar sekali dalam emel booking pertama) atau
    Magic Link (login page). Pulangkan True kalau User baru dicipta.
    """
    # Aktifkan monkeypatch retry deadlock create_contact (P1/H6 — hook
    # "app_init" lama tidak wujud dalam Frappe). Idempotent per proses.
    from travel_booking.patches.patch_create_contact import apply as _apply_contact_patch
    _apply_contact_patch()

    email = (email or "").strip().lower()
    if not email:
        return False
    if frappe.db.exists("User", email):
        # User dah wujud (cth signup via portal tanpa booking). Pastikan
        # role Customer ada sekarang sebab user sedang buat booking.
        user_doc = frappe.get_doc("User", email)
        current_roles = [r.role for r in user_doc.roles]
        if "Customer" not in current_roles:
            user_doc.append("roles", {"role": "Customer"})
            user_doc.flags.ignore_permissions = True
            user_doc.save()
            frappe.db.commit()
        return False

    customer_full_name = frappe.db.get_value("Customer", customer_name, "customer_name") or customer_name
    first_name = customer_full_name.split()[0] if customer_full_name else "Customer"
    last_name  = " ".join(customer_full_name.split()[1:]) if len(customer_full_name.split()) > 1 else ""

    new_user = frappe.get_doc({
        "doctype":            "User",
        "email":              email,
        "first_name":         first_name,
        "last_name":          last_name,
        "enabled":            1,
        "user_type":          "Website User",
        "send_welcome_email": 0,
        "new_password":       frappe.generate_hash(length=16),
        "roles":              [{"role": "Customer"}]
    })
    new_user.flags.ignore_permissions = True
    new_user.flags.ignore_password_policy = True
    new_user.insert()
    frappe.db.commit()
    return True
