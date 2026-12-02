# Pelan: Travel Manager — UI konsisten, responsif & light/dark

## 1. Context

Desk page `travel-manager` (`travel_booking/module_admin_portal/page/travel_manager/`: 24 fail JS = 22,546 baris, CSS 4,486 baris) memuat **tiga sistem reka bentuk bertindih**:

- `.tblk-*` — senarai booking (`public/js/booking_list.js` + `public/css/booking_list.css`) → **rujukan** yang pemilik berkenan.
- `.mba-*` — Booking Group / Booking Order / Rooming (~1,560 gunaan; 84% daripada CSS page).
- `.tm-*` — trip / tarikh / pakej / customer / traveller (~945 gunaan).

Masalah: (a) direktori Traveller/Customer/Tarikh/Offer/Addon hanya ada jadual 9–12 lajur → skrol mendatar pada telefon; (b) mod gelap pecah di banyak tempat; (c) komponen sama (jadual, badge, strip ringkasan, tab) ditakrif 3–4 kali dengan rupa berbeza.

**Fakta framework yang menentukan pelan** (disahkan pada sumber Frappe + `desk.bundle` terkompil):

- Frappe `17.0.0-dev` membawa **Bootstrap 4.6.2, bukan 5**. `data-toggle`, `text-right`, `ml-auto`, `custom-control`, `font-weight-bold` ialah kelas stok yang sah. `data-bs-*`, `.form-select`, `.offcanvas`, `.g-*` tidak wujud dan tidak akan digunakan.
- Frappe hanya temaikan sebahagian komponen Bootstrap. `.card` (`#fff`), `.nav-tabs .nav-link.active` (`#fff`/`#525252`), `.breadcrumb` (`#ededed`), `.page-link`, `.table-light`, `.badge-light`, `.input-group-text` **kekal terang dalam mod gelap**. Yang memang bertema: `.frappe-card`, `.es-badge`, `.table`, `.form-control`, `.btn-default/.btn-primary`, `.alert.alert-*`, `.modal-content`, `.dropdown-menu`, utiliti `.text-ink-*` / `.bg-surface-*`.
- Pemboleh ubah dirujuk tetapi **tiada**: `--brand-primary`, `--bs-success/danger/warning`, `--body-bg`. Alias `--card-bg/--control-bg/--border-color/--text-muted` wujud tetapi ditandakan DEPRECATED pada cabang ini. Mod gelap = atribut `[data-theme="dark"]` pada `<html>`.
- CSS/JS page dibaca mentah & disuntik; dokumen page disimpan dalam `localStorage["_page:travel-manager"]` sehingga versi build berubah. Aset `public/` bergantung `?v=` dalam `hooks.py`.

## 2. Keputusan reka bentuk

1. **Standard** = Bootstrap 4.6.2 (seperti dibawa Frappe) + token Frappe Espresso kanikal.
2. **Rujukan susun atur** = senarai booking. Semua senarai/direktori mengikut susunan yang sama.
3. **Tiada warna literal** atau fallback `#…` dalam CSS/JS app selepas migrasi.
4. **Skop kit = `body.tm-page`**, ditoggle shell ikut route — dialog yang dibuka dari page turut terlibat, page Desk lain tidak terjejas.
5. **Kekalkan** keputusan susun atur pemilik yang tercatat dalam komentar (nilai `field()` tebal, footer TRIP INFORMATION `p-0`, grid ber-gutter biasa, app bar gradien jenama).
6. **Tiada perubahan** pada route, nama fungsi, API, nama fail. Rupa page booking (rujukan) tidak diubah — hanya pembetulan tema.
7. Emoji sedia ada **dikekalkan**; ikon Frappe (`frappe.utils.icon`) hanya pada toolbar komponen baharu, menyamai toolbar rujukan.

## 3. Wireframe — senarai/direktori

```
┌ APP BAR (gradien jenama, sticky)   🧭 Travel Manager      ☰  ⟳ ┐
│ [Trip ▾] [Booking ▾] [Customer]            (tab ≥768px)        │
├ Travel Manager › Trip › …                    (breadcrumb)      ┤
│ Tajuk seksyen (123)                       [+ Tindakan utama]    │
│ ┌ Ringkasan │ n aktif │ n draf │ jumlah ─────────────────────┐  │
│ ┌ [Cari………… ✕] [Penapis ▾] [Tapis…]   [Kolum ▾] [10 baris ▾] ┐ │
│  <992px: KAD (grid ≥240px)         ≥992px: JADUAL + sticky thead │
│  ‹ 1 2 3 ›  Muka 1/5                 Showing 25 of 120           │
└──────────────────────────────────────────────────────────────────┘
```
Halaman detail: kad `.card` → `row` + `col-12 col-md-6` → jadual dalam `.table-responsive`. Telefon: kad menegak, medan satu lajur.

## 4. Bootstrap layout (stok)

- **Kad:** `.card > .card-header.d-flex.flex-wrap.align-items-center.gap-2 + .card-body + .card-footer` (helper `card()` sedia ada).
- **Senarai:** kelas komponen rujukan diguna semula — `.tblk-section-title` + `.tblk-count-pill` → `.tblk-summary` → `.tblk-toolbar` → `.tblk-cards` / `.tblk-table-wrap > .tblk-table` → `.pagination.pagination-sm` + `.tblk-showing`.
- **Jadual detail:** `.table.table-sm.table-hover` dalam `.table-responsive`.
- **Badge:** `.es-badge` stok (`data-theme="green|blue|amber|red|gray|orange|yellow|cyan|violet"`, `data-size="sm"`).
- **Tab:** `.nav.nav-tabs > .nav-item > .nav-link` + `.tab-pane`.
- **Bentuk:** `.form-control.form-control-sm`, `.custom-control.custom-switch`, `.input-group`, `row` + `col-12 col-md-*`.

## 5. Responsive notes

- `md 768` = navigasi (☰ menu ↔ tab atas; sempadan telefon Frappe). `lg 992` = kad ↔ jadual (serasi `isDesktop()` di `tm_booking.js` dan `matchMedia` di `traveller_list.js`). `xl 1200` = rail L3. Pertanyaan custom 767/720/600/575/480/1100/1199 diselaraskan ke nilai ini.
- Telefon: menu panel `max-height` + skrol (`dvh`); `pointer: coarse` → `.btn-xs` ≥32px dan checkbox 18px; tiada skrol mendatar page (jadual detail skrol dalam kad).
- Elak `p-4`/`p-5` (Frappe sendiri menandakan nilainya masih berubah pada cabang develop).

## 6. Pemetaan token (lama → Frappe Espresso)

| Lama | Kanikal |
|---|---|
| `var(--card-bg,#fff)` | `var(--surface-base)` |
| `var(--control-bg, …)` | `var(--surface-gray-2)` |
| `var(--text-color,#…)` / `var(--text-muted,#…)` | `var(--ink-gray-8)` / `var(--ink-gray-6)` |
| `var(--border-color,#e2e2e2)` | `var(--outline-gray-2)` (garis) / `--outline-gray-1` (halus) |
| `var(--brand-primary, var(--blue-500))` | teks `--ink-blue-8`, isi `--surface-blue-2`, garis `--outline-blue-3` |
| badge `--green-100` + `--green-700` | `.es-badge data-theme="green"` |
| `--border-radius*`, `#fdfdee`, `#f9f9f9`, `#ffeccf`, `#ddf2d8`, `#e9e9ff`, `#fef3c7` | `--radius` / `--radius-md`; `--surface-gray-1`, `--surface-{amber\|green\|violet\|yellow}-2` |
| `font-size: 11/12/12.5/13px` (215 tempat) | `var(--text-sm)`, `calc(var(--text-sm) - 1px)`, `var(--text-base)` |
| JS `C.gray/green/orange/red/blue` (heks) | nama tona `'gray'\|'green'\|'amber'\|'red'\|'blue'` — tandatangan `badge()` kekal, ~130 tapak panggil tanpa ubah |
| `text-primary` / `text-success` / `text-danger` / `text-warning` | `text-ink-gray-9` / `text-ink-green-7` / `text-ink-red-6` / `text-ink-yellow-7` |

**Dark bridge** (CSS baharu ~70 baris, skop `body.tm-page`, hanya untuk komponen Bootstrap yang Frappe tidak temaikan): `.card` + `.card-header/footer`, `.nav-tabs .nav-link.active`, `.breadcrumb`, `.page-link`, `.table-light` / `.thead-light` / `.table-primary`, `.input-group-text`, `.custom-control-input:checked`. Selektor tepat disahkan melalui harness.

## 7. Fasa pelaksanaan (setiap fasa boleh dihantar berasingan)

**F0 — Asas & shell**
- `travel_manager.css`: tulis semula bahagian 1–621 (shell) dengan token kanikal; tambah §0 dark bridge; buang `bg-white` breadcrumb.
- `travel_manager.js`: toggle `body.tm-page` dalam `frappe.router.on('change')`; menu panel `max-height` + skrol.
- `public/css/booking_list.css`, `search_box.css`: tukar ke token kanikal; strip ringkasan `#fdfdee` → `--surface-gray-1`.

**F1 — Helper kongsi** (perubahan di sini merebak ke semua seksyen `tm_*`)
- `tm_shared.js`: `badge()` → `.es-badge` tanpa `style` inline; `C` jadi nama tona; `tmTable()` balut `.table-responsive`; **`tmDataTable()` v2** — API sedia ada kekal, markup mengikut rujukan (tajuk+pill, strip ringkasan, toolbar, **kad telefon <992px** + jadual ≥992px, pager `.pagination`), pilihan baharu `card(row)` dan `summary`.
- `public/js/booking_list.js`: `badge()` → `.es-badge`.

**F2 — Senarai & direktori** (10 paparan): `tm_trip_list.js`, `tm_cruise_schedule.js`, `tm_trip_addon.js`, `tm_dates_directory.js`, `tm_package_offers.js`, `tm_traveller_dir.js`, `tm_addon_booking.js`, `tm_customer.js` (senarai), `tm_trip_directory.js`, `tm_trip_sales.js`
- Setiap seksyen: takrif `card(row)` untuk kad telefon + strip ringkasan melalui kit. Kad memakai kelas/atribut data yang sama dengan baris jadual supaya handler delegated sedia ada terus berfungsi.

**F3 — Halaman detail & borang**: `tm_customer.js` (detail), `tm_travel_date.js`, `tm_package_admin.js`, `tm_trip_website.js`, `tm_new_trip_wizard.js`, `tm_booking_wizard.js`
- `.table-responsive` pada semua jadual mentah; kelas literal → utiliti bertema; semak susunan medan pada telefon.

**F4 — Keluarga Booking (`.mba-*`, pembetulan sahaja)**: `travel_manager.css` 622–4390 + helper `badge()` dalam `tm_booking.js`
- Buang "lapisan standard" yang memaksa `background:#fff` pada input & butang (baris 3463–3530); semua literal → token; `.mba-badge` → `.es-badge`; buang selektor rosak `traveller {}`. Markup JS tidak diubah selain helper badge.

**F5 — Pengesahan & serah**
- Naikkan `?v=` dalam `hooks.py` bagi setiap aset `public/` yang berubah.

## 8. Pengesahan

1. **Sintaks:** `node --check` pada semua `public/js`; skrip page disatukan semula (emulasi `render_include`) lalu `node --check`.
2. **Harness statik** di `/tmp` (luar repo): markup baharu + CSS Desk sebenar (`sites/assets/frappe/dist/css/desk.bundle.*.css`) + CSS app; `data-theme="light|dark"`; tangkapan skrin pada 375 / 768 / 1280 px untuk shell, senarai, detail dan Booking Order. Ia menguji CSS & susun atur sahaja — JS page tidak dijalankan.
3. **Semakan anda di Desk** — saya sediakan checklist per route (light + dark + lebar telefon). Nota: CSS page disimpan dalam `localStorage`; perlu developer mode ATAU `bench build` supaya perubahan kelihatan, dan `bench --site <site> clear-cache` selepas `hooks.py` berubah.

**Saya tidak boleh buat tanpa kebenaran anda:** log masuk ke site untuk semakan langsung (tiada jawapan diterima), `bench build` / `clear-cache`, dan `commit`.

## 9. Luar skop — syor untuk pertimbangan anda

- Buang page deprekat `manage-booking-app` (8,430 baris JS+CSS) dan fail mati `tm_booking_mgmt.js` — perlukan patch kerana ia ialah dokumen Page standard.
- Baiki pautan mati sidebar (`/app/travel-booking`, `/app/trip-manager`).
- Ganti emoji dengan ikon Frappe secara menyeluruh.
- Simpan analisa struktur sebagai `README.md` dalam direktori page.