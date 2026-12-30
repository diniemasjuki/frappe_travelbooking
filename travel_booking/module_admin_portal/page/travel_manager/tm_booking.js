// travel_booking/module_admin_portal/page/travel_manager/tm_booking.js
// BOOKING GROUP — VIEW PENUH dalam page travel-manager
// (route 'booking-group' — SUB-MENU di bawah Booking; Nov 2026
// DIPINDAH daripada route 'booking' yang kini senarai flat semua booking)
//
// [Nov 2026] Dipindah daripada page berasingan
// travel_management/page/booking_management (dahulu manage_booking_app) —
// kandungan dirender ke .tm-body SELEPAS app bar + breadcrumb shell
// travel-manager. URL (frappe.get_route() — tanpa shell segment module):
//   /app/travel-manager/booking-group                     → L1 senarai group/batch
//   /app/travel-manager/booking-group/batch/<BATCH>       → L2 detail batch
//   /app/travel-manager/booking-group/group/<TD>          → L2 detail group
//   /app/travel-manager/booking-group/<BK...>             → L3 booking info
//   /app/travel-manager/booking-group/group/<TD>/<BK>     → L3 dalam direktori group
//   /app/travel-manager/booking-group/batch/<BATCH>/<BK>  → L3 dalam direktori batch
//   /app/travel-manager/booking-group/rooming/<kind>/<id> → Rooming Board penuh
//   /app/travel-manager/booking-group/new                 → wizard booking baru
//
// [Nov 2026] L3 (page SATU booking order) dipecah keluar menjadi sub-pakej
// sendiri — tm_booking_view.js — supaya ia INDEPENDEN dan boleh dibuka
// dari mana-mana seksyen tanpa kehilangan direktori pemanggil (senarai
// flat Booking, Booking Group, Customer, …); setiap pemanggil lulus
// KONTEKS DIREKTORI (butang kembali + skop Prev/Next).
//
// Shell travel-manager dispatch: handle_route() jumpa kata kunci
// 'booking-group' → window.BookingManagement.embed(segments, ctx). Controller kekal IIFE
// tersendiri (scope tertutup — tiada langgar nama dengan helper tm_shared)
// dan digabung server-side oleh render_include (concatenation).
// Reka bentuk mobile-first, progressive disclosure, visual tenang (tanpa
// emoji, 1 badge utama per baris, tiada scroll mendatar pada telefon):
//
// 0. Toolbar senarai — carian tunggal (group/batch/trip/ship, no booking,
//    customer, traveller, stateroom) + chip paparan (All/Upcoming/Past)
//    + panel penapis boleh lipat (status, tahun/bulan, jenis trip,
//    hide passive) + strip jumlah.
// 1. L1 SENARAI Travel Date — kad menegak pada telefon, jadual 8
//    kolum pada desktop (≥992px). Klik → L2. Checkbox → Assign Travel
//    Batch pukal (kekal).
// 2. L2 DETAIL group/batch — header padat + baris stat + 6 TAB:
//      Overview / Bookings / Travellers / Rooms / Flights / Addons.
// 3. L3 BOOKING INFO — rail sticky + strip wang + Order Summary + timeline
//    + Documents (SO/SI/PI + Payments) + Add-ons & Flights + Others.
//
// CURRENCY-SENSITIVE: disiplin sama — semua nilai wang dipapar PER
// CURRENCY; jumlah '≈' default currency bila bercampur currency.
//
// Backend (guna semula 100%): travel_booking/api/manage_trip_booking.py

/* ============================================================
   BookingManagement — controller (IIFE)
   ============================================================ */
window.BookingManagement = (function () {
	'use strict';

	const esc = (v) => frappe.utils.escape_html(String(v ?? ''));

	const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
	// Skala carta Revenue Timeline — kekal sepanjang sesi.
	const TL_DEFAULTS = { gran: 'day' };

	const fmtDate = (iso) => {
		if (!iso) return '';
		const m = String(iso).match(/^(\d{4})-(\d{2})-(\d{2})/);
		if (!m) return String(iso);
		return parseInt(m[3], 10) + ' ' + MONTHS[parseInt(m[2], 10) - 1] + ' ' + m[1];
	};

	const fmtDateTime = (iso) => {
		if (!iso) return '';
		const m = String(iso).match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/);
		if (!m) return fmtDate(iso);
		return fmtDate(iso) + ' ' + m[4] + ':' + m[5];
	};

	const CUR_SYMBOLS = { MYR: 'RM', USD: '$', SGD: 'S$', IDR: 'Rp', EUR: '€', GBP: '£', AUD: 'A$' };
	const fmtMoney = (n, cur) => {
		const sym = CUR_SYMBOLS[cur] || (cur ? cur + ' ' : 'RM ');
		return sym + parseFloat(n || 0).toLocaleString('en-MY', {
			minimumFractionDigits: 2, maximumFractionDigits: 2,
		});
	};

	// Pecahan per-currency [{currency, revenue|gross|...}] →
	// "RM 1,000.00 · S$ 200.00". JANGAN jumlah merentas currency.
	const fmtCurRows = (rows, field) => {
		const list = rows || [];
		if (!list.length) return fmtMoney(0, S.currency);
		return list.map((r) => fmtMoney(r[field], r.currency)).join(' · ');
	};
	const hasBalance = (rows) => (rows || []).some((r) => (r.balance || 0) > 0.009);
	const hasAltCur = (rows) => (rows || []).some((r) => r.currency && r.currency !== S.currency);

// "≈ RM 82,010.00" — jumlah bersamaan default currency; '+' bila ada
// currency tanpa kadar tukaran (jumlah tidak lengkap).
const fmtDefaultTotal = (tot, field) => {
	if (!tot || tot[field] == null) return '';
	return '≈ ' + fmtMoney(tot[field], tot.currency || S.currency)
		+ (tot.rates_complete === false ? '+' : '');
};

// Sub-line berlabel "MYR: RM 1,000.00" — pecahan native satu currency
// (kolum Revenue/Collection). TIDAK dipapar bila baris itu TUNGGAL dan
// sama dengan default currency (nilai utama sel sudah memaparkannya)
// atau nilainya sifar.
const cur_sub_line = (a, cur, field) => {
	const rows = a.by_cur || [];
	const row = rows.find((r) => r.currency === cur);
	if (!row) return '';
	if (rows.length === 1 && cur === S.currency) return '';
	const v = row[field] || 0;
	if (v <= 0.009) return '';
	return cur + ': ' + fmtMoney(v, cur);
};

	// Warna badge mengikut states doctype
	const GROUP_STATUS_COLORS = {
		'Active': 'blue', 'Pending Review': 'yellow', 'Running': 'orange',
		'Sailing': 'cyan', 'Fulled': 'cyan', 'Full': 'cyan', 'Closed': 'gray',
		'Completed': 'green', 'Cancelled': 'red',
	};
	const BOOKING_STATUS_COLORS = {
		'Pending': 'yellow', 'Accepted': 'blue', 'Processing': 'orange',
		'Confirmed': 'green', 'Completed': 'green', 'Abandoned': 'gray',
		'Cancelled': 'red',
	};
	const PAYMENT_STATUS_COLORS = {
		'Pending': 'orange', 'Partially Paid': 'blue', 'Paid': 'green',
		'Request Refund': 'yellow', 'Pending Refund': 'yellow', 'Refunded': 'gray',
	};
	const ADDON_STATUS_COLORS = { 'Pending': 'yellow', 'Confirmed': 'green', 'Cancelled': 'red' };
	const FLIGHT_STATUS_COLORS = { 'Open': 'blue', 'Full': 'orange', 'Closed': 'gray', 'Completed': 'green' };
	const DOC_STATUS_COLORS = {
		'Incomplete': 'orange', 'Pending': 'orange', 'Open for Update': 'yellow', 'Expired': 'red',
		'Pending Verification': 'blue', 'Verified': 'green', 'Expired': 'red',
	};
	const RES_STATUS_COLORS = {
		'Waiting Document': 'yellow', 'Document Completed': 'green',
		'Document Expired': 'red', 'Preparation Completed': 'blue',
		'Trip On Progress': 'orange', 'Completed': 'gray', 'Cancelled': 'red',
	};
	// Status doctype Booking (panel Booking modal) — cermin DF.Literal
	// booking.json; warna badge paparan butang status.
	const BOOK_STATUS_COLORS = {
		'Pending': 'yellow', 'Accepted': 'green', 'Processing': 'blue',
		'Confirmed': 'cyan', 'Completed': 'gray', 'Abandoned': 'orange',
		'Cancelled': 'red',
	};
	// Opsyen status butang tukar status panel — cermin doctype Booking &
	// Booking Reservation (senarai endpoint server). BOOKING_STATUS_OPTIONS
	// sedia ada (atas, filter) — dialog status langkau opsyen kosong.
	const RESERVATION_STATUS_OPTIONS = ['Waiting Document', 'Document Completed',
		'Document Expired', 'Preparation Completed', 'Trip On Progress',
		'Completed', 'Cancelled'];
	const AGE_BUCKET_COLORS = { 'Infant': 'violet', 'Child': 'cyan', 'Adult': 'blue', 'Unknown': 'gray' };
	const COMMISSION_STATUS_COLORS = {
		'Pending': 'yellow', 'Invoiced': 'blue', 'Approved': 'cyan',
		'Paid': 'green', 'Denied': 'red',
	};
	const SO_STATUS_COLORS = {
		'To Deliver and Bill': 'blue', 'To Deliver': 'blue', 'To Bill': 'blue',
		'To Pay': 'orange', 'Completed': 'green', 'Closed': 'gray',
		'Cancelled': 'red', 'On Hold': 'yellow', 'Draft': 'orange',
	};
	const DOCSTATUS_META = { 0: { label: 'Draft', color: 'orange' }, 2: { label: 'Cancelled', color: 'red' } };
	const PE_STATUS_META = { 0: { label: 'Pending', color: 'orange' }, 1: { label: 'Verified', color: 'green' }, 2: { label: 'Cancelled', color: 'red' } };
	const DOC_STATUS_OK = ['Verified'];

	// Badge status — komponen STOK Frappe .es-badge (v10): tona → data-theme,
	// bertema light & dark secara automatik — sama dengan badge senarai
	// booking (booking_list.js) & semua direktori travel-manager. Tona yang
	// disokong .es-badge: gray (lalai), blue, green, amber/orange/yellow, red,
	// cyan, violet, purple, pink, light-blue, darkgrey.
	const BADGE_THEMES = ['gray', 'grey', 'blue', 'green', 'amber', 'red', 'orange', 'yellow',
		'cyan', 'violet', 'purple', 'pink', 'light-blue', 'darkgrey'];
	const badge = (label, color) => {
		if (!label) return '';
		const tone = BADGE_THEMES.includes(color) ? color : 'gray';
		return `<span class="es-badge" data-theme="${tone}">${esc(label)}</span>`;
	};

	const docstatus_badge = (docstatus) => {
		const m = DOCSTATUS_META[docstatus];
		return m ? badge(__(m.label), m.color) : '';
	};

	// Pesanan khas customer — icon bila ada mesej; klik buka modal penuh.
	const msg_btn = (message, title) => {
		if (!message) return '';
		return `<button type="button" class="btn btn-link mba-msg-btn"
			title="${esc(message)}" data-message="${esc(message)}"
			data-title="${esc(title || __('Customer Message'))}"
			aria-label="${__('View customer message')}">
			${frappe.utils.icon('message-square', 'sm')}</button>`;
	};

	const show_message_dialog = (title, message) => {
		frappe.msgprint({
			title: title,
			indicator: 'blue',
			message: `<div class="mba-msg-body">${esc(message || '')}</div>`,
		});
	};

	// Penonton fail pantas — modal img / iframe + muat turun.
	const show_file_viewer = (file_name, url, is_image) => {
		const body = is_image
			? `<img class="mba-file-media" src="${esc(url)}" alt="${esc(file_name)}"/>`
			: `<iframe class="mba-file-frame" src="${esc(url)}" title="${esc(file_name)}"></iframe>`;
		const d = new frappe.ui.Dialog({ title: file_name || __('Attachment'), size: 'extra-large' });
		d.$body.html(`
			<div class="mba-file-viewer">
				${body}
				<div class="mba-file-actions">
					<a class="btn btn-default btn-sm" href="${esc(url)}" download>⬇ ${__('Download')}</a>
					<a class="btn btn-default btn-sm" href="${esc(url)}" target="_blank" rel="noopener">${__('Open in new tab')}</a>
				</div>
			</div>`);
		d.show();
	};

	// Butang Call & WhatsApp (wa.me) untuk satu nombor telefon — piawai
	// seluruh page: ikon + teks kecil (11px), jajar kanan pada kontena
	// aksi (.mba-bkg-cust-actions / .mba-bkg-card-*-actions).
	const call_wa_btns = (phone) => {
		const telRaw = String(phone || '').replace(/[^\d+]/g, '');
		const digits = telRaw.replace(/\D/g, '');
		const callLink = telRaw
			? `<a class="mba-quickbtn" href="tel:${esc(telRaw)}" title="${esc(__('Call customer'))}">${frappe.utils.icon('phone', 'xs')}<span>${__('Call')}</span></a>` : '';
		const waLink = digits
			? `<a class="mba-quickbtn mba-quickbtn--wa" href="https://wa.me/${esc(digits.startsWith('0') ? '6' + digits : digits)}"
					target="_blank" rel="noopener" title="${esc(__('Open WhatsApp message in a new tab'))}">${frappe.utils.icon('message-circle', 'xs')}<span>${__('WhatsApp')}</span></a>` : '';
		return callLink + waLink;
	};

	// Ikon padat sebelah no. telefon (jadual) — panggilan (tel:) & chat
	// WhatsApp (wa.me, tab baharu). Normalisasi nombor sama dengan di atas.
	// Wrapper .mba-contact-acts mendorong ikon ke kanan baris telefon
	// (.mba-contact-line) — piawai di semua jadual page ini.
	const contact_icons = (phone) => {
		const telRaw = String(phone || '').replace(/[^\d+]/g, '');
		const digits = telRaw.replace(/\D/g, '');
		if (!digits) return '';
		return `<span class="mba-contact-acts"><a class="mba-contact-icon" href="tel:${esc(telRaw)}" target="_blank" rel="noopener"
				title="${esc(__('Phone call'))}" aria-label="${esc(__('Phone call'))}">${frappe.utils.icon('phone', 'xs')}</a><a
				class="mba-contact-icon mba-contact-icon--wa" href="https://wa.me/${esc(digits.startsWith('0') ? '6' + digits : digits)}"
				target="_blank" rel="noopener" title="${esc(__('WhatsApp chat'))}" aria-label="${esc(__('WhatsApp chat'))}">${frappe.utils.icon('message-circle', 'xs')}</a></span>`;
	};

	const GROUP_STATUS_OPTIONS = [
		'', 'Pending Review', 'Active', 'Running', 'Sailing', 'Fulled', 'Closed',
		'Completed', 'Cancelled',
	];
	const BOOKING_STATUS_OPTIONS = [
		'', 'Pending', 'Accepted', 'Processing', 'Confirmed', 'Completed',
		'Abandoned', 'Cancelled',
	];
	const PAYMENT_STATUS_OPTIONS = [
		'', 'Pending', 'Partially Paid', 'Paid', 'Request Refund',
		'Pending Refund', 'Refunded',
	];
	const ADDON_STATUS_OPTIONS = ['', 'Pending', 'Confirmed', 'Cancelled'];
	const ADDON_PAYMENT_OPTIONS = ['', 'Pending', 'Partially Paid', 'Paid'];

	// Susunan logik Doc Status untuk sort (bukan abjad).
	const DOC_STATUS_RANK = { 'Incomplete': 0, 'Pending': 0, 'Pending Verification': 1, 'Open for Update': 2, 'Expired': 3, 'Verified': 4 };

	// Pilihan sort tab Travellers (L2 & L3) — kunci header jadual & dropdown.
	const TV_SORTS = {
		// name — slot TANPA rekod Traveller dipapar guna guest_label
		// ("Traveller 1") & traveller_name "-" (placeholder) — nilai "-"
		// DINORMALISASI kosong, kalau tidak semua slot guest mendapat nilai
		// sort sama & kekal kedudukan asal (nampak macam sort tak berfungsi).
		name: {
			label: 'Traveller Name',
			val: (t) => {
				const n = t.traveller ? t.traveller_name
					: (t.guest_label || t.traveller_name);
				return (n && n !== '-' ? n : '').toLowerCase();
			},
		},
		booking: { label: 'Booking', val: (t) => (t.booking_number || t.booking || '').toLowerCase() },
		age: { label: 'Age', val: (t) => (t.age == null ? -1 : t.age) },
		dob: { label: 'Date of Birth', val: (t) => (t.dob || '') },
		agecat: { label: 'Age Category', val: (t) => (t.age_category || t.age_bucket || '').toLowerCase() },
		gender: { label: 'Gender', val: (t) => (t.gender || '').toLowerCase() },
		nationality: { label: 'Nationality', val: (t) => (t.nationality || '').toLowerCase() },
		passport: { label: 'Passport No.', val: (t) => (t.passport_no || '').toLowerCase() },
		ic: { label: 'IC No.', val: (t) => (t.ic_number || '').toLowerCase() },
		email: { label: 'Email', val: (t) => (t.email || '').toLowerCase() },
		phone: { label: 'Phone', val: (t) => (t.phone || '').toLowerCase() },
		doc: { label: 'Doc Status', val: (t) => DOC_STATUS_RANK[t.document_status] ?? 9 },
		room: { label: 'Room', val: (t) => (t.room_id || '').toLowerCase() },
		roomcat: { label: 'Room Category', val: (t) => (t.room_category || '').toLowerCase() },
	};

	const TRAVELLER_STATUS_OPTIONS = ['Incomplete', 'Pending Verification',
		'Verified', 'Open for Update', 'Expired'];

	const ROW_LIMITS = [10, 25, 50, 100, 0];
	const DEFAULT_LIMIT = 10;

	// Tab L2 (detail group/batch) — Crew hanya untuk item BATCH (slot krew
	// berpaut batch; single group tiada slot batch).
	const TABS = [
		{ id: 'overview', label: __('Overview') },
		{ id: 'booking', label: __('Bookings') },
		{ id: 'traveller', label: __('Travellers') },
		{ id: 'rooming', label: __('Rooms') },
		{ id: 'flights', label: __('Flights') },
		{ id: 'addons', label: __('Addons') },
		{ id: 'crew', label: __('Crew'), batchOnly: true },
	];

	function detail_tabs(it) {
		return it?.batch ? TABS : TABS.filter((t) => !t.batchOnly);
	}
	// Tab L3 (booking info)
	const BKG_TABS = [
		{ id: 'ov', label: __('Overview') },
		{ id: 'tv', label: __('Travellers') },
		{ id: 'rm', label: __('Rooms') },
		{ id: 'doc', label: __('Documents') },
		{ id: 'af', label: __('Add-ons & Flights') },
		{ id: 'other', label: __('Others') },
	];

	// Peta tab → kekunci state (bk/ad/tv/rm/fl)
	const TAB_STATE_KEY = { booking: 'bk', addons: 'ad', traveller: 'tv', rooming: 'rm', flights: 'fl' };
	const SCOPE_TAB = { bk: 'booking', ad: 'addons', tv: 'traveller', rm: 'rooming', fl: 'flights' };

	const S = {
		page: null,
		wrapper: null,
		filters: { search: '', view: 'all', status: '', mFrom: '', mTo: '', collMin: 0, collMax: 100, gtype: 'all', hidePassive: true, panelOpen: false },
		archived: false,       // paparan arkib penuh (permintaan user)
		monthDomain: [],       // bulan (YYYY-MM) unik group termuat — domain slider
		sort: { key: '', dir: 1 },  // susunan jadual L1 ('' = susunan server)
		hide_cols: [],         // FIX STANDARD: kolum L1 tersorok (dropdown Columns)
		groups: [],
		items: [],
		currency: 'MYR',
		mode: 'list',          // 'list' | 'detail' | 'booking'
		detail: null,
		cache: {},             // { itemKey: { dashboard, bookings, addons, travellers, rooming, flights, profile } }
		state: {},             // { itemKey: { tab, bk{}, ad{}, tv{}, rm{}, fl{} } }
		tvFields: null,        // medan penapis dinamik tab Travellers (cache sekali)
		tvFieldsPromise: null,
		tvAllJobs: {},         // { itemKey: Promise } — muat traveller penuh pecahan DOB
		batchSel: new Set(),
		loading: false,
		tl: { ...TL_DEFAULTS },
	tlAll: false,          // L3 timeline — tunjuk semua peristiwa
	bkg_ctx: null,         // konteks direktori page booking order semasa (tm_booking_view.js)
	bkg_ctx_dir: null,     // kunci direktori ctx (guard re-entry show_booking)
	bkg_seq: 0,            // token urutan fetch profil booking
};

	/* ---------- API helper ---------- */
	const api = (method, args = {}) =>
		new Promise((resolve, reject) => {
			frappe.call({
				method: 'travel_booking.api.manage_trip_booking.' + method,
				args,
				freeze: false,
			})
				.then((r) => resolve(r?.message ?? null))
				.catch((err) => {
					console.error('BookingManagement API Error:', method, err);
					frappe.show_alert({ message: __('Error loading data'), indicator: 'red' }, 5);
					reject(err);
				});
		});

	/* ---------- API helper (Fasa 1a booking_edit module) ---------- */
	const api_edit = (method, args = {}) =>
		new Promise((resolve, reject) => {
			frappe.call({
				method: 'travel_booking.api.booking_edit.' + method,
				args,
				freeze: false,
			})
				.then((r) => resolve(r?.message ?? null))
				.catch((err) => {
					// mesej server (frappe.throw) sampai sebagai objek
					// exc_type/_server_messages — papar alert jelas.
					const msg = err?.message?.error_message
						|| (Array.isArray(err?.messages) && err.messages[0])
						|| (typeof err?.message === 'string' && err.message)
						|| __('Error');
					frappe.show_alert({ message: msg, indicator: 'red' }, 6);
					reject(err);
				});
		});

	/* ---------- API helper (batch_manager module — Dis 2026) ---------- */
	const bapi = (method, args = {}) =>
		new Promise((resolve, reject) => {
			frappe.call({
				method: 'travel_booking.api.batch_manager.' + method,
				args,
				freeze: false,
			})
				.then((r) => resolve(r?.message ?? null))
				.catch((err) => {
					console.error('BatchManager API Error:', method, err);
					const msg = err?.message?.error_message
						|| (typeof err?.message === 'string' && err.message)
						|| __('Error');
					frappe.show_alert({ message: msg, indicator: 'red' }, 6);
					reject(err);
				});
		});

	/* ---------- API helper (resources_management — crew slots) ---------- */
	const res_api = (method, args = {}) =>
		new Promise((resolve, reject) => {
			frappe.call({
				method: 'travel_booking.resources_management.api.resources_api.' + method,
				args,
				freeze: false,
			})
				.then((r) => resolve(r?.message ?? null))
				.catch((err) => {
					console.error('Resources API Error:', method, err);
					const msg = err?.message?.error_message
						|| (typeof err?.message === 'string' && err.message)
						|| __('Error');
					frappe.show_alert({ message: msg, indicator: 'red' }, 6);
					reject(err);
				});
		});

	const debounce = (fn, ms) => {
		let t;
		return function (...a) {
			const ctx = this;
			clearTimeout(t);
			t = setTimeout(() => fn.apply(ctx, a), ms);
		};
	};

	const round2 = (n) => Math.round((n || 0) * 100) / 100;
	const isDesktop = () => window.innerWidth >= 992;

	/* ========== INITIALIZATION ========== */

	/* ========== EMBED — dipanggil shell travel-manager ========== */
	// View ini hidup dalam page travel-manager (route 'booking'); shell
	// handle_route() lulus segmen selepas kata kunci 'booking'. Root layout
	// dibina semula (idempoten) bila .tm-body telah diganti view lain —
	// data cache (S.cache) dan filter kekal merentas entry.

	function ensure_layout() {
		if ($body.find('#mba-list-wrap').length) return;
		build_layout();
		bind_toolbar();
		bind_events();
		// Desktop — panel penapis terbuka secara default (kali pertama).
		if (S.layoutMounted === undefined && isDesktop()) {
			S.filters.panelOpen = true;
		}
		if (S.filters.panelOpen) {
			$body.find('#mba-filter-panel').addClass('open');
		}
		S.layoutMounted = true;
		// DOM baru — reset view-state supaya guard re-entry show_booking/
		// show_detail (S.detail.rendered) tidak skip render pada DOM kosong.
		S.mode = 'list';
		S.detail = null;
	}

	function embed(segments, ctx) {
		ensure_layout();
		const seg = segments || [];
		if ((seg[0] === 'batch' || seg[0] === 'group') && seg[1]) {
			// booking-group/group/<G>/<BK> | batch/<B>/<BK> — page booking
			// order DALAM direktori induknya (crumb induk kekal, Prev/Next
			// ikut tab Bookings induk).
			if (seg[2]) show_booking(seg[2], ctx);
			else show_detail(seg[0], seg[1]);
		} else if (seg[0] === 'rooming' && seg[1] && seg[2]) {
			show_rooming(seg[1], seg[2]);   // /booking/rooming/<kind>/<id>
		} else if (seg[0] === 'rooming') {
			// rooming tanpa kind/id lengkap (URL rosak/terpotong) — balik ke
			// senarai, BUKAN show_booking('rooming') (nama bukan booking).
			show_list();
		} else if (seg[0]) {
			show_booking(seg[0], ctx);      // /booking-group/<BK...>
		} else {
			show_list();
		}
	}

	// KONTEKS DIREKTORI page booking order bagi sub-menu Booking Group —
	// dibina oleh shell setiap kali route berubah (show_booking_order di
	// travel_manager.js; view sendiri di tm_booking_view.js). Segmen
	// selepas kata kunci 'booking-group':
	//   group/<G>/<BK> | batch/<B>/<BK> → rakan setara = tab Bookings
	//                                     group/batch itu (tapisan tab dihormati)
	//   <BK>                            → rakan setara = SEMUA booking group
	//                                     yang dipaparkan senarai L1 sekarang
	// (deep-link tanpa senarai L1 → senarai L1 default dimuat sebagai skop).
	function booking_group_dir_ctx(seg) {
		const root = ['travel-manager', 'booking-group'];
		if (seg[0] === 'group' || seg[0] === 'batch') {
			const kind = seg[0];
			const id = seg[1];
			const key = (kind === 'batch' ? 'batch:' : 'grp:') + id;
			return {
				dir: 'booking-group/' + kind + ':' + id,
				back: { label: id, route: [...root, kind, id] },
				route_for: (name) => [...root, kind, id, name],
				nav: {
					scope: 'group',
					travel_dates: () => item_groups_of(key),
					// Tapisan tab Bookings induk — argumen SAMA yang dihantar
					// komponen senarai ke server (null bila tab belum pernah
					// dibuka: deep-link → semua booking group itu).
					filters: S.cache[key]?.bklist?.filter_args?.() || null,
				},
			};
		}
		return {
			dir: 'booking-group',
			back: { label: 'All Groups', route: root },
			route_for: (name) => [...root, name],
			nav: { scope: 'group', travel_dates: () => l1_group_names() },
		};
	}

	// Nama group satu item L1/L2 — daripada senarai yang sudah dimuat, atau
	// fetch (deep-link) — supaya skop Prev/Next tepat ikut group itu.
	async function item_groups_of(key) {
		const found = find_item(key);
		if (found) return item_groups(found);
		const kind = key.startsWith('batch:') ? 'batch' : 'group';
		// ID = selepas prefix sebenar key ('batch:' 6 / 'grp:' 4 aksara) —
		// kind.length+1 memotong 'TD' untuk key grp: (slice(6) → '-2026-…').
		const it = await resolve_item(kind, key.slice(key.indexOf(':') + 1), key);
		return it ? item_groups(it) : [];
	}

	// Semua group yang DIPAPARKAN senarai L1 sekarang — tapisan L1 (jenis
	// trip, julat bulan, koleksi, hide passive) dihormati kerana
	// build_items() sudah menapisnya. L1 belum dimuat (deep-link) → senarai
	// L1 default dimuat sebagai skop.
	async function l1_group_names() {
		if (S.items.length) {
			return S.items.flatMap((it) => it.members.map((m) => m.name));
		}
		const data = await api('get_travel_dates', {
			search: S.filters.search || null, status: S.filters.status || null,
			view: S.filters.view, archived: S.archived ? 1 : 0,
		});
		S.currency = data?.currency || S.currency;
		return (data?.groups || []).map((g) => g.name);
	}

	// Rooming Board sebagai VIEW PENUH (bukan modal) — route
	// /app/travel-manager/booking-group/rooming/<kind>/<id>. Corak sama show_detail:
	// resolve item (deep-link disokong), muat data rooming, render board.
	async function show_rooming(kind, id) {
		const key = (kind === 'batch' ? 'batch:' : 'grp:') + id;
		S.mode = 'rooming';
		S.detail = { kind, id, key, loading: true, rendered: false };
		$('#mba-list-wrap').hide();
		$('#mba-detail').show().html(`<div class="mba-loading">${__('Loading...')}</div>`);

		const it = await resolve_item(kind, id, key);
		if (!S.detail || S.detail.key !== key || S.mode !== 'rooming') return;
		if (!it) {
			$('#mba-detail').html(`
				<div class="mba-empty">
					<p>${__('Travel Date {0} not found.', [esc(id)])}</p>
					<button class="btn btn-default btn-sm mba-back-btn">${__('← All Groups')}</button>
				</div>`);
			return;
		}
		S.detail.loading = false;
		S.detail.rendered = true;
		S.detail.item = it;
		open_rooming_board(key);
	}

	function show_list() {
		S.mode = 'list';
		S.detail = null;
		$('#mba-detail').hide().empty();
		$('#mba-list-wrap').show();
		if (S.items.length) load(true);   // balik semula ke senarai — refresh
		else load();
	}

	function show_detail(kind, id) {
		const key = (kind === 'batch' ? 'batch:' : 'grp:') + id;
		if (S.mode === 'detail' && S.detail && S.detail.key === key
			&& (S.detail.loading || S.detail.rendered)) return;

		S.mode = 'detail';
		S.detail = { kind, id, key, loading: true, rendered: false };
		$('#mba-list-wrap').hide();
		$('#mba-detail').show().html(`<div class="mba-loading">${__('Loading...')}</div>`);

		resolve_item(kind, id, key).then((it) => {
			if (!S.detail || S.detail.key !== key || S.mode !== 'detail') return;
			S.detail.loading = false;
			S.detail.rendered = true;
			S.detail.item = it;
			if (!it) {
				$('#mba-detail').html(`
					<div class="mba-empty">
						<p>${__('Travel Date {0} not found.', [esc(id)])}</p>
						<button class="btn btn-default btn-sm mba-back-btn">${__('← All Groups')}</button>
					</div>`);
				return;
			}
			render_detail(it);
			ensure_tab_loaded(key);
		});
	}

	// Cari item (group/batch) — daripada senarai; kalau tak ada (deep-link
	// atau di luar filter semasa), fetch carian server.
	async function resolve_item(kind, id, key) {
		const found = find_item(key);
		if (found) return found;

		// [Dis 2026] batch = docname Travel Batch (BT-…); kompatibiliti
		// link lama: padanan batch_name (label teks lama batch)
		// juga diterima (case-insensitive).
		const pick = (groups) => (kind === 'batch'
			? groups.filter((g) => (g.batch || '') === id
				|| (g.batch_name || '').trim().toUpperCase() === String(id).toUpperCase())
			: groups.filter((g) => g.name === id));
		try {
			// Deep-link — muat TANPA pengecualian arkib supaya group
			// terarkib lama pun boleh dibuka terus dari URL.
			const data = await api('get_travel_dates', { search: id, archived: 1 });
			S.currency = data?.currency || S.currency;
			let groups = pick(data?.groups || []);
			if (!groups.length) {
				const all = await api('get_travel_dates', { archived: 1 });
				S.currency = all?.currency || S.currency;
				groups = pick(all?.groups || []);
			}
			if (!groups.length) return null;
			const it = { key, batch: kind === 'batch' ? id : '', members: groups, agg: null };
			it.agg = item_agg(it);
			return it;
		} catch (e) {
			return null;
		}
	}

	// Page SATU booking order (tm_booking_view.js) — sentiasa fetch semula
	// (tiada cache): status payment/invois berubah cepat; payload ringan.
	//
	// ctx = KONTEKS DIREKTORI pemanggil {dir, back, route_for, nav} — view
	// hidup DALAM direktori yang membukanya (senarai flat Booking, Booking
	// Group, Customer, …) dan tidak menukarnya; tanpa ctx ia jatuh ke
	// direktori senarai flat (lalai). Booking SAMA dibuka semula dalam
	// direktori LAIN (ctx.dir berubah) atau dengan force=true (reload
	// selepas tindakan) → render semula; selain itu re-entry di-skip.
	function show_booking(name, ctx, force) {
		const key = 'bkg:' + name;
		const same = S.mode === 'booking' && S.detail && S.detail.key === key
			&& (S.detail.loading || S.detail.rendered);
		if (same && !force && S.bkg_ctx_dir === (ctx?.dir || null)) return;

		// View ini MANDIRI: bina root layout sendiri bila .tm-body sedang
		// dipegang seksyen lain (senarai flat Booking, Customer, …) —
		// selama ini ia hanya masuk melalui embed() Booking Group, jadi
		// dibuka dari direktori lain → tiada bekas untuk dirender.
		ensure_layout();

		S.mode = 'booking';
		S.tlAll = false;
		S.bkg_ctx = ctx || null;
		S.bkg_ctx_dir = ctx?.dir || null;
		// Token urutan — hanya respons terkini (booking + reload terbaru)
		// yang boleh melukis; respons lapuk dibuang.
		const seq = (S.bkg_seq = (S.bkg_seq || 0) + 1);
		S.detail = { kind: 'booking', id: name, key, seq, loading: true, rendered: false };
		$('#mba-list-wrap').hide();
		$('#mba-detail').show().html(`<div class="mba-loading">${__('Loading...')}</div>`);
		// Butang kembali pada keadaan ralat/not-found — ke direktori asal.
		const back_btn = `<button class="btn btn-default btn-sm mba-bkg-back-btn">${esc(__('← Back'))}</button>`;

		api('get_booking_profile', { booking: name }).then((d) => {
			if (!S.detail || S.detail.seq !== seq || S.mode !== 'booking') return;
			S.detail.loading = false;
			S.detail.rendered = true;
			if (!d || !d.profile) {
				$('#mba-detail').html(`
					<div class="mba-empty">
						<p>${__('Booking {0} not found.', [esc(name)])}</p>
						${back_btn}
					</div>`);
				return;
			}
			render_booking(key, d);
		}).catch(() => {
			if (!S.detail || S.detail.seq !== seq || S.mode !== 'booking') return;
			S.detail.loading = false;
			$('#mba-detail').html(`
				<div class="mba-empty">
					<p>${__('Error loading booking info.')}</p>
					${back_btn}
				</div>`);
		});
	}

	/* ========== LAYOUT ========== */

	function build_layout() {
		const statusOpts = GROUP_STATUS_OPTIONS
			.map((o) => `<option value="${esc(o)}">${esc(o || 'All Status')}</option>`).join('');

		$body.html(`
			<div class="mba-app">
				<div id="mba-list-wrap">
					<!-- v10.1 (arahan pemilik): TAJUK SEKSYEN senarai — sama
					     dengan semua direktori page ini; butang aksi DALAM
					     tajuk (btn-default). -->
					<div class="tblk-section-title">🗂️ ${__('Booking Group')}
						<span class="ml-auto d-flex flex-wrap align-items-center gap-2">
							<button type="button" class="btn btn-default btn-sm mba-new-booking"
								title="${__('Create new booking on behalf of the customer (desk wizard)')}">
								+ ${__('New Booking')}
							</button>
						</span>
					</div>
					<div class="mba-toolbar">
						<div class="mba-search-row">
							<div class="mba-search-box">
								${TravelBookingSearchBox.html({
									cls: 'mba-search-input',
									attrs: { id: 'mba-search' },
									placeholder: __('Search group / trip / booking / customer / traveller...'),
								})}
							</div>
							<button type="button" class="btn btn-default btn-sm mba-filter-btn" id="mba-filter-btn">
								${__('Filters')} <span class="mba-filter-count" id="mba-filter-count"></span>
							</button>
							<!-- FIX STANDARD (v10.1): kolum boleh pilih — dropdown
							     STOK Bootstrap (data-toggle). -->
							<div class="dropdown tblk-cols">
								<button type="button" class="btn btn-default btn-sm" data-toggle="dropdown"
									aria-haspopup="true" aria-expanded="false"
									title="${__('Choose display columns')}">
									${frappe.utils.icon('columns-3', 'sm')} ${frappe.utils.icon('chevron-down', 'sm')}
								</button>
								<div class="dropdown-menu tblk-cols-menu">
									${[['group', __('Trip Group / Batch')], ['depart', __('Departure')],
										['resv', __('Reservations')], ['revenue', __('Revenue')],
										['collection', __('Collection')]].map(([k, label]) => `
									<label class="dropdown-item">
										<input type="checkbox" class="tblk-colcb" data-key="${k}"
											${(S.hide_cols || []).includes(k) ? '' : 'checked'}>
										<span>${label}</span>
									</label>`).join('')}
								</div>
							</div>
						</div>
						<div class="mba-chip-row" id="mba-view-chips">
							<button type="button" class="mba-chip active" data-view="all">${__('All')}</button>
							<button type="button" class="mba-chip" data-view="upcoming">${__('Upcoming')}</button>
							<button type="button" class="mba-chip" data-view="past">${__('Past')}</button>
							<button type="button" class="mba-arch-link" id="mba-arch-link"
								title="${__('Archived = Completed & Cancelled trips')}">${__('View Archived')}</button>
						</div>
						<div class="mba-filter-panel" id="mba-filter-panel">
						<div class="mba-filter-grid">
							<label class="mba-field"><span>${__('Trip Type')}</span>
								<select id="mba-gtype" title="${__('Filter by trip type')}">
									<option value="all">${__('All Groups')}</option>
									<option value="cruise">${__('Cruise')}</option>
									<option value="non-cruise">${__('Non-Cruise')}</option>
								</select></label>
							<label class="mba-field"><span>${__('Status')}</span>
								<select id="mba-status">${statusOpts}</select></label>
							<div class="mba-field mba-field--range">
								<span>${__('Time Range')}</span>
								<div class="mba-range" id="mba-range">
									<div class="mba-range-track"><div class="mba-range-fill" id="mba-range-fill"></div></div>
									<input type="range" class="mba-range-input" id="mba-range-start" min="0" max="0" value="0" step="1"
										aria-label="${__('From month')}" title="${__('Departure / sailing month — from')}"/>
									<input type="range" class="mba-range-input" id="mba-range-end" min="0" max="0" value="0" step="1"
										aria-label="${__('To month')}" title="${__('Departure / sailing month — to')}"/>
								</div>
								<div class="mba-range-labels">
									<span id="mba-range-from">${__('All Time')}</span>
									<span id="mba-range-to"></span>
								</div>
							</div>
							<div class="mba-field mba-field--range">
								<span>${__('Collection Progress')}</span>
								<div class="mba-range" id="mba-coll-range">
									<div class="mba-range-track"><div class="mba-range-fill" id="mba-coll-fill"></div></div>
									<input type="range" class="mba-range-input" id="mba-coll-start" min="0" max="100" value="0" step="1"
										aria-label="${__('Minimum collected')}" title="${__('% of revenue collected — from')}"/>
									<input type="range" class="mba-range-input" id="mba-coll-end" min="0" max="100" value="100" step="1"
										aria-label="${__('Maximum collected')}" title="${__('% of revenue collected — to')}"/>
								</div>
								<div class="mba-range-labels">
									<span id="mba-coll-from">${__('All')}</span>
									<span id="mba-coll-to"></span>
								</div>
							</div>
							<label class="mba-field mba-field--check">
								<input type="checkbox" id="mba-hide-passive" ${S.filters.hidePassive ? 'checked' : ''}/>
								<span>${__('Hide Passive Group')}</span></label>
							<button type="button" class="btn btn-default btn-sm" id="mba-filter-reset">${__('Reset')}</button>
						</div>
						</div>
					</div>
					<div class="mba-summary-row">
						<div id="mba-summary" class="mba-summary"></div>
						<!-- v10.1: aksi pukal — btn-default (konsisten Bulk Edit
						     senarai rujukan). -->
						<button class="btn btn-default btn-xs" id="mba-assign-batch" disabled>${__('Assign Group Batch')}</button>
					</div>
					<div id="mba-list"></div>
				</div>
				<div id="mba-detail" style="display:none"></div>
			</div>`);
	}

	function bind_toolbar() {
		const $w = $body;

		$w.find('#mba-search').on('input', debounce(function () {
			S.filters.search = $(this).val();
			load();
		}, 350));

		$w.find('#mba-view-chips').on('click', '.mba-chip', function () {
			const v = $(this).data('view');
			if (S.filters.view === v) return;
			S.filters.view = v;
			$w.find('#mba-view-chips .mba-chip').removeClass('active').filter(`[data-view="${v}"]`).addClass('active');
			load();
		});

		// Paparan arkib — atas permintaan user sahaja; senarai default
		// tidak memuatkan group Completed/Cancelled (kecuali arkib baru
		// tahun semasa) demi mengurangkan beban DB.
		$w.find('#mba-arch-link').on('click', () => {
			S.archived = !S.archived;
			update_arch_link();
			load(true);
		});

		// Panel penapis — buka/tutup; bilangan penapis aktif pada butang.
		$w.find('#mba-filter-btn').on('click', () => {
			S.filters.panelOpen = !S.filters.panelOpen;
			$w.find('#mba-filter-panel').toggleClass('open', S.filters.panelOpen);
		});

		// Wizard booking baru — route berasingan booking-group/new (bukan modal)
		// supaya boleh dibiarkan terbuka & navigasi undisturbed (corak
		// wizard trip baru). Route dispatch di shell (travel_manager.js
		// blok 'booking', segmen 'new') sebelum BookingManagement.embed().
		$w.find('.mba-new-booking').on('click', () => {
			frappe.set_route('travel-manager', 'booking-group', 'new');
		});

		// Penapis server-side — refetch. Sisanya client-side render semula.
		$w.find('#mba-status').on('change', function () {
			S.filters.status = $(this).val();
			load();
		});

		// Slider julat masa (bulan pergi) — 'input' kemaskini fill/label
		// serta-merta; penapisan & render semula pada 'change' (handle
		// dilepaskan), supaya drag tak memecat render berulang kali.
		$w.find('#mba-range-start')
			.on('input', function () {
				const $e = $w.find('#mba-range-end');
				if (parseInt(this.value, 10) > parseInt($e.val(), 10)) this.value = $e.val();
				sync_range_ui();
			})
			.on('change', function () {
				const dom = S.monthDomain;
				const v = parseInt(this.value, 10) || 0;
				S.filters.mFrom = (dom.length && v > 0) ? dom[v] : '';
				refresh_client_filters();
			});
		$w.find('#mba-range-end')
			.on('input', function () {
				const $s = $w.find('#mba-range-start');
				if (parseInt(this.value, 10) < parseInt($s.val(), 10)) this.value = $s.val();
				sync_range_ui();
			})
			.on('change', function () {
				const dom = S.monthDomain;
				const v = parseInt(this.value, 10) || 0;
				S.filters.mTo = (dom.length && v < dom.length - 1) ? dom[v] : '';
				refresh_client_filters();
			});

		// Slider Collection Progress — % terkutuk (0–100). 'input' live,
		// penapisan pada 'change'. Baca KEDUA-dua handle pada setiap change
		// (satu tarikan mengemas kini satu input sahaja).
		const coll_apply = () => {
			let a = parseInt($w.find('#mba-coll-start').val(), 10) || 0;
			let b = parseInt($w.find('#mba-coll-end').val(), 10);
			if (Number.isNaN(b)) b = 100;
			if (b < a) b = a;
			S.filters.collMin = a;
			S.filters.collMax = b;
			refresh_client_filters();
		};
		$w.find('#mba-coll-start')
			.on('input', function () {
				const $e = $w.find('#mba-coll-end');
				if (parseInt(this.value, 10) > parseInt($e.val(), 10)) this.value = $e.val();
				sync_coll_ui();
			})
			.on('change', coll_apply);
		$w.find('#mba-coll-end')
			.on('input', function () {
				const $s = $w.find('#mba-coll-start');
				if (parseInt(this.value, 10) < parseInt($s.val(), 10)) this.value = $s.val();
				sync_coll_ui();
			})
			.on('change', coll_apply);

		$w.find('#mba-gtype').on('change', function () {
			S.filters.gtype = $(this).val();
			refresh_client_filters();
		});

		$w.find('#mba-hide-passive').on('change', function () {
			S.filters.hidePassive = this.checked;
			refresh_client_filters();
		});

		$w.find('#mba-filter-reset').on('click', () => {
			S.filters.status = '';
			S.filters.mFrom = '';
			S.filters.mTo = '';
			S.filters.collMin = 0;
			S.filters.collMax = 100;
			S.filters.gtype = 'all';
			S.filters.hidePassive = false;
			$w.find('#mba-status').val('');
			$w.find('#mba-range-start').val(0);
			$w.find('#mba-range-end').val(String(Math.max(0, S.monthDomain.length - 1)));
			sync_range_ui();
			$w.find('#mba-coll-start').val(0);
			$w.find('#mba-coll-end').val(100);
			sync_coll_ui();
			$w.find('#mba-gtype').val('all');
			$w.find('#mba-hide-passive').prop('checked', false);
			sync_filter_count();
			load();
		});

		$w.find('#mba-assign-batch').on('click', () => open_batch_dialog());
	}

	// Penapis client-side (tahun/bulan/jenis/hide passive) — render semula
	// terus daripada senarai sedia ada (tiada refetch).
	function refresh_client_filters() {
		sync_filter_count();
		S.items = build_items(S.groups);
		render_items();
	}

	function sync_filter_count() {
		let n = 0;
		if (S.filters.status) n++;
		if (S.filters.mFrom || S.filters.mTo) n++;
		if (S.filters.collMin > 0 || S.filters.collMax < 100) n++;
		if (S.filters.gtype !== 'all') n++;
		if (S.filters.hidePassive) n++;
		$('#mba-filter-count').text(n ? '(' + n + ')' : '');
	}

	/* Event delegation atas root — element selalu di-render semula. */
	function bind_events() {
		const $w = $body;

		// Paparan senarai (L1)
		$w.find('#mba-list').on('click', '.mba-card-click, tr.mba-group-row', function (ev) {
			if ($(ev.target).closest('a, button, input, select, .mba-msg-btn').length) return;
			open_item($(this).closest('.mba-group').data('item'));
		});

		// Sort jadual L1 — klik header tukar kunci/arah (asc dulu, klik
		// lagi turun); render semula terus daripada S.items sedia ada.
		$w.find('#mba-list').on('click', '.mba-groups-table thead th.mba-sortable', function () {
			const key = $(this).data('sort');
			if (!key) return;
			if (S.sort.key === key) S.sort.dir = -S.sort.dir;
			else { S.sort.key = key; S.sort.dir = 1; }
			render_items();
		});

		// FIX STANDARD (v10.1): kolum boleh pilih — checkbox dropdown kolum
		// (delegasi pada wrapper senarai; markup dirender semula setiap
		// render_items).
		$w.find('#mba-list-wrap').on('change', '.tblk-colcb', function () {
			const key = $(this).data('key');
			if (!key) return;
			const set = new Set(S.hide_cols || []);
			if (this.checked) set.delete(key);
			else set.add(key);
			S.hide_cols = [...set];
			render_items();
		});

		$w.find('#mba-list').on('change', '.mba-sel-group', function () {
			const it = find_item($(this).closest('.mba-group').data('item'));
			if (!it) return;
			const names = it.members.map((m) => m.name);
			if ($(this).is(':checked')) names.forEach((n) => S.batchSel.add(n));
			else names.forEach((n) => S.batchSel.delete(n));
			sync_row_checks();
			update_batch_button();
		});

		// Paparan detail (L2 + L3) — delegation
		const $d = $w.find('#mba-detail');

		$d.on('click', '.mba-back-btn', () => frappe.set_route('travel-manager', 'booking-group'));
		$d.on('click', '.mba-back-group-btn', function () {
			const g = $(this).data('group');
			if (g) frappe.set_route('travel-manager', 'booking-group', 'group', g);
			else frappe.set_route('travel-manager', 'booking-group');
		});
		$d.on('click', '.mba-back-batch-btn', function () {
			const b = $(this).data('batch');
			if (b) frappe.set_route('travel-manager', 'booking-group', 'batch', b);
			else frappe.set_route('travel-manager', 'booking-group');
		});
		// Page booking order (L3) — kembali ke DIREKTORI PEMANGGIL (bukan
		// sentiasa Booking Group): butang toolbar & keadaan ralat/not-found.
		$d.on('click', '.mba-bkg-back-btn', () => frappe.set_route(
			...((S.bkg_ctx?.back)?.route || ['travel-manager', 'booking'])));
		$d.on('click', '.mba-paylink-btn', function (ev) {
			ev.preventDefault();
			const b = $(this).data('booking');
			if (b) open_payment_link_dialog(b);
		});
		$d.on('click', '.mba-open-form', function () {
			const g = $(this).data('group');
			if (g) frappe.set_route('Form', 'Travel Date', g);
		});
		// Pintasan Rooming Board dari tab Rooms L3 (booking) — route
		// penuh papan susun atur group/batch booking itu.
		$d.on('click', '.mba-rb-open-bkg', function () {
			const kind = $(this).data('kind') === 'batch' ? 'batch' : 'group';
			const id = $(this).data('group');
			if (id) frappe.set_route('travel-manager', 'booking-group', 'rooming', kind, id);
		});
		// Prev/Next — ke group sebelum/sesudah; sentiasa peringkat group
		// (detail group), bukan batch.
		$d.on('click', '.mba-nav-prev, .mba-nav-next', function () {
			const g = $(this).data('group');
			if (!g || this.disabled) return;
			window.scrollTo(0, 0);
			frappe.set_route('travel-manager', 'booking-group', 'group', g);
		});
		$d.on('click', '.mba-rename-batch', function () {
			rename_batch_dialog($(this).closest('.mba-group').data('item'));
		});
		$d.on('click', '.mba-member-chip', function () {
			const g = $(this).data('group');
			if (g) frappe.set_route('travel-manager', 'booking-group', 'group', g);
		});
		$d.on('click', '.mba-trip-preview', function (ev) {
			ev.preventDefault();
			show_trip_preview(this.getAttribute('href'), this.textContent.trim());
		});

		// Tab — L2 (fetch) & L3 (paparan sahaja)
		$d.on('click', '.mba-tab', function () {
			const key = $(this).closest('.mba-group').data('item');
			switch_tab(key, $(this).data('tab'));
		});

		// Carta timeline — tukar skala, lukis semula dari cache.
		$d.on('change', '.mba-tl-select', function () {
			S.tl.gran = this.value;
			const key = $(this).closest('.mba-group').data('item');
			const d = S.cache[key]?.dashboard;
			const $chart = $(this).closest('.mba-tl-sec').find('[data-chart="rev-tl"]');
			if (d && $chart.length) render_tl_chart($chart, d.revenue_timeline || {});
		});

		// Analytics/Timeline — redraw bila <details> dibuka dikendalikan
		// listener native dalam render_overview() (toggle tak bubble, jadi
		// delegation jQuery tak dipakai).
		// L3 timeline — tunjuk semua / ringkas.
		$d.on('click', '.mba-tl-toggle', function () {
			S.tlAll = !S.tlAll;
			const key = $(this).closest('.mba-group').data('item');
			if (S.cache[key]) render_bkg_overview(key);
		});

		// Tapisan jenis dokumen (L3 Documents) — chip menapis pane sama.
		$d.on('click', '.mba-doc-filter', function () {
			const $chip = $(this);
			const $pane = $chip.closest('.mba-tab-pane');
			$pane.find('.mba-doc-filter').removeClass('active');
			$chip.addClass('active');
			const f = $chip.data('filter');
			$pane.find('.mba-docrow').each(function () {
				$(this).toggle(f === 'all' || $(this).data('type') === f);
			});
		});

		// Carian traveller (L3 + L2) — tapis kad & baris di pihak klien.
		$d.on('input', '.mba-tv-search', debounce(function () {
			const q = String($(this).val() || '').toLowerCase().trim();
			const tvst = S.state[$(this).closest('.mba-group').data('item')]?.tv;
			if (tvst) tvst.__q = q;
			$(this).closest('.mba-tab-pane').find('[data-hay]').each(function () {
				$(this).toggle(!q || String($(this).data('hay') || '').includes(q));
			});
		}, 200));

		// Butang ✕ kotak carian — DIURUSKAN oleh pakej standard
		// TravelBookingSearchBox (auto-bind document): taip → tampak,
		// klik ✕ → kosongkan + trigger 'input' + fokus. Kotak carian
		// client-side (.mba-tv-search) & server (data-search) sama-sama
		// menerima 'input' melalui mekanisme yang sama.

		// Grid ⇄ Table (L3 Travellers) — pilihan paparan dikekalkan.
		$d.on('click', '.mba-tv-view', function () {
			const $btn = $(this);
			const v = $btn.data('view');
			const $pane = $btn.closest('.mba-tab-pane');
			const tvst = S.state[$btn.closest('.mba-group').data('item')]?.tv;
			if (tvst) tvst.view = v;
			$pane.find('.mba-tv-view').removeClass('active');
			$btn.addClass('active');
			$pane.find('.mba-tv-grid').toggle(v === 'grid');
			$pane.find('.mba-tv-tablewrap').toggle(v === 'table');
		});

		// Sort Travellers — klik header jadual (klik lagi tukar arah) ATAU
		// komponen Order By di toolbar; kedua-dua set state yang sama.
		// Re-render melalui callback pakej pada pane (guna di L3 & L2).
		$d.on('click', 'th.mba-tv-sort', function () {
			const $th = $(this);
			const $pane = $th.closest('.mba-tab-pane');
			const key = $th.closest('.mba-group').data('item');
			const tvst = S.state[key]?.tv;
			if (!tvst) return;
			const col = String($th.data('tvsort') || '');
			if (tvst.sort === col) tvst.sort_dir = tvst.sort_dir === -1 ? 1 : -1;
			else { tvst.sort = col; tvst.sort_dir = 1; }
			$pane.data('mba-tv-rerender')?.();
		});

		// Tapisan client-side pakej traveller (bilangan baris) — kemaskini
		// state & re-render melalui callback pakej pada pane. (Select doc
		// status telah dibuang — tapisan dokumen kini hanya melalui panel
		// penapis dinamik / server.)
		// Bulk edit (table view) — checkbox baris + select-all; butang
		// Bulk Edit aktif bila ≥1 baris dipilih.
		$d.on('change', '.mba-tv-checkrow, .mba-tv-checkall', function () {
			const $pane = $(this).closest('.mba-tab-pane');
			const $checkall = $pane.find('.mba-tv-checkall');
			const $rows = $pane.find('.mba-tv-checkrow');
			if ($(this).is($checkall)) {
				$rows.prop('checked', $checkall.prop('checked'));
			}
			const checked = $rows.filter(':checked').length;
			$checkall.prop('checked', checked > 0 && checked === $rows.length)
				.prop('indeterminate', checked > 0 && checked < $rows.length);
			$pane.find('.mba-tv-bulk-btn').prop('disabled', checked === 0)
				.text(checked ? `${__('Bulk Edit')} (${checked})` : __('Bulk Edit'));
		});
		$d.on('click', '.mba-tv-bulk-btn', function () {
			const $pane = $(this).closest('.mba-tab-pane');
			const rows = [];
			$pane.find('.mba-tv-checkrow:checked').each(function () {
				rows.push({
					traveller: String($(this).data('traveller') || ''),
					reservation: String($(this).data('reservation') || ''),
				});
			});
			if (!rows.length) return;
			open_traveller_bulk_dialog($pane, rows);
		});

		$d.on('change', '.mba-tv-limitsel', function () {
			const $sel = $(this);
			const $pane = $sel.closest('.mba-tab-pane');
			const key = $sel.closest('.mba-group').data('item');
			const tvst = S.state[key]?.tv;
			if (!tvst) return;
			tvst.limit = parseInt($sel.val(), 10) || 0;
			$pane.data('mba-tv-rerender')?.();
		});

		// ── Penapis dinamik tab Travellers (L2 & L3) — pilih mana-mana medan
		// doctype sumber kemudian tapis nilainya; dilaksanakan server-side
		// melalui loader masing-masing (group → load_tab, booking →
		// load_bkg_travellers). ──
		const tv_cf_reload = (key) => (key.startsWith('bkg:')
			? load_bkg_travellers(key, true) : load_tab(key, 'traveller', true));
		const tv_cf_rerender = (key) => (key.startsWith('bkg:')
			? render_bkg_travellers(key) : render_travellers_tab(key));
		// Pane penapis aktif — L3 (bkg:) guna pane 'tv', L2 pane 'traveller'.
		const tv_cf_pane = (key) => (key.startsWith('bkg:')
			? $('#mba-detail').find(`.mba-group[data-item="${key}"] .mba-tab-pane[data-pane="tv"]`)
			: pane_el(key, 'traveller'));

		$d.on('click', '.mba-cf-toggle', function () {
			const key = $(this).closest('.mba-group').data('item');
			const st = S.state[key];
			if (!st) return;
			st.tv.cf_open = !st.tv.cf_open;
			if (st.tv.cf_open && !(st.tv.custom || []).length) {
				st.tv.custom = [{ doctype: '', fieldname: '', value: '' }];
			}
			tv_cf_rerender(key);
			tv_cf_hydrate(key);
			if (st.tv.cf_open) tv_cf_pane(key).find('.mba-cf-field-input').last().trigger('focus');
		});
		$d.on('click', '.mba-cf-add', function () {
			const key = $(this).closest('.mba-group').data('item');
			const st = S.state[key];
			if (!st) return;
			st.tv.custom = [...(st.tv.custom || []), { doctype: '', fieldname: '', value: '' }];
			tv_cf_rerender(key);
			tv_cf_pane(key).find('.mba-cf-field-input').last().trigger('focus');
		});
		$d.on('click', '.mba-cf-del', function () {
			const key = $(this).closest('.mba-group').data('item');
			const st = S.state[key];
			const idx = $(this).data('idx');
			if (!st || idx == null) return;
			st.tv.custom.splice(idx, 1);
			tv_cf_rerender(key);
		});
		$d.on('change', '.mba-cf-field-input', function () {
			const key = $(this).closest('.mba-group').data('item');
			const st = S.state[key];
			const idx = $(this).data('idx');
			if (!st || idx == null) return;
			const display = String($(this).val() || '').trim();
			const m = tv_cf_field_choices().find((x) => x.display === display);
			const r = st.tv.custom[idx] || (st.tv.custom[idx] = {});
			if (!m) {
				// Taapan tak sepadan mana-mana medan — pulih paparan pilihan
				// semasa (bila ada); kosong bila baris belum dipilih.
				$(this).val(tv_cf_display(r));
				return;
			}
			if (m.doctype === r.doctype && m.fieldname === r.fieldname) return;
			r.doctype = m.doctype;
			r.fieldname = m.fieldname;
			r.value = ''; r.min = ''; r.max = '';
			// Re-render — baris tukar bentuk input ikut jenis medan (nilai
			// tunggal vs julat Min–Max nombor vs pilihan Select). Nilai
			// baris lain kekal (disimpan dalam state pada setiap keystroke).
			tv_cf_rerender(key);
			const $row = tv_cf_pane(key).find(`.mba-cf-row[data-idx="${idx}"]`);
			if (tv_cf_is_range(r)) $row.find('.mba-cf-min').trigger('focus');
			else {
				$row.find('.mba-cf-value').trigger('focus');
				tv_cf_fill_datalist(key, $row);
			}
		});
		$d.on('input', '.mba-cf-value', function () {
			const key = $(this).closest('.mba-group').data('item');
			const st = S.state[key];
			const idx = $(this).data('idx');
			if (!st || idx == null || !st.tv.custom[idx]) return;
			st.tv.custom[idx].value = $(this).val();
		});
		// Input julat Min–Max (medan nombor/currency) — simpan ikut kelas.
		$d.on('input', '.mba-cf-min, .mba-cf-max', function () {
			const $in = $(this);
			const st = S.state[$in.closest('.mba-group').data('item')];
			const idx = $in.data('idx');
			if (!st || idx == null || !st.tv.custom[idx]) return;
			st.tv.custom[idx][$in.hasClass('mba-cf-min') ? 'min' : 'max'] = $in.val();
		});
		$d.on('keydown', '.mba-cf-value, .mba-cf-min, .mba-cf-max', function (ev) {
			if (ev.key !== 'Enter') return;
			ev.preventDefault();
			tv_cf_reload($(this).closest('.mba-group').data('item'));
		});
		// Mod gabungan baris AND | OR — kemaskini state + kelas butang terus
		// (tiada re-render supaya nilai yang sedang ditaip kekal).
		$d.on('click', '.mba-cf-match-btn', function () {
			const $b = $(this);
			const key = $b.closest('.mba-group').data('item');
			const st = S.state[key];
			if (!st) return;
			st.tv.cf_match = $b.data('match') === 'OR' ? 'OR' : 'AND';
			$b.closest('.mba-cf-match').find('.mba-cf-match-btn').removeClass('active');
			$b.addClass('active');
		});
		$d.on('click', '.mba-cf-apply', function () {
			tv_cf_reload($(this).closest('.mba-group').data('item'));
		});
		$d.on('click', '.mba-cf-clear', function () {
			const key = $(this).closest('.mba-group').data('item');
			const st = S.state[key];
			if (!st) return;
			st.tv.custom = [];
			tv_cf_reload(key);
		});

		// Klik kad/baris traveller → modal maklumat penuh. Slot TANPA rekod
		// Traveller JUGA membuka modal — panel Booking menggantikan Personal
		// (info traveller belum berlinkung). Butang aksi dalam kad kekal
		// berfungsi. Baris VISIBLE dalam pane semasa dihantar sebagai konteks
		// navigasi Prev/Next modal (grid ATAU jadual — hanya satu paparan).
		$d.on('click', '.mba-tvcard, tr.mba-tv-trow', function (ev) {
			if ($(ev.target).closest('a, button, input').length) return;
			let t = null;
			try { t = JSON.parse($(this).attr('data-trav')); } catch (e) { /* ignore */ }
			if (!t) return;
			// Reservation TANPA link traveller — modal detail dinyahaktif;
			// papar popup amaran sebagai ganti.
			if (!t.traveller) {
				frappe.msgprint({
					title: __('No Traveller Document'),
					indicator: 'orange',
					message: __("No Traveller's Document Registered To This Reservation"),
				});
				return;
			}
			const list = [];
			$(this).closest('.mba-tab-pane').find('.mba-tvcard, tr.mba-tv-trow').each(function () {
				if (!$(this).is(':visible')) return;
				let r = null;
				try { r = JSON.parse($(this).attr('data-trav') || ''); } catch (e) { /* ignore */ }
				if (r && r.traveller) list.push(r);
			});
			const idx = list.findIndex((r) => r.reservation === t.reservation);
			show_traveller_dialog(t, { list, index: idx < 0 ? 0 : idx });
		});

		// Klik nama dalam pecahan DOB (tab Overview — Breakdowns) → modal
		// maklumat traveller penuh. Prev/Next modal terhad kepada senarai
		// DOB dalam blok yang sama.
		$d.on('click', '.mba-dob-link', function (ev) {
			ev.preventDefault();
			let t = null;
			try { t = JSON.parse($(this).attr('data-trav')); } catch (e) { /* ignore */ }
			if (!t) return;
			if (!t.traveller) {
				frappe.msgprint({
					title: __('No Traveller Document'),
					indicator: 'orange',
					message: __("No Traveller's Document Registered To This Reservation"),
				});
				return;
			}
			const list = [];
			$(this).closest('[data-dob-block]').find('.mba-dob-link').each(function () {
				let r = null;
				try { r = JSON.parse($(this).attr('data-trav') || ''); } catch (e) { /* ignore */ }
				if (r && r.traveller) list.push(r);
			});
			const idx = list.findIndex((r) => r.reservation === t.reservation);
			show_traveller_dialog(t, { list, index: idx < 0 ? 0 : idx });
		});

		// Load more — tingkatkan limit, fetch semula.
		$d.on('click', '.mba-load-more', function () {
			const $pane = $(this).closest('.mba-tab-pane');
			const key = $(this).closest('.mba-group').data('item');
			const tab = $pane.data('pane');
			const st = S.state[key];
			if (!st || !tab) return;
			const scope = $(this).data('scope');
			// Pane L3 guna id tab sendiri ('tv') — bukan kunci TAB_STATE_KEY L2.
			const limitKey = scope || TAB_STATE_KEY[tab] || tab;
			if (!limitKey || !st[limitKey]) return;
			const cur = st[limitKey].limit;
			let next = 0;
			if (cur > 0) {
				const idx = ROW_LIMITS.indexOf(cur);
				next = idx >= 0 && idx < ROW_LIMITS.length - 1 ? ROW_LIMITS[idx + 1] : cur + 25;
			}
			st[limitKey].limit = next;
			$pane.find(`select[data-kind="limit"][data-scope="${limitKey}"]`).val(String(next));
			if (key.startsWith('bkg:') && limitKey === 'tv') load_bkg_travellers(key, true);
			else load_tab(key, tab, true);
		});

		// Carian dalam tab — ENTER sahaja. Bukan debounce-on-input: fetch +
		// re-render menjana semula toolbar (kotak carian diganti), fokus
		// hilang tengah menaip & user terpaksa klik semula medan untuk
		// sambung. Kosong sahaja (✕ pakej carian / padam ke kosong) reload
		// serta-merta tanpa Enter. Toolbar tab biasa & toolbar pakej
		// traveller (.mba-tv-toolbar membawa tapisan server L2/L3 sebagai extras).
		const tab_search_sel = '.mba-tab-toolbar input[data-search], .mba-tv-toolbar input[data-search]';
		const run_tab_search = function () {
			const key = $(this).closest('.mba-group').data('item');
			const scope = $(this).data('search');       // bk | ad | tv | fl | rm
			const tab = SCOPE_TAB[scope];
			const st = S.state[key];
			if (!st || !tab || !st[scope]) return;
			st[scope].search = $(this).val();
			if (key.startsWith('bkg:') && scope === 'tv') load_bkg_travellers(key, true);
			else load_tab(key, tab, true);
		};
		$d.on('keydown', tab_search_sel, function (ev) {
			if (ev.key === 'Escape') {
				// ESC — kosongkan carian (sama seperti ✕). Reload hanya bila
				// carian LAGI aktif; teks yang belum di-Enter tidak perlu fetch.
				if (this.value === '') return;
				ev.preventDefault();
				const key0 = $(this).closest('.mba-group').data('item');
				const scope0 = $(this).data('search');
				const applied = S.state[key0]?.[scope0]?.search || '';
				this.value = '';
				$(this).closest('.mba-searchwrap').find('.mba-search-clear').prop('hidden', true);
				if (applied !== '') run_tab_search.call(this);
				return;
			}
			if (ev.key !== 'Enter' || ev.shiftKey || ev.ctrlKey || ev.altKey || ev.metaKey) return;
			ev.preventDefault();
			run_tab_search.call(this);
		})
			.on('input', tab_search_sel, function () {
				if (this.value === '') run_tab_search.call(this);
			});

		// Select filter / row limit dalam tab (termasuk extras toolbar pakej
		// traveller — SortSelector tiada <select> jadi tidak terkesan).
		$d.on('change', '.mba-tab-toolbar select, .mba-tv-toolbar select', function () {
			const key = $(this).closest('.mba-group').data('item');
			const st = S.state[key];
			if (!st) return;
			const kind = $(this).data('kind');
			const scope = $(this).data('scope');
			const val = $(this).val();
			const tab = SCOPE_TAB[scope];
			if (!tab) return;
			if (kind === 'status' && st[scope]) st[scope].status = val;
			else if (kind === 'payment' && st[scope]) st[scope].payment = val;
			else if (kind === 'currency' && st[scope]) st[scope].currency = val;
			else if (kind === 'group' && st[scope]) st[scope].group = val;
			else if (kind === 'privacy' && st.rm) st.rm.privacy = val;
			else if (kind === 'doc' && st.tv) st.tv.doc_status = val;
			else if (kind === 'limit' && scope && st[scope]) st[scope].limit = parseInt(val, 10) || 0;
			if (key.startsWith('bkg:') && scope === 'tv') load_bkg_travellers(key, true);
			else load_tab(key, tab, true);
		});

		// Checkbox "Unlinked Traveller Only" (toolbar-left pakej senarai
		// traveller) — tapis HANYA reservation tanpa link doctype
		// Traveller. State dikongsi dengan tv.doc_status ('No Traveller').
		$d.on('change', '.mba-tv-unlinked-chk', function () {
			const key = $(this).closest('.mba-group').data('item');
			const st = S.state[key];
			if (!st || !st.tv) return;
			st.tv.doc_status = $(this).is(':checked') ? 'No Traveller' : '';
			if (key.startsWith('bkg:')) load_bkg_travellers(key, true);
			else load_tab(key, 'traveller', true);
		});

		// Link dalaman → navigasi SPA (bukan full reload)
		$d.on('click', 'a[href^="/app/"], .mba-card-click a[href^="/app/"]', function (ev) {
			// Pautan tab baharu (cth. Open Booking Form) — biar browser yang
			// buka; jangan cegah default / navigasi SPA tab semasa.
			if (this.target === '_blank') return;
			ev.preventDefault();
			const href = $(this).attr('href');
			const parts = href.split('?')[0].replace(/^\/app\//, '').split('/').filter(Boolean);
			const qs = {};
			(href.split('?')[1] || '').split('&').forEach((kv) => {
				const [k, v] = kv.split('=');
				if (k) qs[k] = decodeURIComponent((v || '').replace(/\+/g, ' '));
			});
			if (parts[0] === 'travel-manager'
				&& (parts[1] === 'booking' || parts[1] === 'booking-group')) {
				// Sub-path view booking dalam page travel-manager — hantar
				// terus ke shell (route 'booking' = senarai flat baharu;
				// sub-path penuh tinggal di 'booking-group', Nov 2026).
				frappe.set_route('travel-manager', ...parts.slice(1));
				return;
			}
			if (['booking-management', 'manage-booking-app', 'manage-booking-group'].includes(parts[0])) {
				// Pautan legacy page lama dialih ke view Booking Group.
				frappe.set_route('travel-manager', 'booking-group', ...parts.slice(1));
				return;
			}
			if (parts.length === 1) {
				frappe.set_route('List', parts[0]);
			} else if (parts[1] === 'view') {
				if (Object.keys(qs).length) frappe.route_options = qs;
				frappe.set_route('List', parts[0]);
			} else {
				frappe.set_route('Form', parts[0], decodeURIComponent(parts[1]));
			}
		});

		// Kad booking (L2, telefon) / baris jadual booking (desktop) → L3;
		// kad addon/flight (tab More) → form dokumen masing-masing.
		$d.on('click', '.mba-bkcard, tr.mba-bk-row', function (ev) {
			if ($(ev.target).closest('a, button, .mba-msg-btn').length) return;
			const $el = $(this);
			const route = $el.data('route');
			if (route) {
				const [dt, dn] = String(route).split('/');
				if (dt && dn) frappe.set_route('Form', dt, dn);
				return;
			}
			const b = $el.data('booking');
			if (b) frappe.set_route('travel-manager', 'booking-group', b);
		});

		// Baris table / item dokumen → buka dokumen.
		$d.on('click', 'tr[data-route], .mba-docitem[data-route]', function (ev) {
			if ($(ev.target).closest('a, .mba-msg-btn').length) return;
			const [doctype, docname] = ($(this).data('route') || '').split('/');
			if (doctype && docname) frappe.set_route('Form', doctype, docname);
		});

		// Icon Message → modal pesanan penuh.
		$d.on('click', '.mba-msg-btn', function (ev) {
			ev.preventDefault();
			ev.stopPropagation();
			show_message_dialog($(this).data('title'), $(this).data('message'));
		});

		// Mesej customer (rail L3).
		$d.on('click', '.mba-bkg-msg-btn', function () {
			show_message_dialog($(this).data('title') || __('Customer Message'), $(this).data('message'));
		});

		// Sales Person (rail L3) — butang pencil buka dialog tukar Consultant
		// (TM/SM; butang hanya dirender bila ada hak, gate sebenar di server).
		// Profil dari cache view (sales_persons untuk pilihan dialog).
		$d.on('click', '.mba-bkg-sp-btn', function (ev) {
			ev.preventDefault();
			ev.stopPropagation();
			const b = $(this).data('booking');
			const p = S.cache['bkg:' + b]?.profile?.profile;
			if (b && p) open_sales_person_dialog(p);
		});

		// Quick view lampiran Payment Entry.
		$d.on('click', '.mba-file-view-btn', function (ev) {
			ev.preventDefault();
			ev.stopPropagation();
			show_file_viewer($(this).data('name'), $(this).data('url'), !!$(this).data('image'));
		});

		// Guest passport link — jana & papar modal link + QR (kad/baris
		// traveller berkaitan booking reservation).
		$d.on('click', '.mba-tv-link-btn', function (ev) {
			ev.preventDefault();
			ev.stopPropagation();
			let t = null;
			try { t = JSON.parse($(this).closest('[data-trav]').attr('data-trav')); } catch (e) { /* ignore */ }
			if (t) show_guest_link_dialog(t);
		});

		// Link / tukar & unlink traveller slot (kad/baris tab Travellers —
		// Dis 2026). Gate status booking dipaksa di server; di sini cuma
		// bawa kunci item sumber utk muat semula tab selepas berjaya.
		const trav_btn_ctx = (el) => {
			let t = null;
			try { t = JSON.parse($(el).closest('[data-trav]').attr('data-trav')); } catch (e) { /* ignore */ }
			return { t, key: $(el).closest('.mba-group[data-item]').data('item') || null };
		};
		$d.on('click', '.mba-tv-assign-btn', function (ev) {
			ev.preventDefault();
			ev.stopPropagation();
			const { t, key } = trav_btn_ctx(this);
			if (t) show_link_traveller_dialog(t, key);
		});
		$d.on('click', '.mba-tv-unlink-btn', function (ev) {
			ev.preventDefault();
			ev.stopPropagation();
			const { t, key } = trav_btn_ctx(this);
			if (t) confirm_unlink_traveller(t, key);
		});
	}

	/* ========== LOAD GROUP LIST ========== */

	// Domain slider julat masa — bulan-bulan (YYYY-MM) unik daripada tarikh
	// pergi group yang dimuatkan, terisih. Julat terpilih dikekalkan bila
	// masih sah dalam domain baharu; selain itu reset ke julat penuh.
	function sync_month_range() {
		const set = new Set();
		S.groups.forEach((g) => {
			const d = group_depart_date(g);
			if (d) set.add(d.slice(0, 7));
		});
		S.monthDomain = [...set].sort();
		const n = S.monthDomain.length;
		const $s = $('#mba-range-start');
		const $e = $('#mba-range-end');
		if (!$s.length) return;
		[$s, $e].forEach(($i) => {
			$i.attr({ min: 0, max: Math.max(0, n - 1) }).prop('disabled', n < 2);
		});
		if (!n || !S.monthDomain.includes(S.filters.mFrom)
			|| !S.monthDomain.includes(S.filters.mTo)
			|| S.filters.mFrom > S.filters.mTo) {
			S.filters.mFrom = '';
			S.filters.mTo = '';
		}
		$s.val(String(S.filters.mFrom ? S.monthDomain.indexOf(S.filters.mFrom) : 0));
		$e.val(String(S.filters.mTo ? S.monthDomain.indexOf(S.filters.mTo) : Math.max(0, n - 1)));
		sync_range_ui();
	}

	// Isi fill track + label paparan slider daripada nilai input semasa.
	function sync_range_ui() {
		const dom = S.monthDomain;
		const n = dom.length;
		const $s = $('#mba-range-start');
		const $e = $('#mba-range-end');
		if (!$s.length || !n) {
			$('#mba-range-fill').css({ left: '0%', width: '100%' });
			return;
		}
		let a = parseInt($s.val(), 10) || 0;
		let b = parseInt($e.val(), 10) || 0;
		if (b < a) b = a;
		if ($e.val() !== String(b)) $e.val(String(b));
		const full = a === 0 && b >= n - 1;
		const fmt = (i) => {
			const [y, m] = dom[i].split('-');
			return MONTHS[parseInt(m, 10) - 1] + ' ' + y;
		};
		$('#mba-range-from').text(full ? __('All Time') : fmt(a));
		$('#mba-range-to').text(full ? '' : fmt(b));
		const pctA = n > 1 ? (a / (n - 1)) * 100 : 0;
		const pctB = n > 1 ? (b / (n - 1)) * 100 : 100;
		$('#mba-range-fill').css({ left: pctA + '%', width: (pctB - pctA) + '%' });
		// Handle mula ke atas bila kedua-duanya terletak di hujung kanan —
		// kalau tidak handle akhir melitupi dan mula tak boleh digarak.
		$s.css('z-index', a >= n - 1 ? 5 : 3);
		$e.css('z-index', 4);
	}

	// Isi fill + label slider Collection Progress (0–100%, domain statik).
	function sync_coll_ui() {
		const $s = $('#mba-coll-start');
		const $e = $('#mba-coll-end');
		if (!$s.length) return;
		let a = parseInt($s.val(), 10) || 0;
		let b = parseInt($e.val(), 10);
		if (Number.isNaN(b)) b = 100;
		if (b < a) b = a;
		if ($e.val() !== String(b)) $e.val(String(b));
		const full = a === 0 && b >= 100;
		$('#mba-coll-from').text(full ? __('All') : a + '%');
		$('#mba-coll-to').text(full ? '' : b + '%');
		$('#mba-coll-fill').css({ left: a + '%', width: (b - a) + '%' });
		$s.css('z-index', a >= 100 ? 5 : 3);
		$e.css('z-index', 4);
	}

	// Label link arkib ikut mod semasa — View Archived ⇄ Back to Active.
	function update_arch_link() {
		$('#mba-arch-link')
			.toggleClass('active', S.archived)
			.text(S.archived ? __('← Back to Active') : __('View Archived'));
	}

	async function load(force = false) {
		if (S.loading) return;
		S.loading = true;
		$('#mba-list').html(`<div class="mba-loading">${__('Loading travel dates...')}</div>`);

		if (force) {
			S.cache = {};
			S.batchSel.clear();
		}

		try {
			const data = await api('get_travel_dates', {
				search: S.filters.search || null,
				status: S.filters.status || null,
				view: S.filters.view,
				archived: S.archived ? 1 : 0,
			});
			S.groups = data?.groups || [];
			S.currency = data?.currency || 'MYR';
			sync_month_range();
			S.items = build_items(S.groups);
		} finally {
			S.loading = false;
		}

		sync_filter_count();
		render_items();
	}

	/* ----- Umpukan batch: tarikh yang share Travel Batch (Travel Date.batch
	   link) jadi satu item. [Dis 2026] ganti label teks lama batch — no.
	   batch (BT-YYYY-####) + batch_name datang daripada get_travel_dates. ----- */

	function build_items(groups) {
		let list = groups;
		if (S.filters.gtype === 'cruise') {
			list = list.filter((g) => g.is_a_cruise_trip);
		} else if (S.filters.gtype === 'non-cruise') {
			list = list.filter((g) => !g.is_a_cruise_trip);
		}

		if (S.filters.mFrom || S.filters.mTo) {
			list = list.filter((g) => {
				const d = (group_depart_date(g) || '').slice(0, 7);
				if (!d) return false;
				return (!S.filters.mFrom || d >= S.filters.mFrom)
					&& (!S.filters.mTo || d <= S.filters.mTo);
			});
		}

		// Collection Progress — % terkutuk dalam julat slider. Diikut
		// nilai yang DIPAPAR (bulat); group tanpa revenue tiada progress
		// dan terkeluar bila julat dikecilkan.
		if (S.filters.collMin > 0 || S.filters.collMax < 100) {
			list = list.filter((g) => {
				const dt = g.default_totals;
				if (!dt || !(dt.revenue > 0.009)) return false;
				const pct = Math.round(dt.collected / dt.revenue * 100);
				return pct >= S.filters.collMin && pct <= S.filters.collMax;
			});
		}

		const items = [];
		const byBatch = {};
		list.forEach((g) => {
			const batch = (g.batch || '').trim();
			if (batch) {
				if (!byBatch[batch]) {
					byBatch[batch] = {
						key: 'batch:' + batch, batch: batch,
						batch_name: (g.batch_name || '').trim(), members: [], agg: null,
					};
					items.push(byBatch[batch]);
				}
				byBatch[batch].members.push(g);
			} else {
				items.push({ key: 'grp:' + g.name, batch: '', batch_name: '', members: [g], agg: null });
			}
		});

		items.forEach((it) => { it.agg = item_agg(it); });

		if (S.filters.hidePassive) {
			// Mod arkib — "passive" bermakna tiada booking sahaja; status
			// Completed/Cancelled memang peri paparan arkib, jangan ditapis.
			const isActive = (g) => (g.booking_count || 0) > 0
				&& (S.archived || (g.status !== 'Completed' && g.status !== 'Cancelled'));
			return items.filter((it) => it.members.some(isActive));
		}
		return items;
	}

	function item_agg(it) {
		const a = {
			booking_count: 0, cancelled_count: 0, addon_count: 0, pax: 0, rooms: 0,
			docs_submitted: 0, docs_verified: 0, pending_docs: 0,
		};
		const byCur = {};
		const effDepart = (g) => g.departure_date || g.sailing_start || '';
		const effReturn = (g) => g.return_date || g.sailing_end || '';
		let depart = '', ret = '';
		it.members.forEach((g) => {
			a.booking_count += g.booking_count || 0;
			a.cancelled_count += g.cancelled_count || 0;
			a.addon_count += g.addon_count || 0;
			a.pax += g.pax || 0;
			a.rooms += g.rooms || 0;
			a.docs_submitted += g.docs_submitted || 0;
			a.docs_verified += g.docs_verified || 0;
			a.pending_docs += g.pending_docs || 0;

			const d = effDepart(g);
			if (d && (!depart || d < depart)) depart = d;
			const r = effReturn(g);
			if (r && (!ret || r > ret)) ret = r;

			const rows = (Array.isArray(g.revenue_by_currency) && g.revenue_by_currency.length)
				? g.revenue_by_currency
				: (g.revenue != null
					? [{ currency: g.currency || S.currency, revenue: g.revenue, collected: g.collected }]
					: []);
			rows.forEach((r) => {
				const k = r.currency || S.currency;
				const e = byCur[k] || (byCur[k] = { currency: k, revenue: 0, collected: 0 });
				e.revenue += r.revenue || 0;
				e.collected += r.collected || 0;
			});
		});
		a.by_cur = Object.values(byCur)
			.map((e) => ({ ...e, balance: round2(e.revenue - e.collected) }))
			.sort((x, y) => (x.currency === S.currency ? -1 : y.currency === S.currency ? 1 : 0));
		a.default_totals = mergeDefaultTotals(it.members);
		a.depart = depart;
		a.ret = ret;
		a.docs_pct = a.pax ? Math.round(a.docs_verified / a.pax * 100) : 0;
		return a;
	}

	function mergeDefaultTotals(members) {
		let dt = null;
		members.forEach((g) => {
			const m = g.default_totals;
			if (!m) return;
			if (!dt) dt = { currency: m.currency || S.currency, revenue: 0, collected: 0, rates_complete: true };
			dt.revenue += m.revenue || 0;
			dt.collected += m.collected || 0;
			if (m.rates_complete === false) dt.rates_complete = false;
		});
		if (!dt) return null;
		dt.revenue = round2(dt.revenue);
		dt.collected = round2(dt.collected);
		dt.balance = round2(dt.revenue - dt.collected);
		return dt;
	}

	function find_item(key) {
		return S.items.find((it) => it.key === key)
			|| (S.detail && S.detail.key === key ? S.detail.item : null);
	}

	function item_groups(it) {
		return it.members.map((m) => m.name);
	}

	/* ========== RENDER L1: SENARAI ========== */

	// Tarikh mula julat paparan — cermin keutamaan group_dates_label:
	// cruise → sailing_start, lain → departure_date (fallback sailing_start).
	function group_depart_date(g) {
		if (g.is_a_cruise_trip && g.sailing_start) return g.sailing_start;
		return g.departure_date || g.sailing_start || '';
	}

	// "X days left" — kiraan hari ke tarikh pergi; kosong bila tarikh
	// telah lepas atau tiada.
	function days_left_label(iso) {
		if (!iso) return '';
		const diff = frappe.datetime.get_diff(iso, frappe.datetime.get_today());
		if (diff > 1) return diff + ' ' + __('days left');
		if (diff === 1) return __('1 day left');
		if (diff === 0) return __('Departs today');
		return '';
	}

	// Tarikh paparan ikut jenis trip: cruise → sailing date, lain → departure
	function group_dates_label(g) {
		if (g.is_a_cruise_trip) {
			if (g.sailing_start) {
				return 'Sail: ' + fmtDate(g.sailing_start)
					+ (g.sailing_end && g.sailing_end !== g.sailing_start ? ' → ' + fmtDate(g.sailing_end) : '');
			}
		}
		if (g.departure_date) {
			return fmtDate(g.departure_date)
				+ (g.return_date && g.return_date !== g.departure_date ? ' → ' + fmtDate(g.return_date) : '');
		}
		if (g.sailing_start) {
			return 'Sail: ' + fmtDate(g.sailing_start)
				+ (g.sailing_end ? ' → ' + fmtDate(g.sailing_end) : '');
		}
		return '';
	}

// Angka ringkasan item — revenue/balance default currency bila
// bercampur currency; sub = pecahan native per currency.
const item_money = (a) => {
	const dt = a.default_totals;
	const useDefault = hasAltCur(a.by_cur) && dt;
	const revCell = useDefault
		? fmtDefaultTotal(dt, 'revenue')
		: fmtMoney((dt && dt.revenue) || 0, S.currency);
	const curTitle = (field) => (a.by_cur.length
		? a.by_cur.map((r) => fmtMoney(r[field], r.currency)).join(' · ')
		: '');
	const incomplete = dt && dt.rates_complete === false ? '+' : '';
	const collPct = dt && dt.revenue
		? Math.round(dt.collected / dt.revenue * 100) + '%' + incomplete
		: '—';
	return {
		revCell, revTitle: curTitle('revenue'),
		myrRev: cur_sub_line(a, 'MYR', 'revenue'),
		sgdRev: cur_sub_line(a, 'SGD', 'revenue'),
		collPct,
		collDefault: dt ? fmtMoney(dt.collected, dt.currency || S.currency) + incomplete
			: fmtMoney(0, S.currency),
		sgdColl: cur_sub_line(a, 'SGD', 'collected'),
	};
};

// Tarikh mula/julat akhir item (single ATAU batch) — ikut semantik
// group_depart_date: cruise → sailing_start, lain → departure_date;
// pulangan = return_date / sailing_end yang terakhir.
function item_depart(it) {
	if (it.members.length === 1) return group_depart_date(it.members[0]);
	return it.members.reduce((min, m) => {
		const d = group_depart_date(m);
		return d && (!min || d < min) ? d : min;
	}, '');
}

function item_return(it) {
	const eff = (m) => m.return_date || m.sailing_end || '';
	if (it.members.length === 1) return eff(it.members[0]);
	return it.members.reduce((max, m) => {
		const d = eff(m);
		return d && (!max || d > max) ? d : max;
	}, '');
}

// Badge kiraan hari ke tarikh pergi — kosong bila tarikh lepas/tiada.
const days_left_badge = (iso) => {
	const label = days_left_label(iso);
	return label ? `<span class="mba-days-left">${esc(label)}</span>` : '';
};

// col1 sub-line dikongsi kad & baris jadual — nama group (bukan ID)
// untuk group tunggal; senarai ID group anggota untuk batch.
const group_names_sub = (it) => {
	if (it.batch) return it.members.map((m) => m.name).join(', ');
	const g0 = it.members[0];
	return (g0.trip_group_name && g0.trip_group_name !== g0.name)
		? g0.trip_group_name : '';
};

// col1 sub-line nama trip — unik merentas anggota batch.
const trip_names_sub = (it) => [...new Set(it.members
	.map((m) => m.trip_name || m.trip_group_name || m.name)
	.filter(Boolean))].join(', ');

// Jumlah ke atas item yang DIPAPARKAN (default currency — selamat
// dijumlah kerana semuanya sudah ditukar). by_cur = pecahan native
// per-currency (jumlah DALAM currency yang sama — selamat dijumlah)
// untuk sub-line MYR/SGD footer.
function footer_agg(items) {
	const f = {
		count: items.length,
		booking_count: 0, addon_count: 0, rooms: 0, pax: 0,
		docs_verified: 0, docs_submitted: 0, pending_docs: 0,
		dt: null,
	};
	const byCur = {};
	items.forEach((it) => {
		const a = it.agg;
		f.booking_count += a.booking_count || 0;
		f.addon_count += a.addon_count || 0;
		f.rooms += a.rooms || 0;
		f.pax += a.pax || 0;
		f.docs_verified += a.docs_verified || 0;
		f.docs_submitted += a.docs_submitted || 0;
		f.pending_docs += a.pending_docs || 0;
		(a.by_cur || []).forEach((r) => {
			const e = byCur[r.currency] || (byCur[r.currency] = { currency: r.currency, revenue: 0, collected: 0 });
			e.revenue += r.revenue || 0;
			e.collected += r.collected || 0;
		});
		const m = a.default_totals;
		if (m) {
			f.dt = f.dt
				|| { currency: m.currency || S.currency, revenue: 0, collected: 0, balance: 0, rates_complete: true };
			f.dt.revenue += m.revenue || 0;
			f.dt.collected += m.collected || 0;
			f.dt.balance += m.balance || 0;
			if (m.rates_complete === false) f.dt.rates_complete = false;
		}
	});
	f.by_cur = Object.values(byCur)
		.sort((x, y) => (x.currency === S.currency ? -1 : y.currency === S.currency ? 1 : 0));
	return f;
}

	function render_items() {
		const $list = $('#mba-list');

		if (!S.items.length) {
			$list.html(`<div class="mba-empty">${S.archived
				? __('No archived trips found for this filter.')
				: __('No Travel Date found for this filter.')}</div>`);
			$('#mba-summary').empty();
			return;
		}

		sort_items();

		// Strip jumlah — menggantikan tfoot jadual pada telefon.
		const f = footer_agg(S.items);
		const dt = f.dt;
		const incomplete = dt && dt.rates_complete === false ? '+' : '';
		$('#mba-summary').html(`
			<span><b>${f.count}</b> ${__('groups')}</span>
			<span><b>${f.booking_count}</b> ${__('bookings')}</span>
			<span><b>${f.pax}</b> ${__('pax')}</span>
			<span><b>${dt ? fmtMoney(dt.revenue, dt.currency) + incomplete : fmtMoney(0, S.currency)}</b> ${__('revenue')}</span>
			<span class="${dt && dt.balance > 0.009 ? 'is-danger' : ''}"><b>${dt ? fmtMoney(dt.balance, dt.currency) + incomplete : fmtMoney(0, S.currency)}</b> ${__('due')}</span>`);

		$list.html(`
			<div class="mba-cards">${S.items.map(render_group_card).join('')}</div>
			<div class="mba-table-wrap card">
				<table class="mba-table mba-groups-table${S.hide_cols.length
					? ' ' + ['group', 'depart', 'resv', 'revenue', 'collection']
						.map((k, i) => (S.hide_cols || []).includes(k) ? ` tm-hidec-${i + 2}` : '').join('')
					: ''}">
					<thead><tr>
						<th class="mba-col-sel"><input type="checkbox" id="mba-sel-all" title="${__('Select all groups')}"/></th>
						<th class="mba-sortable" data-sort="group" title="${__('Sort by group / batch name')}">${__('Trip Group / Batch')}<span class="mba-sort-ind"></span></th>
						<th class="num mba-sortable" data-sort="depart" title="${__('Sort by departure date')}">${__('Departure')}<span class="mba-sort-ind"></span></th>
						<th class="num mba-sortable" data-sort="pax" title="${__('Pax of active bookings (excludes Cancelled & Abandoned)')}">${__('Reservations')}<span class="mba-sort-ind"></span></th>
						<th class="num mba-sortable" data-sort="revenue" title="${__('In default display currency')}">${__('Revenue')}<span class="mba-sort-ind"></span></th>
						<th class="num mba-sortable" data-sort="collection" title="${__('% of revenue collected; SGD line = collection in SG company')}">${__('Collection')}<span class="mba-sort-ind"></span></th>
					</tr></thead>
					${S.items.map(render_group_row).join('')}
					${render_groups_footer(S.items)}
				</table>
			</div>`);

		// Penanda arah susunan pada header aktif.
		const $th = $list.find(`.mba-groups-table thead th[data-sort="${S.sort.key}"]`);
		if ($th.length) {
			$th.addClass('is-sorted').find('.mba-sort-ind').text(S.sort.dir === 1 ? '▲' : '▼');
		}

		sync_row_checks();
		update_batch_button();
		bind_sel_all();
	}

	// Susunan jadual L1 — klik header (.mba-sortable) set S.sort; tiada
	// sort aktif = susunan server (upcoming terhampir dulu). Batch disusun
	// atas nama batch; collection tanpa revenue dihujung (-1).
	const SORT_KEYS = {
		group: (it) => (it.batch || it.members[0].name || '').toLowerCase(),
		depart: (it) => item_depart(it) || '9999-99-99',
		pax: (it) => it.agg.pax || 0,
		revenue: (it) => (it.agg.default_totals ? it.agg.default_totals.revenue : 0),
		collection: (it) => {
			const dt = it.agg.default_totals;
			return dt && dt.revenue ? dt.collected / dt.revenue : -1;
		},
	};

	function sort_items() {
		const fn = SORT_KEYS[S.sort.key];
		if (!fn) return;
		S.items.sort((x, y) => {
			const a = fn(x);
			const b = fn(y);
			return (a < b ? -1 : a > b ? 1 : 0) * S.sort.dir;
		});
	}

	function bind_sel_all() {
		$('#mba-sel-all').off('change').on('change', function () {
			const names = sel_all_names();
			if (this.checked) names.forEach((n) => S.batchSel.add(n));
			else S.batchSel.clear();
			sync_row_checks();
			update_batch_button();
		});
	}

	function sel_all_names() {
		const names = [];
		S.items.forEach((it) => it.members.forEach((m) => names.push(m.name)));
		return names;
	}

	function sync_row_checks() {
		$('#mba-list .mba-sel-group').each(function () {
			const it = find_item($(this).closest('.mba-group').data('item'));
			if (!it) return;
			this.checked = it.members.every((m) => S.batchSel.has(m.name));
		});
		const $all = $('#mba-sel-all');
		if ($all.length) {
			const names = sel_all_names();
			$all[0].checked = names.length > 0 && names.every((n) => S.batchSel.has(n));
		}
	}

	function update_batch_button() {
		const $b = $('#mba-assign-batch');
		if (!$b.length) return;
		$b.prop('disabled', !S.batchSel.size);
		$b.text(S.batchSel.size
			? `${__('Assign Travel Batch')} (${S.batchSel.size})`
			: __('Assign Travel Batch'));
	}

	function open_batch_dialog() {
		if (!S.batchSel.size) return;

		const finish = (batch) => {
			frappe.show_alert({
				message: batch
					? __('{0} travel date(s) assigned to batch {1}', [S.batchSel.size, batch])
					: __('{0} travel date(s) removed from their batch', [S.batchSel.size]),
				indicator: 'green',
			}, 5);
			d.hide();
			S.batchSel.clear();
			update_batch_button();
			S.cache = {};
			load(true);
		};

		const apply = async (args) => {
			try {
				if (args.create) {
					const out = await bapi('create_batch', {
						batch_name: args.batch_name || '',
						batch_mode: args.batch_mode || 'Admin Grouping',
						travel_dates: [...S.batchSel],
					});
					finish(out?.name || '');
				} else {
					const out = await bapi('assign_batch', {
						travel_dates: [...S.batchSel],
						batch: args.batch || '',
					});
					finish(out?.batch || '');
				}
			} catch (e) {
				// bapi() sudah papar alert error
			}
		};

		const d = new frappe.ui.Dialog({
			title: __('Assign Travel Batch'),
			fields: [
				{
					fieldname: 'mode', fieldtype: 'Select', default: 'Existing batch',
					label: __('Batch'),
					options: __('Existing batch') + '\n' + __('New batch'),
					description: __('Group the selected travel dates into one numbered batch (BT-YYYY-####).'),
				},
				{
					fieldname: 'batch', fieldtype: 'Link', options: 'Travel Batch',
					label: __('Existing Batch'),
					depends_on: 'eval:doc.mode===' + JSON.stringify(__('Existing batch')),
				},
				{
					fieldname: 'batch_name', fieldtype: 'Data',
					label: __('New Batch Name'),
					depends_on: 'eval:doc.mode===' + JSON.stringify(__('New batch')),
					description: __('Optional label, e.g. "Aroya Raya Merdeka". The batch number is generated automatically.'),
				},
				{
					fieldname: 'batch_mode', fieldtype: 'Select', default: 'Admin Grouping',
					label: __('Batch Mode'),
					depends_on: 'eval:doc.mode===' + JSON.stringify(__('New batch')),
					options: 'Merged Departure\nAdmin Grouping',
					description: __('Merged Departure — one physical trip; Admin Grouping — separate dates managed jointly.'),
				},
			],
			primary_action_label: __('Assign'),
			primary_action: (values) => {
				if (values.mode === __('Existing batch')) {
					if (!values.batch) {
						frappe.show_alert({
							message: __('Choose a batch or switch to "New batch".'),
							indicator: 'orange',
						}, 6);
						return;
					}
					return apply({ batch: values.batch });
				}
				return apply({
					create: true,
					batch_name: (values.batch_name || '').trim()
						|| 'BATCH-' + frappe.datetime.get_today().replaceAll('-', ''),
					batch_mode: values.batch_mode,
				});
			},
			secondary_action_label: __('Remove from Batch'),
			secondary_action: () => apply({}),
		});
		d.show();
	}

	// Rename batch — kemas kini batch_name rekod Travel Batch melalui
	// update_batch (no. batch kekal). Berjaya → cache dikosongkan, senarai
	// dimuat semula; URL batch (docname) tidak berubah.
	function rename_batch_dialog(key) {
		const it = find_item(key);
		if (!it || !it.batch || !it.members.length) return;

		const apply = async (name) => {
			d.get_primary_btn().prop('disabled', true);
			try {
				await bapi('update_batch', { batch: it.batch, batch_name: name });
				frappe.show_alert({
					message: __('Batch renamed to {0} ({1} group(s))', [name || it.batch, it.members.length]),
					indicator: 'green',
				}, 5);
				d.hide();
				S.cache = {};
				S.batchSel.clear();
				update_batch_button();
				load(true);
			} catch (e) {
				// bapi() sudah papar alert error — benarkan cuba semula
				d.get_primary_btn().prop('disabled', false);
			}
		};

		const d = new frappe.ui.Dialog({
			title: __('Rename Travel Batch'),
			fields: [
				{
					fieldname: 'batch_name', fieldtype: 'Data',
					label: __('Batch Name'), default: it.batch_name || '',
					description: __('Batch number {0} is fixed — only the label changes.', [it.batch]),
				},
			],
			primary_action_label: __('Rename'),
			primary_action: (values) => {
				const name = (values.batch_name || '').trim();
				if (name === (it.batch_name || '')) { d.hide(); return; }
				return apply(name);
			},
		});
		d.show();
	}

	// Tajuk item batch: no. batch + label ("BT-2026-0001 · Raya Merdeka").
	function batch_title(it) {
		if (!it.batch) return '';
		return it.batch_name ? `${it.batch} · ${it.batch_name}` : it.batch;
	}

	// Kad group (telefon) — main nama+badge, sub1 nama group, sub2 trip,
	// tarikh (+badge kiraan hari), stat mini (bookings+addon, pax·rooms,
	// docs, collection %).
	function render_group_card(it) {
		const a = it.agg;
		const titleLine = it.batch ? esc(batch_title(it)) : esc(it.members[0].name);
		const batchBadge = it.batch ? badge(it.members.length + ' ' + __('groups'), 'violet') : '';
		const status = it.members.length === 1 ? it.members[0].status : null;
		const sub1 = group_names_sub(it);
		const sub2 = trip_names_sub(it);

		const depart = item_depart(it);
		const ret = item_return(it);
		const dateLabel = depart
			? fmtDate(depart) + (ret && ret !== depart ? ' → ' + fmtDate(ret) : '')
			: (it.members.length === 1 ? group_dates_label(it.members[0]) : '');
		const daysBadge = days_left_badge(depart);

		const dt = a.default_totals;
		const incomplete = dt && dt.rates_complete === false ? '+' : '';
		const collPct = dt && dt.revenue
			? Math.round(dt.collected / dt.revenue * 100) + '%' + incomplete : '—';
		const collTitle = a.by_cur.length
			? a.by_cur.map((r) => fmtMoney(r.collected, r.currency)).join(' · ') : '';

		return `
			<div class="mba-card mba-group ${it.batch ? 'mba-group--batch' : ''}" data-item="${esc(it.key)}">
				<input type="checkbox" class="mba-sel-group" title="${__('Select for Assign Group Batch')}"/>
				<div class="mba-card-click">
					<div class="mba-card-top">
						<span class="mba-card-title">${titleLine}</span>
						<span class="mba-card-badges">${batchBadge}${status ? badge(status, GROUP_STATUS_COLORS[status]) : ''}</span>
					</div>
					${sub1 ? `<div class="mba-card-sub" title="${esc(sub1)}">${esc(sub1)}</div>` : ''}
					${sub2 ? `<div class="mba-card-sub" title="${esc(sub2)}">${esc(sub2)}</div>` : ''}
					${dateLabel ? `<div class="mba-card-date">${esc(dateLabel)}${daysBadge ? ' ' + daysBadge : ''}</div>` : ''}
					<div class="mba-card-stats">
						<span><b>${a.booking_count}</b> ${__('bookings')}${a.addon_count > 0 ? ` <span class="mba-card-addon">+${a.addon_count} ${__('add-ons')}</span>` : ''}</span>
						<span><b>${a.pax}</b> ${__('pax')} · ${a.rooms} ${__('rooms')}</span>
						<span title="${esc(__('Verified / submitted traveller documents'))}"><b>${a.docs_verified || 0}/${a.docs_submitted || 0}</b> ${__('docs')}</span>
						<span title="${esc(collTitle ? __('Collected per currency') + ': ' + collTitle : '')}"><b>${collPct}</b> ${__('collected')}</span>
					</div>
				</div>
			</div>`;
	}

	// Baris jadual group (desktop) — 5 kolum data (+ kolum pilihan):
	//   1. Trip Group / Batch — main ID/batch + badge status, sub1 nama
	//      group, sub2 nama trip.
	//   2. Departure — main tarikh pergi, sub1 tarikh pulang, sub2 badge
	//      kiraan hari ke tarikh pergi.
	//   3. Reservations — main pax, sub1 order / rooms, sub2 verified /
	//      submit (dokumen traveller berpaut).
	//   4. Revenue — main jumlah default currency, sub1 MYR, sub2 SGD.
	//   5. Collection — main % terkutip, sub1 jumlah default currency,
	//      sub2 kutipan company SG (currency SGD).
	function render_group_row(it) {
		const a = it.agg;
		const titleLine = it.batch ? esc(batch_title(it)) : esc(it.members[0].name);
		const batchBadge = it.batch ? badge(it.members.length + ' ' + __('groups'), 'violet') : '';

		const sub1 = group_names_sub(it);
		const sub2 = trip_names_sub(it);

		const statuses = [...new Set(it.members.map((m) => m.status))];
		const statusCell = statuses.length === 1
			? badge(statuses[0], GROUP_STATUS_COLORS[statuses[0]])
			: statuses.map((s) => badge(s, GROUP_STATUS_COLORS[s])).join(' ');

		const depart = item_depart(it);
		const ret = item_return(it);
		const daysBadge = days_left_badge(depart);

		const { revCell, revTitle, myrRev, sgdRev, collPct, collDefault, sgdColl } = item_money(a);

		return `
			<tbody class="mba-group ${it.batch ? 'mba-group--batch' : ''}" data-item="${esc(it.key)}">
				<tr class="mba-group-row">
					<td class="mba-col-sel"><input type="checkbox" class="mba-sel-group" title="${__('Select for Assign Group Batch')}"/></td>
					<td>
						<div class="mba-cell-main ${it.batch ? 'is-batch' : ''}">${titleLine} ${batchBadge} ${statusCell}</div>
						${sub1 ? `<div class="mba-cell-sub" title="${esc(sub1)}">${esc(sub1)}</div>` : ''}
						${sub2 ? `<div class="mba-cell-sub" title="${esc(sub2)}">${esc(sub2)}</div>` : ''}
					</td>
					<td class="num">
						<div class="mba-cell-main">${depart ? fmtDate(depart) : '—'}</div>
						${ret && ret !== depart ? `<div class="mba-cell-sub">→ ${esc(fmtDate(ret))}</div>` : ''}
						${daysBadge ? `<div>${daysBadge}</div>` : ''}
					</td>
					<td class="num">
						<div class="mba-cell-main">${a.pax} ${__('pax')}</div>
						<div class="mba-cell-sub">${a.booking_count} ${__('order')} / ${a.rooms} ${__('rooms')}</div>
						<div class="mba-cell-sub" title="${esc(__('Verified / submitted traveller documents'))}">${a.docs_verified || 0} ${__('verified')} / ${a.docs_submitted || 0} ${__('submit')}</div>
					</td>
					<td class="num" title="${revTitle ? esc(__('Revenue per currency') + ': ' + revTitle) : ''}">
						<div class="mba-cell-main">${revCell}</div>
						${myrRev ? `<div class="mba-cell-sub">${esc(myrRev)}</div>` : ''}
						${sgdRev ? `<div class="mba-cell-sub">${esc(sgdRev)}</div>` : ''}
					</td>
					<td class="num" title="${sgdColl ? esc(__('Collection in SG company') + ': ' + sgdColl) : ''}">
						<div class="mba-cell-main">${collPct}</div>
						<div class="mba-cell-sub">${esc(collDefault)}</div>
						${sgdColl ? `<div class="mba-cell-sub">${esc(sgdColl)}</div>` : ''}
					</td>
				</tr>
			</tbody>`;
	}

	function render_groups_footer(items) {
		if (!items.length) return '';
		const f = footer_agg(items);
		const dt = f.dt;
		const incomplete = dt && dt.rates_complete === false ? '+' : '';
		const collPct = dt && dt.revenue
			? Math.round(dt.collected / dt.revenue * 100) + '%' + incomplete
			: '—';
		// Sub-line MYR/SGD — nilai footer dalam currency sama dijumlah
		// dahulu; baris tunggal default currency tidak diulang.
		const curLines = (field, curs) => f.by_cur
			.filter((r) => curs.includes(r.currency)
				&& (r[field] || 0) > 0.009
				&& (r.currency !== S.currency || f.by_cur.length > 1))
			.map((r) => r.currency + ': ' + fmtMoney(r[field], r.currency))
			.join(' · ');
		const revSub = curLines('revenue', ['MYR', 'SGD']);
		const sgdCollSub = curLines('collected', ['SGD']);

		return `
			<tfoot>
				<tr>
					<td class="mba-tfoot-label" colspan="3">${__('Total')} (${f.count} ${__('rows')})</td>
					<td class="num">${f.pax} ${__('pax')}
						<div class="mba-cell-sub">${f.booking_count} ${__('order')} · ${f.rooms} ${__('rooms')}</div></td>
					<td class="num">${dt ? fmtMoney(dt.revenue, dt.currency) + incomplete : fmtMoney(0, S.currency)}
						${revSub ? `<div class="mba-cell-sub">${esc(revSub)}</div>` : ''}</td>
					<td class="num">${collPct}
						<div class="mba-cell-sub">${dt ? fmtMoney(dt.collected, dt.currency) + incomplete : fmtMoney(0, S.currency)}</div>
						${sgdCollSub ? `<div class="mba-cell-sub">${esc(sgdCollSub)}</div>` : ''}</td>
				</tr>
			</tfoot>`;
	}

	function open_item(key) {
		const it = find_item(key);
		if (!it) return;
		if (it.batch) frappe.set_route('travel-manager', 'booking-group', 'batch', it.batch);
		else frappe.set_route('travel-manager', 'booking-group', 'group', it.members[0].name);
	}

	/* ========== L2: DETAIL GROUP/BATCH ========== */

	function view_root() {
		return S.mode === 'list' ? $('#mba-list') : $('#mba-detail');
	}

	function item_el(key) {
		return view_root().find('.mba-group').filter(function () { return $(this).data('item') === key; });
	}

	function pane_el(key, tab) {
		return item_el(key).find(`.mba-tab-pane[data-pane="${tab}"]`);
	}

	function default_state() {
		return {
			tab: 'overview',
			bk: { status: '', payment: '', search: '', group: '', currency: '', limit: DEFAULT_LIMIT },
			ad: { status: '', payment: '', search: '', group: '', limit: DEFAULT_LIMIT },
			tv: { search: '', doc_status: '', group: '', limit: DEFAULT_LIMIT,
				sort: '', sort_dir: 1, view: 'grid',
				// Penapis dinamik — baris {doctype, fieldname, value} + togol
				// panel + mod gabungan baris ('AND' lalai / 'OR').
				custom: [], cf_open: false, cf_match: 'AND' },
			rm: { search: '', privacy: '', limit: DEFAULT_LIMIT },
			fl: { search: '', limit: DEFAULT_LIMIT },
		};
	}

	// Konteks navigasi detail — turutan GROUP (bukan item senarai L1).
	// Ahli batch dipecah mengikut kedudukan batch dalam senarai, jadi
	// Prev/Next sentiasa bergerak group-ke-group dan laluan kekal
	// /group/<name> — tidak pernah /batch/. first < 0 bila deep-link /
	// di luar senarai — butang tidak dipapar.
	function detail_nav(it) {
		const flat = [];
		S.items.forEach((x) => x.members.forEach((m) => flat.push(m)));
		const names = it.members.map((m) => m.name);
		const first = flat.findIndex((m) => m.name === names[0]);
		const last = it.batch
			? flat.findIndex((m) => m.name === names[names.length - 1])
			: first;
		return {
			first,
			total: flat.length,
			pos: it.batch && last > first ? (first + 1) + '–' + (last + 1) : String(first + 1),
			prev: first > 0 ? flat[first - 1] : null,
			next: last >= 0 && last < flat.length - 1 ? flat[last + 1] : null,
		};
	}

	// Tooltip butang Prev/Next — nama group + trip.
	function nav_label(m) {
		if (!m) return '';
		const trip = m.trip_name || m.trip_group_name || '';
		return (m.name || '') + (trip ? ' — ' + trip : '');
	}

	function render_detail(it) {
		S.state[it.key] = S.state[it.key] || default_state();
		// Guard: tab crew hanya wujud untuk item batch — state lapuk
		// (cth item digunakan semula selepas batch dibubarkan) dibalikkan.
		if (S.state[it.key].tab === 'crew' && !it.batch) {
			S.state[it.key].tab = 'overview';
		}
		$('#mba-detail').html(`
			<div class="mba-group mba-detail ${it.batch ? 'mba-group--batch' : ''}" data-item="${esc(it.key)}">
				${render_detail_header(it)}
				${render_tab_bar(it)}
				<div class="mba-tab-panes">${detail_tabs(it).map((t) => `
					<div class="mba-tab-pane ${S.state[it.key].tab === t.id ? 'active' : ''}" data-pane="${t.id}">
						${S.state[it.key].tab === t.id ? `<div class="mba-loading">${__('Loading...')}</div>` : ''}
					</div>`).join('')}
				</div>
			</div>`);
	}

	function render_detail_header(it) {
		const a = it.agg;
		const single = !it.batch && it.members.length === 1;
		const g0 = it.members[0];

		const titleLine = it.batch ? esc(batch_title(it)) : esc(g0.name);
		const subLine = single && g0.trip_group_name && g0.trip_group_name !== g0.name
			? esc(g0.trip_group_name) : '';

		const statuses = [...new Set(it.members.map((m) => m.status))];
		const statusBadges = statuses.map((s) => badge(s, GROUP_STATUS_COLORS[s])).join(' ');
		const batchBadge = it.batch ? badge(it.members.length + ' ' + __('groups'), 'violet') : '';

		// Batch — senarai group anggota; klik → detail group itu.
		const memberChips = (!single && it.members.length)
			? `<div class="mba-member-chips">${it.members.map((m) => `
				<button type="button" class="mba-chip mba-member-chip" data-group="${esc(m.name)}"
					title="${esc(__('Open group detail'))}">
					<b>${esc(m.name)}</b>
					${[m.trip_name || '', group_dates_label(m)].filter(Boolean)
						.map((line) => `<span class="mba-chip-sub">${esc(line)}</span>`).join('')}
				</button>`).join('')}</div>`
			: '';

		const tripNames = [...new Set(it.members
			.map((m) => m.trip_name || m.trip_group_name || '').filter(Boolean))];
		const ships = [...new Set(it.members.map((m) => m.ship_name || '').filter(Boolean))];
		const dateLabel = single ? group_dates_label(g0)
			: (a.depart ? fmtDate(a.depart) + (a.ret && a.ret !== a.depart ? ' → ' + fmtDate(a.ret) : '') : '');

		// Kiraan hari ke tarikh pergi — hanya bila status item Active
		// (semua group anggota Active) dan tarikh masih akan datang.
		// Sasaran = tarikh mula julat yang dipaparkan (single → tarikh
		// group itu, batch → tarikh pergi terawal anggota).
		const isActive = statuses.length === 1 && statuses[0] === 'Active';
		const daysLeft = isActive
			? days_left_label(single ? group_depart_date(g0) : a.depart) : '';

		const infoBits = [
			tripNames.length ? `<span title="${esc(tripNames.join(', '))}">${esc(tripNames.join(', '))}</span>` : '',
			dateLabel ? `<span>${esc(dateLabel)}${daysLeft
				? ` <span class="mba-days-left">${esc(daysLeft)}</span>` : ''}</span>` : '',
			ships.length ? `<span>${esc(__('Ship'))}: ${esc(ships.join(', '))}</span>` : '',
			single && (g0.total_days || g0.total_nights)
				? `<span>${esc((g0.total_days || '—') + ' ' + __('days') + ' / ' + (g0.total_nights || '—') + ' ' + __('nights'))}</span>` : '',
		].filter(Boolean).join('');

		// Prev/Next — group sebelum/sesudah dalam turutan senarai L1 yang
		// sama (filter semasa). Sentiasa ke /group/<name>. Tertungging bila
		// item tiada dalam senarai (deep-link) atau senarai hanya satu group.
		const nav = detail_nav(it);
		const navBtns = (nav.first >= 0 && nav.total > 1) ? `
			<div class="mba-nav-btns">
				<button type="button" class="btn btn-default btn-sm mba-nav-prev"
					data-group="${esc(nav.prev ? nav.prev.name : '')}"
					title="${esc(nav_label(nav.prev))}"
					${nav.prev ? '' : 'disabled'}>‹ ${__('Prev')}</button>
				<span class="mba-nav-pos">${esc(nav.pos)}/${nav.total}</span>
				<button type="button" class="btn btn-default btn-sm mba-nav-next"
					data-group="${esc(nav.next ? nav.next.name : '')}"
					title="${esc(nav_label(nav.next))}"
					${nav.next ? '' : 'disabled'}>${__('Next')} ›</button>
			</div>` : '';

		return `
			<div class="mba-detail-head">
				<div class="mba-detail-actions">
					<button type="button" class="btn btn-default btn-sm mba-back-btn">${__('← All Groups')}</button>
					${single ? `<button type="button" class="btn btn-default btn-sm mba-open-form" data-group="${esc(g0.name)}">${__('Open Travel Date')}</button>` : ''}
					${navBtns}
				</div>
				<div class="mba-detail-title">
					<span class="mba-detail-name">${esc(titleLine)}</span>
					${it.batch ? `
					<button type="button" class="btn btn-default btn-xs mba-rename-batch"
						title="${esc(__('Rename batch'))}" aria-label="${esc(__('Rename batch'))}">
						${frappe.utils.icon('pencil', 'sm')}</button>` : ''}
					${subLine ? `<span class="mba-cell-sub">${subLine}</span>` : ''}
					${statusBadges} ${batchBadge}
				</div>
				${infoBits ? `<div class="mba-detail-sub">${infoBits}</div>` : ''}
				${memberChips}
			</div>`;
	}

	function render_tab_bar(it) {
		const st = S.state[it.key];
		const counts = tab_counts(it.key, it);
		return `<div class="mba-tabs">${detail_tabs(it).map((t) => `
			<button class="mba-tab ${st.tab === t.id ? 'active' : ''}" data-tab="${t.id}">${t.label}
				${counts[t.id] != null ? `<span class="mba-count-pill">${counts[t.id]}</span>` : ''}
			</button>`).join('')}</div>`;
	}

	function tab_counts(key, it) {
		const c = S.cache[key] || {};
		return {
			overview: null,
			booking: c.bookings?.count ?? it.agg.booking_count,
			traveller: c.travellers?.count ?? it.agg.pax,
			rooming: c.rooming?.count ?? it.agg.rooms,
			flights: c.flights?.count ?? null,
			addons: c.addons?.count ?? null,
			crew: it.batch ? (c.batchdetail?.crew?.slots?.length ?? null) : null,
		};
	}

	function update_tab_counts(key) {
		const it = find_item(key);
		if (!it) return;
		const counts = tab_counts(key, it);
		const $g = item_el(key);
		detail_tabs(it).forEach((t) => {
			if (counts[t.id] == null) return;
			$g.find(`.mba-tab[data-tab="${t.id}"] .mba-count-pill`).text(counts[t.id]);
		});
	}

	function ensure_tab_loaded(key) {
		const st = S.state[key] || (S.state[key] = default_state());
		load_tab(key, st.tab);
	}

	function switch_tab(key, tab) {
		if (!key || key.startsWith('bkg:')) {
			// L3 — tab paparan sahaja, KECUALI Travellers, Rooms dan
			// Add-ons & Flights yang dimuatkan lazily daripada API.
			const $g = $('#mba-detail').find('.mba-group').filter(function () { return $(this).data('item') === key; });
			$g.find('.mba-tab').removeClass('active').filter(`[data-tab="${tab}"]`).addClass('active');
			$g.find('.mba-tab-pane').removeClass('active').filter(`[data-pane="${tab}"]`).addClass('active');
			if (tab === 'tv') load_bkg_travellers(key);
			if (tab === 'rm') load_bkg_rooms(key);
			if (tab === 'af') load_bkg_af(key);
			return;
		}
		const st = S.state[key] || (S.state[key] = default_state());
		if (st.tab === tab) return;
		st.tab = tab;
		const $g = item_el(key);
		$g.find('.mba-tab').removeClass('active').filter(`[data-tab="${tab}"]`).addClass('active');
		$g.find('.mba-tab-pane').removeClass('active').filter(`[data-pane="${tab}"]`).addClass('active');
		load_tab(key, tab);
	}

	async function load_tab(key, tab, force = false) {
		const it = find_item(key);
		const st = S.state[key] || (S.state[key] = default_state());
		if (!it) return;

		const groups = item_groups(it);
		const $pane = pane_el(key, tab);
		const is_active = () => st.tab === tab && S.mode === 'detail'
			&& S.detail && S.detail.key === key;

		if (tab === 'overview') {
			if (!force && S.cache[key]?.dashboard) {
				if (is_active()) render_overview(key);
				return;
			}
			if ($pane.length) $pane.html(`<div class="mba-loading">${__('Loading dashboard...')}</div>`);
			const d = await api('get_group_dashboard', { travel_dates: groups });
			S.cache[key] = { ...(S.cache[key] || {}), dashboard: d };
			if (is_active()) render_overview(key);
			return;
		}

		if (tab === 'booking') {
			// Tab Booking — paket generik TravelBookingBookingList
			// (public/js/booking_list.js): komponen milik kitaran penuh
			// sendiri (fetch + toolbar + render + event). Instance disimpan
			// dalam cache; dibina semula bila pane sudah dijana semula
			// (render_detail) — state kekal hidup dalam S.state[key].bk.
			let comp = S.cache[key]?.bklist;
			if (!comp || !comp.is_attached()) {
				const st = S.state[key] || (S.state[key] = default_state());
				comp = window.TravelBookingBookingList.create($pane, {
					state: st.bk,
					travel_dates: groups,
					group_options: it.members.length > 1
						? it.members.map((m) => ({ name: m.name, trip_name: m.trip_name })) : null,
					currency: S.currency,
					currency_filter: true,
					columns: 'compact',
					on_loaded: (bk) => {
						S.cache[key] = { ...(S.cache[key] || {}), bookings: bk };
						update_tab_counts(key);
					},
					// Klik baris/kad/kolum Booking No → page Booking Info (L3)
					// DALAM direktori group/batch ini: URL kekal di bawah
					// induk (Prev/Next ikut senarai tab ini, crumb induk
					// kekal) — tm_booking_view.js.
					on_open_booking: (name) => frappe.set_route(
						'travel-manager', 'booking-group',
						key.startsWith('batch:') ? 'batch' : 'group',
						key.slice(key.indexOf(':') + 1), name),
				});
				S.cache[key] = { ...(S.cache[key] || {}), bklist: comp };
			}
			if (comp) comp.load(force);
			return;
		}

		if (tab === 'traveller') {
			await ensure_tv_filter_fields();   // medan penapis dinamik (cache)
			if (!force && S.cache[key]?.travellers) {
				if (is_active()) render_travellers_tab(key);
				return;
			}
			if ($pane.length) $pane.html(`<div class="mba-loading">${__('Loading travellers...')}</div>`);
			const tv = await api('get_group_travellers', {
				travel_dates: st.tv.group ? [st.tv.group] : groups,
				search: st.tv.search || null,
				doc_status: st.tv.doc_status || null,
				custom_filters: tv_cf_active(st.tv.custom),
				custom_match: st.tv.cf_match === 'OR' ? 'OR' : 'AND',
				limit: st.tv.limit,
			});
			S.cache[key] = { ...(S.cache[key] || {}), travellers: tv };
			if (is_active()) { render_travellers_tab(key); update_tab_counts(key); }
			return;
		}

		if (tab === 'rooming') {
			// Item batch — muat juga SYOR PADANAN BILIK merentas ahli batch
			// (solo Open Sharing sama sailing/kategori/gender). Bukan batch
			// (single group) → tiada kad padanan.
			const needPair = !!it.batch && (force || !S.cache[key]?.pairing);
			if (!force && S.cache[key]?.rooming && !needPair) {
				if (is_active()) render_rooming_tab(key);
				return;
			}
			if ($pane.length && !S.cache[key]?.rooming) {
				$pane.html(`<div class="mba-loading">${__('Loading rooming...')}</div>`);
			}
			if (force || !S.cache[key]?.rooming) {
				const rm = await api('get_group_rooming', {
					travel_dates: groups,
					search: st.rm.search || null,
					privacy: st.rm.privacy || null,
					limit: st.rm.limit,
				});
				S.cache[key] = { ...(S.cache[key] || {}), rooming: rm };
			}
			if (needPair) {
				try {
					const pr = await bapi('get_batch_pairing', { batch: it.batch });
					S.cache[key] = { ...(S.cache[key] || {}), pairing: pr };
				} catch (e) {
					S.cache[key] = { ...(S.cache[key] || {}), pairing: { groups: [] } };
				}
			}
			if (is_active()) { render_rooming_tab(key); update_tab_counts(key); }
			return;
		}

		if (tab === 'flights') {
			// Tab Flights — flight rujukan group (dimuatkan lazily).
			const needFl = force || !S.cache[key]?.flights;
			if ($pane.length && needFl) $pane.html(`<div class="mba-loading">${__('Loading...')}</div>`);
			if (needFl) {
				const fl = await api('get_group_flights', {
					travel_dates: groups,
					search: st.fl.search || null,
					limit: st.fl.limit,
				});
				S.cache[key] = { ...(S.cache[key] || {}), flights: fl };
			}
			if (is_active()) { render_flights_tab(key); update_tab_counts(key); }
			return;
		}

		if (tab === 'addons') {
			// Tab Addons — Booking Addon (dimuatkan lazily).
			const needAd = force || !S.cache[key]?.addons;
			if ($pane.length && needAd) $pane.html(`<div class="mba-loading">${__('Loading...')}</div>`);
			if (needAd) {
				const ad = await api('get_group_addons', {
					travel_dates: st.ad.group ? [st.ad.group] : groups,
					status: st.ad.status || null,
					payment_status: st.ad.payment || null,
					search: st.ad.search || null,
					limit: st.ad.limit,
				});
				S.cache[key] = { ...(S.cache[key] || {}), addons: ad };
			}
			if (is_active()) { render_addons_tab(key); update_tab_counts(key); }
			return;
		}

		if (tab === 'crew') {
			// Tab Crew (item batch sahaja) — slot krew Travel Batch dari
			// modul resources_management (Crew Slot.batch / travel_date
			// ahli), dimuatkan lazily.
			if (!it.batch) return;
			if (!force && S.cache[key]?.batchdetail) {
				if (is_active()) render_crew_tab(key);
				return;
			}
			if ($pane.length) $pane.html(`<div class="mba-loading">${__('Loading crew...')}</div>`);
			const d = await bapi('get_batch_detail', { batch: it.batch });
			S.cache[key] = { ...(S.cache[key] || {}), batchdetail: d };
			if (is_active()) { render_crew_tab(key); update_tab_counts(key); }
			return;
		}
	}

	/* ========== TAB CREW + KAD PADANAN BILIK (batch) ===================
	   [Dis 2026] ciri batch: penetapan krew (Crew Slot resources_management
	   berpaut Travel Batch) + syor padanan roommate merentas ahli batch.
	   Aplikasi padanan melalui apply_roommate_match sedia ada (kewangan
	   terkawal: kadar twin semasa, kredit dilaporkan tanpa auto-refund). */

	const CREW_ROLES = ['Tour Leader', 'Driver', 'Guide', 'Staff', 'Other'];
	const CREW_ALLOC_STATUS_COLORS = {
		Assigned: 'orange', Confirmed: 'green', Declined: 'red', Replaced: 'gray',
		Cancelled: 'gray',
	};
	const SLOT_STATUS_COLORS = {
		Planned: 'orange', Confirmed: 'green', Cancelled: 'red', Completed: 'blue',
	};

	function render_crew_tab(key) {
		const d = S.cache[key]?.batchdetail;
		const it = find_item(key);
		if (!d || !it) return;
		const slots = d.crew?.slots || [];

		const slotCards = slots.length ? slots.map((s) => `
			<div class="card mba-crew-slot" data-slot="${esc(s.name)}">
				<div class="card-header d-flex justify-content-between align-items-center">
					<span class="fw-semibold">${esc(s.name)}</span>
					<span>${badge(s.status, SLOT_STATUS_COLORS[s.status] || 'gray')}
						<span class="text-muted ml-2">${esc(fmtDate(s.start_date))} → ${esc(fmtDate(s.end_date))}</span></span>
				</div>
				<div class="card-body py-2">
					<div class="mba-crew-meta text-muted">
						${esc(__('Crew'))} ${esc(String(s.current_crew))}/${esc(String(s.max_crew))}
						${s.batch ? ` · ${badge(__('Batch slot'), 'violet')}` : ` · <span title="${esc(__('Anchored to member group'))}">${esc(s.travel_date || '')}</span>`}
					</div>
					<div class="mba-crew-allocs">
						${(s.allocations || []).map((a) => `
							<div class="mba-crew-alloc" data-crew="${esc(a.crew)}">
								<span class="mba-crew-name">${esc(a.crew_name || a.crew)}</span>
								<span class="mba-crew-role">${esc(a.role_in_slot || '')}</span>
								${badge(a.allocation_status, CREW_ALLOC_STATUS_COLORS[a.allocation_status] || 'gray')}
								<button type="button" class="btn btn-default btn-xs mba-crew-remove"
									title="${esc(__('Remove crew from slot'))}">✕</button>
								${a.remarks ? `<div class="mba-crew-remarks text-muted">${esc(a.remarks)}</div>` : ''}
							</div>`).join('') || `<div class="text-muted">${__('No crew assigned yet.')}</div>`}
					</div>
					<button type="button" class="btn btn-secondary btn-xs mba-crew-add mt-2">+ ${__('Add Crew')}</button>
				</div>
			</div>`).join('')
			: `<div class="mba-empty py-4"><p>${__('No crew slots for this batch yet — create one to assign guides and crew.')}</p></div>`;

		pane_el(key, 'crew').html(`
			<div class="mba-tab-toolbar">
				<button type="button" class="btn btn-primary btn-sm mba-crew-new-slot">+ ${__('New Crew Slot')}</button>
				<span class="text-muted ml-2">${__('Slots anchored to this batch or its member groups; conflicts are validated on save.')}</span>
			</div>
			<div class="mba-crew-slots">${slotCards}</div>`);
	}

	function crew_reload(key) {
		S.cache[key] = { ...(S.cache[key] || {}), batchdetail: null };
		load_tab(key, 'crew', true);
	}

	function crew_slot_dialog(key, mode, slotName) {
		const it = find_item(key);
		if (!it || !it.batch) return;
		const isNew = mode === 'new';

		const d = new frappe.ui.Dialog({
			title: isNew ? __('New Crew Slot') : __('Add Crew to {0}', [slotName]),
			fields: [
				...(isNew ? [
					{ fieldname: 'crew', fieldtype: 'Link', options: 'Crew', label: __('Crew'), reqd: 1 },
					{ fieldname: 'role_in_slot', fieldtype: 'Select', label: __('Role'), options: CREW_ROLES.join('\n') },
					{ fieldname: 'max_crew', fieldtype: 'Int', label: __('Max Crew'), default: 4, description: __('Total crew capacity for this slot (you can add more crew later).') },
				] : [
					{ fieldname: 'crew', fieldtype: 'Link', options: 'Crew', label: __('Crew'), reqd: 1 },
					{ fieldname: 'role_in_slot', fieldtype: 'Select', label: __('Role'), options: CREW_ROLES.join('\n') },
				]),
				{ fieldname: 'notes', fieldtype: 'Small Text', label: __('Notes') },
			],
			primary_action_label: isNew ? __('Create Slot') : __('Add Crew'),
			primary_action: async (values) => {
				if (!values.crew) return;
				d.get_primary_btn().prop('disabled', true);
				try {
					if (isNew) {
						// Tarikh slot mewarisi julat batch (controller) — hantar
						// julat item sebagai cadangan awal.
						await res_api('create_slot', {
							start_date: it.agg.depart || frappe.datetime.get_today(),
							end_date: it.agg.ret || frappe.datetime.get_today(),
							crew_id: values.crew,
							role_in_slot: values.role_in_slot || null,
							max_crew: String(values.max_crew || 4),
							notes: values.notes || `Travel Batch ${it.batch}`,
							batch: it.batch,
						});
						frappe.show_alert({ message: __('Crew slot created for batch {0}', [it.batch]), indicator: 'green' }, 5);
					} else {
						await res_api('add_crew_to_slot', {
							slot_name: slotName,
							crew_id: values.crew,
							role_in_slot: values.role_in_slot || null,
						});
						frappe.show_alert({ message: __('Crew added to {0}', [slotName]), indicator: 'green' }, 5);
					}
					d.hide();
					crew_reload(key);
				} catch (e) {
					d.get_primary_btn().prop('disabled', false);
				}
			},
		});
		d.show();
	}

	// Delegated events — crew tab (L2 batch). document-level (corak
	// rooming_board.js): $d hanya wujud dalam scope fungsi render.
	$(document).on('click', '.mba-crew-new-slot', function () {
		const key = $(this).closest('.mba-group').data('item');
		crew_slot_dialog(key, 'new', null);
	});
	$(document).on('click', '.mba-crew-add', function () {
		const $g = $(this).closest('.mba-group');
		const key = $g.data('item');
		const slot = $(this).closest('.mba-crew-slot').data('slot');
		crew_slot_dialog(key, 'add', slot);
	});
	$(document).on('click', '.mba-crew-remove', function () {
		const $g = $(this).closest('.mba-group');
		const key = $g.data('item');
		const slot = $(this).closest('.mba-crew-slot').data('slot');
		const crew = $(this).closest('.mba-crew-alloc').data('crew');
		frappe.confirm(__('Remove {0} from slot {1}?', [crew, slot]), async () => {
			try {
				await res_api('remove_crew_from_slot', { slot_name: slot, crew_id: crew });
				frappe.show_alert({ message: __('Crew removed'), indicator: 'green' }, 4);
				crew_reload(key);
			} catch (e) { /* res_api papar alert */ }
		});
	});

	/* ---------- Kad syor padanan bilik (batch) — tab Rooms ---------- */

	function pairing_card_html(key) {
		const pr = S.cache[key]?.pairing;
		if (!pr) return '';
		const groups = pr.groups || [];
		if (!groups.length) return '';

		const side = (s) => `<span class="mba-pair-side">
			<b>${esc(s.traveller_name || s.booking_number)}</b>
			<span class="text-muted">${esc(s.booking_number)} · ${esc(s.tgd)}</span>
		</span>`;

		const blocks = groups.map((g) => {
			const scopeLabel = g.cruise_schedule
				? `${__('Sailing')} ${g.cruise_schedule}`
				: g.scope.replace(/^trip:/, __('Trip') + ' ');
			return `
			<div class="mba-pair-group">
				<div class="mba-pair-group-head">
					<b>${esc(scopeLabel)}</b> · ${esc(g.room_category)} · ${esc(g.gender || '—')}
					<span class="text-muted">(${g.singles.length} ${__('singles')})</span>
				</div>
				${g.suggested_pairs.map((p, i) => `
					<div class="mba-pair-row" data-a="${esc(p.a.booking)}" data-b="${esc(p.b.booking)}">
						${side(p.a)}<span class="mba-pair-x">⟷</span>${side(p.b)}
						<button type="button" class="btn btn-secondary btn-xs mba-pair-apply">${__('Apply Match')}</button>
					</div>`).join('')}
				${g.unpaired.length ? `
					<div class="mba-pair-unpaired text-muted">
						${__('Unpaired')}: ${g.unpaired.map((u) => esc(u.traveller_name || u.booking_number)).join(', ')}
					</div>` : ''}
			</div>`;
		}).join('');

		return `
			<div class="card mba-pair-card">
				<div class="card-header d-flex justify-content-between align-items-center">
					<span class="fw-semibold">${__('Room Pairing Recommendations')}</span>
					<span class="text-muted">${pr.total_singles} ${__('singles')} · ${pr.total_pairs} ${__('suggested pairs')}</span>
				</div>
				<div class="card-body py-2">${blocks}</div>
			</div>`;
	}

	// Delegated — Apply Match: sebab wajib (audit) → apply_roommate_match
	// (kadar twin + kredit dikendalikan server; tiada auto-refund).
	$(document).on('click', '.mba-pair-apply', function () {
		const $row = $(this).closest('.mba-pair-row');
		const key = $(this).closest('.mba-group').data('item');
		const a = $row.data('a');
		const b = $row.data('b');
		frappe.prompt(
			{ fieldname: 'reason', fieldtype: 'Data', label: __('Reason for this match'), reqd: 1 },
			async ({ reason }) => {
				try {
					const out = await api_edit('apply_roommate_match', {
						booking: a, partner_booking: b, reason,
					});
					frappe.show_alert({
						message: __('Roommates matched — room shared, twin rates applied.'),
						indicator: 'green',
					}, 6);
					// Bilik/padanan berubah — kosongkan cache rooming+pairing.
					S.cache[key] = { ...(S.cache[key] || {}), rooming: null, pairing: null };
					load_tab(key, 'rooming', true);
				} catch (e) { /* api_edit papar alert */ }
			},
			__('Apply Roommate Match'),
			__('Apply'),
		);
	});

	/* ---------- helper render kecil ---------- */

	const limit_options = (scope, cur) =>
		`<select data-kind="limit" data-scope="${scope}">${ROW_LIMITS.map((n) =>
			`<option value="${n}" ${n === cur ? 'selected' : ''}>${n === 0 ? __('All rows') : __('{0} rows', [n])}</option>`).join('')}</select>`;

	const group_filter_options = (members, cur, scope) =>
		`<select data-kind="group" data-scope="${scope}">${['',
			...members.map((m) => m.name)].map((v) => {
				const label = v
					? `${v} · ${(members.find((m) => m.name === v) || {}).trip_name || ''}`
					: __('All Group Dates');
				return `<option value="${esc(v)}" ${cur === v ? 'selected' : ''}>${esc(label).trim()}</option>`;
			}).join('')}</select>`;

	const showing_footer = (data, label, scope) => {
		if (!data) return '';
		const more = data.count > data.shown;
		return `
			<div class="mba-showing">
				<span>${__('Showing {0} of {1} {2}', [data.shown, data.count, label])}</span>
				${more ? `<button class="btn btn-default btn-xs mba-load-more" data-scope="${scope || ''}">${__('Load more')}</button>` : ''}
			</div>`;
	};

	// Senarai pecahan — label + nombor sahaja (tiada bar) untuk panel
	// wang/jumlah (diskaun, bilik, affiliate).
	const breakdown_rows = (rows, fmtVal) => rows.map((r) => `
		<div class="mba-bd-row">
			<span class="mba-bd-label" title="${esc(r.label)}">${r.label}</span>
			<span class="mba-bd-value">${fmtVal ? fmtVal(r) : r.value}</span>
		</div>`).join('');

	// Pasangan label/kiraan daripada baris breakdown backend (cth.
	// booking_status / payment_status) untuk donut — buang kiraan 0.
	const pairs_from = (rows, labelKey, countKey) => (rows || [])
		.filter((r) => (r[countKey] || 0) > 0)
		.map((r) => ({ label: r[labelKey] || '-', value: r[countKey] || 0 }));

	// Pasangan label/kiraan departure point untuk donut — label kosong
	// = pakej tanpa airport (ground/cruise only) → 'Not set'.
	const dep_pairs = (d) => (d?.departure_point || [])
		.map((r) => ({ label: r.departure_point || __('Not set'), value: r.count || 0 }))
		.filter((p) => p.value > 0);

	// Pasangan company & package type (kiraan Booking Reservation).
	const company_pairs = (d) => (d?.company_breakdown || [])
		.map((r) => ({ label: r.company || __('Not set'), value: r.count || 0 }))
		.filter((p) => p.value > 0);
	const package_pairs = (d) => (d?.package_type || [])
		.map((r) => ({ label: r.package_type || __('Not set'), value: r.count || 0 }))
		.filter((p) => p.value > 0);

	// Pasangan status dokumen traveller (pax) untuk donut.
	const doc_pairs = (d) => (d?.doc_status || [])
		.map((r) => ({ label: r.doc_status || __('Not set'), value: r.count || 0 }))
		.filter((p) => p.value > 0);

	// Pasangan kategori bilik (jumlah bilik) untuk donut.
	const room_pairs = (d) => (d?.rooms?.by_category || [])
		.map((r) => ({ label: r.category || __('Not set'), value: r.rooms || 0 }))
		.filter((p) => p.value > 0);

	// Pasangan room privacy (pax) untuk donut — kosong = bilik belum
	// dikonfirmasi → 'Not set'.
	const privacy_pairs = (d) => (d?.room_privacy || [])
		.map((r) => ({ label: r.room_privacy || __('Not set'), value: r.count || 0 }))
		.filter((p) => p.value > 0);

	// Pasangan umur & jantina traveller untuk donut.
	const age_pairs = (d) => {
		const age = d?.travellers?.age_breakdown || {};
		return [
			[__('Infant'), age.infant], [__('Child'), age.child],
			[__('Adult'), age.adult], [__('Unknown'), age.unknown],
		].filter(([, v]) => v > 0).map(([label, value]) => ({ label, value }));
	};
	const gender_pairs = (d) => Object.keys(d?.travellers?.gender_breakdown || {})
		.map((k) => ({ label: k, value: d.travellers.gender_breakdown[k] }))
		.filter((p) => p.value > 0);

	/* ---------- L2 Tab Overview ---------- */

	function render_overview(key) {
		const d = S.cache[key]?.dashboard;
		const it = find_item(key);
		if (!d || !it) return;

		const rooms = d.rooms || {};
		const fin = d.finance || {};
		const dsc = d.discount || {};
		const trv = d.travellers || {};
		const occ = d.occupancy || {};
		const bkg = d.bookings || {};
		const tl = d.revenue_timeline || {};
		const aff = d.affiliate_breakdown || [];

		// Pecahan per currency — sumber kebenaran semua angka wang.
		const fbCur = fin.currency || S.currency;
		const revRows = (fin.revenue_by_currency && fin.revenue_by_currency.length)
			? fin.revenue_by_currency
				.map((r) => ({ ...r, balance: r.balance ?? round2((r.revenue || 0) - (r.collected || 0)) }))
			: (fin.revenue != null
				? [{
					currency: fbCur, revenue: fin.revenue, collected: fin.collected,
					balance: fin.balance ?? round2(fin.revenue - (fin.collected || 0)),
				}]
				: []);
		const addonRows = (fin.addon_revenue_by_currency && fin.addon_revenue_by_currency.length)
			? fin.addon_revenue_by_currency
			: (fin.addon_revenue != null ? [{ currency: fbCur, revenue: fin.addon_revenue }] : []);

		const dt = fin.default_totals;
		const revAlt = hasAltCur(revRows) && dt;
		const defaultTotalValue = (field) => (revAlt
			? fmtDefaultTotal(dt, field)
			: fmtMoney((dt && dt[field]) || 0, S.currency));

		const kpis = [
			{
				label: __('Bookings'), value: bkg.active ?? 0,
				sub: (bkg.addon_orders ?? 0) + ' ' + __('addon orders'),
			},
			{
				cls: 'is-danger', label: __('Pending Docs'), value: trv.pending_docs ?? 0,
				sub: `${__('Submitted')} ${trv.docs_submitted ?? 0}/${trv.pax || 0} · ${trv.docs_ok ?? 0} ${__('verified')}`,
			},
			{
				cls: 'is-success', label: __('Revenue'), value: defaultTotalValue('revenue'),
				sub: revRows.map((r) => fmtMoney(r.revenue, r.currency)).join('<br>') || fmtMoney(0, S.currency),
				title: __('Per currency — amounts in different currencies are never summed'),
			},
			{
				cls: 'is-warn', label: __('Unpaid Balance'), value: defaultTotalValue('balance'),
				sub: revRows.map((r) => fmtMoney(r.balance, r.currency)).join('<br>') || fmtMoney(0, S.currency),
				title: __('Per currency — amounts in different currencies are never summed'),
			},
		];
		const kpiHtml = kpis.map((k) => `
			<div class="mba-kpi ${k.cls || ''}" ${k.title ? `title="${esc(k.title)}"` : ''}>
				<div class="mba-kpi-label">${esc(k.label)}</div>
				<div class="mba-kpi-value">${k.value}</div>
				<div class="mba-kpi-sub">${k.sub}</div>
			</div>`).join('');

		const secLine = [
			`<span><b>${rooms.total ?? 0}</b> ${__('Rooms')}</span>`,
			occ.pct != null
				? `<span><b>${occ.pax}/${occ.capacity}</b> ${__('Occupancy')} (${occ.pct}%)</span>`
				: `<span><b>${occ.pax || 0}</b> ${__('pax')}</span>`,
			addonRows.length
				? `<span><b>${addonRows.map((r) => fmtMoney(r.revenue, r.currency)).join(' · ')}</b> ${__('Addons')}</span>`
				: '',
		].filter(Boolean).join('');

		// Analytics — panel donut chart + senarai pecahan; blok kosong
		// dilangkau. Donut dilukis selepas html dipasang (render_donuts).
		const anBlock = (title, rowsHtml) => (rowsHtml
			? `<div class="mba-an-block"><div class="mba-an-title">${esc(title)}</div>${rowsHtml}</div>` : '');

		// Panel donut — placeholder sahaja; SVG + legend dibina
		// render_donuts() bila panel sudah di-DOM (dan selepas <details>
		// dibuka pada telefon, bila clientWidth sah).
		const anDonut = (title, pairs, name) => (pairs.length
			? anBlock(title, `<div class="mba-donut-block" data-donut="${esc(name)}"></div>`) : '');

		const statusPairs = (rows, labelKey, countKey) => pairs_from(rows, labelKey, countKey);

		const dscDt = dsc.default_totals
			|| { currency: S.currency, voucher: 0, price_rule: 0, referral: 0, total: 0 };
		const dscList = [
			{ label: __('Voucher'), value: dscDt.voucher || 0 },
			{ label: __('Price Rule'), value: dscDt.price_rule || 0 },
			{ label: __('Referral'), value: dscDt.referral || 0 },
		].filter((r) => r.value > 0);
		const dscHtml = dscList.length
			? breakdown_rows(dscList, (r) => fmtMoney(r.value, dscDt.currency))
				+ `<div class="mba-bd-row"><span class="mba-bd-label">${__('Voucher redemptions')}</span><b>${dsc.voucher_usage_count ?? 0}</b></div>`
			: '';

		const affHtml = aff.length
			? breakdown_rows(aff.map((r) => ({ label: r.affiliate, value: r.count })))
			: '';

		// Pecahan DOB dalam julat tarikh trip — senarai traveller dimuat
		// lazy, jadi blok dipasang dengan placeholder dahulu dan dikemaskini
		// load_dob_breakdown() bila senarai tiba.
		const dobRows = dob_breakdown_rows(key);
		const dobInner = dob_block_html(dobRows, !!S.cache[key]?.tvAll);
		const dobBlockHtml = dobInner ? `<div data-dob-block>${dobInner}</div>` : '';

		// Analytics — tiga panel berasingan, setiap satu <details> boleh
		// lipat. Panel kosong tak dipaparkan.
		const anPanel = (title, bodyHtml) => (bodyHtml
			? `<details class="card mba-analytics" ${isDesktop() ? 'open' : ''}>
				<summary>${esc(title)}</summary>
				<div class="mba-an-grid">${bodyHtml}</div></details>` : '');

		const analytics = [
			anPanel(__('Booking Analytics'), [
				anDonut(__('Booking Status'), statusPairs(d.booking_status, 'status', 'count'), 'bkstatus'),
				anDonut(__('Payment Status'), statusPairs(d.payment_status, 'status', 'count'), 'paystatus'),
				anDonut(__('Booking Channel'), statusPairs(d.booking_channel, 'channel', 'count'), 'channel'),
				anDonut(__('Checkout Method'), statusPairs(d.checkout_method, 'method', 'count'), 'checkout'),
			].join('')),
			anPanel(__('Travellers Analytics'), [
				anDonut(__('Package Type'), package_pairs(d), 'pkgtype'),
				anDonut(__('Departure Point'), dep_pairs(d), 'dep'),
				anDonut(__('Rooms by Category'), room_pairs(d), 'roomcat'),
				anDonut(__('Room Privacy'), privacy_pairs(d), 'privacy'),
				anDonut(__('Document Status'), doc_pairs(d), 'docstat'),
				anDonut(__('Traveller Age'), age_pairs(d), 'age'),
				anDonut(__('Gender'), gender_pairs(d), 'gender'),
				anDonut(__('Company'), company_pairs(d), 'company'),
			].join('')),
			anPanel(__('Breakdown Analytics'), [
				dobBlockHtml,
				anBlock(__('Discount by Type'), dscHtml),
				anBlock(__('Affiliate'), affHtml),
			].join('')),
		].join('');

		const $pane = pane_el(key, 'overview');
		// v10.1 (arahan pemilik): panel Timeline → KARTU stok (.card) —
		// details native kekal sebagai collapse; gaya kecil & muted
		// dikekalkan (CSS .mba-tl-sec).
		$pane.html(`
			<div class="mba-kpi-grid">${kpiHtml}</div>
			${secLine ? `<div class="mba-sec-line">${secLine}</div>` : ''}
			<details class="card mba-tl-sec" ${isDesktop() ? 'open' : ''}>
				<summary class="card-header">${__('Revenue Timeline')}
					<span class="mba-tl-tools">
						<span class="mba-tl-sub">${__('Bar = sales · Line = cumulative, current rates')} · ≈ ${esc(tl.currency || S.currency)}${tl.rates_complete === false ? ' +' : ''}</span>
						<select class="mba-tl-select" name="tl_gran" title="${__('Time scale of the chart — full range from first to last booking order')}">
							<option value="day" ${S.tl.gran === 'day' ? 'selected' : ''}>${__('Daily')}</option>
							<option value="week" ${S.tl.gran === 'week' ? 'selected' : ''}>${__('Weekly')}</option>
							<option value="month" ${S.tl.gran === 'month' ? 'selected' : ''}>${__('Monthly')}</option>
						</select>
					</span>
				</summary>
				<div class="card-body mba-chart" data-chart="rev-tl"></div>
			</details>
			${analytics}`);

		// Carta dilukis hanya bila bekas kelihatan — details tertutup bermakna
		// clientWidth 0 (SVG lebar salah). Bila mana-mana details dibuka,
		// listener toggle di bawah lukis semula kandungan scope tersebut.
		const $tlChart = $pane.find('[data-chart="rev-tl"]');
		if (!$tlChart.parents('details:not([open])').length) render_tl_chart($tlChart, tl);
		render_donuts($pane, d);
		load_dob_breakdown(key);

		// Native listener (toggle tak bubble — delegation jQuery tak boleh
		// dipakai). Buka semula → lukis semula donut/chart dalam panel itu;
		// paksa redraw supaya SVG lapuk berlebar salah turut dibaiki.
		$pane.find('.mba-tl-sec, .mba-analytics').each(function () {
			this.addEventListener('toggle', () => {
				if (!this.open) return;
				if (this.classList.contains('mba-tl-sec')) {
					render_tl_chart($(this).find('[data-chart="rev-tl"]'), tl);
				} else {
					render_donuts($(this), d, true);
				}
			});
		});
	}

	/* ---------- Pecahan DOB dalam julat trip (tab Overview) ---------- */

	// Traveller yang tarikh lahir penuhnya jatuh dalam julat tarikh trip —
	// semantik sama dengan badge DOB merah tab Travellers (semakan
	// kemasukan data). Batch = mula terawal / tamat terakhir ahli.
	// Susunan ikut DOB menaik. [] bila senarai traveller belum dimuatkan.
	function dob_breakdown_rows(key) {
		const it = find_item(key);
		const tvAll = S.cache[key]?.tvAll;
		if (!it || !tvAll) return [];
		const starts = it.members
			.map((m) => String(m.sailing_start || m.departure_date || '').slice(0, 10))
			.filter(Boolean).sort();
		const ends = it.members
			.map((m) => String(m.sailing_end || m.return_date || '').slice(0, 10))
			.filter(Boolean).sort();
		const tripStart = starts[0] || '';
		const tripEnd = ends[ends.length - 1] || '';
		if (!tripStart || !tripEnd) return [];
		return (tvAll.travellers || [])
			.filter((t) => {
				const dd = String(t.dob || '').slice(0, 10);
				return dd >= tripStart && dd <= tripEnd;
			})
			.sort((a, b) => String(a.dob || '').localeCompare(String(b.dob || '')));
	}

	// Baris pecahan — nama boleh klik (data-trav JSON penuh, corak kad tab
	// Travellers supaya modal maklumat penuh terus boleh dibuka) + DOB.
	const dob_breakdown_html = (rows) => rows.map((t) => `
		<div class="mba-bd-row">
			<a class="mba-bd-label mba-dob-link" role="button"
				data-trav="${esc(JSON.stringify(t))}"
				title="${esc(__('Open traveller details'))}">${esc(t.traveller_name || t.guest_label || '-')}</a>
			<span class="mba-bd-value">${esc(fmtDate(String(t.dob || '').slice(0, 10)))}</span>
		</div>`).join('');

	// Kandungan blok pecahan — baris nama+DOB. Tiada padanan → '' (blok
	// dilangkau, sama macam blok pecahan lain); 'Loading...' hanya
	// dipapar sebelum senarai traveller selesai dimuat.
	const dob_block_html = (rows, loaded) => (loaded && !rows.length
		? ''
		: `<div class="mba-an-block"><div class="mba-an-title">${esc(__('DOB on Trip'))}</div>
		${loaded ? dob_breakdown_html(rows)
			: `<div class="mba-bd-row"><span class="mba-muted">${__('Loading...')}</span></div>`}</div>`);

	// Muat senarai traveller penuh (tanpa tapisan/limit tab) untuk pecahan
	// DOB — cache tvAll berasingan daripada cache tab Travellers yang
	// dipandu state tab. Selesai → kemaskini blok pane Overview terbuka.
	function load_dob_breakdown(key) {
		const it = find_item(key);
		if (!it || S.cache[key]?.tvAll || S.tvAllJobs[key]) return;
		S.tvAllJobs[key] = api('get_group_travellers', { travel_dates: item_groups(it), limit: 0 })
			.then((tv) => {
				S.cache[key] = { ...(S.cache[key] || {}), tvAll: tv || { travellers: [], count: 0 } };
				update_dob_block(key);
			})
			.catch(() => { /* placeholder kekal — render overview semula mencuba lagi */ })
			.finally(() => { delete S.tvAllJobs[key]; });
	}

	// Kemaskini blok pecahan DOB dalam pane Overview sedia ada. Pane sudah
	// tiada (user pindah tab/detail) → biarkan; render berikutnya baca cache.
	function update_dob_block(key) {
		const $blk = pane_el(key, 'overview').find('[data-dob-block]');
		if (!$blk.length) return;
		const html = dob_block_html(dob_breakdown_rows(key), true);
		if (html) $blk.html(html);
		else $blk.remove();   // senarai kosong — buang blok terus
	}

	// Lukis semua donut Analytics dalam pane yang diberi. Placeholder
	// [data-donut] tanpa SVG sahaja yang dilukis — dipanggil semula oleh
	// handler toggle <details> bila panel dibuka pada telefon (lebar 0).
	function render_donuts($pane, d, force) {
		if (!$pane || !$pane.length) return;
		const defs = [
			{ name: 'bkstatus', pairs: pairs_from(d.booking_status, 'status', 'count'), ds: __('Bookings'), center: __('Bookings') },
			{ name: 'paystatus', pairs: pairs_from(d.payment_status, 'status', 'count'), ds: __('Payments'), center: __('Bookings') },
			{ name: 'channel', pairs: pairs_from(d.booking_channel, 'channel', 'count'), ds: __('Bookings'), center: __('Bookings') },
			{ name: 'checkout', pairs: pairs_from(d.checkout_method, 'method', 'count'), ds: __('Bookings'), center: __('Bookings') },
			{ name: 'dep', pairs: dep_pairs(d), ds: __('Travellers'), center: __('pax') },
			{ name: 'company', pairs: company_pairs(d), ds: __('Travellers'), center: __('pax') },
			{ name: 'pkgtype', pairs: package_pairs(d), ds: __('Travellers'), center: __('pax') },
			{ name: 'docstat', pairs: doc_pairs(d), ds: __('Travellers'), center: __('pax') },
			{ name: 'roomcat', pairs: room_pairs(d), ds: __('Rooms'), center: __('Rooms') },
			{ name: 'privacy', pairs: privacy_pairs(d), ds: __('Travellers'), center: __('pax') },
			{ name: 'age', pairs: age_pairs(d), ds: __('Travellers'), center: __('pax') },
			{ name: 'gender', pairs: gender_pairs(d), ds: __('Travellers'), center: __('pax') },
		];
		$pane.find('[data-donut]').each(function () {
			const $el = $(this);
			if ($el.parents('details:not([open])').length) return;  // tersembunyi — lukis bila dibuka
			if (!force && $el.find('svg').length) return;   // sudah dilukis
			const def = defs.find((x) => x.name === $el.data('donut'));
			if (def) render_donut($el, def.pairs, def.ds, def.center);
		});
	}

	// Combo chart — bar = jualan tempoh, garis = kumulatif (frappe-charts).
	function render_tl_chart($el, tl) {
		const points = tl_aggregate(tl.points || [], S.tl.gran);
		if (!points.length || points.every((p) => !p.cumulative)) {
			$el.html(`<div class="mba-empty" style="padding:14px">${__('No bookings yet.')}</div>`);
			return;
		}
		const pts = points.length === 1
			? [{ key: '', revenue: 0, cumulative: 0 }, ...points]
			: points;

		frappe.utils.make_chart($el[0], {
			type: 'axis-mixed',
			data: {
				labels: pts.map((p) => {
					if (!p.key) return '';
					if (S.tl.gran === 'week') return 'W' + p.key.slice(-2) + ' ' + p.key.slice(0, 4);
					if (S.tl.gran === 'day') {
						const [y, m, d] = p.key.split('-');
						return (+d) + ' ' + (MONTHS[(+m) - 1] || m) + ' ' + y;
					}
					const [y, m] = p.key.split('-');
					return (MONTHS[(+m) - 1] || m) + ' ' + y;
				}),
				datasets: [
					{ name: __('Total Sales'), chartType: 'bar', values: pts.map((p) => p.revenue) },
					{ name: __('Cumulative'), chartType: 'line', values: pts.map((p) => p.cumulative) },
				],
			},
			height: 270,   // +50% dari 180 — panel timeline kini boleh lipat
			lineOptions: { regionFill: 1, heatline: false },
			colors: [frappe.utils.get_chart_palette()[0], frappe.utils.get_chart_palette()[3]],
			showLegend: true,
			tooltipOptions: {
				formatTooltipY: (v) => '≈ ' + fmtMoney(v, tl.currency || S.currency),
			},
		});
	}

	// Donut chart panel Analytics — pusat = jumlah kiraan; legend HTML
	// mendatar (titik warna + label + kiraan + %) — pola legend pie chart
	// page lama (legend SVG frappe-charts tidak digunakan).
	function render_donut($el, pairs, name, centerLabel) {
		if (!$el || !$el.length || !pairs || !pairs.length) return;
		const palette = frappe.utils.get_chart_palette();
		const colors = pairs.map((_, i) => palette[i % palette.length]);
		const total = pairs.reduce((s, p) => s + p.value, 0);
		$el.html(`
			<div class="mba-chart mba-donut-svg"></div>
			<div class="mba-donut-legend">${pairs.map((p, i) => `
				<span class="mba-donut-legend-item" title="${esc(p.label)}">
					<span class="mba-donut-legend-dot" style="background:${esc(colors[i])}"></span>
					<span class="mba-donut-legend-label">${esc(p.label)}</span>
					<b>${p.value}</b>
					<span class="mba-donut-legend-pct">${total ? Math.round(p.value / total * 100) : 0}%</span>
				</span>`).join('')}</div>`);
		frappe.utils.make_chart($el.find('.mba-donut-svg')[0], {
			type: 'donut',
			data: {
				labels: pairs.map((p) => p.label),
				datasets: [{ name: name || __('Bookings'), values: pairs.map((p) => p.value) }],
			},
			height: 180,
			maxSlices: 8,
			colors,
			showLegend: false,
			center: { value: String(total), label: centerLabel || '' },
			tooltipOptions: { formatTooltipY: (v) => String(v) },
		});
	}

	// Titik harian ('YYYY-MM-DD') → bucket ikut skala (day/week/month);
	// minggu = minggu ISO. Cumulative dikira semula dalam paparan terpilih.
	const tl_bucket = (dateStr, gran) => {
		if (gran === 'day') return dateStr;
		if (gran === 'month') return dateStr.slice(0, 7);
		const t = new Date(dateStr + 'T00:00:00Z');
		const dayNum = t.getUTCDay() || 7;
		t.setUTCDate(t.getUTCDate() + 4 - dayNum);
		const iy = t.getUTCFullYear();
		const w = Math.ceil((((t - Date.UTC(iy, 0, 1)) / 864e5) + 1) / 7);
		return iy + '-W' + String(w).padStart(2, '0');
	};

	const tl_aggregate = (points, gran) => {
		const out = [];
		const idx = new Map();
		for (const p of points) {
			const key = tl_bucket(p.ym, gran);
			if (!idx.has(key)) {
				const b = { key, revenue: 0, cumulative: 0 };
				idx.set(key, b);
				out.push(b);
			}
			idx.get(key).revenue = round2(idx.get(key).revenue + p.revenue);
		}
		let run = 0;
		for (const b of out) {
			run = round2(run + b.revenue);
			b.cumulative = run;
		}
		return out;
	};

	/* ---------- L2 Tab Travellers — guna paket generik render_traveller_list
	   (kad + jadual + aksi + Order By) dengan tapisan SERVER sebagai extras
	   toolbar: carian, tapisan group, doc status & limit (reload via
	   load_tab). Kolum Booking aktif — baris merentas pelbagai booking. ---------- */

	// ══ SUB-PACKAGE SENARAI TRAVELLER ══
	// Keseluruhan komponen senarai traveller (penapis, ringkasan, grid/
	// jadual, modal, dialog, cache) dipindahkan ke traveller_list.js dan
	// di-include di sini — concatenation server-side oleh render_include,
	// scope IIFE page kekal sama (semua rujukan silang berfungsi).
	{% include "travel_booking/module_admin_portal/page/travel_manager/traveller_list.js" %}
	/* ---------- PAKEJ SENARAI BILIK ----------
	   Grid kad bilik read-only (rooms_list.js) — komponen mandiri dengan
	   API rooms_list_html(rm) / mount_rooms_list($el, rm, opts); boleh
	   digunakan oleh mana-mana tab/page yang ada payload
	   get_group_rooming. Di-include di sini — concatenation server-side
	   oleh render_include, scope IIFE page kekal sama. ---------- */
	{% include "travel_booking/module_admin_portal/page/travel_manager/rooms_list.js" %}

	/* ---------- L2 Tab Rooms (rooming) ----------
	   Senarai bilik (pakej rooms_list.js di atas) + papan susun atur
	   Kanban Rooming Board (rooming_board.js) — di-include di sini,
	   concatenation server-side oleh render_include, scope IIFE page
	   kekal sama (corak traveller_list.js). ---------- */

	{% include "travel_booking/module_admin_portal/page/travel_manager/rooming_board.js" %}

	/* ---------- L2 Tab Flights (dipisah dari bekas Tab More) ---------- */

	function render_flights_tab(key) {
		const fl = S.cache[key]?.flights;
		const st = S.state[key];
		if (!fl || !st) return;

		const flRows = fl.flights || [];
		const route = (f) => [f.home_airport, f.destination_airport].filter(Boolean).join(' → ');

		const flCards = flRows.map((f) => `
			<div class="mba-bkcard" data-route="Flight/${esc(f.name)}">
				<div class="mba-bkcard-top">
					<span class="mba-bkcard-no">${esc(f.pnr)}</span>
					${badge(f.status, FLIGHT_STATUS_COLORS[f.status])}
				</div>
				<div class="mba-bkcard-cust">${f.airline ? esc(f.airline_name || f.airline) : '—'}</div>
				<div class="mba-bkcard-meta">${route(f) ? esc(route(f)) : ''}${f.departure_date ? ' · ' + fmtDate(f.departure_date) : ''}</div>
				<div class="mba-bkcard-foot">
					<span>${f.seats_occupied}/${f.max_seat || '—'} ${__('seats')} · ${f.booking_count} ${__('bookings')} · ${f.pax} ${__('pax')}</span>
				</div>
			</div>`).join('');

		const flTable = `
			<div class="mba-table-wrap card">
				<table class="mba-table">
					<thead><tr>
						<th>${__('PNR')}</th>
						<th>${__('Airline')}</th>
						<th>${__('Route')}</th>
						<th class="num">${__('Departure')}</th>
						<th class="num">${__('Arrival')}</th>
						<th class="num" title="${__('Seats occupied / max seats')}">${__('Seats')}</th>
						<th class="num">${__('Bookings')}</th>
						<th class="num">${__('Pax')}</th>
						<th>${__('Status')}</th>
					</tr></thead>
					<tbody>${flRows.map((f) => `
						<tr data-route="Flight/${esc(f.name)}">
							<td><div class="mba-cell-main">${esc(f.pnr)}</div></td>
							<td>${f.airline ? esc(f.airline_name || f.airline) : '—'}</td>
							<td>${route(f) ? esc(route(f)) : '—'}</td>
							<td class="num">${f.departure_date ? fmtDate(f.departure_date) : '—'}</td>
							<td class="num">${f.arrival_date ? fmtDate(f.arrival_date) : '—'}</td>
							<td class="num">${f.seats_occupied}/${f.max_seat || '—'}</td>
							<td class="num">${f.booking_count}</td>
							<td class="num">${f.pax}</td>
							<td>${badge(f.status, FLIGHT_STATUS_COLORS[f.status])}</td>
						</tr>`).join('')}
					</tbody>
				</table>
			</div>`;

		pane_el(key, 'flights').html(`
			<div class="tblk-section-title">${__('Flights')}
				<span class="mba-count-pill">${fl.count ?? 0}</span></div>
			<div class="mba-tab-toolbar">
				${TravelBookingSearchBox.html({
					attrs: { 'data-search': 'fl' },
					placeholder: __('Search PNR / title / airline / airport...'),
					value: st.fl.search,
				})}
				${limit_options('fl', st.fl.limit)}
			</div>
			${flRows.length ? `<div class="mba-cards">${flCards}</div>${flTable}`
				: `<div class="mba-empty">${__('No flights referenced by this group yet.')}</div>`}
			${showing_footer(fl, __('flights'), 'fl')}`);
	}

	/* ---------- L2 Tab Addons (dipisah dari bekas Tab More) ---------- */

	function render_addons_tab(key) {
		const ad = S.cache[key]?.addons;
		const it = find_item(key);
		const st = S.state[key];
		if (!ad || !it || !st) return;

		const multi = it.members.length > 1;

		const adRows = ad.addons || [];
		const adTot = ad.totals || {};
		const adDt = adTot.default_totals || { currency: S.currency, amount: 0, rates_complete: true };
		const adIncomplete = adDt.rates_complete === false ? '+' : '';

		const adCards = adRows.map((a) => `
			<div class="mba-bkcard" data-route="Booking Addon/${esc(a.name)}">
				<div class="mba-bkcard-top">
					<span class="mba-bkcard-no">${esc(a.name)}</span>
					${badge(a.status, ADDON_STATUS_COLORS[a.status])}
				</div>
				<div class="mba-bkcard-cust">${a.booking
					? `<a href="/app/booking/${esc(a.booking)}">${esc(a.booking_number)}</a>` : esc(a.booking_number) || '—'}
					${a.customer_name ? ' · ' + esc(a.customer_name) : ''}</div>
				<div class="mba-bkcard-foot">
					${badge(a.payment_status, PAYMENT_STATUS_COLORS[a.payment_status])}
					<span><b>${fmtMoney(a.total_amount, a.currency || S.currency)}</b> · ${a.item_count} ${__('items')}</span>
				</div>
			</div>`).join('');

		const adTable = `
			<div class="mba-table-wrap card">
				<table class="mba-table">
					<thead><tr>
						<th>${__('Addon No')}</th>
						<th>${__('Booking')}</th>
						<th>${__('Status')}</th>
						<th>${__('Payment')}</th>
						<th class="num">${__('Items')}</th>
						<th class="num">${__('Amount')}</th>
						<th class="num">${__('Order Date')}</th>
					</tr></thead>
					<tbody>${adRows.map((a) => `
						<tr data-route="Booking Addon/${esc(a.name)}">
							<td><div class="mba-cell-main">${esc(a.name)}</div></td>
							<td>${a.booking
								? `<a href="/app/booking/${esc(a.booking)}">${esc(a.booking_number)}</a>` : esc(a.booking_number) || '—'}</td>
							<td>${badge(a.status, ADDON_STATUS_COLORS[a.status])}</td>
							<td>${badge(a.payment_status, PAYMENT_STATUS_COLORS[a.payment_status])}</td>
							<td class="num">${a.item_count}</td>
							<td class="num">${fmtMoney(a.total_amount, a.currency || S.currency)}</td>
							<td class="num mba-muted">${fmtDateTime(a.order_date)}</td>
						</tr>`).join('')}
					</tbody>
					${ad.count ? `<tfoot><tr>
						<td colspan="5">${__('Total')} (${ad.count} ${__('addon orders')})
							<span class="mba-muted">· ${esc(adDt.currency || S.currency)}${adIncomplete}</span></td>
						<td class="num" title="${(adTot.by_currency || []).length ? esc(__('Per currency') + ': ' + adTot.by_currency.map((r) => fmtMoney(r.amount, r.currency)).join(' · ')) : ''}">${fmtMoney(adDt.amount, adDt.currency)}</td>
						<td></td>
					</tr></tfoot>` : ''}
				</table>
			</div>`;

		const adStatusOpts = ADDON_STATUS_OPTIONS
			.map((o) => `<option value="${esc(o)}" ${st.ad.status === o ? 'selected' : ''}>${esc(o || 'All Status')}</option>`).join('');
		const adPayOpts = ADDON_PAYMENT_OPTIONS
			.map((o) => `<option value="${esc(o)}" ${st.ad.payment === o ? 'selected' : ''}>${esc(o || 'All Payments')}</option>`).join('');

		pane_el(key, 'addons').html(`
			<div class="tblk-section-title">${__('Booking Addons')}
				<span class="mba-count-pill">${ad.count ?? 0}</span></div>
			<div class="mba-tab-toolbar">
				${TravelBookingSearchBox.html({
					attrs: { 'data-search': 'ad' },
					placeholder: __('Search addon / booking / customer...'),
					value: st.ad.search,
				})}
				${multi ? group_filter_options(it.members, st.ad.group, 'ad') : ''}
				<select data-kind="status" data-scope="ad">${adStatusOpts}</select>
				<select data-kind="payment" data-scope="ad">${adPayOpts}</select>
				${limit_options('ad', st.ad.limit)}
			</div>
			${adRows.length ? `<div class="mba-cards">${adCards}</div>${adTable}`
				: `<div class="mba-empty">${__('No addon orders found for this filter.')}</div>`}
			${showing_footer(ad, __('addon orders'), 'ad')}`);
	}

	// ══ SEKSYEN: BOOKING ORDER VIEW (page SATU booking order — L3) —
	// sub-pakej BEBAS: dibuka dari mana-mana direktori (senarai flat
	// Booking, Booking Group, Customer, …) dengan konteks direktori
	// pemanggil. Toolbar: kembali · Prev/Next · Payment Request Link ·
	// Submit Payment Entry · Actions ▾.
	{% include "travel_booking/module_admin_portal/page/travel_manager/tm_booking_view.js" %}
	/* ========== public API (shell travel-manager) ========== */
	// embed(segments, ctx) — dispatch route 'booking-group'. ctx = konteks
	// direktori page booking order (hasil booking_group_dir_ctx).
	// booking_group_dir_ctx(seg) — bina konteks direktori untuk sub-menu
	// Booking Group (dipanggil shell; lihat BOOKING VIEW di travel_manager.js).
	// open_booking(name, ctx) — pintu masuk UMUM page booking order untuk
	// mana-mana seksyen (kekal dalam direktori pemanggil).
	// v10.1 (arahan pemilik): MODAL TRAVELLER difaktorkan — page
	// traveller (tm_traveller_dir.js) guna modal yang sama untuk output
	// konsisten. show_traveller_dialog(t, ctx) — t = baris traveller
	// (bentuk medan keluarga Booking), ctx = {list, index}.
	return { embed, booking_group_dir_ctx, open_booking: show_booking,
		show_traveller_dialog };
})();
