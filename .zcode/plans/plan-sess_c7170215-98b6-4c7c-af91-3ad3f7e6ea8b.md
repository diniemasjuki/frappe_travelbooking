# Lengkapkan CRUD — Section Individuals (Travel Manager Desk)

## Context

Section **Individuals** pada desk app travel-manager mempunyai 4 direktori. Audit mendapati hanya **Travellers** yang sudah full CRUD (rujuk `tm_traveller_dir.js` + `traveller_admin.py` — corak rujukan). Yang lain tidak lengkap:

| Direktori | Skorong | Kekurangan |
|---|---|---|
| Customers (`tm_customer.js`) | baca + edit info/contact/address | **Create, Delete** |
| Customers B2B (`tm_b2b.js`) | baca + edit ringkas | **Create, Delete** |
| Crew (`tm_crew.js`) | baca sahaja | **Create, Update, Delete** |

Objektif: lengkapkan CRUD ketiga-tiga direktori tanpa akses borang doctype (doktrin sedia ada), ikut corak `traveller_admin.py` (doc.insert/save/delete penuh, role-gated) dan corak dialog `frappe.ui.Dialog` in-page.

## Perubahan Backend (3 fail)

### 1. `travel_booking/api/customer_admin.py`
- **`create_customer(values: str)`** (JSON str, corak `save_customer_info`) — gate `_require_customer_write()` (Manager/Operator). Wajib `customer_name`; `customer_type` (default Individual), `customer_group` (wajib — validasi wujud; default group leaf pertama jika kosong), email/phone pilihan → cipta `Contact` berpaut (Dynamic Link) guna `_upsert_contact_primary` (portal_booking) + `standardize_phone_to_hyphen` (_helpers). `doc.insert(ignore_permissions=True)` penuh. Return `{name, customer_name}`.
- **`delete_customer(name)`** — gate manager-only (`_MANAGER_ONLY`, selari delete traveller). Pre-check mesra: outstanding SO > 0 → throw; `Booking.customer` berpaut → throw dengan kiraan; kemudian `frappe.delete_doc` (ERPNext link-check SO/SI/Contact/Address tetap berjalan).
- Tambah **`customer_groups`** (leaf groups, query sama dgn detail:472) dalam respons `get_customers_directory` — untuk Select dialog create.

### 2. `travel_booking/api/b2b_admin.py`
- **`create_b2b_partner(values: dict)`** — gate `_require_write()` (manager, selari `save_b2b_partner`). Wajib `partner_name` + `customer` (validasi wujud); `contact_email`, `default_discount_percent` (default 0), `status` ∈ B2B_STATUSES (default Active). `doc.insert()` penuh (naming series B2BP.YY.###).
- **`delete_b2b_partner(name)`** — gate manager; exists check; `frappe.delete_doc` (child users/package_discounts terpadam sekali).
- Tambah **`customer_options`** (top 100 customer: name + customer_name) dalam respons `get_b2b_partners` — Select dialog (elak Link field 403 DocPerm Customer utk role custom — corak komen tm_customer.js:547).

### 3. `travel_booking/resources_management/api/resources_api.py`
- **`create_crew(values: dict)`** — gate write baru `CREW_WRITE_ROLES = {System Manager, Tour Manager, Tour Operator}` (selari DocPerm Crew: Operator ada create). Wajib `crew_name` (autoname field:crew_name — duplikat → throw mesra); medan pilihan: status/grade/role_position/department/email/phone/notes (validasi nilai Select). Medan `user` TIDAK dalam dialog (risiko 403 Link User) — akaun kekal di borang doctype.
- **`save_crew(name, values)`** — gate write sama; whitelist `CREW_FIELDS` tuple (corak `B2B_FIELDS`); `doc.save()` penuh (validate_email & auto_fetch_user_email controller jalan).
- **`delete_crew(name)`** — gate `CREW_DELETE_ROLES = {System Manager, Tour Manager}` (selari DocPerm: Operator tiada delete). Ditolak bila `Crew Allocation` masih berpaut (arah reassign di /app/travel-resources).

## Perubahan Frontend (3 fail + 1 kosmetik)

### 4. `tm_customer.js`
- Butang **`+ New Customer`** (actions tmDataTable, papar bila `custCanWrite`) → `cust_create_customer_dialog()`: customer_name (reqd), customer_type, customer_group (Select dari `data.customer_groups`), email, phone → `cst('create_customer')` → route terus ke detail `travel-manager/customer/<name>` (corak traveller: cipta → lengkapkan profil).
- Kad Info detail: butang **`🗑 Delete`** (papar bila `custCanManage`) → `frappe.confirm` → `cst('delete_customer')` → kembali ke direktori.

### 5. `tm_b2b.js`
- Butang **`+ New Partner`** (`b2bCanWrite`) → dialog: partner_name (reqd), customer (Select dari `data.customer_options`), contact_email, default_discount_percent, status → `b2b('create_b2b_partner')` → reload senarai.
- Dialog detail: butang **`🗑 Delete`** dalam footer (editable) → confirm (amaran users & diskaun turut terpadam) → `b2b('delete_b2b_partner')` → tutup dialog + reload.

### 6. `tm_crew.js`
- Butang **`+ New Crew`** (dalam actions sedia ada, sebelah butang Slots) → dialog create (crew_name reqd + status/grade/role/department/email/phone/notes).
- **Klik baris → `crew_edit_dialog(name)`** (corak `b2bDetailDialog` — in-page, slot kekal di /app/travel-resources): infoGrid ringkasan slot + medan suntingan sama dgn create → `res('save_crew')`; footer **`🗑 Delete`** (manager) → confirm (amaran slot berpaut menyekat) → `res('delete_crew')`.

### 7. `travel_manager.js` (kosmetik)
- Kemas kini `desc` nav item Crew/Customers/B2B untuk menyebut create/edit in-page.

## Tests (IntegrationTestCase, corak test_customer_admin.py)

- **`test_customer_admin.py`** — tambah: create_customer (doc wujud + Contact tercipta bila email diberi), gate (Operator x boleh delete), delete ditolak bila booking berpaut, delete berjaya bila bersih.
- **`travel_booking/api/test_b2b_admin.py`** (baru) — bentuk direktori + `customer_options`; create (gate manager; Operator ditolak); delete.
- **`travel_booking/resources_management/api/test_crew_admin.py`** (baru) — create/save/delete crew; gate delete (Operator ditolak); delete ditolak bila allocation berpaut.

## Verification

1. `bench --site <site> run-tests --app travel_booking` (modul di atas).
2. Desk: `/app/travel-manager` → Individuals:
   - Customers: + New Customer → cipta → detail terbuka; Delete customer tanpa booking.
   - Customers B2B: + New Partner (pilih customer drp Select) → reload; Delete partner dari dialog detail.
   - Crew: + New Crew → reload; klik baris → edit & Save; Delete crew tanpa slot.
3. Sahkan gate: user role Tour Operator tidak nampak Delete, create B2B ditolak di server.
