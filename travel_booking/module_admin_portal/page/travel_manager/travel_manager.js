// travel_booking/module_admin_portal/page/travel_manager/travel_manager.js
// TRAVEL MANAGER v83 — SIDEBAR <a> OPEN-IN-NEW-TAB + SUB-MENU
// (v83 [Dec 2026, arahan pemilik]: item sidebar ber-route kini <a href>
//  SEBENAR — right-click → "Open link in new tab" & middle-click jalan
//  native (klik kiri masih SPA set_route). Trip ber-anak SEMULA: Travel
//  Date + Package Offers jadi sub-menu Trip; 'All Booking' → 'Booking'
//  (INDUK — anak: by Group Batch, Reservation); 'All Booking Addon' →
//  'Addon Booking' (INDUK — anak: Addon Reservation); 'All Travellers'
//  → 'Travellers'; 'Cancellation Request: Booking | Addon' →
//  'Cancellation Request'.)
// TRAVEL MANAGER v12 — MENU NAVIGATION 5 BAHAGIAN
// (v12 [Dec 2026]: sidebar distruktur semula mengikut MENU NAVIGATION
//  baharu pemilik — 5 header bahagian TIDAK boleh diklik (Product
//  Management / Booking Management / Individuals / Sales / Configuration)
//  dengan item rata di bawah setiap satu; collapsible kekal HANYA untuk
//  sub-menu Definitions. 16 view baharu (flight-schedule, booking-timeline,
//  reservations, addon-reservations, cancellation-requests, b2b-partners,
//  crew, vouchers, price-rules, affiliates, price-categories,
//  trip-destinations, flight-airlines, flight-airports, app-settings,
//  website-settings) dipacu API admin baharu (*_admin.py — corak
//  role-gated sedia ada). v8.2: top app bar; v6: directory + left nav
//  panel; v7: table list + grid; v8.1: on phones the nav
//  [layout v11] moved into a LEFT SIDEBAR with a floating ☰ toggle button,
//  so Frappe's own phone nav (bottom bar) stays untouched;
//  v9 MIGRASI CSS GLOBAL (Nov 2026): komponen custom diganti KOMPONEN STOK
//  Bootstrap Frappe (desk.bundle.css) — .card/.card-header/.card-body/
//  .card-footer untuk panel, .breadcrumb untuk tm-bc, .nav-tabs/.tab-pane
//  untuk tab pakej, .table-sm untuk jadual, dan utiliti Bootstrap/
//  Tailwind-named (d-flex/gap-*/text-muted/text-ink-*) untuk layout. CSS
//  page tinggal untuk sidebar kiri/shell/odds sahaja;
//  v10 UI KIT BERTEMA (Nov 2026): standard = kelas/utiliti yang DITAKRIF
//  desk.bundle.css Frappe v17 + token Frappe Espresso — build v17 TIDAK
//  membawa pakej Bootstrap penuh; utiliti Bootstrap yang dipakai tapi
//  tiada takrifan dishim oleh §0b travel_manager.css (audit 19 Dec 2026)
//  — lihat kepala travel_manager.css. Semua senarai/direktori mengikut susun atur
//  SENARAI BOOKING (rujukan): tajuk+pill → strip ringkasan → toolbar →
//  kad (<992px) / jadual (≥992px) → pager (tmDataTable, tm_shared.js).
//  Mod gelap: Frappe hanya temaikan sebahagian komponen Bootstrap, jadi
//  shell menoggle kelas skop body.tm-page (ikut route) — dark bridge §0
//  dalam CSS hanya berkuat kuasa pada page ini & dialognya.
//  Helper kongsi: loading() secTitle() field() infoGrid().)
//
//   APP BAR (top, sticks on scroll)          CONTENT
//   🧭 Travel Manager            ☰  ⟳        breadcrumb strip
//   [🗺️ Trip ▾][👥 Booking Group][📄 Booking] .tm-body (cards on phone,
//                                              tables ≥992px)
//   PRODUCT MANAGEMENT
//   🗺️ Trip                 →  trip list → trip directory
//      ├─ 📅 Travel Date     → direktori SEMUA tarikh aras-trip — bulk
//      │                       manage & monitor (sub-menu Trip — v83)
//      └─ 📦 Package Offers  → direktori SEMUA offer aras-trip — bulk
//                              (sub-menu Trip — v83)
//   🚢 Cruise Schedule       → sailing schedule list → schedule detail
//   ✈️ Flight Schedule       → direktori Flight documents (PNR)
//   🎁 Addon                 → addon list → addon detail (pakej harga)
//   BOOKING MANAGEMENT
//   📊 Booking Dashboard Timeline → KPI + departures + status
//   👥 Booking               → route 'booking' — senarai FLAT semua
//                              booking, created on terkini dahulu
//      ├─ 🗂️ by Group Batch  → route 'booking-group' — view penuh
//      │                       kumpulan booking (group/batch → detail →
//      │                       booking info → rooming; 'new' = wizard)
//      └─ 🎫 Reservation     → route 'reservations' — direktori
//                              Booking Reservation semua booking
//   🎁 Addon Booking         → route 'addon-booking' — senarai flat
//                              semua Booking Addon merentas trip
//      └─ 🎟️ Addon Reservation → route 'addon-reservations' — direktori
//                              baris Booking Addon Item semua order
//   ⚠️ Cancellation Request  → keputusan pembatalan Booking | Addon
//   INDIVIDUALS
//   🧳 Travellers            → route 'traveller' — direktori semua profil
//                              doctype Traveller (Customers / Customers
//                              B2B / Crew juga item bahagian ini)
//
// [v83] SEMUA item ber-route = <a href> sebenar — klik kiri = SPA
// (set_route); right-click / middle-click / Ctrl-click = pelayar buka
// URL dalam TAB BAHARU secara native. Item ber-anak (Trip, Booking,
// Addon Booking, Voucher, Price Rules, Sales Person, Affiliate,
// Definitions) dapat caret ▾ — klik caret buka/tutup COLLAPSIBLE
// section (.tm-side-sub); label induk ber-route kekal navigasi ke
// route induk. Keadaan terbuka/sorok (hide/show sidebar) kekal
// melalui localStorage.
//
// PHONE (<992px): sidebar jadi off-canvas — dibuka daripada butang ☰
// terapung dengan backdrop; Frappe's phone nav (bottom bar: Home/Search/…)
// remains active, which is why this page no longer draws its own bottom bar.
//
// ROUTING:
//   /app/travel-manager          → Trip (list)
//   /app/travel-manager/trip     → Trip (list — legacy 'trip-management'
//                                  is still accepted and lands here)
//   /app/travel-manager/trip/new-trip      → 3-step "New Trip" wizard
//                                            (full page, not a modal)
//   /app/travel-manager/trip/<TRIP>        → trip directory
//   /app/travel-manager/cruise-schedule    → Cruise Schedule (list)
//   /app/travel-manager/cruise-schedule/<SCHEDULE> → schedule detail
//   /app/travel-manager/trip-addon         → Trip Addon (list)
//   /app/travel-manager/trip-addon/<ADDON> → addon detail (pakej)
//   /app/travel-manager/travel-dates       → Travel Dates (direktori
//                                            semua tarikh aras-trip)
//   /app/travel-manager/package-offers     → Package Offers (direktori
//                                            semua offer aras-trip)
//   [v12 — menu navigation 5 bahagian]
//   /app/travel-manager/flight-schedule    → Flight Schedule (direktori
//                                            doctype Flight)
//   /app/travel-manager/booking-timeline   → Booking Dashboard Timeline
//                                            (KPI + departures + status)
//   /app/travel-manager/booking            → Booking (senarai
//                                            FLAT semua booking — creation
//                                            DESC, tanpa travel date)
//   /app/travel-manager/booking/<BK>       → PAGE BOOKING ORDER dalam
//                                            direktori senarai ini
//   /app/travel-manager/booking-group      → Booking by Group | Batch (view
//                                            penuh; booking-group/batch|group
//                                            /<id>, booking-group/<BK>,
//                                            booking-group/rooming/<kind>/<id>,
//                                            booking-group/new = wizard)
//   /app/travel-manager/booking-group/group/<G>/<BK>
//   /app/travel-manager/booking-group/batch/<B>/<BK>
//                                          → PAGE BOOKING ORDER dalam
//                                            direktori group/batch itu
//   /app/travel-manager/addon-booking      → Addon Booking (senarai flat
//                                            semua Booking Addon — creation
//                                            DESC)
//   /app/travel-manager/reservations       → Booking Reservation
//                                            (direktori Booking Reservation)
//   /app/travel-manager/addon-reservations → Addon Reservation
//                                            (direktori baris Booking
//                                            Addon Item)
//   /app/travel-manager/cancellation-requests
//                                          → Cancellation Request
//                                            (tab + keputusan)
//   /app/travel-manager/traveller          → Travellers (direktori
//                                            profil doctype Traveller —
//                                            carian server-side)
//   /app/travel-manager/customer           → Customers (direktori semua
//                                            customer — carian server-side,
//                                            sortable, column-toggle)
//   /app/travel-manager/customer/<NAMA>    → detail customer (info, contacts,
//                                            alamat billing, monitoring
//                                            tunggakan/credit/loyalty,
//                                            bookings, B2B partner)
//   /app/travel-manager/customer/<NAMA>/<BK>
//                                          → PAGE BOOKING ORDER dalam
//                                            direktori customer itu
//   /app/travel-manager/b2b-partners       → Customers B2B (direktori
//                                            Travel B2B Partner)
//   /app/travel-manager/crew               → Crew (direktori doctype Crew;
//                                            slot/Gantt di /app/travel-
//                                            resources)
//   /app/travel-manager/vouchers           → Voucher (direktori + toggle)
//   /app/travel-manager/price-rules        → Price Rules (direktori + toggle)
//   /app/travel-manager/sales-persons/dashboard → Dashboard Sales Person
//                                            (PAGE UTAMA menu Sales Person;
//                                            anak: Sales Person, Sales
//                                            Commission, Sales Payout,
//                                            Sales Groups, Sales Setting)
//   /app/travel-manager/affiliates/dashboard → Dashboard Affiliate (Sales
//                                            Partner — PAGE UTAMA menu;
//                                            anak: Affiliate, Affiliate
//                                            Commission, Affiliate Payout,
//                                            Affiliate Setting)
//   /app/travel-manager/sales-settings     → Sales Setting (page khas —
//                                            Sales Team Settings)
//   /app/travel-manager/affiliate-settings → Affiliate Setting (page khas —
//                                            Affiliate Settings)
//   /app/travel-manager/price-categories   → Definitions: Manage Price
//                                            Category (reuse trip_manager)
//   /app/travel-manager/trip-destinations  → Definitions: Manage Trip
//                                            Destinations
//   /app/travel-manager/flight-airlines    → Definitions: Manage Flight
//                                            Airlines
//   /app/travel-manager/flight-airports    → Definitions: Manage Flight
//                                            Airports
//   /app/travel-manager/app-settings       → App Setting (Travel Settings +
//                                            Trip Organizers)
//   /app/travel-manager/website-settings   → Website Setting (Travel
//                                            Website)
//   /app/travel-manager/booking-management → dialih ke route 'booking-group'
//                                            (legacy — kandungan dipindah)
//
// PAGE BOOKING ORDER (tm_booking_view.js) ialah komponen BEBAS — setiap
// direktori yang berakhir dengan nama booking membukanya TANPA menukar
// direktori (crumb induk kekal, butang kembali ke senarai asal, Prev/Next
// ikut senarai asal). Lihat show_booking_order() di bawah.
//
// All operations go through role-gated APIs — NO direct DocType access.
// Active/Retired/Cancelled approvals: Tour Manager/System Manager only.
// Styling: travel_manager.css (loaded by Page.load_assets as page style).
//
// STRUKTUR FAIL (Nov 2026): page dipecah kepada sub-pakej seksyen
// dalam folder ini dan digabung semula server-side oleh
// frappe.model.utils.render_include (concatenation — scope IIFE
// page kekal sama; corak manage_booking_app). Fail ini = SHELL:
// pendaftaran page, sidebar kiri, navigasi, state, router.
//   tm_shared.js          — helper & komponen UI kongsi (badge .es-badge,
//                           card/tmTable, tmDataTable = SENARAI GENERIK
//                           susun atur rujukan, summaryStrip, kad info trip)
//   tm_trip_list.js       — senarai trip (L1)
//   tm_cruise_schedule.js — senarai + detail cruise schedule
//   tm_trip_addon.js      — senarai + detail trip addon (pakej harga)
//   tm_booking_list.js    — senarai FLAT semua booking (route 'booking')
//                           ← RUJUKAN susun atur semua senarai page ini
//   tm_booking.js         — Booking Group: L1 senarai group/batch + L2
//                           detail (controller BookingManagement; di dalamnya
//                           di-include traveller_list.js, rooms_list.js,
//                           rooming_board.js, tm_booking_view.js)
//   tm_booking_view.js    — PAGE BOOKING ORDER (L3) — komponen bebas,
//                           dibuka dalam direktori mana-mana pemanggil
//   tm_booking_wizard.js  — wizard booking baharu (booking-group/new)
//   tm_traveller_dir.js   — direktori profil traveller (route 'traveller')
//   tm_addon_booking.js   — senarai flat Booking Addon (route
//                           'addon-booking')
//   tm_package_admin.js   — admin travel date & package offer
//   tm_travel_date.js     — date directory (rooming, pakej)
//   tm_dates_directory.js — direktori semua tarikh aras-trip (bulk)
//   tm_trip_directory.js  — trip directory (senarai tarikh)
//   tm_trip_sales.js      — senarai jualan satu trip
//   tm_trip_website.js    — CMS kandungan website trip
//   tm_new_trip_wizard.js — wizard trip baharu
//   tm_customer.js        — direktori + detail customer (Nov 2026)
//   [v12 Dec 2026 — menu navigation 5 bahagian]
//   tm_flight_schedule.js — direktori Flight Schedule (Product Mgmt)
//   tm_booking_timeline.js— Booking Dashboard Timeline (KPI+departures)
//   tm_reservations.js    — All Booking Reservations + All Addon Reservation
//   tm_cancellation.js    — Cancellation Request: Booking | Addon (tab)
//   tm_b2b.js             — direktori Customers B2B
//   tm_crew.js            — direktori Crew
//   tm_voucher.js         — [v14] Voucher: vouchers/list (senarai urus
//                          + modal detail: usage history / toggle /
//                          edit / delete) & vouchers/history[/<vch>]
//   tm_promotions.js      — [v16] Dashboard BERASINGAN per enjin promosi
//                          (page utama): vouchers/dashboard &
//                          price-rules/dashboard — KPI + TOP promo +
//                          expiring + aktiviti terkini
//   tm_price_rule.js      — [v15] Price Rule (konsep voucher):
//                          price-rules/list (senarai urus + modal
//                          detail: usage history / toggle / edit /
//                          delete) & price-rules/history[/<rule>]
//   tm_affiliate.js       — direktori Affiliate (Sales Partner, BACA sahaja)
//   tm_sales_team.js      — [v80] Sales Team: direktori + detail Sales
//                          Group / Sales Person + ledger komisen
//                          (menggantikan tm_sales_performance.js yang
//                          DIBUANG — laporan 90 hari tanpa group/komisen)
//   tm_sales_payout.js    — [v81] Sales Team: Tutup Bulan (tier & bonus HoS)
//                          + Payout (JE, PE, baucar bayaran) + cas semula
//                          + [Dec 2026] Release Early — lepaskan komisen
//                          Provisional terpilih ke period semasa (advanced
//                          payout, bahagian base sahaja; bendera
//                          released_early + pengawal sync kedua-dua modul)
//   tm_sales_dashboard.js — [Dec 2026 reorganize] Dashboard berasingan
//                          (page utama menu Sales Person & Affiliate):
//                          sales-persons/dashboard & affiliates/dashboard —
//                          KPI + TOP person/group/affiliate + status
//                          komisen/payout + aktiviti terkini
//   tm_definitions.js     — enjin direktori master generik (4 Definitions)
//   tm_settings.js        — App Setting + Website Setting (single editor)
//   tm_sales_settings.js  — [Dec 2026] Sales Setting + Affiliate Setting —
//                          halaman khas (page utama tetapan; user tidak
//                          buka borang doctype terus)
//   (tm_booking_mgmt.js   — view lama, DIBUANG Dec 2026 — telah DEPREKAT
//                          dan tidak pernah di-include)

frappe.pages['travel-manager'].on_page_load = function (wrapper) {
	const page = frappe.ui.make_app_page({
		parent: wrapper,
		title: __('Travel Manager'),
		single_column: true,
		// Frappe's phone nav (bottom bar) stays enabled — this page's own
		// navigation lives in the left sidebar (tm-sidebar) instead.
	});

	// Page width follows the Frappe layout setting (User Settings → Layout:
	// Compact / Full Width) — a shortcut to the framework's global toggle,
	// same as the manage-booking-app page.
	page.add_menu_item(__('Toggle Full Width'), () => {
		frappe.ui.toolbar.toggle_full_width();
	});

	// Skop kit UI — body.tm-page (§0 travel_manager.css). Ditoggle semula
	// pada setiap perubahan route (lihat frappe.router.on di bawah) supaya
	// hanya page ini + dialog yang dibuka daripadanya terlibat.
	document.body.classList.add('tm-page');

	// [layout v11] Header & navigation bar DIBUANG — navigasi pindah ke
	// sidebar kiri (render_nav). Navbar desk + sidebar workspace Frappe +
	// .page-head disembunyikan melalui CSS §1 (skop body.tm-page).
	wrapper.querySelector('.page-head').innerHTML = '';

	// Content lives in .layout-main-section (the custom-page mount convention
	// — same as manage-booking-app). Sidebar kiri fixed-position; .tm-main
	// mengisi baki lebar (CSS §2).
	$(wrapper).find('.layout-main-section').html(`
		<button type="button" class="tm-side-toggle-btn"
			title="Hide/show menu" aria-label="Toggle navigation sidebar"
			aria-expanded="true">
			<span aria-hidden="true">☰</span>
		</button>
		<aside class="tm-sidebar" aria-label="${__('Travel Manager sections')}"></aside>
		<div class="tm-side-backdrop" aria-hidden="true"></div>
		<div class="tm-main">
			<div class="tm-toolbar">
				<nav><ol class="breadcrumb tm-bc mb-0"></ol></nav>
				<button type="button" class="tm-refresh"
					title="Reload" aria-label="Reload">
					<span aria-hidden="true">⟳</span>
					<span class="tm-refresh-label">Reload</span>
				</button>
			</div>
			<div class="tm-body"></div>
		</div>
	`);

	window.TravelManager = (function () {
		const $body = $(wrapper).find('.tm-body');

		// ── STANDARD PRAKTIS (Nov 2026): setiap DIV anak terus body kad
		// (.card-body Bootstrap) WAJIB ber-ID & ber-class — margin praktis
		// my-2 (utiliti stok) diberi kepada div kosong identiti.
		// MutationObserver menjamin ia pada SEMUA halaman & render akan
		// datang tanpa perlu ingat secara manual.
		const tagPanelBodyDivs = () => {
			wrapper.querySelectorAll('.card-body').forEach((body, bi) => {
				Array.from(body.children).forEach((child, ci) => {
					if (child.tagName !== 'DIV') return;
					if (!child.id) child.id = `tm-blk-${bi}-${ci}`;
					if (!child.className) child.className = 'my-2';
				});
			});
		};
		if (wrapper) {
			new MutationObserver(tagPanelBodyDivs)
				.observe(wrapper, { childList: true, subtree: true });
			tagPanelBodyDivs();
		}
		const $bc = $(wrapper).find('.tm-bc');
		const $sidebar = $(wrapper).find('.tm-sidebar');
		const $sideBackdrop = $(wrapper).find('.tm-side-backdrop');
		const $sideToggleBtn = $(wrapper).find('.tm-side-toggle-btn');
		// ── Navigasi footer kad TRIP INFORMATION (DELEGATED — sekali sahaja
		// di shell, kekal hidup selepas setiap $body.html() render; footer
		// Details | Website | Sales terbina dalam tripInfoCardHtml).
		$body.on('click', '.tm-dir-detail', function () {
			frappe.set_route('travel-manager', 'trip', $(this).data('trip'));
		});
		$body.on('click', '.tm-dir-website', function () {
			frappe.set_route('travel-manager', 'trip', $(this).data('trip'), 'website');
		});
		$body.on('click', '.tm-dir-sales', function () {
			frappe.set_route('travel-manager', 'trip', $(this).data('trip'), 'sales');
		});

		const isManager = frappe.user.has_role('Tour Manager') || frappe.user.has_role('System Manager');

		// ══ SUB-PAKEJ HELPER KONGSI ══
		{% include "travel_booking/module_admin_portal/page/travel_manager/tm_shared.js" %}

		// [v12 Dec 2026] NAV BER-GRUP (menu navigation baharu pemilik):
		// 5 header bahagian TIDAK boleh diklik (title saja); item rata di
		// bawah setiap bahagian. Collapsible (caret ▾) kekal HANYA untuk
		// item ber-anak TANPA route sendiri (Definitions). Bekas sub-menu
		// Trip/Booking dipermetahkan jadi item rata (arahan menu).
		const NAV = [
		{ title: 'Product Management', items: [
			// [v83 arahan pemilik] Trip ber-anak SEMULA — klik induk →
			// senarai trip; Travel Date & Package Offers jadi sub-menu
			// (caret ▾, corak Voucher).
			{ key: 'trip', route: 'trip', icon: '🗺️',
				label: 'Trip', desc: 'Trip list + directory',
				children: [
					{ key: 'travel-dates', route: 'travel-dates', icon: '📅',
						label: 'Travel Date',
						desc: 'All date groups across trips — bulk manage & monitor' },
					{ key: 'package-offers', route: 'package-offers', icon: '📦',
						label: 'Package Offers',
						desc: 'All offers across trips — bulk manage & monitor' },
				] },
				{ key: 'cruise-schedule', route: 'cruise-schedule', icon: '🚢',
					label: 'Cruise Schedule', desc: 'Sailing schedules & cabin rates' },
				{ key: 'flight-schedule', route: 'flight-schedule', icon: '✈️',
					label: 'Flight Schedule',
					desc: 'Flight documents (PNR) — seats, airline, route' },
				{ key: 'trip-addon', route: 'trip-addon', icon: '🎁',
					label: 'Addon', desc: 'Upsell addons & packages' },
			] },
			{ title: 'Booking Management', items: [
				{ key: 'booking-timeline', route: 'booking-timeline', icon: '📊',
					label: 'Booking Dashboard Timeline',
					desc: 'KPI + upcoming departures + status overview' },
				// [v83 arahan pemilik] 'All Booking' → 'Booking' (INDUK) —
				// klik induk → senarai flat; Booking by Group | Batch +
				// Booking Reservation jadi anak (corak Trip/Voucher).
				{ key: 'booking', route: 'booking', icon: '👥',
					label: 'Booking',
					desc: 'All bookings — flat list, newest first',
					children: [
						{ key: 'booking-group', route: 'booking-group', icon: '🗂️',
							label: 'by Group Batch',
							desc: 'Groups · bookings · travellers · rooms — full booking manager' },
						{ key: 'reservations', route: 'reservations', icon: '🎫',
							label: 'Reservation',
							desc: 'Every traveller reservation across bookings' },
					] },
				// [v83 arahan pemilik] 'All Booking Addon' → 'Addon Booking'
				// (INDUK) — Addon Reservation jadi anak.
				{ key: 'addon-booking', route: 'addon-booking', icon: '🎁',
					label: 'Addon Booking',
					desc: 'All add-on orders across trips — flat list, newest first',
					children: [
						{ key: 'addon-reservations', route: 'addon-reservations', icon: '🎟️',
							label: 'Addon Reservation',
							desc: 'Every add-on line (Booking Addon Item) across orders' },
					] },
				{ key: 'cancellation-requests', route: 'cancellation-requests',
					icon: '⚠️',
					label: 'Cancellation Request',
					desc: 'Cancellation requests — review & decisions' },
			] },
			{ title: 'Individuals', items: [
				// [v83 arahan pemilik] 'All Travellers' → 'Travellers'.
				{ key: 'traveller', route: 'traveller', icon: '🧳',
					label: 'Travellers',
					desc: 'All traveller profiles — docs, contacts, bookings' },
				// [Nov 2026] Direktori customer — urus customer tanpa borang
				// doctype: contacts/address, tunggakan & credit note, bookings,
				// loyalty (bila aktif) + permukaan B2B Partner.
				{ key: 'customer', route: 'customer', icon: '👤',
					label: 'Customers',
					desc: 'All customers — create/edit/delete, balances, bookings, B2B' },
				{ key: 'b2b-partners', route: 'b2b-partners', icon: '🏢',
					label: 'Customers B2B',
					desc: 'Travel B2B Partner — create/edit/delete, users, discounts' },
				{ key: 'crew', route: 'crew', icon: '👷',
					label: 'Crew',
					desc: 'Crew directory — create/edit in-page; slots stay in Travel Resources' },
			] },
			{ title: 'Sales', items: [
				// [v16] Voucher & Price Rules — DASHBOARD ialah page utama
				// setiap enjin promosi: klik parent → dashboard masing2;
				// caret membuka anak (Dashboard / List / Usage History).
				{ key: 'vouchers', route: 'vouchers/dashboard', icon: '🏷️',
					label: 'Voucher',
					desc: 'Voucher dashboard — usage, top promo, expiring, recent',
					children: [
						{ key: 'vouchers-dashboard', route: 'vouchers/dashboard',
							icon: '📊', label: 'Voucher Dashboard',
							desc: 'Ringkasan voucher — KPI, TOP 5, expiring, aktiviti terkini' },
						{ key: 'vouchers-list', route: 'vouchers/list',
							icon: '🏷️', label: 'Voucher List',
							desc: 'Promo vouchers — create, modal detail, toggle, delete' },
						{ key: 'vouchers-history', route: 'vouchers/history',
							icon: '🧾', label: 'Voucher Usage History',
							desc: 'Semua penggunaan voucher — carian & ringkasan' },
					] },
				{ key: 'price-rules', route: 'price-rules/dashboard', icon: '💹',
					label: 'Price Rules',
					desc: 'Price rule dashboard — bookings, top rule, expiring, recent',
					children: [
						{ key: 'price-rules-dashboard', route: 'price-rules/dashboard',
							icon: '📊', label: 'Price Rule Dashboard',
							desc: 'Ringkasan price rule — KPI, TOP 5, expiring, aktiviti terkini' },
						{ key: 'price-rules-list', route: 'price-rules/list',
							icon: '💹', label: 'Price Rule List',
							desc: 'Price rules — create, modal detail, toggle, delete' },
						{ key: 'price-rules-history', route: 'price-rules/history',
							icon: '🧾', label: 'Price Rule Usage History',
							desc: 'Booking yang membawa rule dalam snapshot promosi' },
					] },
				// [Dec 2026 reorganize — arahan pemilik] SALES PERSON — menu
				// INDUK jentera jualan sales person; klik parent → dashboard
				// (corak Voucher). Anak = Dashboard / list Sales Person /
				// Sales Commission / Sales Payout / Sales Groups / Sales
				// Setting (HALAMAN KHAS — user tidak buka borang doctype).
				// Label standard: Sales Person, Sales Payout, Sales
				// Commission, Sales Groups.
				{ key: 'sales-persons', route: 'sales-persons/dashboard', icon: '📈',
					label: 'Sales Person',
					desc: 'Sales person dashboard — teams, commissions, payouts, settings',
					children: [
						{ key: 'sales-persons-dashboard', route: 'sales-persons/dashboard',
							icon: '📊', label: 'Sales Person Dashboard',
							desc: 'KPI + top sales person & groups + commission status + month-end close' },
						{ key: 'sales-persons-list', route: 'sales-persons',
							icon: '📈', label: 'Sales Person',
							desc: 'List of sales persons — profile, registered company, commissions & performance' },
						{ key: 'sales-commissions', route: 'sales-commissions',
							icon: '🧾', label: 'Sales Commission',
							desc: 'Commission ledger by order — base, tier bonus, clawback & net per order' },
						{ key: 'sales-payouts', route: 'sales-payouts',
							icon: '💰', label: 'Sales Payout',
							desc: 'Month-end close, commission payouts & payment vouchers' },
						{ key: 'sales-groups', route: 'sales-groups',
							icon: '🧑‍🤝‍🧑', label: 'Sales Groups',
							desc: 'Sales groups — HoS, commission tier, monthly & annual performance' },
						{ key: 'sales-settings', route: 'sales-settings',
							icon: '⚙️', label: 'Sales Setting',
							desc: 'Sales Team Settings — evaluation currency, approval, clawback (page khas)' },
					] },
				// [Dec 2026 reorganize] AFFILIATE — menu INDUK (Sales Partner):
				// klik parent → dashboard (corak Voucher); anak = Dashboard /
				// list / commission / payout / Affiliate Setting (HALAMAN
				// KHAS — user tidak buka borang doctype). Doctype feature
				// affiliate dimiliki modul 'Affiliate' app ini (migrasi v79);
				// status komisen kekal auto-sync doc_events SO/SI/PE.
				{ key: 'affiliates', route: 'affiliates/dashboard', icon: '🤝',
					label: 'Affiliate',
					desc: 'Affiliate (Sales Partner) dashboard — profiles, commissions, payouts, settings',
					children: [
						{ key: 'affiliates-dashboard', route: 'affiliates/dashboard',
							icon: '📊', label: 'Affiliate Dashboard',
							desc: 'KPI + top affiliates + commission & payout status terkini' },
						{ key: 'affiliates-list', route: 'affiliates',
							icon: '📇', label: 'Affiliate',
							desc: 'List of affiliates — Sales Partner + profil + tambah affiliate baharu' },
						{ key: 'affiliates-commission', route: 'affiliates/commission',
							icon: '🧾', label: 'Affiliate Commission',
							desc: 'Senarai komisen affiliate — status auto-sync dari SO/SI' },
						{ key: 'affiliates-payout', route: 'affiliates/payout',
							icon: '💸', label: 'Affiliate Payout',
							desc: 'Senarai payout komisen — mark paid / regenerate payout' },
						{ key: 'affiliates-settings', route: 'affiliate-settings',
							icon: '⚙️', label: 'Affiliate Setting',
							desc: 'Affiliate Settings — referral, commission, payout schedule, AI (page khas)' },
					] },
			] },
			{ title: 'Configuration', items: [
				{ key: 'definitions', icon: '📚',
					label: 'Definitions', desc: 'Product master definitions',
					children: [
						{ key: 'price-categories', route: 'price-categories',
							icon: '🛏️', label: 'Manage Price Category',
							desc: 'Trip Price Category — rooming/cabin types' },
						{ key: 'trip-destinations', route: 'trip-destinations',
							icon: '📍', label: 'Manage Trip Destinations',
							desc: 'Trip Destination Point — route destinations' },
						{ key: 'flight-airlines', route: 'flight-airlines',
							icon: '🛫', label: 'Manage Flight Airlines',
							desc: 'Flight Airline — airline carriers' },
						{ key: 'flight-airports', route: 'flight-airports',
							icon: '🛬', label: 'Manage Flight Airports',
							desc: 'Flight Airport — airports' },
					] },
				{ key: 'app-settings', route: 'app-settings', icon: '⚙️',
					label: 'App Setting',
					desc: 'Travel Setting + Trip Organizers' },
				{ key: 'website-settings', route: 'website-settings', icon: '🌐',
					label: 'Website Setting',
					desc: 'Travel Website — footer, social, chat, display' },
			] },
		];
		// Cari item nav (item rata ATAU anak Definitions) ikut key — klik
		// handler kongsi.
		const navByKey = (key) => {
			for (const g of NAV) {
				for (const n of g.items) {
					if (n.key === key) return n;
					const c = (n.children || []).find((x) => x.key === key);
					if (c) return c;
				}
			}
			return null;
		};

		// Sub-path LAMA di bawah 'booking' — bukan nama booking; dialihkan
		// ke 'booking-group/<sub>' (view penuh tinggal di sana). Nama booking
		// (BK…) tidak pernah bertembung dengan kata-kata ini.
		const BOOKING_LIST_LEGACY_SUBS = ['batch', 'group', 'rooming', 'new'];

		const state = {
			view: 'trip',  // trip (list) | trip (directory) | travel-date | booking
			trip: null,
			date: null,    // Travel Date name (hierarki ERD: Trip >> Travel Date >> Packages)
			search: '', bkg_search: '', bkg_status: 'All',
		};
		let _bcRoutes = [];  // routes breadcrumb (closure — fix JSON double-parse)

		// ── Sidebar kiri: keadaan hide/show (desktop ≥992px) & off-canvas
		// (telefon <992px). Keadaan kekal melalui localStorage. ──
		const SIDE_KEY_OPEN = 'tm_side_open';      // JSON array section terbuka
		const SIDE_KEY_HIDDEN = 'tm_side_hidden';  // '1' = sidebar disembunyikan

		function set_sidebar(open) {
			// Mod telefon — off-canvas + backdrop.
			$sidebar.toggleClass('open', open);
			$sideBackdrop.toggleClass('open', open);
			$sideToggleBtn.attr('aria-expanded', open ? 'true' : 'false');
		}

		function set_hidden(hidden) {
			// Mod desktop — sorok sidebar, .tm-main mengisi penuh.
			document.body.classList.toggle('tm-side-hidden', hidden);
			try { localStorage.setItem(SIDE_KEY_HIDDEN, hidden ? '1' : '0'); }
			catch (e) { /* storage tidak tersedia */ }
			$sideToggleBtn.attr('aria-expanded', hidden ? 'false' : 'true');
		}

		function render_nav() {
			// Aktif = item key sendiri ATAU mana-mana anak sedang aktif
			// (Definitions: price-categories / flight-airlines / ...).
			const isActive = (n) => !n.external
				&& (state.view === n.key
					|| (n.children || []).some((c) => c.key === state.view));
			// Section terbuka (collapsible) — kekal melalui localStorage;
			// section yang mengandungi view aktif sentiasa dibuka.
			let openSections = new Set();
			try {
				openSections = new Set(
					JSON.parse(localStorage.getItem(SIDE_KEY_OPEN) || '[]'));
			} catch (e) { /* storage tidak tersedia */ }
			NAV.forEach((g) => g.items.forEach((n) => {
				if (isActive(n)) openSections.add(n.key);
			}));

			// Satu item nav — pautan ATAU collapsible ber-anak.
			// [v83 arahan pemilik] Item ber-route kini <a href> SEBENAR
			// (bukan <button>): right-click → "Open link in new tab" dan
			// middle-click pelayar jalan secara NATIVE. Klik kiri biasa
			// masih preventDefault → set_route (SPA, tanpa reload penuh).
			// Item TANPA route (Definitions) kekal <button> — toggle sahaja.
			const sideHref = (n) => `/app/travel-manager/${n.route}`;
			const sideInner = (n) => `
					<span class="tm-nav-icon" aria-hidden="true">${n.icon}</span>
					<span class="tm-side-label">${esc(n.label)}</span>`;
			const renderItem = (n) => {
				const activeCls = isActive(n) ? 'tm-nav-active' : '';
				if (!n.children) {
					return `
					<a href="${esc(sideHref(n))}"
						class="tm-side-link ${activeCls}"
						data-key="${n.key}" title="${esc(n.desc)}">${sideInner(n)}</a>`;
				}
				const open = openSections.has(n.key);
				const parent = n.route
					? `<a href="${esc(sideHref(n))}"
							class="tm-side-link tm-side-parent ${activeCls}"
							data-key="${n.key}" title="${esc(n.desc)}">${sideInner(n)}</a>`
					: `<button type="button"
							class="tm-side-link tm-side-parent ${activeCls}"
							data-key="${n.key}" title="${esc(n.desc)}">${sideInner(n)}</button>`;
				return `
				<div class="tm-side-group ${open ? 'open' : ''}">
					<div class="tm-side-head">
						${parent}
						<button type="button" class="tm-side-caret" data-key="${n.key}"
							aria-haspopup="true" aria-expanded="${open ? 'true' : 'false'}"
							title="Open/close ${esc(n.label)}">
							<span aria-hidden="true">▾</span>
						</button>
					</div>
					<div class="tm-side-sub">
						${n.children.map((c) => `
						<a href="${esc(sideHref(c))}"
							class="tm-side-link tm-side-sub-item ${state.view === c.key ? 'tm-nav-active' : ''}"
							data-key="${c.key}" title="${esc(c.desc)}">${sideInner(c)}</a>`).join('')}
					</div>
				</div>`;
			};

			$sidebar.html(`
				<div class="tm-side-brand">
					<span class="tm-side-brand-logo" aria-hidden="true">🧭</span>
					<span class="tm-side-brand-text">Travel Manager</span>
				</div>
				<nav class="tm-side-nav">
				${NAV.map((g) => `
					<div class="tm-side-title">${esc(g.title)}</div>
					${g.items.map(renderItem).join('')}
				`).join('')}
				</nav>
			`);
			// Dua handler: BUTTON (caret / induk tanpa route) = collapsible
			// section (BUKAN navigasi); ANCHOR (item ber-route) = navigasi
			// + tutup off-canvas telefon.
			const toggle_section = ($group, key) => {
				const open = !$group.hasClass('open');
				$group.toggleClass('open', open);
				$group.find('.tm-side-caret')
					.attr('aria-expanded', open ? 'true' : 'false');
				try {
					const cur = new Set(
						JSON.parse(localStorage.getItem(SIDE_KEY_OPEN) || '[]'));
					if (open) cur.add(key); else cur.delete(key);
					localStorage.setItem(SIDE_KEY_OPEN, JSON.stringify([...cur]));
				} catch (e) { /* storage tidak tersedia */ }
			};
			// BUTTON — caret ATAU induk tanpa route (Definitions) = toggle
			// section, bukan navigasi.
			$sidebar.find('.tm-side-caret, button.tm-side-link').on('click',
				function () {
					const $b = $(this);
					toggle_section($b.closest('.tm-side-group'), $b.data('key'));
				});
			// ANCHOR — klik kiri biasa = navigasi SPA. Klik bermodifikator
			// (Ctrl/Cmd/Shift/Alt) & middle-click TIDAK disekat — pelayar
			// buka href dalam tab baharu secara native (right-click menu
			// "Open link in new tab" juga jalan kerana <a href> sebenar).
			$sidebar.find('a.tm-side-link').on('click', function (e) {
				if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey
					|| e.button !== 0) return;
				e.preventDefault();
				const item = navByKey($(this).data('key'));
				if (!item) return;
				set_sidebar(false);
				// route boleh membawa sub-path 'a/b' (cth. 'vouchers/list') —
				// PECAHKAN dulu kepada segmen: set_route berbilang argumen
				// TIDAK split '/' (make_url encodeURIComponent setiap
				// argumen → 'vouchers%2Flist', link rosak).
				frappe.set_route('travel-manager',
					...String(item.route || '').split('/').filter(Boolean));
			});
		}

		// Toggle hide/show — <992px: off-canvas; ≥992px: sorok/papar
		// sidebar (margin .tm-main melar mengikut CSS §2).
		$sideToggleBtn.on('click', () => {
			if (window.matchMedia('(max-width: 991.98px)').matches) {
				set_sidebar(!$sidebar.hasClass('open'));
			} else {
				set_hidden(!document.body.classList.contains('tm-side-hidden'));
			}
		});
		$sideBackdrop.on('click', () => set_sidebar(false));
		$(document).on('keydown', (e) => {
			if (e.key === 'Escape') set_sidebar(false);
		});
		// Pulihkan keadaan tersembunyi desktop yang terakhir.
		try {
			if (localStorage.getItem(SIDE_KEY_HIDDEN) === '1') set_hidden(true);
		} catch (e) { /* storage tidak tersedia */ }

		function breadcrumb(segments) {
			// segments: [{label, route?: [..]}] — the last one has NO link (current).
			// FIX (Nov 2026): route TIDAK disimpan sebagai JSON dalam data-
			// attribute — jQuery .data() auto-parse JSON attribute kepada
			// array, lalu JSON.parse() lama atas array itu meletup
			// (SyntaxError "travel-manag... is not valid JSON"). Routes
			// disimpan dalam closure array; link hanya bawa indeks.
			_bcRoutes = segments.map((s) => s.route || null);
			// Komponen stok .breadcrumb Bootstrap — pemisah datang daripada
			// CSS .breadcrumb-item + .breadcrumb-item::before (tiada span ›).
			$bc.html(segments.map((s, i) => {
				const isLast = i === segments.length - 1;
				const inner = isLast || !s.route
					? `<strong>${esc(s.label)}</strong>`
					: `<a href="javascript:void(0)" class="tm-bc-link" data-bc-idx="${i}">${esc(s.label)}</a>`;
				return `<li class="breadcrumb-item${isLast ? ' active' : ''}">${inner}</li>`;
			}).join(''));
			$bc.find('.tm-bc-link').off('click').on('click', function () {
				const route = _bcRoutes[$(this).data('bc-idx')];
				if (route && route.length) frappe.set_route(...route);
			});
		}

		// ── BOOKING ORDER VIEW — HOST DIREKTORI (Nov 2026) ──
		// Page SATU booking order (tm_booking_view.js) ialah komponen BEBAS:
		// mana-mana seksyen boleh membukanya dan view KEKAL dalam direktori
		// seksyen itu (crumb, butang kembali & Prev/Next ikut senarai asal).
		// Setiap cabang route yang berakhir dengan nama booking memanggil
		// helper ini dengan:
		//   crumbs — crumb INDUK sehingga direktori pemanggil (crumb nama
		//            booking ditambah di sini)
		//   ctx    — konteks direktori {dir, back, route_for, nav} yang
		//            dibina oleh seksyen pemanggil
		// Seksyen baharu yang nak membuka page booking order = satu cabang
		// route (nama booking sebagai segmen terakhir) + satu fungsi ctx —
		// tiada perubahan pada view. Host sedia ada:
		//   booking/<BK>                      booking_list_dir_ctx (tm_booking_list.js)
		//   booking-group/[group/<G>|batch/<B>/]<BK>
		//                                     booking_group_dir_ctx (tm_booking.js)
		//   customer/<C>/<BK>                 customer_dir_ctx (tm_customer.js)
		function show_booking_order(name, crumbs, ctx) {
			if (!window.BookingManagement) return false;
			breadcrumb([...crumbs, { label: name }]);
			document.body.classList.add('tm-booking-active');
			window.BookingManagement.open_booking(name, ctx);
			return true;
		}

		function handle_route() {
			// Marker CSS view booking (body.tm-booking-active) — diset
			// semula setiap dispatch; branch 'booking' mengaktifkannya
			// semula (lihat bawah). CSS .mba-* global lama di-skop ke
			// class ini supaya view tm lain tak terjejas.
			document.body.classList.remove('tm-booking-active');
			// PARSER ROBUST (bukan indeks tetap): URL boleh muncul dengan
			// shell segment module di depan (cth /desk/module-admin-portal/
			// travel-manager/...) dan Frappe v17 membuangnya secara DINAMIK
			// (take_shell_from — bergantung boot/module_slugs yang sedia).
			// Indeks tetap route[3]/route[5] pecah bila shell hadir/hilang;
			// jadi parse ikut KATA KUNCI: 'trip' → <trip> ['new-trip' |
			// 'date' → <td> ['pkg' → <offer>]].
			const route = frappe.get_route() || [];
			const i = (kw) => route.indexOf(kw);
			const iTrip = i('trip');
			const iSales = i('sales');
			const iWeb = i('website');
			if (iTrip !== -1) {
				const trip = route[iTrip + 1] || null;
				const iDate = i('date');
				const iPkg = i('pkg');
				if (trip === 'new-trip') {
					state.view = 'trip';
					state.trip = null;
					render_nav();
					load_new_trip_wizard();
					return;
				}
				if (!trip) {
					state.view = 'trip';
					render_nav();
					load_trips();
					return;
				}
				state.view = 'trip';
				state.trip = trip;
				state.date = null;
				if (iDate !== -1 && route[iDate + 1]) {
					state.date = route[iDate + 1];
				}
				// [Nov 2026] TAB pakej = toggle DALAM SATU URL (arahan pemilik,
				// corak halaman tarikh): pkg/<offer> TANPA segmen view —
				// kandungan tab (info/itinerary/prices/addons/config) ditoggl
				// in-page; tiada pecahan directory URL per tab.
				render_nav();
				if (state.date && iPkg !== -1 && route[iPkg + 1]) {
					// Hierarki ERD: Trip >> Date >> Package (admin pakej).
					load_travel_package_admin(trip, state.date,
						route[iPkg + 1], route[iPkg + 1]);
				} else if (state.date) {
					load_travel_date(trip, state.date);
				} else if (iWeb !== -1) {
					// Sub-directory kandungan WEBSITE trip (Nov 2026) — urus
					// tab Website doctype Trip tanpa akses borang Trip.
					load_trip_website(trip);
				} else if (iSales !== -1) {
					// Sub-directory jualan trip (dipindah keluar dari
					// trip directory — Nov 2026).
					load_trip_sales(trip);
				} else {
					load_trip_directory(trip);
				}
				return;
			}
			// CRUISE SCHEDULE — senarai + detail (Nov 2026): urus Trip
			// Cruise Schedule tanpa akses borang doctype. Segmen selepas
			// kata kunci = NAMA schedule (kosong → senarai).
			const iCs = i('cruise-schedule');
			if (iCs !== -1) {
				state.view = 'cruise-schedule';
				state.trip = null;
				state.date = null;
				render_nav();
				const sched = route[iCs + 1] || null;
				if (sched) load_cruise_schedule_detail(sched);
				else load_cruise_schedules();
				return;
			}
			// TRIP ADDON — senarai + detail (sub-menu Trip, Nov 2026): urus
			// Trip Addon (produk) + Trip Addon Package (harga/scoping)
			// tanpa akses borang doctype. Segmen selepas kata kunci = NAMA
			// addon (kosong → senarai).
			const iTa = i('trip-addon');
			if (iTa !== -1) {
				state.view = 'trip-addon';
				state.trip = null;
				state.date = null;
				render_nav();
				const addon = route[iTa + 1] || null;
				if (addon) load_trip_addon_detail(addon);
				else load_trip_addons();
				return;
			}
			// TRAVEL DATES — direktori SEMUA Travel Date aras-trip (sub-menu
			// Trip, Nov 2026): pantau & urus semua kumpulan tarikh
			// beramai-ramai (carian, penapis, bulk edit/padam, update
			// segera). Tiada detail view sendiri — baris deep-link ke
			// halaman tarikh sedia ada (trip/<trip>/date/<date>).
			const iTdd = i('travel-dates');
			if (iTdd !== -1) {
				state.view = 'travel-dates';
				state.trip = null;
				state.date = null;
				render_nav();
				load_dates_directory();
				return;
			}
			// PACKAGE OFFERS — direktori SEMUA offer aras-trip (sub-menu
			// Trip, Nov 2026): pantau & urus beramai-ramai (carian, penapis,
			// bulk edit/padam, update segera). Tiada detail view sendiri —
			// baris deep-link ke halaman admin offer sedia ada
			// (trip/<trip>/date/<date>/pkg/<offer>).
			const iPo = i('package-offers');
			if (iPo !== -1) {
				state.view = 'package-offers';
				state.trip = null;
				state.date = null;
				render_nav();
				load_package_offers();
				return;
			}
			// CUSTOMER — direktori SEMUA customer (tab sendiri selepas
			// Booking, Nov 2026). Segmen selepas kata kunci =
			// NAMA customer (kosong → senarai; ada → detail — corak
			// cruise-schedule/trip-addon; router Frappe encode/decode
			// segmen automatik, nama ber-selang selamat).
			const iCu = i('customer');
			if (iCu !== -1) {
				state.view = 'customer';
				state.trip = null;
				state.date = null;
				render_nav();
				const cust = route[iCu + 1] || null;
				// PAGE BOOKING ORDER dalam DIREKTORI CUSTOMER
				// (customer/<C>/<BK>) — baris booking pada detail customer
				// dibuka tanpa meninggalkan customer itu: crumb kekal
				// Travel Manager › Customer › <C> › <BK>, butang kembali ke
				// customer & Prev/Next ikut booking customer tersebut.
				if (cust && route[iCu + 2]) {
					show_booking_order(route[iCu + 2], [
						{ label: 'Travel Manager', route: ['travel-manager'] },
						{ label: 'Customer', route: ['travel-manager', 'customer'] },
						{ label: cust, route: ['travel-manager', 'customer', cust] },
					], customer_dir_ctx(cust));
					return;
				}
				if (cust) load_customer_detail(cust);
				else load_customers();
				return;
			}
			// SALES TEAM (v80) — Sales Groups / Sales Persons / ledger
			// komisen (tm_sales_team.js). Kata kunci 'sales-groups',
			// 'sales-persons', 'sales-commissions'; segmen selepas kata
			// kunci = NAMA (group / sales person) → detail, kosong → senarai
			// (corak cruise-schedule / customer — router Frappe encode/decode
			// segmen nama dengan selang).
			const iStg = i('sales-groups');
			if (iStg !== -1) {
				state.view = 'sales-groups';
				state.trip = null;
				state.date = null;
				render_nav();
				const grp = route[iStg + 1] || null;
				if (grp) load_sales_group(grp);
				else load_sales_groups();
				return;
			}
			const iStp = i('sales-persons');
			if (iStp !== -1) {
				state.trip = null;
				state.date = null;
				// Sub-view 'dashboard' = PAGE UTAMA menu Sales Person (corak
				// 'vouchers/dashboard'); segmen LAIN = NAMA sales person →
				// detail, kosong → senarai (highlight anak 'sales-persons-list').
				if ((route[iStp + 1] || null) === 'dashboard') {
					state.view = 'sales-persons-dashboard';
					render_nav();
					load_sales_person_dashboard();
					return;
				}
				state.view = 'sales-persons-list';
				render_nav();
				const person = route[iStp + 1] || null;
				if (person) load_sales_person(person);
				else load_sales_persons();
				return;
			}
			const iStc = i('sales-commissions');
			if (iStc !== -1) {
				state.view = 'sales-commissions';
				state.trip = null;
				state.date = null;
				render_nav();
				load_sales_commissions();
				return;
			}
			// [v81] TUTUP BULAN & PAYOUT (tm_sales_payout.js) — kata kunci
			// 'sales-payouts'; segmen selepasnya = PERIOD (YYYY-MM) → detail
			// period, atau NAMA payout → butiran payout pada periodnya.
			const iSty = i('sales-payouts');
			if (iSty !== -1) {
				state.view = 'sales-payouts';
				state.trip = null;
				state.date = null;
				render_nav();
				const seg = route[iSty + 1] || null;
				if (!seg) load_sales_payouts();
				else if (/^\d{4}-\d{2}$/.test(seg)) load_sales_period(seg);
				else open_sales_payout(seg);
				return;
			}
			// TRAVELLER — direktori SEMUA profil traveller (doctype
			// Traveller; sub-menu Booking, Nov 2026): datatable
			// carian server-side (nama/IC/pasport/emel/telefon), penapis
			// status/kewarganegaraan/kategori umur, agregat booking.
			// v10.1: segmen selepas 'traveller' = NAMA traveller → PAGE
			// SUNTINGAN profil (traveller/<NAME> — arahan pemilik).
			const iTvd = i('traveller');
			if (iTvd !== -1) {
				state.view = 'traveller';
				state.trip = null;
				state.date = null;
				render_nav();
				const trav = route[iTvd + 1] || null;
				// v10.1 (arahan pemilik): breadcrumb TRAVEL MANAGER › TRAVELLER
				// — bukan melalui Booking.
				breadcrumb([
					{ label: 'Travel Manager', route: ['travel-manager'] },
					...(trav
						? [{ label: 'Traveller', route: ['travel-manager', 'traveller'] }, { label: trav }]
						: [{ label: 'Traveller' }]),
				]);
				if (trav) load_traveller_profile(trav);
				else load_traveller_dir();
				return;
			}
			// ADDON BOOKING — senarai FLAT semua Booking Addon merentas trip
			// (sub-menu Booking selepas Booking Group, Nov 2026):
			// carian server-side, penapis status/payment/currency, jumlah
			// nilai per currency. Klik Booking No → Booking Info (L3).
			const iAbk = i('addon-booking');
			if (iAbk !== -1) {
				state.view = 'addon-booking';
				state.trip = null;
				state.date = null;
				render_nav();
				breadcrumb([
					{ label: 'Travel Manager', route: ['travel-manager'] },
					{ label: 'Booking', route: ['travel-manager', 'booking'] },
					{ label: 'Addon Booking' },
				]);
				load_addon_booking_list();
				return;
			}
			// BOOKING GROUP — sub-menu di bawah Booking (Nov 2026):
			// view penuh kumpulan booking DIPINDAH daripada route 'booking'.
			// Kata kunci 'booking-group':
			//   booking-group                     → senarai group/batch (L1)
			//   booking-group/batch/<B|group/<G>  → detail (L2)
			//   booking-group/<BK...>             → booking info (L3)
			//   booking-group/group/<G>/<BK>      → booking info (L3) DALAM
			//                                       direktori group (Nov 2026)
			//   booking-group/batch/<B>/<BK>      → booking info (L3) DALAM
			//                                       direktori batch (Nov 2026)
			//   booking-group/rooming/<kind>/<id> → Rooming Board
			//   booking-group/new                 → wizard booking baru
			// Legacy 'booking-management' (URL lama) dialih ke route ini —
			// kandungannya kini tinggal di sini.
			if (route.includes('booking-management')) {
				frappe.set_route('travel-manager', 'booking-group');
				return;
			}
			const iBg = i('booking-group');
			if (iBg !== -1) {
				state.view = 'booking-group';
				render_nav();
				const seg = route.slice(iBg + 1);
				const bc = [
					{ label: 'Travel Manager', route: ['travel-manager'] },
					{ label: 'Booking', route: ['travel-manager', 'booking'] },
					{ label: 'Booking Group', route: ['travel-manager', 'booking-group'] },
				];
				// WIZARD BOOKING BARU (Nov 2026) — segmen 'new' BUKAN nama
				// booking; embed() akan mentafsir 'new' sebagai booking
				// "new" jika tidak ditapis di sini (corak 'new-trip' di atas).
				if (seg[0] === 'new') {
					bc.push({ label: 'New Booking' });
					breadcrumb(bc);
					document.body.classList.add('tm-booking-active');
					load_booking_wizard();
					return;
				}
				// PAGE BOOKING ORDER (L3) — dibuka DALAM direktori Booking
				// Group dan kekal di bawah induknya (root / group / batch):
				// crumb induk kekal boleh klik, Prev/Next ikut senarai
				// induk itu (konteks: booking_group_dir_ctx di tm_booking.js).
				const isParent = (s) => s === 'batch' || s === 'group';
				const bkgLeaf = (isParent(seg[0]) && seg[1]) ? seg[2]
					: (seg[0] && !['batch', 'group', 'rooming'].includes(seg[0]) ? seg[0] : null);
				if (bkgLeaf && window.BookingManagement) {
					if (isParent(seg[0])) {
						bc.push({ label: seg[1], route: ['travel-manager', 'booking-group', seg[0], seg[1]] });
					}
					if (show_booking_order(bkgLeaf, bc,
						window.BookingManagement.booking_group_dir_ctx(seg))) return;
				}
				if (seg[0] === 'rooming' && seg[1]) bc.push({ label: 'Rooming Board' });
				else if (seg[0] && seg[1]) bc.push({ label: seg[1] });
				else if (seg[0]) bc.push({ label: seg[0] });
				breadcrumb(bc);
				document.body.classList.add('tm-booking-active');
				window.BookingManagement.embed(seg);
				return;
			}
			// BOOKING MANAGEMENT — senarai FLAT semua booking (Nov 2026,
			// menggantikan view penuh yang dipindah ke 'booking-group'):
			// satu baris setiap booking merentas SEMUA trip, created on
			// TERKINI dahulu (creation DESC), TANPA melalui travel date —
			// carian, penapis dinamik, bulk edit & download melalui komponen
			// generik TravelBookingBookingList (all_scope).
			const iBk = i('booking');
			if (iBk !== -1) {
				const segBk = route.slice(iBk + 1);
				// PAGE BOOKING ORDER (booking/<BK>) — DIBUKA DALAM DIREKTORI
				// SENARAI INI (Nov 2026): crumb kekal Travel Manager › Booking
				// › <BK>, butang kembali ke senarai flat dan Prev/Next ikut
				// susunan + tapisan senarai yang sedang dilihat (konteks:
				// booking_list_dir_ctx di tm_booking_list.js). Sebelum ini
				// semua sub-path dilompatkan ke 'booking-group' — pengguna
				// hilang direktori asal.
				if (segBk.length === 1 && !BOOKING_LIST_LEGACY_SUBS.includes(segBk[0])) {
					state.view = 'booking';
					state.trip = null;
					state.date = null;
					render_nav();
					if (show_booking_order(segBk[0], [
						{ label: 'Travel Manager', route: ['travel-manager'] },
						{ label: 'Booking', route: ['travel-manager', 'booking'] },
					], booking_list_dir_ctx())) return;
				}
				// URL lama 'booking/<sub>' (batch/group/<BK>/rooming/new) —
				// view penuh tinggal di 'booking-group'.
				if (segBk.length) {
					frappe.set_route('travel-manager', 'booking-group', ...segBk);
					return;
				}
				state.view = 'booking';
				render_nav();
				breadcrumb([
					{ label: 'Travel Manager', route: ['travel-manager'] },
					{ label: 'Booking' },
				]);
				document.body.classList.add('tm-booking-active');
				load_booking_list();
				return;
			}
			// [v12 Dec 2026] LEAF ROUTES menu navigation baharu — SATU view
			// per kata kunci (tiada sub-segmen). Kata kunci berbeza dengan
			// semua cabang lama (indexOf segmen penuh — 'reservations' tidak
			// padan 'addon-reservations', dsb.). Crumb: Travel Manager ›
			// <Bahagian> › <Item> (bahagian TIDAK boleh diklik — menu).
			const LEAF_ROUTES = [
				// Product Management
				{ kw: 'flight-schedule', group: 'Product Management',
					label: 'Flight Schedule',
					load: () => load_flight_schedule() },
				// Booking Management
				{ kw: 'booking-timeline', group: 'Booking Management',
					label: 'Booking Dashboard Timeline',
					load: () => load_booking_timeline() },
				{ kw: 'reservations', group: 'Booking Management',
					label: 'Reservation',
					load: () => load_reservations() },
				{ kw: 'addon-reservations', group: 'Booking Management',
					label: 'Addon Reservation',
					load: () => load_addon_reservations() },
				{ kw: 'cancellation-requests', group: 'Booking Management',
					label: 'Cancellation Request',
					load: () => load_cancellation_requests() },
				// Alias tunggal — URL 'cancellation-request' (tanpa 's') turut
				// dibawa ke view yang sama, highlight sidebar kekal kanonik.
				{ kw: 'cancellation-request', view: 'cancellation-requests',
					group: 'Booking Management',
					label: 'Cancellation Request',
					load: () => load_cancellation_requests() },
				// Individuals
				{ kw: 'b2b-partners', group: 'Individuals',
					label: 'Customers B2B',
					load: () => load_b2b_partners() },
				{ kw: 'crew', group: 'Individuals',
					label: 'Crew',
					load: () => load_crew_directory() },
				// Sales
				// [v16] Voucher dipecah (sub-view + highlight sidebar
				// tepat — corak AFF_SUB_VIEWS affiliates): 'vouchers/
				// dashboard' (page utama), 'vouchers/list' &
				// 'vouchers/history[/<VOUCHER>]'.
				{ kw: 'vouchers', group: 'Sales',
					label: 'Voucher',
					load: () => {
						const r = frappe.get_route() || [];
						const iV = r.indexOf('vouchers');
						const sub = (r[iV + 1] || 'dashboard').toLowerCase();
						const seg = r[iV + 2] || null;
						const SUB_VIEWS = {
							dashboard: { view: 'vouchers-dashboard',
								load: load_voucher_dashboard },
							list: { view: 'vouchers-list', load: load_vouchers },
							history: { view: 'vouchers-history',
								load: load_voucher_history },
						};
						const v = SUB_VIEWS[sub];
						if (!v) {
							frappe.set_route('travel-manager', 'vouchers', 'dashboard');
							return;
						}
						state.view = v.view;
						render_nav();
						if (v === SUB_VIEWS.history) v.load(seg);
						else v.load();
					} },
				// [v15/v16] Price Rule dipecah (konsep voucher):
				// 'price-rules/dashboard' (page utama), 'price-rules/list'
				// & 'price-rules/history[/<RULE>]'.
				{ kw: 'price-rules', group: 'Sales',
					label: 'Price Rules',
					load: () => {
						const r = frappe.get_route() || [];
						const iP = r.indexOf('price-rules');
						const sub = (r[iP + 1] || 'dashboard').toLowerCase();
						const seg = r[iP + 2] || null;
						const SUB_VIEWS = {
							dashboard: { view: 'price-rules-dashboard',
								load: load_price_rule_dashboard },
							list: { view: 'price-rules-list', load: load_price_rules },
							history: { view: 'price-rules-history',
								load: load_price_rule_history },
						};
						const v = SUB_VIEWS[sub];
						if (!v) {
							frappe.set_route('travel-manager', 'price-rules', 'dashboard');
							return;
						}
						state.view = v.view;
						render_nav();
						if (v === SUB_VIEWS.history) v.load(seg);
						else v.load();
					} },
				// [Dec 2026] Affiliate dipecah 4 direktori (corak vouchers):
				// 'affiliates/dashboard' (lalai — PAGE UTAMA menu),
				// 'affiliates/list' (senarai + tambah),
				// 'affiliates/commission[/<PROFILE>]' (urus komisen — segmen
				// ke-3 = tapis satu affiliate) &
				// 'affiliates/payout[/<PROFILE>]'. state.view mengikut key
				// anak NAV supaya highlight sidebar tepat.
				{ kw: 'affiliates', group: 'Sales',
					label: 'Affiliate',
					load: () => {
						const r = frappe.get_route() || [];
						const iA = r.indexOf('affiliates');
						const sub = (r[iA + 1] || 'dashboard').toLowerCase();
						const affSeg = r[iA + 2] || null;
						const AFF_SUB_VIEWS = {
							dashboard: {
								view: 'affiliates-dashboard', label: 'Dashboard',
								load: load_affiliate_dashboard },
							list: {
								view: 'affiliates-list', label: 'Affiliate',
								load: load_affiliates },
							commission: {
								view: 'affiliates-commission', label: 'Affiliate Commission',
								load: load_aff_commissions },
							payout: {
								view: 'affiliates-payout', label: 'Affiliate Payout',
								load: load_aff_payouts },
						};
						const v = AFF_SUB_VIEWS[sub];
						if (!v) {
							frappe.set_route('travel-manager', 'affiliates', 'dashboard');
							return;
						}
						state.view = v.view;
						render_nav();
						breadcrumb([
							{ label: 'Travel Manager', route: ['travel-manager'] },
							{ label: 'Sales' },
							{ label: 'Affiliate' },
							...(v.label !== 'Affiliate' ? [{ label: v.label }] : []),
						]);
						v.load(v === AFF_SUB_VIEWS.list ? null : affSeg);
					} },
					// [Dec 2026] PAGE KHAS SETTINGS — Sales Setting & Affiliate
					// Setting (tm_sales_settings.js). User TIDAK buka borang
					// doctype terus; editor berkumpulan medan dalam halaman
					// (corak App Setting / Website Setting).
					{ kw: 'sales-settings', group: 'Sales',
						label: 'Sales Setting',
						load: () => load_sales_team_settings() },
					{ kw: 'affiliate-settings', group: 'Sales',
						label: 'Affiliate Setting',
						load: () => load_affiliate_settings() },
					// Configuration — Definitions (sub-menu)
				{ kw: 'price-categories', group: 'Configuration · Definitions',
					label: 'Manage Price Category',
					load: () => load_price_categories() },
				{ kw: 'trip-destinations', group: 'Configuration · Definitions',
					label: 'Manage Trip Destinations',
					load: () => load_trip_destinations() },
				{ kw: 'flight-airlines', group: 'Configuration · Definitions',
					label: 'Manage Flight Airlines',
					load: () => load_flight_airlines() },
				{ kw: 'flight-airports', group: 'Configuration · Definitions',
					label: 'Manage Flight Airports',
					load: () => load_flight_airports() },
				{ kw: 'app-settings', group: 'Configuration',
					label: 'App Setting',
					load: () => load_app_settings() },
				{ kw: 'website-settings', group: 'Configuration',
					label: 'Website Setting',
					load: () => load_website_settings() },
			];
			for (const leaf of LEAF_ROUTES) {
				const iLeaf = i(leaf.kw);
				if (iLeaf === -1) continue;
				// leaf.view = alias route (cth. 'cancellation-request') yang
				// mahu highlight sidebar kekal pada item kanonik.
				state.view = leaf.view || leaf.kw;
				state.trip = null;
				state.date = null;
				render_nav();
				breadcrumb([
					{ label: 'Travel Manager', route: ['travel-manager'] },
					{ label: leaf.group },
					{ label: leaf.label },
				]);
				leaf.load();
				return;
			}
			// Lalai: senarai trip (termasuk legacy 'trip-management').
			state.view = 'trip';
			render_nav();
			load_trips();
		}

		function refresh() {
			handle_route();
		}
		$(wrapper).find('.tm-refresh').on('click', refresh);

		// ══ SEKSYEN: TRIP LIST ══
		{% include "travel_booking/module_admin_portal/page/travel_manager/tm_trip_list.js" %}

		// ══ SEKSYEN: CRUISE SCHEDULE ══
		{% include "travel_booking/module_admin_portal/page/travel_manager/tm_cruise_schedule.js" %}

		// ══ SEKSYEN: TRIP ADDON ══
		{% include "travel_booking/module_admin_portal/page/travel_manager/tm_trip_addon.js" %}

		// ══ SEKSYEN: PACKAGE OFFERS (direktori aras-trip) ══
		{% include "travel_booking/module_admin_portal/page/travel_manager/tm_package_offers.js" %}

		// ══ SEKSYEN: BOOKING MANAGEMENT (view penuh — dipindah daripada
		// page berasingan travel_management/booking_management, Nov 2026;
		// route 'booking' → DIPINDAH ke sub-menu 'booking-group', Nov 2026).
		// IIFE tersendiri: window.BookingManagement.embed(segments).
		// (View lama tm_booking_mgmt.js telah dibuang dari disk — Dec 2026.)
		{% include "travel_booking/module_admin_portal/page/travel_manager/tm_booking.js" %}

		// ══ SEKSYEN: BOOKING LIST (route 'booking' — senarai FLAT semua
		// booking, created on terkini dahulu, Nov 2026) — komponen generik
		// TravelBookingBookingList (all_scope).
		{% include "travel_booking/module_admin_portal/page/travel_manager/tm_booking_list.js" %}

		// ══ SEKSYEN: TRAVELLER DIREKTORI (route 'traveller' — sub-menu
		// Booking, Nov 2026) — direktori semua profil doctype
		// Traveller; API travel_booking.api.traveller_admin (helper tva).
		{% include "travel_booking/module_admin_portal/page/travel_manager/tm_traveller_dir.js" %}

		// ══ SEKSYEN: ADDON BOOKING (route 'addon-booking' — sub-menu
		// Booking selepas Booking Group, Nov 2026) — senarai
		// flat semua Booking Addon; API get_all_addons (helper mtb).
		{% include "travel_booking/module_admin_portal/page/travel_manager/tm_addon_booking.js" %}

		// ══ SEKSYEN: CUSTOMER DIREKTORI (tab sendiri selepas Booking
		// Management, Nov 2026) — direktori semua customer + detail;
		// API travel_booking.api.customer_admin (helper cst kongsi).
		{% include "travel_booking/module_admin_portal/page/travel_manager/tm_customer.js" %}

		// ══ SEKSYEN: BOOKING WIZARD (route booking/new — cipta booking desk) ══
		{% include "travel_booking/module_admin_portal/page/travel_manager/tm_booking_wizard.js" %}

		// ══ SEKSYEN: TRAVEL DATE & PACKAGE ADMIN ══
		{% include "travel_booking/module_admin_portal/page/travel_manager/tm_package_admin.js" %}

		// ══ SEKSYEN: DATE DIRECTORY ══
		{% include "travel_booking/module_admin_portal/page/travel_manager/tm_travel_date.js" %}

		// ══ SEKSYEN: TRAVEL DATES DIREKTORI (semua tarikh aras-trip) ══
		{% include "travel_booking/module_admin_portal/page/travel_manager/tm_dates_directory.js" %}

		// ══ SEKSYEN: TRIP DIRECTORY ══
		{% include "travel_booking/module_admin_portal/page/travel_manager/tm_trip_directory.js" %}

		// ══ SEKSYEN: TRIP SALES ══
		{% include "travel_booking/module_admin_portal/page/travel_manager/tm_trip_sales.js" %}

		// ══ SEKSYEN: TRIP WEBSITE ══
		{% include "travel_booking/module_admin_portal/page/travel_manager/tm_trip_website.js" %}

		// ══ SEKSYEN: NEW TRIP WIZARD ══
		{% include "travel_booking/module_admin_portal/page/travel_manager/tm_new_trip_wizard.js" %}

		// ══ [v12 Dec 2026] SEKSYEN MENU NAVIGATION 5 BAHAGIAN ══
		// Product Management
		{% include "travel_booking/module_admin_portal/page/travel_manager/tm_flight_schedule.js" %}
		// Booking Management
		{% include "travel_booking/module_admin_portal/page/travel_manager/tm_booking_timeline.js" %}
		{% include "travel_booking/module_admin_portal/page/travel_manager/tm_reservations.js" %}
		{% include "travel_booking/module_admin_portal/page/travel_manager/tm_cancellation.js" %}
		// Individuals
		{% include "travel_booking/module_admin_portal/page/travel_manager/tm_b2b.js" %}
		{% include "travel_booking/module_admin_portal/page/travel_manager/tm_crew.js" %}
		// Sales
		{% include "travel_booking/module_admin_portal/page/travel_manager/tm_voucher.js" %}
		{% include "travel_booking/module_admin_portal/page/travel_manager/tm_promotions.js" %}
		{% include "travel_booking/module_admin_portal/page/travel_manager/tm_price_rule.js" %}
		{% include "travel_booking/module_admin_portal/page/travel_manager/tm_affiliate.js" %}
		// [v80] Sales Team — Sales Groups / Sales Persons / Commission Ledger
		{% include "travel_booking/module_admin_portal/page/travel_manager/tm_sales_team.js" %}
		// [v81] Sales Team — Tutup Bulan & Payout (SELEPAS tm_sales_team.js:
		// kongsi gateway stm, format stMoney, pembantu dialog)
		{% include "travel_booking/module_admin_portal/page/travel_manager/tm_sales_payout.js" %}
		// [Dec 2026 reorganize] Dashboard menu Sales Person & Affiliate
		// (SELEPAS tm_sales_payout.js: kongsi gateway stm)
		{% include "travel_booking/module_admin_portal/page/travel_manager/tm_sales_dashboard.js" %}
		// [Dec 2026] Sales Setting & Affiliate Setting — halaman khas
		// (SELEPAS tm_sales_dashboard.js: kongsi gateway stm/aff + editor
		// setInputHtml/setGroupHtml/setFillInputs/setCollect dari
		// tm_settings.js — init const di bawah, panggilan runtime sahaja)
		{% include "travel_booking/module_admin_portal/page/travel_manager/tm_sales_settings.js" %}
		// Configuration
		{% include "travel_booking/module_admin_portal/page/travel_manager/tm_definitions.js" %}
		{% include "travel_booking/module_admin_portal/page/travel_manager/tm_settings.js" %}

	return { refresh, handle_route };
	})();

	TravelManager.handle_route();

	// Sub-view navigation (Trip → Travel Date → back) mengubah hash route
	// DALAM page yang sama — on_page_show hanya jalan sekali semasa dibuka.
	// Dengar router change (corak trip_command_center). 'travel-manager'
	// boleh di route[0] ATAU route[1] (shell segment module di depan URL).
	frappe.router.on('change', function () {
		const route = frappe.get_route() || [];
		// Kelas skop kit (body.tm-page) aktif HANYA bila page ini ialah
		// route semasa — page Desk lain tidak terjejas oleh dark bridge.
		const on_page = route.includes('travel-manager');
		document.body.classList.toggle('tm-page', on_page);
		if (on_page) {
			window.TravelManager.handle_route();
		}
	});
};

frappe.pages['travel-manager'].on_page_show = function () {
	if (window.TravelManager) window.TravelManager.handle_route();
};
