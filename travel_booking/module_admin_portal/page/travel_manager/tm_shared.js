	/* ════════════════════════════════════════════════════════════════════
	   SUB-PAKEJ: HELPER KONGSI (tm_shared.js)
	   ════════════════════════════════════════════════════════════════════
	   Helper & komponen UI kongsi untuk SEMUA seksyen travel-manager.
	   Di-include ke dalam scope IIFE page oleh render_include
	   (concatenation server-side) — semua fungsi/const di sini HIDUP
	   dalam scope page travel_manager dan boleh merujuk closure shell
	   ($body, $bc, wrapper, state, breadcrumb, dsb.) secara terus.
	   
	   KANDUNGAN:
	   • esc/api/tlinks/tmg/hub/tcc — escape & panggilan API (whitelist).
	   • badge, C, DEP_COLOR/OPE_COLOR/BKG_COLOR, money, fmtNum, titleCase.
	   • card / tmTable / tmDataTable — kad panel & jadual interaktif
	     (carian, penapis, saiz halaman & pagination client-side).
		   • loading / secTitle / field / infoGrid / makeLink — helper UI stok.
		   • tmDataTable (v10) — SENARAI GENERIK susun atur rujukan (kad
		     telefon <992px / jadual ≥992px, strip ringkasan, toolbar).
		   • badge / C / toneText — badge status komponen stok .es-badge
		     (tona nama; tiada warna heks).
	   • ITIN_SEGMENTS / itineraryDayDialog / itineraryOverrideCard —
	     kad itinerary "reuse + checkbox overwrite" (date & offer).
	   • tripInfoCardHtml / groupInfoCardHtml — panel info kongsi
	     (dipakai date/package/directory/sales/website; footer navigasi
	     Details | Website | Sales diurus oleh handler delegated shell —
	     aktif & keterlihatan footer ditentukan daripada URL semasa).
	   • fetchTripNav / tripNavRowHtml / wireTripNavRow / deleteTripDialog
	     — nav row aras trip #tm-trip-navrow kongsi 3 halaman (directory /
	     website / sales — navigasi "same level" serupa).
	   ════════════════════════════════════════════════════════════════════ */

		const esc = (v) => frappe.utils.escape_html(v ?? '');
		const api = (method, args = {}) =>
			frappe.call({ method: 'travel_booking.api.package_admin.' + method, args, quiet: true })
				.then(r => r?.message ?? null);
		const tlinks = (method, args = {}) =>
			frappe.call({ method: 'travel_booking.api.trip_links.' + method, args, quiet: true })
				.then(r => r?.message ?? null);
		// trip_manager endpoints use a `payload: dict` annotation — send as a
		// JSON body (use_json) so the server receives a real dict, not a string.
		const tmg = (method, args = {}) =>
			frappe.call({ method: 'travel_booking.api.trip_manager.' + method, args,
				quiet: true, use_json: true })
				.then(r => r?.message ?? null);
		const hub = (method, args = {}) =>
			frappe.call({ method: 'travel_booking.api.booking_hub.' + method, args, quiet: true })
				.then(r => r?.message ?? null);
		const tcc = (method, args = {}) =>
			frappe.call({ method: 'travel_booking.api.trip_command_center.' + method, args, quiet: true })
				.then(r => r?.message ?? null);
		// Direktori Customer (Nov 2026) — travel_booking.api.customer_admin.
		const cst = (method, args = {}) =>
			frappe.call({ method: 'travel_booking.api.customer_admin.' + method, args, quiet: true })
				.then(r => r?.message ?? null);
		// Direktori Traveller (Nov 2026) — travel_booking.api.traveller_admin.
		const tva = (method, args = {}) =>
			frappe.call({ method: 'travel_booking.api.traveller_admin.' + method, args, quiet: true })
				.then(r => r?.message ?? null);
		// Senarai flat Booking/Addon (Nov 2026) — travel_booking.api.
		// manage_trip_booking (corak helper BookingManagement, scope shell).
		const mtb = (method, args = {}) =>
			frappe.call({ method: 'travel_booking.api.manage_trip_booking.' + method, args, quiet: true })
				.then(r => r?.message ?? null);
		// ── [Dec 2026] GATEWAY MENU BAHARU (v12 — menu navigation 5 bahagian):
		// cfg — config_admin (definitions generik + Travel/Website Settings;
		// endpoint values: dict guna payload JSON — corak tmg)
		const cfg = (method, args = {}) =>
			frappe.call({ method: 'travel_booking.api.config_admin.' + method,
				args, quiet: true, use_json: true })
				.then(r => r?.message ?? null);
		// fga — flight_admin (direktori Flight Schedule)
		const fga = (method, args = {}) =>
			frappe.call({ method: 'travel_booking.api.flight_admin.' + method, args, quiet: true })
				.then(r => r?.message ?? null);
		// rsv — reservation_admin (direktori Reservation & Addon Reservation)
		const rsv = (method, args = {}) =>
			frappe.call({ method: 'travel_booking.api.reservation_admin.' + method, args, quiet: true })
				.then(r => r?.message ?? null);
		// b2b — b2b_admin (direktori Customers B2B; values: dict → JSON)
		const b2b = (method, args = {}) =>
			frappe.call({ method: 'travel_booking.api.b2b_admin.' + method,
				args, quiet: true, use_json: true })
				.then(r => r?.message ?? null);
		// ccx — cancellation_admin (direktori + keputusan Cancellation Request)
		const ccx = (method, args = {}) =>
			frappe.call({ method: 'travel_booking.api.cancellation_admin.' + method,
				args, quiet: true })
				.then(r => r?.message ?? null);
		// vch — voucher_admin (direktori Voucher + toggle status)
		const vch = (method, args = {}) =>
			frappe.call({ method: 'travel_booking.api.voucher_admin.' + method, args, quiet: true })
				.then(r => r?.message ?? null);
		// prl — price_rule_admin (direktori Price Rule + toggle aktif)
		const prl = (method, args = {}) =>
			frappe.call({ method: 'travel_booking.api.price_rule_admin.' + method, args, quiet: true })
				.then(r => r?.message ?? null);
		// aff — affiliate_admin (direktori Affiliate, BACA sahaja)
		const aff = (method, args = {}) =>
			frappe.call({ method: 'travel_booking.api.affiliate_admin.' + method, args, quiet: true })
				.then(r => r?.message ?? null);
		// drp — dashboard_reports (KPI/Status/Departures untuk Timeline)
		const drp = (method, args = {}) =>
			frappe.call({ method: 'travel_booking.api.dashboard_reports.' + method, args, quiet: true })
				.then(r => r?.message ?? null);
		// res — resources_api (direktori Crew; Gantt/slot kekal halaman
		// /app/travel-resources)
		const res = (method, args = {}) =>
			frappe.call({ method: 'travel_booking.resources_management.api.resources_api.' + method,
				args, quiet: true })
				.then(r => r?.message ?? null);

		// ── BADGE STATUS (v10) — komponen STOK Frappe .es-badge: tona nama →
		// data-theme, bertema light & dark secara automatik. Tiada warna heks
		// / style inline lagi. Tanda tangan kekal — panggilan badge(label,
		// C.green) di semua seksyen terus berfungsi kerana C kini memegang
		// NAMA tona. Tona yang disokong .es-badge: gray (lalai), blue, green,
		// amber, red, orange, yellow, cyan, violet, pink, purple.
		const BADGE_THEMES = ['gray', 'grey', 'blue', 'green', 'amber', 'red', 'orange',
			'yellow', 'cyan', 'violet', 'pink', 'purple', 'light-blue', 'darkgrey'];
		const badge = (label, color) => {
			if (label == null || label === '') return '';
			const tone = BADGE_THEMES.includes(color) ? color : 'gray';
			// Saiz lalai .es-badge (20px) — saiz sm (16px) terlalu sesak untuk
			// teks status; sama dengan badge senarai Desk Frappe.
			return `<span class="es-badge" data-theme="${tone}">${esc(label)}</span>`;
		};
		const C = { gray: 'gray', green: 'green', orange: 'amber', red: 'red', blue: 'blue' };
		// Teks berwarna ikut tona — utiliti stok Frappe .text-ink-* (mengganti
		// style="color:#hex" inline; bertema). Tona tanpa utiliti → teks biasa.
		const toneText = (color) => ({
			gray: 'text-ink-gray-6', green: 'text-ink-green-7', amber: 'text-ink-amber-7',
			orange: 'text-ink-orange-7', red: 'text-ink-red-6', blue: 'text-ink-blue-7',
			yellow: 'text-ink-yellow-7',
		}[color] || 'text-ink-gray-9');
		// ── STRIP RINGKASAN SENARAI (v10) — kotak .tblk-summary komponen
		// rujukan (senarai booking): baris item "Label: nilai" bertema.
		// items = [{label, value, tone?}] — value ialah HTML (angka / teks
		// pendek); item tanpa nilai dilangkau; tone = C.* untuk penekanan
		// warna (cth. amaran). Kosong → '' (strip tidak dirender).
		const summaryStrip = (items) => {
			const list = (items || []).filter((it) => it
				&& it.value != null && it.value !== '' && it.value !== false);
			if (!list.length) return '';
			return `<div class="tblk-summary">${list.map((it) => `
				<span class="tblk-sum-item${it.tone ? ' ' + toneText(it.tone) : ''}">${it.label
					? esc(it.label) + ': ' : ''}<b>${it.value}</b></span>`).join('')}</div>`;
		};
		// Teks pill kiraan tajuk senarai — "25" atau "25 / 120" (paparan
		// terhad cap server; amaran butir ada pada strip ringkasan).
		const countPillText = (shown, total) =>
			`${shown}${total > shown ? ' / ' + total : ''}`;
		const DEP_COLOR = { Draft: C.gray, 'Pending Review': C.orange, Active: C.green, Retired: C.gray };
		const OPE_COLOR = { Scheduled: C.blue, Running: C.orange, Sailing: C.orange,
			Full: C.red, Closed: C.gray, Completed: C.green };
		const BKG_COLOR = { Pending: C.orange, Accepted: C.blue, Processing: C.blue,
			Confirmed: C.green, Completed: C.green, Abandoned: C.gray, Cancelled: C.red };
		const money = (n) => 'RM ' + parseFloat(n || 0).toLocaleString('en-MY',
			{ minimumFractionDigits: 2, maximumFractionDigits: 2 });
		// Numbers only, without a currency symbol ("from" prices can be
		// MYR/SGD depending on the package).
		const fmtNum = (n) => parseFloat(n || 0).toLocaleString('en-MY',
			{ maximumFractionDigits: 2 });
		// Small title-case helper for axis names — JS has no String.title().
		const titleCase = (s) => String(s).replace(/(^|[\s_-])([a-z])/g,
			(m, a, b) => a + b.toUpperCase());

		// Kad panel — KOMPONEN STOK Bootstrap: .card + .card-header +
		// .card-body (+ .card-footer opsional). Latar/teks kad bertema melalui
		// dark bridge §0 travel_manager.css (Bootstrap .card asal ialah
		// literal #fff — putih dalam mod gelap). Semua panggilan card() guna
		// span=12 → susunan menegak penuh; parameter span dikekalkan untuk
		// keserasian panggilan. Body = .card-body Bootstrap (observer beri
		// margin praktis my-2 kepada div kosong anak terus).
		// footerClass (opsional) — utiliti tambahan pada .card-footer
		// (cth. 'p-0' kad TRIP INFORMATION — footer direktori melekat
		// rapat ke tepi kad, arahan pemilik Nov 2026).
		const card = (span, title, inner, footerHtml, footerClass, bodyClass) => `
			<div class="card mb-3">
				${title ? `<div class="card-header d-flex flex-wrap align-items-center gap-2">${title}</div>` : ''}
				<div class="card-body ${bodyClass || ''}">${inner || ''}</div>
				${footerHtml ? `<div class="card-footer ${footerClass || ''}">${footerHtml}</div>` : ''}
			</div>`;
		// Jadual listing seragam — komponen stok .table.table-sm dalam
		// .table-responsive (skrol mendatar DALAM kad pada telefon, bukan
		// pada page). Margin bawah dibuang (mb-0) supaya melekat rapat dalam
		// kad. tableClass (opsyenal) — kelas tambahan pada <table> (cth. m-0
		// kad Travel Date wizard — arahan pemilik Nov 2026).
		const tmTable = (headers, rowsHtml, emptyMsg, tableClass) => rowsHtml ? `
			<div class="table-responsive">
				<table class="table table-sm table-hover mb-0 ${tableClass || ''}">
					<thead><tr>${headers.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead>
					<tbody>${rowsHtml}</tbody>
				</table>
			</div>`
			: `<p class="text-muted small mt-2 mb-0">${esc(emptyMsg || 'No records.')}</p>`;
	// ── tmDataTable (v10, Nov 2026): SENARAI GENERIK — susun atur sama
	// dengan SENARAI BOOKING (rujukan pemilik):
	//   tajuk + pill kiraan → strip ringkasan → toolbar → KAD TELEFON
	//   (<992px) / JADUAL DESKTOP (≥992px) → pager.
	// Markup asas ialah kelas komponen rujukan .tblk-* (public/css/
	// booking_list.css, dimuatkan global melalui hooks). `rows` = array
	// objek data; render semula hanya .tblk-body (toolbar kekal — fokus
	// kotak carian tidak hilang).
	//
	// OPSYEN ASAS (kekal — call site sedia ada tanpa ubah):
	//   pageSize / pageSizeOptions / pageSizesLabel — saiz halaman
	//   searchPlaceholder, filterLabel, emptyMsg, emptyTableHtml
	//   headers      — array string ATAU objek {text, cls} ATAU {raw: html}
	//                  (cls = kelas <th>, cth. 'text-center'; raw = HTML
	//                  mentah tanpa esc — checkbox select-all)
	//   rowHtml(row) — <tr> HTML penuh. Kelas, style & data-* pada <tr>
	//                  DIBAWA sekali ke kad telefon, jadi handler delegated
	//                  pemanggil berfungsi pada kedua-dua paparan.
	//   searchIn(row)— teks gabungan untuk carian klien
	//   filterOf(row)— nilai penapis legacy (SATU select .tblk-filter)
	//   sortVal(row) — susunan lalai (asc)
	//   footer       — true: pilih saiz halaman + pager diletakkan dalam
	//                  .card-footer (arahan pemilik Nov 2026 — kad TRAVEL
	//                  DATES, SALES, tab halaman Travel Date). Tanpa kad
	//                  leluhur, footer dibina dalam mount sendiri.
	//
	// OPSYEN TAMBAHAN (EXT terdahulu — kekal):
	//   filters: [{key, label, of(row)}] — pelbagai select penapis; opsyen
	//     auto-terbit daripada nilai berbeza of(row) dan diisi semula setiap
	//     render (ikuti hasil carian server; pilihan semasa dikekalkan).
	//   sortable: [{key, val(row)} | null, ...] — array SELARI dengan
	//     headers; klik header asc → desc → …; tanpa kolum dipilih, susunan
	//     lalai kekal sortVal(row) asc.
	//   groupOf: (row) => kunci kumpulan — baris DIKUMPUL (group-first);
	//     kepala kumpulan hanya dalam senarai TERFILTER.
	//   groupHeaderHtml: (groupVal, firstRow, count) → <tr> HTML penuh
	//     (default: <tr class="table-light"> dengan kunci kumpulan). Pada
	//     paparan kad, baris ini menjadi .tblk-group-head (rentang penuh
	//     grid) — kelas/data-* <tr> dibawa sekali, jadi butang lipat di
	//     dalamnya kekal berfungsi.
	//   serverSearch: async (q) => rows — carian di SERVER (debounce 400ms),
	//     mengganti kandungan `rows` in-place.
	//   persistKey: 'kunci-localStorage' — butang "Columns" (checkbox per
	//     lajur, di-persist); lajur tersorok dibuang daripada thead, nth <td>
	//     disembunyikan (.tblk-colhide) & dilangkau pada kad.
	//
	// OPSYEN BARU (v10):
	//   title       — tajuk seksyen (HTML). Kosong → tiada baris tajuk.
	//   countId     — id pill kiraan di sebelah tajuk (span.tblk-count-
	//                pill); teks awal = rows.length, pemanggil boleh kemas
	//                kini sendiri (cth. "25 / 120").
	//   actions     — HTML ruang tindakan KANAN baris tajuk (butang utama
	//                senarai, cth. "+ New Trip").
	//   summary     — HTML strip ringkasan ATAU fungsi () => HTML; dijana
	//                semula setiap render supaya kiraan seiring tapisan.
	//   toolbarLeft — HTML kiri baris toolbar (cth. butang bulk / collapse).
	//   card        — (row) => HTML dalaman kad telefon. Tiada → kad generik
	//                mengikut bentuk kad rujukan: sel pertama (bukan
	//                checkbox) = tajuk kad, sel checkbox = kotak pilih di
	//                 kanan atas, sel lain = pasangan label→nilai (sel kosong
	//                dilangkau).
	const tmDataTable = (mount, rows, opts) => {
		const o = Object.assign({
			pageSize: 10, pageSizeOptions: [10, 25, 50], pageSizesLabel: 'Per page',
			searchPlaceholder: 'Search…', filterLabel: 'All', emptyMsg: 'No records.',
		}, opts || {});
		const st = { q: '', filter: '', mf: {}, page: 1, size: o.pageSize,
			sortKey: null, sortDir: 1 };

		// ── EXT column-toggle (persistKey): lajur tersorok ikut INDEKS
		// headers (selari dengan sortable); di-persist dalam localStorage.
		const colHide = new Set();
		const colLabels = (o.headers || []).map((h) => {
			const item = (h && typeof h === 'object') ? h : { text: h };
			return item.text ?? null;
		});
		if (o.persistKey) {
			try {
				(JSON.parse(localStorage.getItem(o.persistKey) || '[]') || [])
					.forEach((i) => colHide.add(parseInt(i, 10)));
			} catch (e) { /* localStorage rosak — abaikan */ }
		}
		const colPersist = () => {
			if (!o.persistKey) return;
			try {
				localStorage.setItem(o.persistKey, JSON.stringify([...colHide]));
			} catch (e) { /* storage penuh/private — abaikan */ }
		};

		const filtered = () => rows.filter((r) => {
			// serverSearch: baris SUDAH ditapis server (st.q tidak di-set) —
			// langkau penapis carian klien; searchIn mungkin tidak dibekalkan.
			const hit = o.serverSearch || !st.q
				|| (o.searchIn(r) || '').toLowerCase().includes(st.q.toLowerCase());
			const okF = !o.filters && st.filter && o.filterOf
				? o.filterOf(r) === st.filter : true;
			const okM = !(o.filters || []).some((f) =>
				st.mf[f.key] && f.of(r) !== st.mf[f.key]);
			return hit && okF && okM;
		}).sort((a, b) => {
			// Group-first (EXT groupOf): kumpulan disusun naik ikut kunci —
			// sort kolum hanya DALAM kumpulan.
			if (o.groupOf) {
				const ga = o.groupOf(a), gb = o.groupOf(b);
				if (ga !== gb) return ga < gb ? -1 : ga > gb ? 1 : 0;
			}
			const sc = (o.sortable || []).find((s) => s && s.key === st.sortKey);
			// Tiada sortVal & tiada kolum sortable aktif → comparator 0 (sort
			// stabil ES2019+ kekalkan susunan asal rows).
			const gv = sc ? sc.val : (o.sortVal || (() => 0));
			const va = gv(a), vb = gv(b);
			return (va < vb ? -1 : va > vb ? 1 : 0) * (sc ? st.sortDir : 1);
		});

		const $m = $(mount);
		const icon = (name) => frappe.utils.icon(name, 'sm');
		const sizeSelect = () => `
			<!-- w-auto: utiliti stok (lebar ikut kandungan) — tiada CSS
			     custom. .tblk-size = hook handler sahaja. -->
			<select class="form-control form-control-sm w-auto tblk-size" aria-label="Rows per page">
				${o.pageSizeOptions.map((n) => `
					<option value="${n}" ${n === st.size ? 'selected' : ''}>${n}</option>`).join('')}
			</select>`;

		// Footer mode — select saiz halaman + pager dalam .card-footer kad
		// (dicipta jika kad belum ada footer); scope delegasi diperluas ke
		// kad kerana elemen berkenaan berada LUAR mount div.
		const $cardEl = o.footer ? $m.closest('.card') : null;
		const hasCard = !!($cardEl && $cardEl.length);
		// Compact mode (v10): badan senarai SAHAJA (kad telefon / jadual
		// desktop) — tanpa tajuk, strip, toolbar & pager; SEMUA baris
		// dipapar. Untuk senarai pendek dalam tab/kad (cth. paket pada satu
		// tarikh).
		const compact = !!o.compact;
		let $pager;
		if (compact) {
			$pager = null;
		} else if (o.footer) {
			let $footer = hasCard ? $cardEl.children('.card-footer').first() : $();
			if (!$footer.length) {
				$footer = $('<div class="card-footer"></div>');
				if (hasCard) $footer.insertAfter($cardEl.children('.card-body').first());
				else $m.append($footer);
			}
			$footer.addClass('d-flex flex-wrap align-items-center gap-2')
				.append(`<span class="text-muted">${esc(o.pageSizesLabel)}</span>`)
				.append(sizeSelect())
				.append('<div class="tblk-pager d-flex flex-wrap align-items-center gap-2 ml-auto"></div>');
			$pager = $footer.find('.tblk-pager');
		} else {
			$pager = $('<div class="tblk-pager d-flex flex-wrap align-items-center gap-2 mt-2"></div>');
			$m.append($pager);
		}
		const $scope = (o.footer && hasCard) ? $cardEl : $m;

		// ── Baris tajuk — hanya bila ada tajuk / pill kiraan / aksi.
		const headHtml = (o.title || o.countId || o.actions) ? `
			<div class="tblk-section-title">${o.title || ''}
				${o.countId ? `<span class="tblk-count-pill" id="${esc(o.countId)}">${rows.length}</span>` : ''}
				${o.actions ? `<span class="d-flex flex-wrap align-items-center gap-2 ml-auto">${o.actions}</span>` : ''}
			</div>` : '';

		// ── Kotak carian — PAKEJ STANDARD TravelBookingSearchBox (butang ✕
		// auto-bind pada document: klik ✕ kosongkan + trigger 'input' →
		// handler carian di bawah berjalan semula) + kelas stok Bootstrap
		// .form-control.form-control-sm. .tblk-search = hook handler + saiz
		// (CSS komponen rujukan). Fallback markup sama bila pakej tiada.
		const searchBox = window.TravelBookingSearchBox
			? TravelBookingSearchBox.html({
				cls: 'tblk-search form-control form-control-sm',
				placeholder: o.searchPlaceholder,
				value: st.q,
				attrs: { 'aria-label': 'Search list' },
			})
			: `<span class="mba-searchwrap">
				<input type="text" class="tblk-search form-control form-control-sm"
					placeholder="${esc(o.searchPlaceholder)}" value="${esc(st.q)}"
					aria-label="Search list" />
			</span>`;

		$m.html(`
			${headHtml}
			<div data-tblk-summary></div>
		<div class="tblk-toolbar mb-2">
			<!-- v10.1 standard: .tblk-toolbar-top mengandungi DUA baris —
			     ROW 1: carian + penapis; ROW 2: bulk (kiri) | kiraan rekod +
			     bilangan baris + kolum (kanan). -->
			<div class="tblk-toolbar-top">
				<div class="tblk-tt-row1 d-flex w-100 flex-wrap align-items-center gap-1.5 mb-1.5">
					${searchBox}
					${o.filters ? o.filters.map((f) => `
						<select class="form-control form-control-sm tblk-mf" data-key="${esc(f.key)}"
							aria-label="${esc(f.label)}">
							<option value="">${esc(f.label)}</option>
						</select>`).join('')
					// Penapis legacy (SATU select) hanya bila pemanggil bekalkan
					// filterOf — senarai tanpa penapis tiada select kosong.
					: (o.filterOf ? `
					<select class="form-control form-control-sm tblk-filter" aria-label="Filter list">
						<option value="">${esc(o.filterLabel)}</option>
					</select>` : '')}
				</div>
				<div class="tblk-toolbar-row d-flex w-100 flex-wrap align-items-center justify-content-between gap-1.5">
					<div class="tblk-toolbar-left d-inline-flex flex-wrap align-items-center gap-1.5">${o.toolbarLeft || ''}</div>
					<div class="tblk-toolbar-right d-inline-flex flex-wrap align-items-center gap-1.5">
						<span class="tblk-count text-muted"></span>
						${o.footer ? '' : sizeSelect()}
						${o.persistKey ? `
						<!-- Dropdown KOLUM — komponen STOK Bootstrap (.dropdown /
						     .dropdown-menu + data-toggle): tema, kedudukan & tutup
					     klik-luar diurus Bootstrap JS. -->
						<div class="dropdown tblk-cols">
							<button type="button" class="btn btn-default btn-xs" data-toggle="dropdown"
								aria-haspopup="true" aria-expanded="false" title="Pilih kolum paparan">
								${icon('columns-3')}<span class="d-none d-lg-inline">Columns</span>${icon('chevron-down')}
							</button>
							<div class="dropdown-menu tblk-cols-menu" role="menu"></div>
						</div>` : ''}
					</div>
				</div>
			</div>
			<div class="tblk-body">${o.emptyTableHtml || ''}</div>
		`);
		if ($pager && !o.footer) $m.append($pager);
		// Compact — buang strip ringkasan & toolbar (badan sahaja).
		if (compact) $m.find('[data-tblk-summary], .tblk-toolbar').remove();

		// ── Kad telefon ──
		// <tr class="…" style="…" data-…> → atribut yang dibawa ke elemen kad.
		const rowParts = (html) => {
			const m = String(html || '').match(/<tr(\s[^>]*)?>/);
			const out = { cls: '', rest: '' };
			if (!m || !m[1]) return out;
			(m[1].match(/[a-zA-Z-]+="[^"]*"/g) || []).forEach((a) => {
				if (a.startsWith('class=')) out.cls = a.slice(7, -1);
				else if (/^(style|data-)/.test(a)) out.rest += ' ' + a;
			});
			return out;
		};
		const cellsOf = (rowHtml) =>
			$(`<table><tbody>${rowHtml}</tbody></table>`).find('tr > td');
		// Sel yang HANYA berisi checkbox (kolum pilih bulk).
		const isCheckCell = ($td) => $td.find('input[type="checkbox"]').length === 1
			&& !$td.text().trim() && !$td.find('a, button, select').length;
		const cardHtml = (r, row) => {
			const p = rowParts(row);
			// tblk-static — baris/kad senarai STATIK (klik dikawal kelas
			// .pointer pemanggil; lihat .tblk-static dalam booking_list.css).
			const attrs = ` class="tblk-bkcard tblk-static${p.cls ? ' ' + p.cls : ''}"${p.rest}`;
			if (o.card) {
				return `<div${attrs}>${o.card(r)}</div>`;
			}
			// Kad generik — mengikut bentuk kad rujukan: tajuk (sel pertama
			// yang bukan checkbox / bukan kosong) + kotak pilih di kanan
			// atas, kemudian pasangan label→nilai daripada sel lain. Nilai
			// kosong / '—' dilangkau supaya kad ringkas.
			const checks = [];
			const pairs = [];
			let title = null;
			cellsOf(row).each((i, td) => {
				if (o.persistKey && colHide.has(i)) return;
				const $td = $(td);
				if (isCheckCell($td)) {
					checks.push($td.html());
					return;
				}
				const html = (td.innerHTML || '').trim();
				if (!html || $td.text().trim() === '—') return;
				if (title === null) {
					title = $td.children().length ? html : `<b>${html}</b>`;
					return;
				}
				const label = colLabels[i];
				pairs.push(label != null && label !== ''
					? `<span class="tblk-kv-label">${esc(label)}</span><span class="tblk-kv-val">${html}</span>`
					: `<span class="tblk-kv-val tblk-kv-val--full">${html}</span>`);
			});
			return `<div${attrs}>
				<div class="tblk-bkcard-top">
					<div class="tblk-bkcard-title">${title == null ? '' : title}</div>
					${checks.length ? `<span class="tblk-bkcard-badges">${checks.join('')}</span>` : ''}
				</div>
				${pairs.length ? `<div class="tblk-kv">${pairs.join('')}</div>` : ''}
			</div>`;
		};
		const groupHeadCard = (headHtml) => {
			const p = rowParts(headHtml);
			const inner = cellsOf(headHtml).map((i, td) => td.innerHTML).get().join(' ');
			return `<div class="tblk-group-head${p.cls ? ' ' + p.cls : ''}"${p.rest}>${inner}</div>`;
		};

		// Opsyen penapis — diisi semula setiap render daripada `rows` semasa
		// (nilai terpilih dikekalkan; nilai yang sudah tiada ditetapkan
		// semula), ikut hasil carian server.
		const fillFilters = () => {
			const fill = ($sel, label, values, reset) => {
				const cur = $sel.val() || '';
				const opts = [...new Set(values.filter(Boolean))].sort()
					.map((v) => `<option value="${esc(v)}">${esc(v)}</option>`).join('');
				$sel.html(`<option value="">${esc(label)}</option>${opts}`);
				if (cur && values.includes(cur)) $sel.val(cur);
				else if (cur) reset();
			};
			const filterSel = $m.find('.tblk-filter');
			if (filterSel.length && o.filterOf) {
				fill(filterSel, o.filterLabel, rows.map((r) => o.filterOf(r)),
					() => { st.filter = ''; });
			}
			$m.find('.tblk-mf').each(function () {
				const key = $(this).data('key');
				const f = (o.filters || []).find((x) => x.key === key);
				if (f) fill($(this), f.label, rows.map((r) => f.of(r)),
					() => { st.mf[key] = ''; });
			});
		};

		const renderPage = () => {
			fillFilters();
			const list = filtered();
			// Compact — semua baris dalam satu muka (tiada pager).
			const size = compact ? (list.length || 1)
				: (st.size > 0 ? st.size : (list.length || 1));
			const pages = Math.max(1, Math.ceil(list.length / size));
			if (st.page > pages) st.page = pages;
			const slice = list.slice((st.page - 1) * size, st.page * size);

			// Header jadual: string ATAU objek {text, cls}; {raw: html} =
			// HTML mentah TANPA esc (pemanggil dalaman page sahaja).
			const headCells = o.headers.map((h, i) => {
				const item = (h && typeof h === 'object') ? h : { text: h };
				// EXT column-toggle: lajur tersorok DIBUANG daripada thead
				// (indeks kekal selari dengan sortable).
				if (o.persistKey && colHide.has(i)) return '';
				const hcls = item.cls ? ` class="${item.cls}"` : '';
				const sc = o.sortable ? o.sortable[i] : null;
				if (item.raw) return `<th${hcls}>${item.raw}</th>`;
				if (!sc) return `<th${hcls}>${esc(item.text)}</th>`;
				const on = st.sortKey === sc.key;
				const arrow = !on ? '↕' : (st.sortDir === 1 ? '↑' : '↓');
				return `<th class="tblk-sort${on ? ' is-sorted' : ''}${item.cls ? ' ' + item.cls : ''}"
					data-key="${esc(sc.key)}" title="Klik untuk susun">${esc(item.text)}
					<span class="tblk-sort-ico" aria-hidden="true">${arrow}</span></th>`;
			}).join('');

			// Baris (jadual + kad) — SATU lintasan: kepala kumpulan (EXT
			// groupOf) disisip pada baris pertama setiap kumpulan DALAM muka
			// surat ini (tidak dikira dalam pagination/kiraan rekod).
			const nCols = Math.max(1, o.headers.length - (o.persistKey ? colHide.size : 0));
			const trs = [];
			const cards = [];
			let prevG = null;
			slice.forEach((r) => {
				const g = o.groupOf ? o.groupOf(r) : null;
				if (o.groupOf && g && g !== prevG) {
					const n = list.filter((x) => o.groupOf(x) === g).length;
					const head = o.groupHeaderHtml
						? o.groupHeaderHtml(g, r, n)
						: `<tr class="table-light"><td colspan="${nCols}">${esc(g)}</td></tr>`;
					trs.push(head);
					cards.push(groupHeadCard(head));
				}
				prevG = g;
				const row = o.rowHtml(r);
				trs.push(row);
				cards.push(cardHtml(r, row));
			});

			$m.find('.tblk-body').html(slice.length ? `
				<div class="tblk-cards">${cards.join('')}</div>
				<div class="tblk-table-wrap card">
					<table class="tblk-table tblk-static">
						<thead><tr>${headCells}</tr></thead>
						<tbody>${trs.join('')}</tbody>
					</table>
				</div>` : `<div class="tblk-empty">${esc(o.emptyMsg)}</div>`);

			// EXT column-toggle — sorok nth <td>: rowHtml pemanggil jana
			// SEMUA kolum, jadi kolum tak nampak disembunyikan di sini; baris
			// kepala kumpulan (satu td colspan) cukup dilaraskan colspannya
			// kepada bilangan kolum tampak.
			if (o.persistKey && colHide.size && slice.length) {
				$m.find('.tblk-body tbody tr').each(function () {
					const tds = $(this).children('td');
					if (tds.length === 1 && tds.first().attr('colspan')) {
						tds.first().attr('colspan', nCols);
						return;
					}
					tds.each((ci, td) => $(td).toggleClass('tblk-colhide', colHide.has(ci)));
				});
			}

			$m.find('.tblk-count').text(
				`${list.length} record${list.length === 1 ? '' : 's'}`);
			// Strip ringkasan — dijana semula setiap render (kiraan seiring
			// tapisan / hasil carian semasa).
			$m.find('[data-tblk-summary]').html(
				(typeof o.summary === 'function' ? o.summary() : o.summary) || '');

			// Pager — Showing a–b of N + .pagination stok (kad & jadual).
			const pageBtn = (p, label, disabled, active) => `
				<li class="page-item ${disabled ? 'disabled' : ''} ${active ? 'active' : ''}">
					<a class="page-link" href="javascript:void(0)"
						data-page="${p}">${label}</a></li>`;
			let btns = pageBtn(st.page - 1, '‹', st.page <= 1);
			const win = [];
			for (let p = 1; p <= pages; p++) {
				if (p === 1 || p === pages || Math.abs(p - st.page) <= 1) win.push(p);
			}
			let last = 0;
			win.forEach((p) => {
				if (p - last > 1) btns += pageBtn(0, '…', true);
				btns += pageBtn(p, p, false, p === st.page);
				last = p;
			});
			btns += pageBtn(st.page + 1, '›', st.page >= pages);
			const from = list.length ? (st.page - 1) * size + 1 : 0;
			const to = Math.min(st.page * size, list.length);
			if ($pager) $pager.html(list.length ? `
				<span class="text-muted text-nowrap">Showing ${from}–${to} of ${list.length}</span>
				<ul class="pagination pagination-sm mb-0">${btns}</ul>` : '');
		};

		// ── Carian — debounce 400ms; serverSearch memanggil server dan
		// mengganti kandungan `rows` in-place (input dikunci seketika supaya
		// query bertindih tidak race).
		$m.find('.tblk-search').on('input', frappe.utils.debounce(async function () {
			if (o.serverSearch) {
				const $inp = $(this);
				$inp.prop('disabled', true);
				try {
					const fresh = await o.serverSearch($inp.val() || '');
					rows.length = 0;
					rows.push(...(fresh || []));
				} finally {
					$inp.prop('disabled', false);
				}
				st.page = 1;
				renderPage();
				return;
			}
			st.q = $(this).val(); st.page = 1; renderPage();
		}, 400));
		$m.find('.tblk-filter').on('change', function () {
			st.filter = $(this).val(); st.page = 1; renderPage();
		});
		$m.find('.tblk-mf').on('change', function () {
			st.mf[$(this).data('key')] = $(this).val();
			st.page = 1; renderPage();
		});
		// Header sortable — delegated (thead dirender semula setiap
		// renderPage); klik aktifkan asc, klik lagi desc (toggle).
		$m.on('click', 'th.tblk-sort[data-key]', function () {
			const k = $(this).data('key');
			if (st.sortKey === k) st.sortDir = -st.sortDir;
			else { st.sortKey = k; st.sortDir = 1; }
			renderPage();
		});
		$scope.find('.tblk-size').on('change', function () {
			st.size = parseInt($(this).val(), 10) || 10; st.page = 1; renderPage();
		});
		// Pagination — delegated pada scope (dalam card-footer bila footer
		// mode — luar mount div).
		$scope.on('click', '.tblk-pager .page-link[data-page]', function () {
			const p = parseInt($(this).data('page'), 10);
			if (p >= 1) { st.page = p; renderPage(); }
		});

		// EXT column-toggle — dropdown checkbox KOMPONEN STOK Bootstrap
		// (data-toggle="dropdown"): buka/tutup & klik-luar diurus Bootstrap
		// JS; sini hanya isi pilihan & dengar perubahan checkbox.
		if (o.persistKey) {
			const $cols = $m.find('.tblk-cols-menu');
			$cols.html(colLabels.map((label, i) => label == null ? '' : `
				<label class="dropdown-item">
					<input type="checkbox" class="tblk-colcb" data-idx="${i}"
						${colHide.has(i) ? '' : 'checked'}>
					<span>${esc(label)}</span>
				</label>`).join(''));
			$cols.on('change', '.tblk-colcb', function () {
				const i = parseInt($(this).data('idx'), 10);
				if ($(this).is(':checked')) colHide.delete(i);
				else colHide.add(i);
				colPersist();
				renderPage();
			});
		}
		renderPage();
		return { rerender: renderPage, state: st };
	};
		// ── Helper UI kongsi (v10): spinner, tajuk seksi, medan label→nilai,
		// grid info. Semua guna utiliti stok Bootstrap/Frappe. Keadaan
		// memuat = kelas komponen senarai rujukan .tblk-loading (Frappe
		// menandakan utiliti padding p-4/p-5 masih berubah pada cabang ini).
		const loading = () => `
			<div class="tblk-loading d-flex justify-content-center align-items-center">
				<div class="spinner-border spinner-border-sm"></div>
			</div>`;
		// title: HTML bebas; note: teks kecil kelabu di sebelah.
		// title: HTML bebas; note: teks kecil kelabu di sebelah;
		// extraClass (opsyenal) — utiliti tambahan pada div tajuk seksi
		// (cth. 'mt-3' — jarak atas lebih besar; menewaskan my-2 kerana
		// urutan utiliti Bootstrap dalam stylesheet).
		const secTitle = (title, note, extraClass) => `
			<div class="d-flex align-items-baseline gap-2 font-weight-bold my-2 ${extraClass || ''}">${title}${note
				? `<span class="text-muted font-weight-normal">${note}</span>` : ''}</div>`;
		// Medan label→nilai untuk grid info (PACKAGE/GROUP INFO dsb.).
		// extraClass = kolum Bootstrap grid (col-*); kosong → col-12.
		// Label kosong (cth. nama trip besar) → span label tidak dirender.
		// [Nov 2026] padding py-1/px-2 DIBUANG pada semua grid (arahan
		// pemilik) — field tanpa padding; parameter `tight` dikekalkan
		// sebagai no-op utk keserasian panggilan sedia ada.
		// VALUE span = font-weight-bold (arahan pemilik Nov 2026: label
		// kekal, nilai lebih tebal; input dalam span ikut CSS .form-control).
		const field = (label, valueHtml, extraClass, tight) => `
			<div class="${extraClass || 'col-12'}">
				${label ? `<span class="text-muted d-block">${label}</span>` : ''}
				<span class="d-block break-words font-weight-bold">${valueHtml ?? '—'}</span>
			</div>`;
		// Grid info ber-ID — baris Bootstrap grid tanpa gutter.
		const infoGrid = (id, inner) => `
			<div id="${id}" class="row no-gutters align-items-center">${inner || ''}</div>`;
		// Kawalan Link (autocomplete Frappe/Awesomplete) dipasang pada elemen
		// div — senarai pilihan datang terus daripada doctype (cth. Currency,
		// Trip Organizer), bukan <select> statik. Digunakan oleh Add Offer
		// (currency) di halaman tarikh & wizard (org/currency).
		// only_input — wrapper mudah TANPA <div class="clearfix"> (label
		// kosong + help) warisan template base_input; label halaman sudah
		// disediakan pemanggil — DOM bersih, tiada clearfix (Nov 2026).
		const makeLink = (el, o) => {
			const ctrl = frappe.ui.form.make_control({
				parent: el,
				df: {
					fieldtype: 'Link', fieldname: o.fieldname,
					options: o.doctype, filters: o.filters,
					change: function () { o.set(this.get_value() || ''); },
				},
				render_input: true,
				only_input: true,
			});
			ctrl.$input.attr('placeholder', o.placeholder || 'Type to search…');
			if (o.small) ctrl.$input.addClass('form-control-sm');
			if (o.value) ctrl.set_value(o.value);
			return ctrl;
		};

		// ── Kad ITINERARY OVERRIDE — model "reuse + checkbox overwrite"
		// (Nov 2026): Travel Date / Package Offer masing-masing boleh pegang
		// senarai Trip Itinerary sendiri; baris sendiri HANYA diguna bila
		// switch ditanda — jika tidak (atau baris kosong), paparan mewarisi
		// aras atas (resolver server: Trip ← Travel Date ← Package Offer).
		// Satu kad untuk kedua aras — dipasang di halaman Travel Date &
		// halaman Package Offer (view info).
		// cfg: {parenttype, name, payload, parentLabel, copyLabel, onSaved}
		// [Nov 2026] ITIN_SEGMENTS dibuang bersama medan segment doctype
		// Trip Itinerary — itinerary dirender flat.

		// ── Dialog borang SATU hari itinerary (kongsi: Trip template di tab
		// Website + kad override Travel Date / Package Offer). Senarai di kad
		// hanya papar Day + Day Title; tambah/sunting penuh melalui modal ini.
		// `row` dimutate terus (Objek sama dalam array state) — batal = tiada
		// perubahan; Simpan → callback re-render. ──
		const itineraryDayDialog = (row, onSave) => {
			const d = new frappe.ui.Dialog({
				title: row._is_new ? '＋ Hari Itinerary Baharu'
					: `✏️ Sunting Hari ${row.day ?? ''}`,
				fields: [
					{ fieldname: 'day', fieldtype: 'Int', label: 'Day', reqd: 1,
						// [FIX Nov 2026] papar nilai hari sedia ada semasa sunting
						// (dahulunya medan kosong — pengguna terpaksa taip semula)
						default: row.day ?? '',
						description: 'Nombor hari (integer) — senarai dipapar mengikut turutan hari.' },
					{ fieldname: 'day_title', fieldtype: 'Data', label: 'Day Title',
						reqd: 1, default: row.day_title || '' },
					{ fieldname: 'destination_point', fieldtype: 'Link',
						label: 'Destination / Port',
						options: 'Trip Destination Point',
						default: row.destination_point || '' },
					{ fieldname: 'meals', fieldtype: 'Data', label: 'Meals',
						description: 'Sertakan dengan koma, cth: Breakfast, Lunch, Dinner',
						default: row.meals || '' },
					// [Nov 2026] Day Image — medan Attach Image doctype Trip
					// Itinerary yang tertinggal pada dialog (state & whitelist
					// server sedia bawa day_image — upload kini boleh dari
					// ketiga-tiga aliran: Trip template, Travel Date &
					// Package Offer override). Upload SENTIASA PUBLIC (imej
					// web) — ikut corak cover/gallery halaman Website;
					// optimisasi resize/mampat berlaku server-side
					// (utils/image_optimize.py — hook File.after_insert).
					{ fieldname: 'day_image', fieldtype: 'Attach Image',
						label: 'Day Image', default: row.day_image || '',
						options: { make_attachments_public: true,
							allow_toggle_private: false } },
					{ fieldname: 'description', fieldtype: 'Text Editor',
						label: 'Description', default: row.description || '' },
				],
				primary_action_label: row._is_new ? 'Tambah' : 'Simpan',
				primary_action: (values) => {
					Object.assign(row, values);
					delete row._is_new;
					d.hide();
					if (onSave) onSave();
				},
			});
			d.show();
			// Day — kekalkan INPUT integer sahaja (ControlInt masih menerima
			// aksara sementara menaip): buang semua bukan digit secara langsung.
			const $day = d.get_field('day')?.$input;
			if ($day) $day.on('input', function () {
				const cleaned = this.value.replace(/[^0-9]/g, '');
				if (cleaned !== this.value) this.value = cleaned;
			});
			return d;
		};

		// ── Drag-to-reorder senarai hari itinerary (Nov 2026) — SortableJS
		// (global desk: window.Sortable dari libs.bundle). Handle khusus per
		// baris (.tm-itin-drag) supaya klik butang ✏️/✕ tidak terjejas.
		// Selepas lepas: array state disusun semula ikut susunan DOM dan
		// NOMBOR HARI ditetapkan semula berurutan (1,2,3…); onDone() →
		// re-render. Simpan ke server kekal melalui butang Save kad. ──
		const wireItinSortable = ($tbody, rows, onDone) => {
			if (!($tbody && $tbody.length && window.Sortable && rows.length > 1))
				return;
			new Sortable($tbody[0], {
				handle: '.tm-itin-drag',
				animation: 150,
				ghostClass: 'tm-itin-ghost',
				onEnd: () => {
					// Indeks lama ikut susunan DOM baharu → susun semula array.
					const order = $tbody.find('tr[data-i]').map(function () {
						return $(this).data('i');
					}).get();
					const reordered = order.map((i) => rows[i]).filter(Boolean);
					rows.length = 0;
					rows.push(...reordered);
					rows.forEach((r, i) => { r.day = i + 1; });
					if (onDone) onDone();
				},
			});
		};

		const itineraryOverrideCard = (cfg) => {
			const p = cfg.payload || {};
			const st = {
				own: (p.own_itinerary || []).map((r) => ({ ...r })),
				overwrite: !!p.overwrite_itinerary,
				effective: p.effective_itinerary || [],
				source: p.itinerary_source || 'trip',
				// Rantaian INDUK (tanpa aras semasa) — sumber Salin & Add-
				// from (Nov 2026): TD → Trip; offer → TD efektif (TD
				// overwrite → baris TD; tiada → Trip). Resolver server.
				parent: p.parent_itinerary || [],
				parentSrc: p.parent_source || 'trip',
			};
			const ROOT = '.tm-itin-ov';

			// Label Salin FACTORIZED — ikut sumber induk sebenar (bukan
			// hardcode pemanggil): parent_source 'travel_date' → "Salin
			// dari Travel Date"; selainnya → "Salin dari Trip". cfg.copyLabel
			// kekal sebagai fallback (payload lama tanpa parent_source).
			const copyLabel = () => st.parentSrc === 'travel_date'
				? 'Salin dari Travel Date'
				: (cfg.copyLabel || 'Salin dari Trip');

			// Baris senarai ringkas (Day + Day Title sahaja) — sunting penuh
			// melalui modal itineraryDayDialog.
			const editRow = (r, i) => `
				<tr data-i="${i}">
					<td class="tm-itin-drag" title="Seret untuk susun semula">⠿</td>
					<td style="width:70px" class="text-muted">${esc(r.day ?? '')}</td>
					<td>${esc(r.day_title || '')}${r.day_image
						? ' <span title="Ada imej hari">🖼️</span>' : ''}</td>
					<td class="text-nowrap" style="width:90px">
						<button class="btn btn-xs btn-default tm-itin-ov-edit" data-i="${i}"
							title="Sunting hari">✏️</button>
						<button class="btn btn-xs btn-danger tm-itin-ov-del" data-i="${i}"
							title="Buang baris">✕</button>
					</td>
				</tr>`;

			// Pratonton efektif (readonly) — baris yang AKAN dilihat pelanggan
			// pada tarikh/pakej ini mengikut rantaian warisan semasa. TD pertama
			// KOSONG (30px) — selari header/body (kolum handle drag di mod edit)
			// — arahan pemilik Nov 2026.
			const prevRow = (r) => `
				<tr class="text-muted">
					<td style="width:30px"></td>
					<td style="width:70px">${r.day ?? ''}</td>
					<td>${esc(r.day_title || '')}${r.day_image
						? ' <span title="Ada imej hari">🖼️</span>' : ''}</td>
					<td></td>
				</tr>`;

			// Badge sumber (Nov 2026 — arahan pemilik): gaya Bootstrap
			// TANPA custom style; dipaparkan di KANAN card-header.
			//   Overwrite aktif → badge-danger "Overwrite"
			//   Waris (mengikut aras sumber) → badge-primary "Inherit …"
			const srcBadge = () => st.overwrite && st.own.length
				? '<span class="es-badge" data-theme="red">Overwrite</span>'
				: `<span class="es-badge" data-theme="blue">${esc(st.source === 'travel_date'
					? 'Inherit Travel Date' : st.source === 'package_offer'
					? 'Inherit Offer' : 'Inherit')}</span>`;

			// Body kad: amaran + jadual (switch & butang aksi DALAM TFOOT —
			// table-footer jadual, auto selari kolum; card-footer DIBUANG —
			// arahan pemilik Nov 2026). cfg.showSource (halaman travel
			// date): caption sumber di bawah jadual — "N hari · asas
			// itinerary daripada Trip" / "senarai sendiri (overwrite)".
			const bodyInner = () => {
				const editing = st.overwrite;
				const rows = editing ? st.own : st.effective;
				// Label aras sumber (factorized — ikut badge srcBadge):
				// trip/travel_date/package_offer → nama paparan.
				const srcLabel = () => st.source === 'travel_date' ? 'Travel Date'
					: st.source === 'package_offer' ? 'Package Offer' : 'Trip';
				const srcCaption = cfg.showSource
					? `<p class="text-muted text-small mt-2 mb-0">${rows.length} hari · ${
						editing ? 'senarai sendiri (overwrite)'
						: `asas itinerary daripada ${esc(srcLabel())}`}</p>`
					: '';
				return `
					${editing && !st.own.length
						? `<p class="text-ink-yellow-7 small mb-2">⚠️ Switch aktif tetapi tiada baris —
							warisan ${esc(cfg.parentLabel)} masih diguna. Klik "${esc(copyLabel())}"
							untuk pra-isi.</p>` : ''}
					<div class="table-responsive">
					<table class="table table-sm mb-0">
						<thead><tr><th style="width:30px"></th><th style="width:70px">Day</th><th>Day Title</th><th></th></tr></thead>
						<tbody>${rows.map(editing ? editRow : prevRow).join('')
							|| `<tr><td colspan="4" class="text-muted small">Tiada baris${editing
								? ` — klik "${esc(copyLabel())}" untuk pra-isi daripada ${esc(cfg.parentLabel)}.`
								: ` pada ${esc(cfg.parentLabel)}.`}</td></tr>`}</tbody>
						<tfoot><tr><td colspan="4">${footerInner()}</td></tr></tfoot>
					</table></div>${srcCaption}`;
			};

			// TFOOT jadual (dipanggil bodyInner): switch Overwrite (kiri) +
			// butang aksi (kanan, ml-auto). "Salin" & "+ Hari" hanya bila
			// overwrite AKTIF; "Simpan Itinerary" SENTIASA dipapar (matikan
			// switch → simpan = kembali ke warisan). Dahulu card-footer —
			// DIBUANG, kandungan pindah ke tfoot (arahan pemilik Nov 2026).
			const footerInner = () => {
				const editing = st.overwrite;
				return `
					<div class="d-flex flex-wrap align-items-center gap-2">
						<div class="custom-control custom-switch">
							<input type="checkbox" class="custom-control-input" id="tm-itin-ov-sw"
								${st.overwrite ? 'checked' : ''}>
							<label class="custom-control-label" for="tm-itin-ov-sw">Overwrite —
								guna senarai ini mengatasi ${esc(cfg.parentLabel)}</label>
						</div>
						<div class="d-flex flex-wrap align-items-center gap-2 ml-auto">
							${editing ? `
							<button class="btn btn-outline btn-outline-primary btn-sm" id="tm-itin-ov-copy">📋 ${esc(copyLabel())}</button>
							<button class="btn btn-outline btn-outline-primary btn-sm" id="tm-itin-ov-addfrom"
								title="Pilih baris daripada ${esc(copyLabel().replace('Salin dari ', ''))} untuk ditambah sebagai hari baharu">➕ Add from…</button>
							<button class="btn btn-outline btn-outline-primary btn-sm" id="tm-itin-ov-add">+ Hari</button>`
								: '<span class="text-muted small">Aktifkan switch untuk edit senarai sendiri.</span>'}
							<button class="btn btn-primary btn-sm" id="tm-itin-ov-save">💾 Simpan Itinerary</button>
						</div>
					</div>`;
			};

			const render = ($root) => {
				if (!$root || !$root.length) return;
				// Body (jadual + tfoot aksi + caption) di-render semula setiap
				// kali state berubah; badge & kiraan hari hidup dalam
				// card-header (mod plain tiada header — rujukan jadi no-op).
				// Card-footer DIBUANG (aksi dalam tfoot — Nov 2026).
				const $card = $root.closest('.card');
				const $scope = $card.length ? $card : $root.closest(ROOT);
				$root.html(bodyInner());
				// Drag-to-reorder hari (edit mode sahaja — preview statik).
				// NOTE: `editing` TIADA dalam scope render() (hanya dalam
				// bodyInner/footerInner) — guna st.overwrite; rujukan `editing`
				// di sini dulu lempar ReferenceError & matikan seluruh render
				// (tab Itinerary kosong — bug ditemui Nov 2026).
				if (st.overwrite) wireItinSortable($root.find('tbody'), st.own,
					() => render($root));
				$scope.find('#tm-itin-ov-count')
					.text((st.overwrite ? st.own.length : st.effective.length) + ' hari');
				$scope.find('#tm-itin-ov-badge').html(srcBadge());
				$scope.find('#tm-itin-ov-sw').on('change', function () {
					st.overwrite = $(this).is(':checked');
					render($root);
				});
				// Pra-isi baris sendiri daripada rantaian INDUK (Salin —
				// Nov 2026) + auto-tick. Sumber = st.parent (TD → Trip;
				// offer → TD efektif/Trip) — BUKAN st.effective (yang sudah
				// termasuk baris sendiri bila overwrite aktif).
				$scope.find('#tm-itin-ov-copy').on('click', () => {
					st.own = st.parent.map((r) => ({
						day: r.day, day_title: r.day_title,
						destination_point: r.destination_point, meals: r.meals,
						day_image: r.day_image || '', description: r.description || '',
					}));
					st.overwrite = true;
					render($root);
				});
				// ➕ Add from… — modal PILIH baris daripada rantaian induk;
				// dipilih → DITAMBAH sebagai baris baharu (bukan replace).
				// Nombor hari disusun semula berurutan selepas tambah.
				$scope.find('#tm-itin-ov-addfrom').on('click', () => {
					if (!st.parent.length) {
						frappe.msgprint(`Tiada itinerary pada sumber (${esc(copyLabel()
							.replace('Salin dari ', ''))}) untuk ditambah.`);
						return;
					}
					// Checkbox DIBUNGKUS dalam <label> (implicit labeling —
					// TIADA id/for). Id global (tm-itin-af-N) dulu BERLANGGAR
					// antara dialog (frappe.ui.Dialog kekal dalam DOM selepas
					// hide; SPA session) → klik label toggle checkbox dialog
					// lama yang tersembunyi → baris "tak boleh add" (yang tak
					// berlanggar je yang berjaya — bug Nov 2026).
					const listHtml = st.parent.map((r, i) => `
						<label class="custom-control custom-checkbox mb-1">
							<input type="checkbox" class="custom-control-input" data-i="${i}">
							<span class="custom-control-label">
								<strong class="text-muted">Day ${esc(r.day ?? '')}</strong>
								${esc(r.day_title || '')}
								${r.destination_point ? `<span class="text-muted text-small">· ${esc(r.destination_point)}</span>` : ''}
							</span>
						</label>`).join('');
					const daf = new frappe.ui.Dialog({
						title: '➕ Add from ' + copyLabel().replace('Salin dari ', '')
							+ ' — pilih hari untuk ditambah',
						fields: [{
							fieldname: 'pick', fieldtype: 'HTML',
							options: `<div style="max-height:320px;overflow:auto">${listHtml}</div>`,
						}],
						primary_action_label: 'Tambah Dipilih',
						primary_action: () => {
							const picked = daf.$body.find('input:checked')
								.map(function () { return st.parent[$(this).data('i')]; })
								.get().filter(Boolean);
							daf.hide();
							if (!picked.length) return;
							st.own.push(...picked.map((r) => ({
								day: 0, day_title: r.day_title || '',
								destination_point: r.destination_point || '',
								meals: r.meals || '', day_image: r.day_image || '',
								description: r.description || '',
							})));
							st.own.forEach((r, i) => { r.day = i + 1; });
							st.overwrite = true;
							render($root);
						},
					});
					daf.show();
				});
				// Tambah/sunting hari — borang penuh dalam modal (senarai kekal
				// ringkas: Day + Day Title sahaja).
				$scope.find('#tm-itin-ov-add').on('click', () => {
					const row = { day: st.own.length + 1,
						day_title: '', destination_point: '', meals: '',
						description: '', day_image: '', _is_new: true };
					itineraryDayDialog(row, () => { st.own.push(row); render($root); });
				});
				$scope.find('.tm-itin-ov-edit').on('click', function () {
					const row = st.own[$(this).data('i')];
					if (row) itineraryDayDialog(row, () => render($root));
				});
				$scope.find('.tm-itin-ov-del').on('click', function () {
					st.own.splice($(this).data('i'), 1);
					// Nombor hari kekal berurutan selepas buang baris.
					st.own.forEach((r, i) => { r.day = i + 1; });
					render($root);
				});
				$scope.find('#tm-itin-ov-save').on('click', async function () {
					const $btn = $(this).prop('disabled', true);
					try {
						await api('save_itinerary', {
							parenttype: cfg.parenttype, name: cfg.name,
							overwrite_itinerary: st.overwrite ? 1 : 0,
							itinerary: JSON.stringify(st.own),
						});
						frappe.show_alert({ message: 'Itinerary disimpan', indicator: 'green' });
						if (cfg.onSaved) cfg.onSaved();
					} catch (e) { /* frappe already shows it */ }
					$btn.prop('disabled', false);
				});
				// Chevron collapsible — ikut keadaan .collapse (tutup ▾ /
				// buka ▴). off().on() elok duplikasi selepas render semula.
				if (cfg.collapsible) {
					$scope.find('#tm-itin-ov-body')
						.off('shown.bs.collapse hidden.bs.collapse')
						.on('shown.bs.collapse', () => $scope.find('#tm-itin-ov-chev').text('▴'))
						.on('hidden.bs.collapse', () => $scope.find('#tm-itin-ov-chev').text('▾'));
				}
			};

			const plainHtml = () => `<div class="tm-itin-ov">${card(12,
				`🗓️ ITINERARY <span id="tm-itin-ov-count" class="text-muted"></span>
				<span id="tm-itin-ov-badge" class="ml-auto">${srcBadge()}</span>`,
				bodyInner())}</div>`;

			// Variant COLLAPSIBLE (Nov 2026 — arahan pemilik, halaman travel
			// date): header kad jadi toggle Bootstrap .collapse — body
			// TERSEMBUNYI secara lalai (tiada .show); klik header untuk buka/
			// tutup. Badge sumber & kiraan hari kekal di header. (card-footer
			// dibuang — aksi dalam tfoot jadual.)
			const collapsibleHtml = () => `<div class="tm-itin-ov">
				<div class="card mb-3">
					<div class="card-header d-flex flex-wrap align-items-center gap-2"
						id="tm-itin-ov-head" style="cursor:pointer"
						data-toggle="collapse" data-target="#tm-itin-ov-body"
						aria-expanded="false" aria-controls="tm-itin-ov-body">
						🗓️ ITINERARY <span id="tm-itin-ov-count" class="text-muted"></span>
						<span class="ml-auto d-flex align-items-center gap-2">
							<span id="tm-itin-ov-badge">${srcBadge()}</span>
							<span id="tm-itin-ov-chev">▾</span>
						</span>
					</div>
					<div id="tm-itin-ov-body" class="collapse">
						<div class="card-body">${bodyInner()}</div>
					</div>
				</div></div>`;

			// Variant PLAIN (Nov 2026 — arahan pemilik, tab halaman travel
			// date): TIADA card-header, TIADA kelas .card/.card-body (pane
			// tab delimit kandungan); aksi dalam tfoot jadual.
			const plainNoHeaderHtml = () => `<div class="tm-itin-ov">
				<div class="tm-itin-ov-body">${bodyInner()}</div></div>`;

			return {
				html: () => cfg.plain ? plainNoHeaderHtml()
					: cfg.collapsible ? collapsibleHtml() : plainHtml(),
				// Kad ini sentiasa di-render ke dalam $body (satu kad per
				// halaman) — cari root .tm-itin-ov secara global; mod plain
				// guna penanda .tm-itin-ov-body (kelas .card-body tiada).
				wire: () => render($body.find(
					ROOT + ' .card-body, ' + ROOT + ' .tm-itin-ov-body').first()),
			};
		};

		// ── PANEL INFO KONGSI (dipakai berulang di semua directory yang
		// berkaitan — Nov 2026) ──
		// tripInfoCardHtml(info, trip): maklumat asas TRIP sahaja —
		// trip / date / package directory. Susun atur (Nov 2026, grid
		// Bootstrap, arahan pemilik):
		//   baris 1 = Trip Name (h2 UPPERCASE 1.25rem, col-12 DALAM grid)
		//   baris 2 = kolum 1 (telefon 8/12 · ≥md 10/12): baris Trip ID/
		//             Status/Published/Featured (col-6 col-md-3 x4) · baris
		//             Organizer (9/12) + Created (col-6 col-md-3)  |  kolum 2
		//             (telefon 4/12 · ≥md 2/12): Type 12/12 — ICON BESAR
		//             atas + caption (Cruise/Tour) baris baru, tengah.
		//   Grid ber-gutter BIASA (TIADA no-gutters) + semua field tight
		//   (tiada py-1/px-2) — jarak diurus gutter; selari kad CONTENT
		//   tab Website (arahan pemilik Nov 2026).
		// `info` = rekod trip (get_trips_list ATAU payload.trip); kosong → ''.
		// FOOTER DIREKTORI = SATU FAKTOR fungsi ini (arahan pemilik):
		// .card-footer Details | Website | Sales dibina DI DALAM — setiap
		// halaman yang papar kad TRIP INFORMATION automatik dapat navigasi
		// direktori di kaki kad (handler delegated di shell). Website kini
		// ke halaman manage kandungan DALAM travel-manager (bukan borang
		// Trip) — pengguna tak perlu akses doctype terus.
		// [Nov 2026] BUTANG RESPON KEPADA DIREKTORI AKTIF — ditentukan
		// daripada URL semasa (bukan parameter pemanggil), parse kata kunci
		// shell selari handle_route: segmen selepas trip/<TRIP>.
		//   (tiada) | 'website' | 'sales' → footer DIPAPAR; butang halaman
		//     semasa di-disable (lokasi pengguna)
		//   sub-direktori lain ('date', 'pkg', …) → footer DISEMBUNYIKAN.
		// Butang footer = `btn` SAHAJA (tiada btn-default) dan card-footer
		// ber-p-0 — btn-group melekat rapat ke tepi kad (arahan pemilik).
		// [Nov 2026] Kad BOLEH COLLAPSE — klik header (caret ▸/▾ di kanan)
		// buka/tutup body + footer. Handler delegated di bawah (sekali
		// sahaja — hidup pada semua halaman & selepas re-render); state
		// kekal dalam closure (reset bila desk di-reload). Corak idiom
		// kad RATE (data-target + tm-collapse-caret).
		let tmTripInfoCollapsed = false;
		const tripInfoCardHtml = (info, trip) => {
			if (!info) return '';
			const typeIcon = info.is_a_cruise_trip ? '🚢' : '⛰️';
			const typeText = info.is_a_cruise_trip ? 'Cruise' : 'Tour';
			const route = frappe.get_route() || [];
			const iTrip = route.indexOf('trip');
			const sub = (iTrip !== -1 && route[iTrip + 1]) ? route[iTrip + 2] : null;
			const showFooter = !sub || ['website', 'sales'].includes(sub);
			const dirActive = (sub === 'website' || sub === 'sales') ? sub : 'detail';
			const dirBtn = (dir, label, tip) => `
				<button type="button" class="btn btn-sm flex-fill tm-dir-${dir}"
					data-trip="${esc(trip)}" ${dirActive === dir
						? 'disabled title="Halaman semasa"' : `title="${tip}"`}>${label}</button>`;
			const footerHtml = !showFooter ? '' : `
				<div class="btn-group w-100" role="group" aria-label="Trip directory">
					${dirBtn('detail', '📄 Details', 'Trip directory')}
					${dirBtn('website', '🌐 Website', 'Kandungan website trip')}
					${dirBtn('sales', '💰 Sales', 'Senarai booking trip ini')}
				</div>`;
			const headerTitle = `
				<span class="tm-trip-info-toggle pointer d-flex align-items-center w-100"
					data-target="tm-trip-info-body"
					title="Klik untuk buka/tutup panel">🧭 TRIP INFORMATION
					<span class="tm-collapse-caret ml-auto text-muted"
						aria-hidden="true">${tmTripInfoCollapsed ? '▸' : '▾'}</span>
				</span>`;
			return card(12, headerTitle, `
				<div id="tm-trip-info-body"
					class="tm-trip-info-body${tmTripInfoCollapsed ? ' d-none' : ''}">
				<div class="row">
					<div class="col-12">
						<h2 class="text-uppercase text-truncate mb-0"
							style="font-size:1.25rem;line-height:1.2"
							title="${esc(info.trip_name || trip)}">${esc(info.trip_name || trip)}</h2>
					</div>
					<div class="col-8 col-md-10 min-w-0">
						<div class="row">
							${field('Trip ID', `<span class="text-monospace"><strong>${esc(trip)}</strong></span>`, 'col-6 col-md-3', true)}
							${field('Status', badge(info.status, DEP_COLOR[info.status] || C.gray), 'col-6 col-md-3', true)}
							${field('Published', info.published ? '✅ Yes' : '— No', 'col-6 col-md-3', true)}
							${field('Featured', info.featured ? '✅ Yes' : '— No', 'col-6 col-md-3', true)}
						</div>
						<div class="row">
							${field('Organizer', esc(info.trip_organizer || '—'), 'col-12 col-md-9', true)}
							${field('Created', esc(webFmtDate(info.creation)), 'col-12 col-md-3', true)}
						</div>
					</div>
					<!-- Telefon (v10): lajur Type 4/12 (bukan 2/12) supaya ikon
					     + kapsyen tidak pecah huruf demi huruf; ≥md kekal 2/12. -->
					<div class="col-4 col-md-2 d-flex align-items-center justify-content-center text-center">
						${field('Type', `
							<div aria-hidden="true" style="font-size:2.5rem;line-height:1.1">${typeIcon}</div>
							<div class="font-weight-bold text-uppercase text-nowrap">${typeText}</div>`, 'col-12', true)}
					</div>
				</div>
				</div>`, footerHtml, tmTripInfoCollapsed ? 'p-0 d-none' : 'p-0');
		};
		// Toggle collapse kad TRIP INFORMATION — delegated pada $body supaya
		// sentiasa hidup (semua halaman directory/website/sales/date/pkg,
		// kekal selepas setiap $body.html() re-render).
		$body.on('click', '.tm-trip-info-toggle', function () {
			tmTripInfoCollapsed = !tmTripInfoCollapsed;
			$(this).closest('.card').find('.tm-trip-info-body, .card-footer')
				.toggleClass('d-none', tmTripInfoCollapsed);
			$(this).find('.tm-collapse-caret')
				.text(tmTripInfoCollapsed ? '▸' : '▾');
		});
		// tmDurTxt(date) — teks durasi "N Hari · M Malam" (Nov 2026): nilai
		// tersimpan Travel Date; rekod lama belum disave → kiraan klien
		// daripada tarikh (formula TGD: nights = beza, days = nights + 1).
		// '' bila tiada sumber (tiada nilai & tiada tarikh lengkap).
		const tmDurTxt = (date) => {
			if (!date) return '';
			let days = date.total_days || 0;
			let nights = date.total_nights || 0;
			if ((!days || !nights)
					&& date.departure_date && date.return_date) {
				nights = moment(String(date.return_date).slice(0, 10),
					'YYYY-MM-DD', 'en').diff(moment(String(date.departure_date)
						.slice(0, 10), 'YYYY-MM-DD', 'en'), 'days');
				days = nights + 1;
			}
			return (days || nights)
				? `${days || '—'} Hari · ${nights ?? '—'} Malam` : '';
		};
		// groupInfoCardHtml(date, withActions, extraInner): maklumat GROUP
		// DATE — dipaparkan pada date directory (butang Edit pada
		// card-header) dan package directory (info sahaja). `date` = dict
		// bentuk get_travel_date_detail.date; kosong → ''. `extraInner` =
		// HTML tambahan (jadual room category) — baris 4 col-12 dalam grid;
		// HANYA dipaparkan bila info kategori wujud (pemanggil yang putuskan).
		// Susun atur (arahan pemilik):
		//   baris 1: Trip Name (h4 TANPA label — UPPERCASE, font weight 400)
		//            + Departure Date (h3 TANPA label — departure → return)
		//            DALAM col-12 yang sama; kedua-dua line-height 1.3
		//            (arahan pemilik Nov 2026)
		//   baris 2: Group Date (col-md-3) · Travel Date ID (col-md-3) ·
		//            Trip Category (col-md-2, master Trip Category — Nov
		//            2026) · Closure (col-md-2, nota kecil tarikh tutup
		//            anggaran) · Status (col-md-2)
		//   baris 3 (Nov 2026): Durasi ("N Hari · M Malam", col-md-3) ·
		//            Destination (col-md-3)
		//   baris 4 (trip cruise sahaja): Sailing Date · Destination Port —
		//            col-md-6
		//   baris 4 (bila ada rooming): jadual room category — col-12
		//            (bawah skali, TANPA tajuk/collapsible — arahan pemilik
		//            Nov 2026)
		// Grid & medan ikut format kad TRIP INFORMATION (tripInfoCardHtml):
		// row ber-gutter biasa (TIADA no-gutters), field tight (TIADA
		// py-1/px-2), nilai `d-block break-words font-weight-bold` — ketebalan
		// datang daripada span field(), tanpa <strong> tambahan.
		// [BUANG Nov 2026] butang Change/Link Cruise Schedule — sambungan
		// schedule diurus dalam dialog Edit Date (Selected Cruise
		// Schedule). Semua tarikh ikut format Travel Website (webFmtDate).
		const groupInfoCardHtml = (date, withActions, extraInner) => {
			if (!date) return '';
			// Sailing hanya untuk trip cruise (is_a_cruise_trip ATAU
			// cruise_schedule dipaut) — trip darat tidak papar baris ini.
			const isCruise = !!date.is_a_cruise_trip || !!date.cruise_schedule;
			// Nota kecil tarikh tutup anggaran = departure − hari closure
			// (ikut format laman). Kosong bila tiada tarikh/hari closure.
			const estClosure = (date.departure_date && date.days_before_closure)
				? '≈ ' + moment(String(date.departure_date).slice(0, 10), 'YYYY-MM-DD', 'en')
					.subtract(date.days_before_closure, 'days').format(webDispFmt())
				: '';
			const durTxt = tmDurTxt(date);
			// Card-header: tajuk + butang Edit Date (kanan, ml-auto) bila
			// withActions — halaman tarikh sahaja. Gaya outline-primary
			// (arahan pemilik).
			const headerTitle = `🧭 GROUP INFO${withActions ? `
				<button class="btn btn-outline btn-outline-primary btn-sm ml-auto" id="tm-edit-date"
					title="Kemaskini tarikh / schedule group ini">✎ Edit Date</button>` : ''}`;
			return card(12, headerTitle, `
				<div id="tm-grp-info" class="row">
					<div class="col-12">
						<h4 class="d-block break-words mb-0"
							style="text-transform:uppercase;font-weight:400;line-height:1.3">${esc(date.trip_name || '—')}</h4>
						<h3 class="d-block break-words font-weight-bold mb-0" style="line-height:1.3">${esc(webFmtDate(date.departure_date))} → ${esc(webFmtDate(date.return_date))}</h3>
					</div>
					${field('Group Date', esc(date.travel_date_name || date.name),
						'col-12 col-md-3', true)}
					${field('Travel Date ID', esc(date.name), 'col-12 col-md-3', true)}
					${field('Trip Category', esc(date.trip_category || '—'),
						'col-12 col-md-2', true)}
					${field('Closure', `${date.days_before_closure ? date.days_before_closure + ' hari' : '—'}
						${estClosure ? `<span class="d-block text-muted text-small font-weight-normal">${esc(estClosure)}</span>` : ''}`,
						'col-12 col-md-2', true)}
					${field('Status', badge(date.status, DEP_COLOR[date.status] || C.gray),
						'col-12 col-md-2', true)}
					${field('Durasi', esc(durTxt || '—'), 'col-12 col-md-3', true)}
					${field('Destination', esc(date.destination || '—'),
						'col-12 col-md-3', true)}
					${isCruise ? field('Sailing Date',
						`${esc(webFmtDate(date.sailing_start))} → ${esc(webFmtDate(date.sailing_end))}`,
						'col-12 col-md-6', true) : ''}
					${isCruise ? field('Destination Port',
						`${esc(date.embarkation_port || '—')} → ${esc(date.disembarkation_port || '—')}`,
						'col-12 col-md-6', true) : ''}
					${extraInner ? `<div class="col-12">${extraInner}</div>` : ''}
				</div>
			`);
		};

		// ── NAV ROW ARAS TRIP — HELPER KONGSI (Nov 2026) ──
		// Navigasi "same level" #tm-trip-navrow dipaparkan SERUPA pada
		// KETIGA-TIGA halaman aras trip (dahulunya hanya trip directory):
		// trip directory · trip/<trip>/website · trip/<trip>/sales —
		// ← All Trips · ‹ Prev / kaunter / Next › · (aksi halaman) ·
		// 🗑 Delete Trip (Tour Manager/System Manager sahaja).
		// fetchTripNav(trip) — async: senarai SEMUA trip (satu panggilan)
		//   untuk prev/next + kaunter. null-tolerant (nav kosong → butang
		//   prev/next disabled, navigasi & Delete kekal berfungsi).
		// tripNavRowHtml(trip, nav, extraRight) — markup nav row;
		//   extraRight = butang khas halaman (cth. 💾 Save Website).
		// wireTripNavRow(trip, nav, counts) — pasang klik SELEPAS
		//   $body.html(); counts = {dates, offers} (directory dah muat
		//   dateList — halaman lain ambil malas semasa klik Delete).
		const fetchTripNav = async (trip) => {
			const allTrips = (await tcc('get_trips_list', { limit: 500 }))?.trips || [];
			const tripIdx = allTrips.findIndex((x) => x.name === trip);
			return {
				allTrips, tripIdx,
				prevTrip: tripIdx > 0 ? allTrips[tripIdx - 1] : null,
				nextTrip: (tripIdx >= 0 && tripIdx < allTrips.length - 1)
					? allTrips[tripIdx + 1] : null,
			};
		};
		const tripNavRowHtml = (trip, nav, extraRight) => {
			const n = nav || {};
			const prevTrip = n.prevTrip || null;
			const nextTrip = n.nextTrip || null;
			return `
				<div id="tm-trip-navrow" class="d-flex flex-wrap align-items-center gap-2 mt-5 mb-4">
					<div class="flex-fill min-w-0">
						<button class="btn btn-default btn-sm" id="tm-back-to-trips">← All Trips</button>
					</div>
					<div class="d-flex align-items-center gap-2">
						<button class="btn btn-default btn-sm" id="tm-trip-prev"
							${prevTrip ? '' : 'disabled'}
							title="${prevTrip ? esc(prevTrip.trip_name || prevTrip.name) : 'Trip pertama'}">‹ Prev</button>
						<span class="text-muted text-nowrap text-small">Trip ${(n.tripIdx ?? -1) + 1} / ${(n.allTrips || []).length}</span>
						<button class="btn btn-default btn-sm" id="tm-trip-next"
							${nextTrip ? '' : 'disabled'}
							title="${nextTrip ? esc(nextTrip.trip_name || nextTrip.name) : 'Trip terakhir'}">Next ›</button>
					</div>
					<div class="flex-fill min-w-0 text-right">
						${extraRight || ''}
						${isManager ? `
						<button class="btn btn-danger btn-sm" id="tm-delete-trip"
							title="Padam trip ini dan SEMUA maklumat berkaitan (group dates, offers, flight arrangement)">
							🗑 Delete Trip</button>` : ''}
					</div>
				</div>`;
		};
		// Dialog pengesahan pemadaman trip — kongsi ketiga-tiga halaman
		// nav row. [Dec 2026] arahan pemilik: BUANG validasi "taip nama
		// trip" — pengesahan frappe.confirm (modal popup) sahaja. Kiraan
		// tarikh/offer: pemanggil boleh bekalkan (directory dah ada
		// dateList); jika tidak, diambil malas semasa klik supaya teks
		// amaran sentiasa tepat.
		const deleteTripDialog = async (trip, counts) => {
			let nDates = counts?.dates;
			let nOffers = counts?.offers;
			if (nDates == null) {
				const rows = (await api('get_travel_dates_list', { trip, limit: 200 })
					.catch(() => null))?.dates || [];
				nDates = rows.length;
				nOffers = rows.reduce((n, x) => n + (x.packages_count || 0), 0);
			}
			frappe.confirm(
				`Padam Trip <strong>${esc(trip)}</strong> beserta SEMUA maklumat
					berkaitan?<br>
					<span class="text-muted text-small">Akan dipadam selama-lamanya:
					${nDates} travel date(s), ${nOffers} offer(s) beserta harga &
					komponen, flight arrangement trip dan rekod Trip itu sendiri.</span><br>
					<b>Tindakan ini tidak boleh dibatalkan.</b>
					<br><small class="text-muted">Booking aktif akan MENYEKAT pemadaman.</small>`,
				() => {
					api('delete_trip_archive', { trip }).then((res) => {
						frappe.show_alert({
							message: `Trip ${trip} dipadam (${res.deleted.travel_dates} tarikh, `
								+ `${res.deleted.offers} offers)`,
							indicator: 'red',
						});
						frappe.set_route('travel-manager', 'trip');
					}).catch(() => { /* frappe already shows it */ });
				});
		};
		const wireTripNavRow = (trip, nav, counts) => {
			$body.find('#tm-back-to-trips').on('click', () =>
				frappe.set_route('travel-manager'));
			if (nav?.prevTrip) $body.find('#tm-trip-prev').on('click', () =>
				frappe.set_route('travel-manager', 'trip', nav.prevTrip.name));
			if (nav?.nextTrip) $body.find('#tm-trip-next').on('click', () =>
				frappe.set_route('travel-manager', 'trip', nav.nextTrip.name));
			$body.find('#tm-delete-trip').on('click', () => deleteTripDialog(trip, counts));
		};
