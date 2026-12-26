# Audit & Pembersihan Ghost Schema — App travel_booking

## Context

App `travel_booking` melalui restruktur besar (patch v39→v75: TGD cutover, trip_package→package_offer, offer/price refactor, addon matrix split). Frappe **TIDAK auto-drop** column/table bila field dibuang daripada DocType — corak app ni ialah patch drop eksplisit (v10, v36, v54, v55, v56, v59, v65, v66, v74, v75), tapi beberapa migrasi lama (v12/v16 rename, v39/v40/v48/v52/v53/v58 migrate) hanya UPDATE data tanpa DROP, dan v55/v50 tak drop table. Hasil analisis repo, calon ghost yang berpotensi tinggal:

- **tabTravel Package** — column lama rename v12/v16 (`fly_cruise*`, spacing) — doctype hanya *deprecated* (v50), table masih wujud
- **tabTrip, tabPackage Offer, tabTravel Date, tabTrip Package Price, addon tables** — column pra-migrasi v39–v58
- **tabSailing Inventory** — v55 delete DocType TANPA DROP TABLE → table yatim
- **tabSingles** — orphan EAV, contoh disahkan docstring v67: `cruise_featured_tag`
- Custom Field rows lama yang mungkin tinggal

Nota: akses DB live (mariadb/zcat/python) diblock oleh plan mode, jadi **senarai ghost yang tepat hanya diperoleh semasa pelaksanaan** — langkah 1 pelan ni ialah scan live. Semua 3 site (`dev.rpwp.my`, `test.rpwp.my`, `_dev`) adalah alias ke **satu DB sama** (`_b99e390547e4431a`), jadi scan + migrate sekali cukup.

**Keputusan user:** lingkup = ghost columns + table yatim + tabSingles orphans + laporan field-tanpa-column; polisi = drop SEMUA termasuk yang berisi data (dengan backup + audit kod 0-pembaca, corak v65).

## Fail

| Fail | Tindakan |
|---|---|
| `travel_booking/api/audit_schema.py` | **BARU** — utiliti audit read-only, whitelisted (corak `diagnose_trip_data.py`) |
| `travel_booking/patches/v76_drop_ghost_columns.py` | **BARU** — patch drop idempoten ber-guard (corak `v74_tgd_drop_legacy.py`) |
| `travel_booking/patches.txt` | EDIT — 1 baris di `[post_model_sync]` selepas v75 |

## Langkah

### 1. Backup + utiliti audit (read-only)
- `bench --site dev.rpwp.my backup` — snapshot pra-DDL (backup harian auto wujud di `sites/_dev/private/backups/`, tapi ambil manual sebelum DDL).
- Cipta `audit_schema.py` dengan `@frappe.whitelist() get_ghost_report()` — 4 enjin periksa, scope semua DocType dalam 4 modul `modules.txt` (Module Travel Booking, Module Admin Portal, Resources Management, Module Trip Management):
  1. **Ghost columns**: `SHOW COLUMNS` vs `meta.get("fieldname")` + Custom Field fieldnames, tolak set standard (`name, owner, creation, modified, modified_by, docstatus, idx, parent, parentfield, parenttype, _user_tags, _comments, _assign, _liked_by, _seen, lft, rgt, old_parent`); kira baris berisi data per ghost column.
  2. **Table yatim**: `information_schema.TABLES LIKE 'tab%'` yang tiada row `tabDocType`; kira row count.
  3. **tabSingles orphans**: `SELECT DISTINCT field FROM tabSingles` per singles doctype vs meta fieldnames.
  4. **Field JSON tanpa column** (laporan sahaja, tanpa tindakan).
- Run: `bench --site dev.rpwp.my execute travel_booking.api.audit_schema.get_ghost_report` → paparkan report penuh.

### 2. Audit kod per ghost berdata
- Untuk setiap ghost column yang berisi data: `grep -rn "<fieldname>" apps/travel_booking --include='*.py' --include='*.js' --include='*.json'` → sahkan 0 pembaca/penulis (pre-semen v65: *"0 pembaca kod — disahkan audit"*).
- Sedikan senarai akhir + justifikasi; papar ringkasan kepada user sebelum tulis patch.

### 3. Patch drop v76
- `patches/v76_drop_ghost_columns.py` ikut corak v74: tuple eksplisit `COLUMNS_TO_DROP`, `TABLES_TO_DROP`, `SINGLES_ORPHANS_TO_DELETE`; guard `_has_column()` (SHOW COLUMNS LIKE), guard SHOW TABLES; idempoten; `print()` setiap tindakan; commit di akhir.
- Daftar `travel_booking.patches.v76_drop_ghost_columns` dalam `patches.txt` bawah `[post_model_sync]` selepas v75.
- `bench --site dev.rpwp.my migrate` → sahkan output patch (senarai yang di-drop).

### 4. Verifikasi
- Re-run `get_ghost_report()` → ghost = 0 (kecuali item dikecualikan secara eksplisit).
- `bench --site dev.rpwp.my clear-cache` selepas DDL.
- Smoke: `execute travel_booking.api.diagnose_trip_data.check_data` (connectivity F5), dan dalam `bench --site dev.rpwp.my console`: `frappe.get_meta("Booking").load()`-style OK + `frappe.get_all("Booking", limit=1)`.
- Papar hasil kepada user sebelum commit di branch `dev`.

## Nota pelaksanaan
- DDL ke atas table besar guna nama eksplisit sahaja — tiada wildcard drop.
- Kalau report jumpa ghost column yang masih dirujuk kod (audit gagal), **jangan drop** — laporkan sebagai findings.
- `tabDeleted Document` / table sistem frappe yang yatim dilaporkan TAPI tidak disertakan dalam patch (out of scope app).