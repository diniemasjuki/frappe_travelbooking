# Tambah Pengurusan Sales Person — Section "Sales & Channel" (Booking Info, Travel Manager)

## Context

Page **Booking Info (L3)** dalam Travel Manager mempunyai rail konteks dengan section **"Sales & Channel"** (`bkg_rail()` dalam `tm_booking_view.js:508-603`) yang kini hanya memaparkan: badge channel/checkout, Affiliate, B2B, End Customer, Referral, Voucher & Discount.

Padahal DocType **Booking** ada medan `sales_person` (Link → Sales Person, label *"Consultant (Sales Person)"* — `booking.json:240`) yang diwarisi ke Sales Order/Sales Invoice untuk atribusi komisen. Medan ini tidak dipaparkan **dan** tiada cara untuk semak/tukar consultant terus dari page — kini hanya boleh melalui borang Desk Booking. Ini menambah paparan + pengurusan (tukar/clear) sales person terus dalam section tersebut.

## Perubahan

### 1. Server — `travel_booking/api/manage_trip_booking.py`

**a. `get_booking_profile()` (~line 4640):**
- SQL SELECT: tambah `b.sales_person` + `LEFT JOIN \`tabSales Person\` spn ON spn.name = b.sales_person` → `spn.sales_person_name AS sales_person_name`
- Dict `profile`: tambah `sales_person`, `sales_person_name`
- Tambah `sales_persons` — senarai pilihan untuk dialog (query sama corak `customer_admin.py:589`): `frappe.get_all("Sales Person", filters={"enabled": 1, "is_group": 0}, fields=["name", "sales_person_name"], order_by="sales_person_name ASC")` — corak Select dari senarai server (elak keperluan perm Link DocPerm di UI)

**b. Endpoint baharu `set_booking_sales_person(booking, sales_person)` (`@frappe.whitelist`):**
- Gate: `_require_access()` + peranan **Tour Manager / System Manager sahaja** — salin corak `set_booking_status` (`booking_payments.py:386-406`)
- Validate: booking wujud; `sales_person` kosong = **clear** (tiada consultant); kalau diisi mesti wujud + `enabled=1` + `is_group=0` (validate sama seperti `booking_engine.py:976`)
- Update: `frappe.db.set_value("Booking", booking, "sales_person", sp)` (medan link ringan — tiada cascade hook Booking diperlukan)
- **Sync atribusi ke SO**: tulis semula baris Sales Team pada SEMUA SO submitted dalam registri `Booking.sales_orders` — satu baris `{sales_person: sp, allocated_percentage: 100}` (atau kosong bila clear) melalui `frappe.get_doc("Sales Order", ...).save()`. Ini sah kerana `sales_team` ada `allow_on_submit=1` (ERPNext v17), dan hook `on_update_after_submit` (`hooks.py:183`) automatik lari `sales_team.commission_sync.sync_from_sales_order` — **ledger komisen mengikut atribusi baru**. Tanpa sync ini, tukar consultant hanya kosmetik (komisen masih ke SO lama — `sales_team_rows_for_booking` (`so_helpers.py:139`) utamakan baris SO utama).
- Return `{booking, sales_person, sales_person_name, updated_sos}`

### 2. UI — `travel_booking/module_admin_portal/page/travel_manager/tm_booking_view.js`

**a. `bkg_rail()` (~line 594):** tambah baris **Sales Person di bahagian ATAS** `salesInner` (sebelum Affiliate — atribusi dalaman dulu):
- Pautan `/app/sales-person/<name>` memaparkan `sales_person_name || sales_person`
- Butang pencil kecil (`.mba-bkg-sp-btn`, hanya bila `can_update_status()` — TM/SM, gate sebenar di server) dengan `data-booking`

**b. Fungsi baharu `open_sales_person_dialog(p)`** (letak berhampiran dialog-dialog lain):
- `frappe.ui.Dialog` — field Select "Consultant (Sales Person)": options daripada `p.sales_persons` (nama + nama paparan), default = sales_person semasa, kosong = clear. Description jelaskan: bertukar consultant disegerak ke semua Sales Order & ledger komisen.
- Primary action → `bkg_api('manage_trip_booking.set_booking_sales_person', {...})` → `frappe.show_alert` hijau → `reload_booking_view(p.name)` (corak sama seperti `change_booking_status`)

**c. Wayar butang:** delegated handler `$d.on('click', '.mba-bkg-sp-btn', ...)` dalam `tm_booking.js` (~line 1532, sebelah handler `.mba-bkg-msg-btn`) → panggil `open_sales_person_dialog` (fungsi kongsi IIFE — `tm_booking_view.js` di-concatenate dalam IIFE yang sama melalui render_include).

### 3. CSS — `travel_manager.css`
Rule kecil `.mba-bkg-sp-btn` mengikut corak `.mba-paylink-btn` (line 3291) — butang ikon inline dalam rail.

### 4. Ujian — `travel_booking/api/test_booking_payments.py` (atau fail test ringan baharu)
Ikut corak `IntegrationTestCase` + fixture `_make_booking`/`_make_primary_so` (`test_booking_amendments.py`):
- Gate: bukan TM/SM → `PermissionError`
- Set sah: `Booking.sales_person` berubah + baris `Sales Team` SO (utama & addon) = 100% SP baru
- Clear: medan kosong + baris sales_team SO dibuang

## Verifikasi

1. `bench build --app travel_booking` tidak perlu (page script dilayak dinamik) — cukup restart: `bench restart` + `bench clear-website-cache`
2. Manual E2E: buka `/app/travel-manager/booking/<BK>` → rail "Sales & Channel" papar Sales Person → klik pencil → dialog → pilih consultant → Save → alert + rail refresh; semak `/app/sales-order/<SO utama>` — sales_team 100% consultant baru; ledger `Sales Commission` sync (hook)
3. Ujian integrasi: `bench run-tests --app travel_booking` (atau modul ujian spesifik) — lulus
4. Regression: pastikan payload `get_booking_profile` yang sedia ada tidak rosak (semua tab Booking Info masih render)