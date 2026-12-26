// travel_booking/module_admin_portal/page/travel_manager/tm_definitions.js
// CONFIGURATION › DEFINITIONS — ENJIN DIREKTORI MASTER GENERIK
// (routes 'price-categories', 'trip-destinations', 'flight-airlines',
//  'flight-airports')
//
// [v12 Dec 2026] Menu Configuration > Definitions: EMPAT master produk
// diurus melalui SATU enjin generik (senarai + dialog tambah/sunting +
// padam) yang di-parameterkan konfigurasi kolom/medan — backend SATU
// endpoint ber-senarai putih (config_admin.list_master / save_master /
// delete_master, gateway `cfg` kongsi tm_shared):
//   • price-categories   → Trip Price Category (kabin/rooming types)
//   • trip-destinations  → Trip Destination Point
//   • flight-airlines    → Flight Airline
//   • flight-airports    → Flight Airport
//
// DOKTRIN: dialog hanya medan senarai putih (teks/link/check/int) —
// Attach Image & medan CMS diurus borang doctype standard. Tulis =
// Tour Manager / System Manager (server menguatkuasa; butang tulis
// disembunyikan untuk yang lain).
//
// Di-include ke dalam scope IIFE page oleh render_include (concatenation)
// — kongsi closure dengan fail seksyen lain.

	/* ══════════════════════════════════════════════════════════════════════
	   SEKSYEN: DEFINITIONS — ENJIN MASTER GENERIK (tm_definitions.js)
	   ══════════════════════════════════════════════════════════════════════ */

	// Definisi konfigurasi 4 master — kolom = {field, label, cls?, type?}.
	// type 'badge' = check boolean dipaparkan badge Aktif/Tidak.
	const DEFN_CONFIGS = {
		'price-categories': {
			master: 'Trip Price Category', icon: '🛏️',
			title: 'Manage Price Category',
			note: 'Kategori rooming/cabin (Trip Price Category) — dipakai pakej & rooming.',
			columns: [
				{ field: 'category_name', label: 'Kategori' },
				{ field: 'category_code', label: 'Kod' },
				{ field: 'category_group', label: 'Group' },
				{ field: 'price_category', label: 'Price Category' },
				{ field: 'capacity', label: 'Kapasiti', cls: 'text-center', type: 'int' },
				{ field: 'max_capacity', label: 'Max', cls: 'text-center', type: 'int' },
			],
			dialogFields: [
				{ field: 'category_name', label: 'Nama kategori', reqd: true },
				{ field: 'category_code', label: 'Kod' },
				{ field: 'category_group', label: 'Group', type: 'select',
					options: ['Cabin', 'Suite', 'Villa', 'Room', 'Addon'] },
				{ field: 'price_category', label: 'Price Category', type: 'select',
					options: ['Cruise', 'Tour', 'Hotel', 'Transport', 'Meal', 'Flight'] },
				{ field: 'capacity', label: 'Kapasiti', type: 'int' },
				{ field: 'max_capacity', label: 'Kapasiti maksimum', type: 'int' },
				{ field: 'description', label: 'Penerangan', type: 'textarea' },
			],
		},
		'trip-destinations': {
			master: 'Trip Destination Point', icon: '📍',
			title: 'Manage Trip Destinations',
			note: 'Destinasi laluan trip (Trip Destination Point) — pilihan itinerary.',
			columns: [
				{ field: 'destination_name', label: 'Destinasi' },
				{ field: 'destination_name_view', label: 'Nama Paparan' },
				{ field: 'destination_country', label: 'Negara' },
			],
			dialogFields: [
				{ field: 'destination_name', label: 'Nama destinasi', reqd: true },
				{ field: 'destination_name_view', label: 'Nama paparan (laman)' },
				{ field: 'destination_country', label: 'Negara', type: 'link',
					doctype: 'Country' },
			],
		},
		'flight-airlines': {
			master: 'Flight Airline', icon: '🛫',
			title: 'Manage Flight Airlines',
			note: 'Syarikat penerbangan (Flight Airline) — pilihan doctype Flight.',
			columns: [
				{ field: 'airline_code', label: 'Kod' },
				{ field: 'airline_name', label: 'Syarikat' },
				{ field: 'airline_country_origin', label: 'Negara Asal' },
				{ field: 'enabled', label: 'Aktif', type: 'badge' },
			],
			dialogFields: [
				{ field: 'airline_code', label: 'Kod airline', reqd: true },
				{ field: 'airline_name', label: 'Nama syarikat' },
				{ field: 'airline_country_origin', label: 'Negara asal', type: 'link',
					doctype: 'Country' },
				{ field: 'enabled', label: 'Aktif', type: 'check' },
			],
		},
		'flight-airports': {
			master: 'Flight Airport', icon: '🛬',
			title: 'Manage Flight Airports',
			note: 'Lapangan terbang (Flight Airport) — pilihan doctype Flight.',
			columns: [
				{ field: 'airport_code', label: 'Kod IATA' },
				{ field: 'airport_name', label: 'Lapangan Terbang' },
				{ field: 'airport_city', label: 'Bandar' },
				{ field: 'airport_country', label: 'Negara' },
				{ field: 'currency', label: 'Mata Wang' },
				{ field: 'enable', label: 'Aktif', type: 'badge' },
			],
			dialogFields: [
				{ field: 'airport_code', label: 'Kod IATA', reqd: true },
				{ field: 'airport_name', label: 'Nama lapangan terbang' },
				{ field: 'airport_city', label: 'Bandar' },
				{ field: 'airport_country', label: 'Negara', type: 'link',
					doctype: 'Country' },
				{ field: 'currency', label: 'Mata wang', type: 'link',
					doctype: 'Currency' },
				{ field: 'enable', label: 'Aktif', type: 'check' },
			],
		},
	};

	// Medan Link dialog — calon daripada endpoint ber-senarai putih
	// (config_admin.link_options: Country/Currency sahaja; doktrin page:
	// tiada akses doctype terus). Sekali fetch & cache per doctype.
	let defnLinkOptions = {};
	const defnLinkCandidates = async (doctype) => {
		if (defnLinkOptions[doctype]) return defnLinkOptions[doctype];
		const names = await cfg('link_options', { doctype }) || [];
		defnLinkOptions[doctype] = names;
		return names;
	};

	// ── ENJIN: senarai master generik + dialog tambah/sunting ──
	const defnOpenRows = {};  // key → rows semasa (untuk dialog edit)

	const defnLoad = async (key) => {
		const conf = DEFN_CONFIGS[key];
		if (!conf) return;
		const mountId = 'tm-defn-' + key;
		$body.html(`<div id="${mountId}"></div>`);

		// Enjin fetch — carian server-side; rows kekal di closure per view.
		const viewRows = [];
		let viewTotal = 0;
		const fetch = (q) => cfg('list_master', {
			master: conf.master, search: (q || '').trim(), limit: 500,
		}).then((data) => {
			viewRows.length = 0;
			(data?.rows || []).forEach((r) => viewRows.push(r));
			viewTotal = data?.total || viewRows.length;
			defnOpenRows[key] = viewRows;
			$body.find('#' + mountId + '-count')
				.text(countPillText(viewRows.length, viewTotal));
			return viewRows;
		});
		await fetch();

		const canWrite = () =>
			frappe.user.has_role('Tour Manager')
			|| frappe.user.has_role('System Manager');

		const cellHtml = (col, r) => {
			const v = r[col.field];
			if (col.type === 'badge') {
				return v ? badge('Aktif', C.green) : badge('Tidak', C.gray);
			}
			if (col.type === 'int') return fmtNum(v);
			return esc(v || '—');
		};

		const rowHtml = (r) => `
			<tr class="tm-defn-row" data-key="${esc(key)}" data-name="${esc(r.name)}">
				${conf.columns.map((col) => `
				<td class="${col.cls || ''}">${cellHtml(col, r)}</td>`).join('')}
				<td class="text-nowrap">
					<button type="button" class="btn btn-xs btn-default tm-defn-edit"
						data-key="${esc(key)}" data-name="${esc(r.name)}">Sunting</button>
				</td>
			</tr>`;

		tmDataTable('#' + mountId, viewRows, {
			title: `${conf.icon} ${conf.title} <span class="text-muted text-small font-weight-normal">${esc(conf.note)}</span>`,
			countId: mountId + '-count',
			actions: canWrite()
				? `<button type="button" class="btn btn-xs btn-primary tm-defn-new"
					data-key="${esc(key)}">+ Tambah</button>`
				: '',
			pageSize: 25,
			pageSizeOptions: [10, 25, 50, 100],
			headers: [
				...conf.columns.map((c) =>
					typeof c === 'string' ? c : { text: c.label, cls: c.cls }),
				'',
			],
			rowHtml,
			serverSearch: (q) => fetch(q),
			persistKey: 'tm-defn-' + key + '-cols',
			searchPlaceholder: 'Search ' + conf.title.toLowerCase() + '…',
			emptyMsg: 'Tiada rekod. Klik "Tambah" untuk cipta.',
			sortable: conf.columns.map((col) => ({
				key: col.field,
				val: (r) => (col.type === 'int'
					? (r[col.field] || 0)
					: String(r[col.field] || '').toLowerCase()),
			})).concat([{ key: '_act', val: () => 0 }]),
		});

		// ── Dialog tambah/sunting (medan senarai putih sahaja) ──
		const defnDialog = async (existing) => {
			const d = new frappe.ui.Dialog({
				title: (existing
					? 'Sunting ' + conf.title
					: 'Tambah ' + conf.title),
				size: 'small',
			});
			const controls = {};
			const bodyHtml = conf.dialogFields.map((f) => {
				const val = existing ? (existing[f.field] ?? '') : '';
				if (f.type === 'select') {
					return `<div class="form-group">
						<label class="text-muted d-block">${esc(f.label)}</label>
						<select class="form-control" data-f="${f.field}">
							<option value=""></option>
							${f.options.map((op) => `<option value="${esc(op)}"
								${String(val) === op ? 'selected' : ''}>${esc(op)}</option>`).join('')}
						</select>
					</div>`;
				}
				if (f.type === 'check') {
					return `<div class="form-check my-2">
						<input type="checkbox" class="form-check-input" data-f="${f.field}"
							${val ? 'checked' : ''}>
						<label class="form-check-label">${esc(f.label)}</label>
					</div>`;
				}
				if (f.type === 'textarea') {
					return `<div class="form-group">
						<label class="text-muted d-block">${esc(f.label)}</label>
						<textarea class="form-control" rows="3" data-f="${f.field}">${esc(val)}</textarea>
					</div>`;
				}
				if (f.type === 'link') {
					return `<div class="form-group">
						<label class="text-muted d-block">${esc(f.label)}</label>
						<input class="form-control" data-f="${f.field}"
							data-link="${esc(f.doctype)}" value="${esc(val)}"
							list="tm-defn-links-${f.field}">
						<datalist id="tm-defn-links-${f.field}"></datalist>
					</div>`;
				}
				return `<div class="form-group">
					<label class="text-muted d-block">${esc(f.label)}${f.reqd
						? ' <span class="text-danger">*</span>' : ''}</label>
					<input class="form-control" data-f="${f.field}" value="${esc(val)}">
				</div>`;
			}).join('');
			d.$body.find('.modal-body').html(bodyHtml);
			// Medan link — isi datalist (Awesomplete ringkas: datalist stok).
			d.$body.find('input[data-link]').each(async function () {
				const dt = $(this).data('link');
				const names = await defnLinkCandidates(dt);
				d.$body.find(`datalist#tm-defn-links-${f2id($(this).attr('data-f'))}`)
					.html(names.map((n) => `<option value="${esc(n)}">`).join(''));
			});
			d.set_primary_action(__('Simpan'), () => {
				const values = {};
				let missing = null;
				d.$body.find('[data-f]').each(function () {
					const $el = $(this);
					const f = $el.data('f');
					if ($el.is(':checkbox')) values[f] = $el.is(':checked') ? 1 : 0;
					else values[f] = $el.val();
					const spec = conf.dialogFields.find((x) => x.field === f);
					if (spec && spec.reqd && !values[f] && missing === null) {
						missing = spec.label;
					}
				});
				if (missing) {
					frappe.msgprint(`${missing} wajib diisi.`);
					return;
				}
				cfg('save_master', {
					master: conf.master,
					name: existing ? existing.name : '',
					values,
				}).then(() => {
					d.hide();
					frappe.show_alert({
						message: existing ? 'Rekod dikemaskini.' : 'Rekod dicipta.',
						indicator: 'green',
					});
					fetch();
				});
			});
			d.show();
		};
		// helper id selamat untuk datalist (fieldname → id tanpa karakter
		// khas) — digunakan di atas.
		function f2id(s) { return String(s || '').replace(/[^a-zA-Z0-9_-]/g, ''); }

		// Handler dialog — delegated pada $body, scoped key.
		$body.find('#' + mountId)
			.on('click', '.tm-defn-new', () => defnDialog(null))
			.on('click', '.tm-defn-edit', function () {
				const name = $(this).data('name');
				const row = (defnOpenRows[key] || []).find(
					(r) => r.name === name);
				if (row) defnDialog(row);
			});
	}
	// [Nota] Padam rekod definitions tidak ditawarkan in-page pada fasa ini
	// (rekod master kerap dirujuk pakej/reservation — pengesahan rujukan
	// lebih selamat di borang doctype standard).

	// ── 4 loader dipanggil shell handle_route() ──
	async function load_price_categories() { return defnLoad('price-categories'); }
	async function load_trip_destinations() { return defnLoad('trip-destinations'); }
	async function load_flight_airlines() { return defnLoad('flight-airlines'); }
	async function load_flight_airports() { return defnLoad('flight-airports'); }
