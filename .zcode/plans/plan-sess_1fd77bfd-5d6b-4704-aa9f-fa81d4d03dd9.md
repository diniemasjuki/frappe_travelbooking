## Konteks

Payout kekal hujung bulan. Masalah: bulan semasa amaun komisen **diluluskan** terlalu rendah (kerana kelulusan menunggu SI dibayar penuh), sedangkan jualan sebenar banyak (order completed tapi pending payment). Pemilik mahu admin **pilih transaksi jualan tertentu dan lepaskan komisennya awal** daripada "ditahan" — secara manual, per baris.

**Model kiraan (dipersetujui pemilik)** = model sedia ada: Base commission pada kadar base group (2%) dibayar walaupun tier rendah; "bonus prestasi group" (tier% − base%) dikira **ketika tutup bulan** daripada jumlah jualan approved bulan itu. Jadi lepaskan awal = lepaskan bahagian base sahaja; bonus menetap ketika close. Baris dilepaskan masuk period **bulan pelepasan** (period = bulan kelulusan, design sedia ada) → tutup bulan & payout hujung bulan biasa.

**Penemuan kritikal daripada eksplorasi:** kedua-dua auto-sync akan **membatalkan** kelulusan manual — Sales: `Approved → Provisional` pada sync SO/SI/PE seterusnya (`commission_sync.py` `_sync_order_status:471-479`); Affiliate: `Approved → Pending/Invoiced` (`_update_commission_status:576-577`, hanya `Paid` dilindungi). Mesti ada bendera (flag) pengecualian pada baris. Cancel/void masih MESTI boleh menolak baris (Denied) — pengawal hanya menyekat penurunan ke Provisional/Invoiced/Pending.

## Perubahan

### 1. Doctype — bendera audit (perlu `bench migrate`)
- `travel_booking/sales_team/doctype/sales_commission/sales_commission.json` — tambah medan Check `released_early` (read_only, label "Released Early (Admin)", default 0).
- `travel_booking/affiliate/doctype/affiliate_commission/affiliate_commission.json` — medan Check `released_early` yang sama.

### 2. Pengawal sync (supaya pelepasan kekal)
- `travel_booking/api/sales_team/commission_sync.py` — dalam `_sync_order_status`: bawa `released_early` dalam fetch baris; jika bendera ditetapkan dan `new_status == Provisional` → skip (kekal Approved). Denied & baris settled tidak berubah.
- `travel_booking/api/affiliate/commission_sync.py` — dalam `_update_commission_status`: jika bendera ditetapkan dan `new_status in (Pending, Invoiced)` → skip. Denied tetap diproses.

### 3. Endpoint backend (gate `_require_write` = Tour Manager / System Manager)
`travel_booking/api/sales_team_admin.py`:
- `get_releasable_sales_commissions(search, sales_group, limit)` — baris `status='Provisional'`, `commission_type='Base'`, `is_reversal=0`; join SO (status, transaction_date, grand_total) + status SI terburuk + booking/customer + amaun asal & HQ + sales person/group. Corak SQL `get_sales_commissions`.
- `release_sales_commissions(names, note)` POST — sahkan setiap baris masih Provisional Base; guna **`_apply_status(row, STATUS_APPROVED, note)`** (reuse — ia set status, append nota "Dilepaskan awal oleh …", set `period = bulan semasa`, `_refresh_hq` snapshot fx — parity penuh dengan laluan auto). Pulangkan senarai perubahan.

`travel_booking/api/affiliate_admin.py`:
- `get_releasable_affiliate_commissions(search, limit)` — status `Pending/Invoiced`, `is_reversal=0` + join profil/SO/SI (corak `list_commissions`).
- `release_affiliate_commissions(names)` POST — set `status='Approved'` (sama dengan enjin, `frappe.db.set_value`), kemudian `update_affiliate_cached_totals(affiliate)` untuk affiliate terlibat. Sweep payout (monthly batch / claim / regenerate) automatik kutip baris ini — tiada perubahan payout perlu.

### 4. UI Travel Manager (pattern klik checkbox sedia ada `tm_cruise_schedule.js`: Set + header `{raw: select-all}` + `toolbarLeft` + resync selepas rerender)
- `tm_sales_payout.js` — kad baharu "🔓 Release Early" pada overview: dialog carian (server-side) baris Provisional + checkbox + penapis person/group + kolum SO status / SI / amaun / orang / group; primary "Release (n)" → `frappe.confirm` → endpoint → refresh + ringkasan. (Klik parent menu tetap buka dashboard; alat ini dari halaman Sales Payout.)
- `tm_affiliate.js` — halaman Affiliate Commission: checkbox hanya pada baris Pending/Invoiced + butang `toolbarLeft` "🔓 Release (n)" (gate `affCanWrite()`) → confirm → endpoint → reload.
- Kemas kini komen header kedua-dua fail + doc header `travel_manager.js`.

### 5. Nota gelagat (sengaja,ikut reka bentuk)
- Baris dilepaskan **dikira dalam asas tier bulan itu** (period = bulan pelepasan) — payout bulan itu lebih besar; bonus tier/HoS tetap dikira ketika close atas jumlah sebenar.
- Cancel SO/SI/booking selepas pelepasan → baris tetap Denied (clawback seperti biasa jika sudah settled).

## Pengesahan
1. `python3 -m py_compile` kedua-dua fail API + sync; `node --check` fail JS + bundle `render_include` penuh.
2. `bench --site dev.rpwp.my migrate` & `_dev` (medan doctype) + clear-cache + restart web.
3. **Ujian kritikal pengawal**: lepaskan satu baris Provisional → panggil `resync_sales_order` SO itu → baris mesti kekal `Approved` (bukan Provisional); jenis sama untuk affiliate (resync_commissions_for_affiliate). Kemudian cancel-test: pastikan Denied masih berfungsi.
4. Jalankan test sedia ada `travel_booking/api/sales_team/test_commission_sync.py` + `travel_booking/api/affiliate/test_commission_sync.py` (pengawal hanya aktif bila bendera ditetapkan — gelagat lama tidak berubah).
5. Smoke test endpoint baru pada kedua-dua site; UI disemak via render (alat GUI browser tiada dalam sesi ini).