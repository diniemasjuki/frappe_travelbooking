# Pelan Pelaksanaan: Kemaskini Portal `/booknow`, Pembayaran Manual, Penjejakan Jualan, T&C & Proforma Invoice

## Konteks & Matlamat
Pengubahsuaian portal tempahan `/booknow`, aliran pembayaran online & manual, integrasi ERPNext (`Booking` → `Sales Order` → `Proforma Invoice` → `Payment Entry` → `Sales Invoice`), dan DocType berkaitan bagi memenuhi semua 10 keperluan:
1. Ganti paparan `Deposit (5%)` kepada maklumat **Payment Term** dari `Travel Settings` dan pisahkan had minimum checkout bagi menyokong **split payment**.
2. Buang label `"adult fare"` pada bahagian *rooming stage*.
3. Tambah pilihan **Consultant** (`Sales Person`) pada akhir borang checkout (pra-pilihan automatik jika staf jualan log masuk) dan jejak kedua-dua `Sales Person` & `Sales Partner` dari `Booking` → semua `Sales Order` → `Sales Invoice`.
4. Warisi `trip_category` (read-only) dari `Travel Date` ke `Package Offer`.
5. Pindahkan borang bayaran manual ke halaman berasingan `/manual-payment` (corak `/checkout` → Confirmation Page), wajibkan **Transaction Date**, dan benarkan *abort* ke status *Held Booking* dengan persetujuan pelanggan.
6. Sediakan pilihan kaedah bayaran manual (**Bank Transfer**, **Cash**, **Card Terminal**, **Other**) berasaskan `Mode of Payment` ERPNext + jadual konfigurasi di `Travel Settings`.
7. Syorkan **Held Booking** melalui modal persetujuan apabila pelanggan membatalkan (*abort*) transaksi di `/checkout` atau `/manual-payment`.
8. Kemas kini halaman pengesahan (`/booknow` Step 5): ganti *Departure Group* kepada **Travel Date** (tarikh pergi–balik) dan ganti senarai setiap bilik/kabin kepada **jumlah keseluruhan bilik/kabin sahaja** (`Total Cabins` / `Total Rooms` + `Total Guests`).
9. Pastikan `Terms and Conditions` (`tc_name` & `terms`) dari `Booking.terms_reference` didaftarkan pada semua `Sales Order` dan `Sales Invoice`.
10. Auto-jana **Proforma Invoice** native ERPNext (`PRO-.YYYY.-`) bersama `Sales Order` (disertakan T&C & jadual bayaran dalam PDF), urus *cancel cascade* sebelum batal SO, dan lampir PDF pada emel `Booking Pending`.

---

## Ringkasan Arkitektur ERPNext (6 Dimensi)

| Dimensi | Reka Bentuk |
| --- | --- |
| **Business Process** | Pelanggan memilih bilik/addon/billing → di Step 4 nampak Payment Term (rujukan sahaja, bebas masukkan amaun *split payment*), pilih Consultant (opsyenal/auto-prefill staf), setuju T&C, dan teruskan ke `/checkout` (Online) atau `/manual-payment` (Manual) atau Held Booking. Pembatalan di halaman checkout/manual mencadangkan *Held Booking* (`hold_expires_on`). Apabila SO tercipta, T&C + Sales Team + Sales Partner disalin, dan Proforma Invoice (PDF dengan T&C) dijana automatik secara *async* serta dilampir pada emel Pending. |
| **User Journey** | `/booknow` (Steps 1–4) → `/checkout` atau `/manual-payment` → selesai kembali ke `/booknow?ref=...&step=confirm&...` (Travel Date & Total Cabins/Rooms); klik Back/Cancel → modal cadangan *Hold Booking for Later* (setuju → confirm Held Booking; tolak → kembali ke `/booknow` Step 4). |
| **ERP Impact** | Medan baharu pada `Booking` (`sales_person`), `Package Offer` (`trip_category`), `Travel Settings` (`payment_term_note`, `manual_payment_methods`, `auto_generate_proforma_invoice`) + child DocType `Travel Manual Payment Method`. Semua SO & SI kini membawa `tc_name`/`terms`, `sales_team`, `sales_partner`. PE manual membawa `mode_of_payment` ERPNext. `Proforma Invoice` native dijana & dibatalkan terlebih dahulu sebelum SO dibatalkan. |
| **Accounting Impact** | **Split payment:** Rekod PE mengikut amaun sebenar; Booking naik `Pending` → `Accepted` sebaik bayaran terkumpul ≥ deposit. **Manual Mode of Payment:** `paid_to` ikut akaun default `Mode of Payment Account` (Cash → akaun tunai; Bank/Card Terminal → akaun bank currency). **Proforma Invoice:** Tiada kesan GL / cukai / MyInvois — dokumen pra-invois sahaja sehingga bayaran penuh menjana `Sales Invoice`. |
| **Upgrade Risk** | **Rendah.** Bergantung pada DocType standard ERPNext (`Mode of Payment`, `Terms and Conditions`, `Sales Team`, `Sales Partner`, `Proforma Invoice`) tanpa ubah kod teras. Selepas `bench update`, uji semula `make_proforma_invoice`, `make_sales_invoice`, dan pembatalan SO yang mempunyai Proforma. |
| **Technical Design** | Rung 1 (standard `Mode of Payment`, `Proforma Invoice`, `Terms and Conditions`, `Sales Team`/`Sales Partner`) + Rung 3/4 (medan tambahan & `Travel Manual Payment Method`) + Rung 7 (halaman `/manual-payment`, API endpoint, async job Proforma, patch backfill `v70`–`v72`). |

---

## Fail Baharu & Fail Diubah Suai

**Fail Baharu:**
- `travel_booking/module_travel_booking/doctype/travel_manual_payment_method/` (`travel_manual_payment_method.json`, `.py`, `__init__.py`)
- `travel_booking/www/manual_payment.py`, `travel_booking/www/manual_payment.html`, `travel_booking/public/js/manual_payment.js`
- `travel_booking/patches/v70_backfill_offer_trip_category.py`
- `travel_booking/patches/v71_seed_manual_payment_methods.py`
- `travel_booking/patches/v72_proforma_print_format_tc.py`

**Fail Diubah Suai:**
- DocType & Controller: `travel_settings.json`, `booking.json`, `package_offer.json`, `package_offer.py`, `travel_date.py`
- Backend API: `api/so_helpers.py`, `api/booking_engine.py`, `api/stripe_checkout.py`, `api/portal_payment.py`, `api/pricing.py`, `api/booking.py`, `api/addon_manager.py`, `api/booking_edit.py`, `api/cabin_sharing.py`, `api/manage_trip_booking.py`, `api/email_service.py`, `install.py`, `patches.txt`
- Frontend: `www/booknow.py`, `www/booknow.html`, `public/js/booknow.js`, `public/css/booknow.css`, `www/checkout.html`, `public/js/checkout.js`

---

## Pelan Pelaksanaan Langkah demi Langkah

### Fasa 1: Skema DocType, Warisan & Patch
1. **Item 4 (`Package Offer.trip_category`):** Tambah Link `trip_category` (`Trip Category`, `read_only: 1`, `in_standard_filter: 1`, `fetch_from: "travel_date.trip_category"`) ke `package_offer.json`, tambah `"trip_category"` ke `PackageOffer.INHERITED_FIELDS` dan `TravelDate.SYNC_FIELDS`, serta tulis patch `v70_backfill_offer_trip_category.py`.
2. **Item 3 (`Booking.sales_person`):** Tambah Link `sales_person` (`Sales Person`, label `"Consultant (Sales Person)"`, `in_standard_filter: 1`, `search_index: 1`) dalam `sales_channel_section` di `booking.json`.
3. **Item 1, 6 & 10 (`Travel Settings` + `Travel Manual Payment Method`):**
   - Child table `Travel Manual Payment Method`: `mode_of_payment` (`Link → Mode of Payment`, reqd), `display_label`, `show_bank_details` (`Check`), `require_receipt` (`Check`, default 1), `cashback_eligible` (`Check`), `reference_placeholder`, `enabled` (`Check`, default 1).
   - Medan `Travel Settings`: `payment_term_note` (`Small Text`), `manual_payment_methods` (`Table`), `auto_generate_proforma_invoice` (`Check`, default 1).
   - Patch `v71_seed_manual_payment_methods.py`: seed `Mode of Payment` (`Bank Transfer` [Bank], `Cash` [Cash], `Card Terminal` [Bank], `Other` [General]) jika belum wujud & isi baris lalai `Travel Settings.manual_payment_methods` (`Bank Transfer` sahaja `show_bank_details=1` & `cashback_eligible=1`).

### Fasa 2: Integrasi ERPNext — T&C, Sales Person/Partner & Proforma Invoice
4. **Item 9 (T&C pada semua SO & SI):**
   - Tambah `so_helpers._terms_payload_for(terms_name, doc_ctx=None)` menggunakan `get_terms_and_conditions()` ERPNext.
   - Salin `tc_name` & `terms` pada Main SO (`booking_engine.py`), semua SO sekunder (`addon_manager.py`, `booking_edit.py` upgrade/reschedule, `cabin_sharing.py`), dan auto `Sales Invoice` (`so_helpers._maybe_auto_invoice_so()` — dengan fallback `Booking.terms_reference`).
5. **Item 3 (Penjejakan `Sales Person` & `Sales Partner`):**
   - `booking_engine._confirm_booking_impl()`: terima `sales_person` untuk semua saluran (sahkan rekod `Sales Person` aktif, `is_group=0`), auto-fallback `sales_person_for_user(session_user)`, simpan `Booking.sales_person`, tulis `SO.sales_team` (100%) + `SO.sales_partner`, kekalkan `Customer.custom_sales_person` (first-writer-wins).
   - Kemas kini `so_helpers.sales_team_rows_for_booking()` (fallback `Booking.sales_person`) & tambah `sales_partner_for_booking(booking_name)` (`Booking.affiliate`), lalu guna kedua-duanya di semua SO sekunder & `_maybe_auto_invoice_so()`.
6. **Item 10 (Auto-Generate Native `Proforma Invoice` + T&C + Emel Pending):**
   - Kemas kini `_PF_PROFORMA_HTML` (`install.py`) & patch `v72_proforma_print_format_tc.py` agar `Rarecation Proforma Invoice` memaparkan jadual `doc.payment_schedule` dan seksyen `Terms & Conditions` (`doc.terms`).
   - Tambah di `so_helpers.py`:
     - `_generate_proforma_for_so(so_name)`: semak `Travel Settings.auto_generate_proforma_invoice` & `Selling Settings.enable_proforma_invoice`; idempoten; panggil `make_proforma_invoice()` ERPNext dengan `print_format=PRINT_FORMAT_PROFORMA`.
     - `_enqueue_proforma_for_so(so_name)`: jalan melalui `frappe.enqueue(..., enqueue_after_commit=True)`.
     - `_cancel_proformas_for_so(so_name)`: batalkan semua `Proforma Invoice` submitted sebelum `so.cancel()` di `_cancel_booking_cascade()`, `booking_edit.py`, dan `manage_trip_booking.py`.
   - Di `email_service.py:_send_status_email()`: apabila `status == "Pending"` (selain varian B2B traveller tanpa harga), dapatkan/jana PDF `Proforma Invoice` bagi SO utama dan sertakan sebagai `attachments` emel.

### Fasa 3: Split Payment & Payment Term (Item 1)
7. **Backend Split Payment:**
   - `pricing.py:get_payment_settings()` pulangkan `default_final_payment_days`, `payment_term_note`, `hold_expiry_hours`, dan `manual_payment_methods`.
   - `booking_engine._confirm_booking_impl()`: hormati `amount_paid` tersuai dari klien (sahkan `amount_paid > 0`, `<= net_total`, dan `>= online_payment_min_amount` untuk Stripe sahaja); buang sekatan `deposit_amount < std_deposit`. Kekalkan `_effective_payment_terms()` untuk `SO.payment_schedule` dan ambang status `Pending` → `Accepted`.
   - `stripe_checkout.py` & `portal_payment.py:create_payment_request()`: buang sekatan `amount < min_deposit` bagi membenarkan split payment di Stripe & portal (kekalkan `online_payment_min_amount` & `<= outstanding`).
8. **Frontend Payment Term (`/booknow`):**
   - Gantikan label `Deposit (20%)` / `Deposit (5%)` di Steps 1–4 (`bnwTotalsDepositLabel`, `bnwAddonSummaryDepositLabel`, `bnwBookingDepositLabel`, `bnwOrderDepositLabel`) dengan ringkasan Payment Term dari `Travel Settings` (dan override offer jika ada), cth *"Payment Term: X% deposit · Balance due Y days before departure"* + amaun deposit sebagai rujukan.
   - Di Step 4 (`booknow.js`): `getMinPay()` pulangkan `1` (Manual) atau `online_payment_min_amount` (Online); pra-isi input dengan amaun deposit cadangan tetapi benarkan pengguna menaip sebarang amaun split payment tanpa ralat deposit.

### Fasa 4: Pembersihan UI, Consultant, `/manual-payment`, Abort Hold & Confirmation (Item 2, 3, 5, 6, 7, 8)
9. **Item 2:** Buang blok `"adult fare"` di `public/js/booknow.js:2138-2144` dan `.bnw-guest-childnote` di `public/css/booknow.css:743`.
10. **Item 3 (UI Consultant):** Suntik senarai `consultants` & `default_consultant` (`sales_person_for_user()`) dari `www/booknow.py`; tambah kad `<select id="bnwConsultantSelect">` berlabel **Consultant** di akhir Step 4 `www/booknow.html`; simpan dalam state & hantar `sales_person` ke `confirm_booking()`.
11. **Item 5 & 6 (Halaman `/manual-payment`):**
    - Buang `#bnwManualTransferCard` dari `www/booknow.html` Step 4.
    - Dalam `confirm_booking()` untuk `Manual Transfer` tanpa resit inline: cipta Booking + SO, simpan token bertempoh 24 jam dalam cache (`manual_pay_token_<ref>`), pulangkan `manual_payment_url = "/manual-payment?ref=<REF>&t=<TOKEN>&amt=<AMOUNT>&src=wizard"` (emel Pending dihantar selepas resit diserah atau ditukar ke Held Booking).
    - Bina `www/manual_payment.py`, `www/manual_payment.html`, `public/js/manual_payment.js`: sahkan token/sesi; papar pemilih kaedah (`Bank Transfer`, `Cash`, `Card Terminal`, `Other`), tunjuk butiran bank & cashback secara bersyarat ikut konfigurasi `Travel Settings`, komponen upload/kamera/preview/OCR, **Reference No.** (wajib), **Transaction Date** (`required` — wajib di frontend & backend tanpa fallback), dan **Note** (opsyenal).
    - Tambah endpoint `portal_payment.submit_wizard_manual_payment()` (token-authorized) & kemas kini `submit_manual_payment()` untuk rekod `pe.mode_of_payment`, selesaikan `paid_to` (`Mode of Payment Account` → fallback `Travel Settings.currency_accounts` / akaun Cash), wajibkan tarikh transaksi, lampir resit, hantar emel `Pending`, dan arah ke `/booknow?ref=<REF>&step=confirm&t=<TOKEN>&mp=1`.
12. **Item 5 & 7 (Abort → Modal Cadangan *Held Booking*):**
    - Tambah `stripe_checkout.convert_booking_to_held(booking_number, token=None, pr=None)`: sahkan token/pemilik & `advance_paid == 0`, batal Stripe PI/PR jika ada, tukar `Booking.checkout_method = "Held Booking"` + `hold_expires_on = now + hold_expiry_hours`, hantar emel `Pending` + Proforma PDF, pulangkan `/booknow?ref=<REF>&step=confirm&t=<TOKEN>&held=1`.
    - Tambah modal persetujuan pada butang Back/Cancel di kedua-dua `/checkout` (bila `source === "wizard"`) dan `/manual-payment`: pilihan utama *"Hold Booking for Later (Recommended)"* → `convert_booking_to_held()`; pilihan sekunder *"Return to Booking Form"* → kembali ke `/booknow` Step 4.
13. **Item 8 (Halaman Confirmation Step 5):**
    - Kemas kini `pricing.get_wizard_confirmation(booking_number, pr=None, token=None)` agar menerima `pr`, `token`, atau sesi pemilik, serta memulangkan `departure_date`, `return_date`, `total_rooms` (bilangan unik `cabin_no`), `total_guests`, `checkout_method`, `hold_expires_on`, dan `manual_payment_method`.
    - Kemas kini `booknow.js` (`checkStripeReturn` untuk `&mp=1`/`&held=1`, `renderStripeReturnConfirmation()`, `showConfirmation()`): ganti baris `Departure Group` kepada **Travel Date** (`departure_date – return_date`), dan ganti senarai setiap bilik/kabin kepada ringkasan jumlah sahaja (**Total Cabins** / **Total Rooms** + **Total Guests**).

---

## Pengesahan & Ujian (End-to-End)
1. `bench --site _dev migrate && bench build --app travel_booking && bench restart`
2. Jalankan ujian sedia ada + ujian integrasi baharu melalui `bench --site _dev run-tests --app travel_booking`:
   - Split payment (`amount < deposit` diterima; naik `Accepted` bila terkumpul ≥ deposit)
   - Warisan `Package Offer.trip_category` dari `Travel Date` (insert & update sync)
   - Penjejakan `Booking.sales_person` + `Booking.affiliate` → Main/Secondary SO → Sales Invoice
   - `tc_name` & `terms` pada semua SO & SI
   - Auto-jana `Proforma Invoice` (PDF mengandungi T&C + Payment Schedule) & *cancel cascade* sebelum batal SO
   - `submit_wizard_manual_payment()` (tolak jika tarikh kosong; set `mode_of_payment` & `paid_to`) dan `convert_booking_to_held()`
3. Semakan GUI portal melalui browser pada site dev (`/booknow` → `/manual-payment` → Confirmation, `/booknow` → `/checkout` → Abort Modal → Held Booking Confirmation) serta semakan dokumen akhir di Desk.