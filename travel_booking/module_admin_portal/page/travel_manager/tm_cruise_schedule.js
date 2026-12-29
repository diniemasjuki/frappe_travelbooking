	/* ════════════════════════════════════════════════════════════════════
	   SEKSYEN: CRUISE SCHEDULE (tm_cruise_schedule.js)
	   ════════════════════════════════════════════════════════════════════
	   Urusan PENUH Trip Cruise Schedule tanpa akses borang doctype:
	     /cruise-schedule            → senarai (datatable: carian, penapis
	                                   bulan-tahun + port + status, saiz
	                                   halaman, pagination & sortable)
	     /cruise-schedule/<NAME>     → detail (info + kadar kabin +
	                                   travel date/offer dipaut, prev/next)
	   Di-include ke dalam scope IIFE page oleh render_include
	   (concatenation server-side) — semua fungsi/const di sini HIDUP
	   dalam scope page travel_manager dan boleh merujuk closure shell
	   ($body, $bc, wrapper, state, breadcrumb, isManager, dsb.) secara
	   terus.
	   API AWAM: load_cruise_schedules() + load_cruise_schedule_detail()
	   (dipanggil oleh router shell).
	   Backend: travel_booking.api.cruise_schedule_admin (csa helper).
		   Komponen: senarai = tmDataTable() kongsi susun atur SENARAI RUJUKAN
		   (v10: tajuk+pill, strip ringkasan, toolbar, kad telefon <992px /
		   jadual ≥992px, pager); detail = kad/card() stok Bootstrap + jadual
		   tmTable() dalam .table-responsive, dialog borang frappe.ui.Dialog
		   + Link control makeLink() — tiada CSS baharu.
	   ════════════════════════════════════════════════════════════════════ */

		// ── Helper & konstanta seksyen ──
		const csa = (method, args = {}) =>
			frappe.call({ method: 'travel_booking.api.cruise_schedule_admin.' + method, args, quiet: true })
				.then(r => r?.message ?? null);
		// Status = cermin pilihan field Trip Cruise Schedule.status.
		const CS_STATUSES = ['Pending Review', 'Active', 'Running', 'Sailing',
			'Full', 'Closed', 'Completed', 'Cancelled'];
		// Warna badge status — asas OPE_COLOR kongsi + status tambahan.
		const CS_COLOR = Object.assign({}, OPE_COLOR, {
			'Pending Review': C.orange, Active: C.green, Cancelled: C.red,
		});
		// Kebenaran (selari permission doctype): tulis = Manager/Operator,
		// padam = Tour Manager/System Manager sahaja (Operator tiada delete).
		const csCanWrite = isManager || frappe.user.has_role('Tour Operator');
		const csCanDelete = isManager;
		// Baris senarai terkini — rujukan handler delegated (dikemaskini
		// setiap load; handler sendiri HANYA dipasang sekali di bawah).
		// csRows ialah ARRAY SAMA yang dipegang tmDataTable, jadi patch/
		// splice tempatan (bulk) terus dibuat tanpa fetch.
		let csRows = [];
		const csSel = new Set();  // schedule dipilih (bulk edit/padam)
		let csDt = null;

		// Katalog bulk edit — cermin SCHEDULE_BULK_EDIT_FIELDS
		// (cruise_schedule_admin.py). Tarikh pelayaran & ship_code SENGAJA
		// tidak ditawarkan — mempengaruhi schedule_code/durasi/auto-status;
		// diubah melalui dialog ✏️ per baris.
		const CS_BULK_FIELDS = [
			{ key: 'status', label: 'Status', fieldtype: 'Select',
				options: CS_STATUSES },
			{ key: 'currency', label: 'Currency', fieldtype: 'Link',
				options: 'Currency' },
			{ key: 'ship_name', label: 'Ship Name', fieldtype: 'Data' },
			{ key: 'cruise_line_company', label: 'Cruise Line Company',
				fieldtype: 'Link', options: 'Trip Organizer' },
		];

		// Selaras checkbox select-all header dgn baris DIPAPAR semasa
		// (checked bila semua dipapar dipilih; indeterminate bila separa).
		const csSyncSelAll = () => {
			const boxes = $body.find('.tm-cs-sel').filter(':visible').toArray();
			const all = boxes.length > 0 && boxes.every((b) => b.checked);
			const some = boxes.some((b) => b.checked);
			$body.find('#tm-cs-selall').prop({ checked: all, indeterminate: some && !all });
		};

		// Kemas kini label/keadaan butang bulk (toolbar — kiri, corak senarai
		// rujukan: "Bulk Edit (n)" + ikon tong sampah sahaja).
		const csUpdateButtons = () => {
			const n = csSel.size;
			$body.find('#tm-cs-bulk-edit').prop('disabled', !n)
				.text(n ? `✏️ Bulk Edit (${n})` : '✏️ Bulk Edit');
			$body.find('#tm-cs-bulk-del').prop('disabled', !n)
				.text(n ? `🗑 ${n}` : '🗑');
		};

		// Pill kiraan tajuk selepas mutasi tempatan (bulk edit/padam).
		const csRefreshMeta = () => {
			$body.find('#tm-cs-count').text(csRows.length);
		};

		// Render semula jadual — tmDataTable.rerender jana semula tbody
		// (+thead) daripada csRows/csSel, kemudian selaras checkbox header.
		const renderCsTable = () => {
			csDt?.rerender();
			csSyncSelAll();
		};

		// ── Baris jadual senarai (tmDataTable rowHtml) — kolum pertama
		// checkbox pilih bulk (Dec 2026, corak senarai Trip) ──
		const csRowHtml = (s) => `
			<tr class="tm-cs-row pointer" data-name="${esc(s.name)}"
				title="Open schedule detail">
				<td class="text-center"><input type="checkbox" class="tm-cs-sel"
					data-name="${esc(s.name)}" ${csSel.has(s.name) ? 'checked' : ''}
					title="Select schedule for bulk edit/delete"/></td>
				<td>
					<div class="font-weight-bold text-monospace">${esc(s.schedule_code || s.name)}</div>
					<div class="text-muted text-small">${esc(s.trip_code || s.name)}</div>
				</td>
				<td>
					<div class="font-weight-bold">${esc(s.ship_code || '—')}</div>
					<div class="text-muted text-small">${esc(s.ship_name || '')}</div>
				</td>
				<td class="text-nowrap">${esc(webFmtDate(s.sail_start))} → ${esc(webFmtDate(s.sail_end))}</td>
				<td class="text-nowrap text-muted">${s.total_days || 0}D / ${s.total_nights || 0}N</td>
				<td class="text-nowrap">${esc(s.port_start || '—')} → ${esc(s.port_end || '—')}</td>
				<td>${badge(s.status || '—', CS_COLOR[s.status] || C.gray)}</td>
				<td class="text-center"><strong>${s.cabin_count || 0}</strong>${s.min_price != null
					? `<div class="text-muted text-small">from ${esc(fmtNum(s.min_price))}</div>` : ''}</td>
				<td class="text-center"><strong>${s.dates_count || 0}</strong>
					<div class="text-muted text-small">${s.offers_count || 0} offer</div></td>
				<td class="text-nowrap text-right">
					${csCanWrite ? `<button type="button" class="btn btn-xs btn-default tm-cs-edit"
						data-name="${esc(s.name)}" title="Edit schedule">✏️</button>` : ''}
					${csCanDelete ? `<button type="button" class="btn btn-xs btn-danger tm-cs-del"
						data-name="${esc(s.name)}" title="Delete schedule">🗑</button>` : ''}
				</td>
			</tr>`;

		// ── Handler delegated (SEKALI sahaja — baris jadual dirender semula
		// oleh pagination/sort tmDataTable, jadi delegasi pada $body) ──
		$body.on('click', '.tm-cs-row', function (e) {
			// Klik butang aksi (✏️/🗑) & checkbox pilih BUKAN navigasi baris.
			if ($(e.target).closest('button, input[type="checkbox"]').length) return;
			const name = $(this).data('name');
			if (name) frappe.set_route('travel-manager', 'cruise-schedule', name);
		});
		// Checkbox baris — kemas kini Set pilihan + butang bulk.
		$body.on('change', '.tm-cs-sel', function () {
			const name = $(this).data('name');
			if (this.checked) csSel.add(name); else csSel.delete(name);
			csSyncSelAll(); csUpdateButtons();
		});
		// Select-all header — meliputi baris DIPAPAR semasa sahaja
		// (carian/penapis/pagination dihormati).
		$body.on('click', '#tm-cs-selall', function () {
			const checked = this.checked;
			$body.find('.tm-cs-sel').filter(':visible').each(function () {
				this.checked = checked;
				const name = $(this).data('name');
				if (checked) csSel.add(name); else csSel.delete(name);
			});
			csUpdateButtons();
		});
		// Re-sync header checkbox selepas re-render dalaman tmDataTable
		// (carian/penapis/sort/pagination — event bubble ke $body).
		$body.on('click input change',
			'#tm-cs-dt .tblk-pager .page-link[data-page], #tm-cs-dt th.tblk-sort[data-key], #tm-cs-dt .tblk-size, #tm-cs-dt .tblk-search, #tm-cs-dt .tblk-mf',
			() => setTimeout(csSyncSelAll, 0));
		// Butang bulk (toolbar atas) — label/keadaan dikemas kini
		// csUpdateButtons().
		$body.on('click', '#tm-cs-bulk-edit', () => { if (csSel.size) cs_bulk_edit_dialog(); });
		$body.on('click', '#tm-cs-bulk-del', () => { if (csSel.size) cs_bulk_delete_dialog(); });
		$body.on('click', '.tm-cs-edit', function (e) {
			e.stopPropagation();
			const row = csRows.find((r) => r.name === $(this).data('name'));
			if (row) cruise_schedule_dialog(row, () => load_cruise_schedules());
		});
		$body.on('click', '.tm-cs-del', function (e) {
			e.stopPropagation();
			const name = $(this).data('name');
			const row = csRows.find((r) => r.name === name);
			cs_delete_dialog(name, row?.schedule_code || name,
				() => load_cruise_schedules());
		});

		// ══════════════ CRUISE SCHEDULE (senarai) ══════════════
		async function load_cruise_schedules() {
			breadcrumb([
				{ label: 'Travel Manager', route: ['travel-manager'] },
				{ label: 'Trip', route: ['travel-manager', 'trip'] },
				{ label: 'Cruise Schedule' },
			]);
			$body.html(loading());
			await webFmtLoad();

			const data = await csa('get_cruise_schedules', { limit: 500 });
			csRows = data?.schedules || [];
			const rows = csRows;
			csSel.clear();
			csDt = null;

			// v10: susun atur SENARAI RUJUKAN (senarai booking) — tajuk + pill
			// kiraan + butang utama, strip ringkasan, toolbar, kad telefon /
			// jadual desktop, pager; tiada kad pembungkus.
			$body.html(`<div id="tm-cs-dt"></div>`);

			// Jadual interaktif kongsi: carian + penapis (bulan-tahun, port
			// mula/pulang, status) + sortable + pagination. Kad telefon =
			// kad generik (kelas .pointer/.tm-cs-row + data-name <tr> dibawa
			// ke kad — handler delegated kekal berfungsi; sel checkbox =
			// kotak pilih kanan atas kad).
			csDt = tmDataTable('#tm-cs-dt', rows, {
				title: '🚢 Cruise Schedules',
				countId: 'tm-cs-count',
				persistKey: 'tm-cs-cols',
				actions: csCanWrite ? `
					<button type="button" class="btn btn-default btn-sm" id="tm-cs-new">+ New Schedule</button>` : '',
				// Butang bulk — KIRI toolbar (corak senarai Trip / Travel Dates).
				toolbarLeft: (csCanWrite || csCanDelete) ? `
					<div class="btn-group" role="group" aria-label="Bulk actions">
						${csCanWrite ? `<button type="button"
							class="btn btn-default btn-xs" id="tm-cs-bulk-edit"
							disabled>✏️ Bulk Edit</button>` : ''}
						${csCanDelete ? `<button type="button"
							class="btn btn-default btn-xs" id="tm-cs-bulk-del" disabled
							title="Delete selected schedules">🗑</button>` : ''}
					</div>` : '',
				summary: () => {
					const today = frappe.datetime.get_today();
					return summaryStrip([
						{ label: 'Schedule', value: rows.length },
						{ label: 'Active',
							value: rows.filter((r) => r.status === 'Active').length, tone: C.green },
						{ label: 'Upcoming Sailings',
							value: rows.filter((r) => String(r.sail_end || '') >= today).length, tone: C.blue },
					]);
				},
				headers: [
					// EXT {raw} — HTML mentah (checkbox select-all header).
					{ raw: `<input type="checkbox" id="tm-cs-selall"
						title="Select all displayed schedules"/>` },
					'Schedule', 'Ship', 'Sailing', 'Dur.', 'Ports',
					'Status', 'Cabins', 'Linked', '',
				],
				rowHtml: csRowHtml,
				searchIn: (r) => [r.name, r.schedule_code, r.ship_code,
					r.ship_name, r.trip_code, r.trip_name_cruise_company,
					r.port_start, r.port_end, r.status].join(' '),
				searchPlaceholder: 'Search ship / code / port…',
				emptyMsg: 'No cruise schedules yet. Click "+ New Schedule" to create one.',
				filters: [
					{ key: 'ym', label: 'Month (YYYY-MM)',
						of: (r) => String(r.sail_start || '').slice(0, 7) || '—' },
					{ key: 'port_start', label: 'Start port',
						of: (r) => r.port_start || '—' },
					{ key: 'port_end', label: 'Return port',
						of: (r) => r.port_end || '—' },
					{ key: 'status', label: 'Status', of: (r) => r.status || '—' },
				],
				sortable: [
					null,
					{ key: 'code', val: (r) => r.schedule_code || r.name || '' },
					{ key: 'ship', val: (r) => r.ship_code || '' },
					{ key: 'sail', val: (r) => String(r.sail_start || '') },
					{ key: 'days', val: (r) => r.total_days || 0 },
					null,
					{ key: 'status', val: (r) => r.status || '' },
					{ key: 'cabins', val: (r) => r.cabin_count || 0 },
					{ key: 'linked', val: (r) => r.dates_count || 0 },
					null,
				],
				sortVal: (r) => String(r.sail_start || ''),
				pageSize: 10,
			});
			csUpdateButtons();
			csSyncSelAll();

			$body.find('#tm-cs-new').on('click', () =>
				cruise_schedule_dialog(null, (res) =>
					// Cipta berjaya → terus ke halaman detail schedule baharu
					// (kadar kabin dikemas kini dari sana).
					frappe.set_route('travel-manager', 'cruise-schedule', res.name)));
		}

		// ══════════════ CRUISE SCHEDULE (detail) ══════════════
		async function load_cruise_schedule_detail(name) {
			breadcrumb([
				{ label: 'Travel Manager', route: ['travel-manager'] },
				{ label: 'Trip', route: ['travel-manager', 'trip'] },
				{ label: 'Cruise Schedule', route: ['travel-manager', 'cruise-schedule'] },
				{ label: name },
			]);
			$body.html(loading());
			await webFmtLoad();

			let detail = null, listData = null;
			try {
				[detail, listData] = await Promise.all([
					csa('get_cruise_schedule_detail', { schedule: name }),
					// Senarai penuh untuk nav prev/next (null-tolerant).
					csa('get_cruise_schedules', { limit: 500 }).catch(() => null),
				]);
			} catch (e) { /* frappe already shows it */ }
			const s = detail?.schedule;
			if (!s) {
				frappe.show_alert({ message: `Schedule ${name} not found`,
					indicator: 'red' });
				frappe.set_route('travel-manager', 'cruise-schedule');
				return;
			}
			const code = s.schedule_code || name;
			breadcrumb([
				{ label: 'Travel Manager', route: ['travel-manager'] },
				{ label: 'Trip', route: ['travel-manager', 'trip'] },
				{ label: 'Cruise Schedule', route: ['travel-manager', 'cruise-schedule'] },
				{ label: code },
			]);

			// Nav prev/next — susunan sama seperti senarai (sail_start desc).
			const list = listData?.schedules || [];
			const idx = list.findIndex((x) => x.name === name);
			const prev = idx > 0 ? list[idx - 1] : null;
			const next = (idx >= 0 && idx < list.length - 1) ? list[idx + 1] : null;
			const navRow = `
				<div id="tm-cs-navrow" class="d-flex flex-wrap align-items-center gap-2 mt-5 mb-4">
					<div class="flex-fill min-w-0">
						<button type="button" class="btn btn-default btn-sm" id="tm-cs-back">← All Schedules</button>
					</div>
					<div class="d-flex align-items-center gap-2">
						<button type="button" class="btn btn-default btn-sm" id="tm-cs-prev"
							${prev ? '' : 'disabled'}
							title="${prev ? esc(prev.schedule_code || prev.name) : 'First schedule'}">‹ Prev</button>
						<span class="text-muted text-nowrap text-small">Schedule ${idx + 1} / ${list.length}</span>
						<button type="button" class="btn btn-default btn-sm" id="tm-cs-next"
							${next ? '' : 'disabled'}
							title="${next ? esc(next.schedule_code || next.name) : 'Last schedule'}">Next ›</button>
					</div>
					<div class="d-flex flex-wrap gap-2 flex-fill min-w-0 justify-content-md-end">
						${csCanWrite ? `
						<button type="button" class="btn btn-outline btn-outline-primary btn-sm" id="tm-cs-edit">✏️ Edit Schedule</button>` : ''}
						${csCanDelete ? `
						<button type="button" class="btn btn-danger btn-sm" id="tm-cs-del">🗑 Delete Schedule</button>` : ''}
					</div>
				</div>`;

			// ── Kad SCHEDULE INFORMATION ──
			const infoCard = card(12, `🧭 SCHEDULE INFORMATION
				<span class="ml-auto">${badge(s.status || '—', CS_COLOR[s.status] || C.gray)}</span>`, `
				<div class="row">
					<div class="col-12">
						<h2 class="text-monospace text-truncate mb-2"
							style="font-size:1.15rem" title="${esc(code)}">${esc(code)}</h2>
					</div>
					${field('Schedule ID', `<span class="text-monospace">${esc(s.name)}</span>`, 'col-6 col-md-3', true)}
					${field('Ship', `${esc(s.ship_code || '—')} · ${esc(s.ship_name || '—')}`, 'col-6 col-md-3', true)}
					${field('Cruise Line', esc(s.cruise_line_company || '—'), 'col-6 col-md-3', true)}
					${field('Currency', esc(s.currency || '—'), 'col-6 col-md-3', true)}
					${field('Sailing', `${esc(webFmtDate(s.sail_start))} → ${esc(webFmtDate(s.sail_end))}`, 'col-12 col-md-6', true)}
					${field('Duration', `${s.total_days || 0} days / ${s.total_nights || 0} nights`, 'col-6 col-md-3', true)}
					${field('Created', esc(webFmtDate(String(s.creation || '').slice(0, 10))), 'col-6 col-md-3', true)}
					${field('Route', `${esc(s.port_start || '—')} → ${esc(s.port_end || '—')}`, 'col-12 col-md-6', true)}
					${field('Trip Code', esc(s.trip_code || '—'), 'col-6 col-md-3', true)}
					${field('Active Reservations', String(detail.reservations || 0), 'col-6 col-md-3', true)}
					${s.trip_name_cruise_company
						? field('Trip Name (Cruise Co.)', esc(s.trip_name_cruise_company), 'col-12', true) : ''}
				</div>`);

			// ── Kad CABIN RATES ──
			const rates = detail.cabin_rates || [];
			const ratesRows = rates.map((r) => `
				<tr>
					<td class="font-weight-bold">${esc(r.pricing_for_class || '—')}</td>
					<td class="text-right">${esc(fmtNum(r.price_adult))}</td>
					<td class="text-right">${esc(fmtNum(r.price_adult_single))}</td>
					<td class="text-right">${esc(fmtNum(r.price_upperberth))}</td>
					<td class="text-right">${esc(fmtNum(r.price_children))}</td>
					<td class="text-right">${esc(fmtNum(r.price_toddler))}</td>
					<td class="text-right">${esc(fmtNum(r.price_infant))}</td>
					<td class="text-right">${r.cabin_allotment ? esc(r.cabin_allotment) : '—'}</td>
					<td class="text-right">${esc(r.cabin_occupancy ?? 0)}</td>
					<td class="text-right">${r.cabin_available != null ? esc(r.cabin_available) : '—'}</td>
				</tr>`).join('');
			const ratesCard = card(12, `💰 CABIN RATES <span class="text-muted">(${rates.length})</span>
				${csCanWrite ? `
				<button type="button" class="btn btn-outline btn-outline-primary btn-sm ml-auto"
					id="tm-cs-edit-rates">✎ Edit Rates</button>` : ''}`, `
				<div class="table-responsive">
				${tmTable(['Class', 'Adult', 'Single', 'Upper', 'Children',
					'Toddler', 'Infant', 'Allotment', 'Occupancy', 'Available'],
					ratesRows, 'No cabin rates yet. Click "Edit Rates" to add pricing & allotment.')}
				</div>`);

			// ── Kad LINKED TRAVEL DATES (klik → halaman tarikh trip) ──
			const dates = detail.travel_dates || [];
			const datesCard = card(12, `📅 LINKED TRAVEL DATES <span class="text-muted">(${dates.length})</span>`, `
				<div class="table-responsive">
				${tmTable(['Travel Date', 'Trip', 'Departure → Return', 'Status'],
					dates.map((d) => `
						<tr class="tm-cs-td pointer" data-trip="${esc(d.trip)}" data-td="${esc(d.name)}"
							title="Open travel date page">
							<td class="font-weight-bold">${esc(d.name)}</td>
							<td>${esc(d.trip || '—')}</td>
							<td class="text-nowrap">${esc(webFmtDate(d.departure_date))} → ${esc(webFmtDate(d.return_date))}</td>
							<td>${badge(d.status_editorial || '—',
								OPE_COLOR[d.status_editorial] || DEP_COLOR[d.status_editorial] || C.gray)}</td>
						</tr>`).join(''),
					'No travel dates linked to this schedule.')}
				</div>`);

			// ── Kad PACKAGE OFFERS (klik → halaman offer) ──
			const offers = detail.offers || [];
			const offersCard = card(12, `📦 PACKAGE OFFERS <span class="text-muted">(${offers.length})</span>`, `
				<div class="table-responsive">
				${tmTable(['Offer', 'Travel Date', 'Trip', 'Status'],
					offers.map((o) => `
						<tr class="tm-cs-offer pointer" data-trip="${esc(o.trip)}"
							data-td="${esc(o.travel_date)}" data-offer="${esc(o.name)}"
							title="Open offer page">
							<td class="font-weight-bold">${esc(o.offer_name || o.name)}</td>
							<td>${esc(o.travel_date || '—')}</td>
							<td>${esc(o.trip || '—')}</td>
							<td>${badge(o.status_editorial || '—',
								OPE_COLOR[o.status_editorial] || DEP_COLOR[o.status_editorial] || C.gray)}</td>
						</tr>`).join(''),
					'No package offers sharing this schedule.')}
				</div>`);

			$body.html(navRow + infoCard + ratesCard + datesCard + offersCard);

			// ── Pendawaian butang halaman (elemen segar — direct binding) ──
			$body.find('#tm-cs-back').on('click', () =>
				frappe.set_route('travel-manager', 'cruise-schedule'));
			if (prev) $body.find('#tm-cs-prev').on('click', () =>
				frappe.set_route('travel-manager', 'cruise-schedule', prev.name));
			if (next) $body.find('#tm-cs-next').on('click', () =>
				frappe.set_route('travel-manager', 'cruise-schedule', next.name));
			$body.find('#tm-cs-edit').on('click', () =>
				cruise_schedule_dialog(s, () => load_cruise_schedule_detail(name)));
			$body.find('#tm-cs-del').on('click', () =>
				cs_delete_dialog(name, code,
					() => frappe.set_route('travel-manager', 'cruise-schedule')));
			$body.find('#tm-cs-edit-rates').on('click', () =>
				cruise_rates_dialog(name, code, rates,
					() => load_cruise_schedule_detail(name)));
			$body.find('.tm-cs-td').on('click', function () {
				frappe.set_route('travel-manager', 'trip',
					$(this).data('trip'), 'date', $(this).data('td'));
			});
			$body.find('.tm-cs-offer').on('click', function () {
				frappe.set_route('travel-manager', 'trip', $(this).data('trip'),
					'date', $(this).data('td'), 'pkg', $(this).data('offer'));
			});
		}

		// ══════════════ DIALOG TAMBAH / SUNTING SCHEDULE ══════════════
		// existing = baris senarai ATAU rekod detail (edit); null = cipta.
		// Semua medan doctype utama ada di sini; kadar kabin diurus
		// berasingan (cruise_rates_dialog) supaya dialog kekal ringkas.
		function cruise_schedule_dialog(existing, onDone) {
			const isEdit = !!existing?.name;
			const d = new frappe.ui.Dialog({
				title: isEdit
					? `✏️ Edit Cruise Schedule — ${existing.name}`
					: '🚢 New Cruise Schedule',
				fields: [
					{ fieldname: 'ship_code', fieldtype: 'Select', label: 'Ship Code',
						reqd: 1, options: 'AC01\nHV01',
						default: existing?.ship_code || 'AC01',
						description: 'Ship code — basis of the record name series (.ship_code.YY.#).' },
					{ fieldname: 'ship_name', fieldtype: 'Data', label: 'Ship Name',
						default: existing?.ship_name || 'Aroya' },
					{ fieldname: 'cruise_line_company', fieldtype: 'Link',
						label: 'Cruise Line Company', options: 'Trip Organizer',
						default: existing?.cruise_line_company || 'Aroya Cruise',
						// [FIX] filters format OBJEK BIASA {field: value} — format
						// senarai [[doctype, field, op, value]] dipecahkan oleh
						// set_custom_query build ini ($.extend ke atas {} menjadikan
						// {"0": [...]}) → 417 "Field not found: Trip Organizer.0".
						filters: { is_a_cruise_line: 1 } },
					{ fieldname: 'sail_start', fieldtype: 'Date', label: 'Sailing Start',
						reqd: 1, default: existing?.sail_start },
					{ fieldname: 'sail_end', fieldtype: 'Date', label: 'Sailing End',
						reqd: 1, default: existing?.sail_end },
					{ fieldname: 'total_days', fieldtype: 'Int', label: 'Days',
						default: existing?.total_days,
						description: 'Leave blank to auto-calculate from sailing dates.' },
					{ fieldname: 'total_nights', fieldtype: 'Int', label: 'Nights',
						default: existing?.total_nights,
						description: 'Leave blank to auto-calculate from sailing dates.' },
					{ fieldname: 'port_start', fieldtype: 'Link', label: 'Start Port',
						options: 'Trip Destination Point', reqd: 1,
						default: existing?.port_start },
					{ fieldname: 'port_end', fieldtype: 'Link', label: 'Return Port',
						options: 'Trip Destination Point', reqd: 1,
						default: existing?.port_end },
					{ fieldname: 'status', fieldtype: 'Select', label: 'Status',
						options: CS_STATUSES.join('\n'),
						default: existing?.status || 'Pending Review',
						description: 'Sellable statuses (Active/Running/Sailing/Full/Closed) only verify active offers when CHANGING the status — other info can be edited freely even without offers.' },
					{ fieldname: 'trip_code', fieldtype: 'Data',
						label: 'Trip Code (by cruise company)',
						default: existing?.trip_code },
					{ fieldname: 'trip_name_cruise_company', fieldtype: 'Data',
						label: 'Trip Name (by cruise company)',
						default: existing?.trip_name_cruise_company },
					{ fieldname: 'currency', fieldtype: 'Link', label: 'Currency',
						options: 'Currency', default: existing?.currency || 'MYR' },
				],
				primary_action_label: isEdit ? '💾 Save' : '🚢 Create Schedule',
				primary_action: (values) => {
					// Pantas gagal: tarikh hujung mesti selepas mula (server
					// juga mengesahkan — ini elak satu pusingan).
					if (values.sail_start && values.sail_end
							&& values.sail_end < values.sail_start) {
						frappe.msgprint('Sailing End must be the same as or after Sailing Start.');
						return;
					}
					const $btn = d.get_primary_btn().prop('disabled', true);
					csa('save_cruise_schedule', {
						values: JSON.stringify({ name: existing?.name || '', ...values }),
					}).then((res) => {
						d.hide();
						frappe.show_alert({
							message: `Schedule ${res.name} ${isEdit ? 'saved' : 'created'}`,
							indicator: 'green',
						});
						if (onDone) onDone(res);
					}).catch(() => { /* frappe already shows it */ })
						.always(() => $btn.prop('disabled', false));
				},
			});
			d.show();
		}

		// ══════════════ DIALOG KADAR KABIN (cabin_rates) ══════════════
		// Grid ringkas: kelas (Link autocomplete Trip Price Category) +
		// 6 kolum harga + allotment; tambah/buang baris sebelum simpan.
		// occupancy/availability dikira semula automatik oleh hook server.
		function cruise_rates_dialog(scheduleName, code, existingRates, onDone) {
			const rates = (existingRates || []).map((r) => ({
				pricing_for_class: r.pricing_for_class || '',
				price_adult: r.price_adult ?? null,
				price_adult_single: r.price_adult_single ?? null,
				price_upperberth: r.price_upperberth ?? null,
				price_children: r.price_children ?? null,
				price_toddler: r.price_toddler ?? null,
				price_infant: r.price_infant ?? null,
				cabin_allotment: r.cabin_allotment ?? null,
			}));
			// Kolum harga — selari grid PRICE MATRIX wizard/offer admin.
			const PCOLS = [
				['price_adult', 'Adult'], ['price_adult_single', 'Single'],
				['price_upperberth', 'Upper'], ['price_children', 'Children'],
				['price_toddler', 'Toddler'], ['price_infant', 'Infant'],
			];
			const d = new frappe.ui.Dialog({
				title: `💰 Cabin Rates — ${code}`,
				primary_action_label: '💾 Save Rates',
				primary_action: () => {
					// Baris tanpa Class tidak bermakna (server buang senyap) —
					// halang di sini dengan mesej jelas supaya tiada kadar
					// hilang tanpa sedar.
					const emptyClass = rates.filter((r) => !r.pricing_for_class).length;
					if (emptyClass) {
						frappe.msgprint(`${emptyClass} rate row(s) have no <strong>Class</strong> —
							enter the cabin class (or remove the row) before saving.`);
						return;
					}
					const clean = rates.filter((r) => r.pricing_for_class).map((r) => ({
						pricing_for_class: r.pricing_for_class,
						price_adult: r.price_adult, price_adult_single: r.price_adult_single,
						price_upperberth: r.price_upperberth, price_children: r.price_children,
						price_toddler: r.price_toddler, price_infant: r.price_infant,
						cabin_allotment: r.cabin_allotment,
					}));
					const $btn = d.get_primary_btn().prop('disabled', true);
					csa('save_cruise_schedule', {
						values: JSON.stringify({ name: scheduleName, cabin_rates: clean }),
					}).then(() => {
						d.hide();
						frappe.show_alert({ message: 'Cabin rates saved',
							indicator: 'green' });
						if (onDone) onDone();
					}).catch(() => { /* frappe already shows it */ })
						.always(() => $btn.prop('disabled', false));
				},
			});
			d.$wrapper.find('.modal-dialog').addClass('modal-lg');
			// [FIX] Wrapper jadual BUKAN .table-responsive — overflow:auto
			// memotong dropdown carian kelas (awesomplete ul position:absolute)
			// sehingga hasil carian "tenggelam" di bawah jadual. .tm-csr-wrap
			// (travel_manager.css) kekal overflow:visible. tm-dim-modal juga
			// TIDAK dipakai (max-height modal-body memotong senarai walaupun
			// ada ruang skrin bawah modal) — dialog biar tumbuh ikut kandungan.
			d.$body.html(`
				<p class="text-muted small mb-2">Cabin rates &amp; allotment for this sailing.
					Class = <strong>Trip Price Category</strong>. Occupancy &amp; availability
					are recalculated automatically after saving.</p>
				<div class="tm-csr-wrap">
					<table class="table table-sm mb-0">
						<thead><tr>
							<th>Class</th>
							${PCOLS.map(([, l]) => `<th class="text-right">${l}</th>`).join('')}
							<th class="text-right">Allotment</th>
							<th></th>
						</tr></thead>
						<tbody id="tm-csr-rows"></tbody>
					</table>
				</div>
				<button type="button" class="btn btn-outline btn-outline-primary btn-sm mt-2"
					id="tm-csr-add">+ Add Cabin Rate</button>
			`);
			// [FIX] Dropdown carian kelas TERAPUNG: bila ruang BAWAH input
			// tidak cukup hingga ke MATA skrin (baris akhir jadual / senarai
			// cadangan panjang) DAN ruang DI ATAS input cukup untuk seluruh
			// senarai, ia dibalik TERBUKA KE ATAS (kelas .tm-csr-flip).
			// Pengukuran ikut VIEWPORT (bukan kotak modal-body) — tanpa
			// container overflow, sempadan sebenar ialah skrin. Observer
			// atas <ul> mengukur semula setiap kali awesomplete mengisi item
			// (keputusan carian datang secara async dari server).
			const flipClassDropdown = (inputEl) => {
				const ul = inputEl.closest('.awesomplete')?.querySelector('ul');
				if (!ul || !ul.children.length) return;
				ul.classList.remove('tm-csr-flip');
				const ub = ul.getBoundingClientRect();
				const ib = inputEl.getBoundingClientRect();
				const fitsBelow = ub.bottom <= window.innerHeight - 8;
				const fitsAbove = ib.top >= ub.height + 16;
				if (!fitsBelow && fitsAbove) ul.classList.add('tm-csr-flip');
			};
			const watchClassDropdown = (inputEl) => {
				const ul = inputEl.closest('.awesomplete')?.querySelector('ul');
				if (!ul) return;
				new MutationObserver(() => flipClassDropdown(inputEl))
					.observe(ul, { childList: true });
			};
			// Render baris + kawalan Link kelas (dibina semula setiap render;
			// nilai input harga disimpan dulu ke state `rates` melalui
			// delegated input handler supaya tidak hilang).
			const renderRows = () => {
				const $rows = d.$body.find('#tm-csr-rows');
				$rows.html(rates.length ? rates.map((r, i) => `
					<tr data-i="${i}">
						<td style="min-width:170px"><div class="tm-csr-class"></div></td>
						${PCOLS.map(([f]) => `
						<td><input type="number" step="0.01" min="0"
							class="form-control form-control-sm tm-csr-num"
							data-i="${i}" data-f="${f}" value="${r[f] ?? ''}"></td>`).join('')}
						<td><input type="number" step="1" min="0"
							class="form-control form-control-sm tm-csr-num"
							data-i="${i}" data-f="cabin_allotment" value="${r.cabin_allotment ?? ''}"></td>
						<td><button type="button" class="btn btn-xs btn-danger tm-csr-del"
							data-i="${i}" title="Remove row">✕</button></td>
					</tr>`).join('')
					: '<tr><td colspan="9" class="text-muted small py-2">No rows — click "+ Add Cabin Rate".</td></tr>');
				$rows.find('tr[data-i]').each(function () {
					const i = parseInt($(this).attr('data-i'), 10);
					const ctrl = makeLink($(this).find('.tm-csr-class'), {
						fieldname: 'pricing_for_class',
						doctype: 'Trip Price Category',
						value: rates[i].pricing_for_class || '',
						set: (v) => { rates[i].pricing_for_class = v; },
						small: true,
					});
					if (ctrl?.$input?.[0]) watchClassDropdown(ctrl.$input[0]);
				});
			};
			d.$body.on('input', '.tm-csr-num', function () {
				const i = parseInt($(this).attr('data-i'), 10);
				const f = $(this).attr('data-f');
				const v = String(this.value).trim();
				rates[i][f] = v === '' ? null : parseFloat(v);
			});
			d.$body.on('click', '.tm-csr-del', function () {
				rates.splice(parseInt($(this).attr('data-i'), 10), 1);
				renderRows();
			});
			d.$body.find('#tm-csr-add').on('click', () => {
				rates.push({ pricing_for_class: '', price_adult: null,
					price_adult_single: null, price_upperberth: null,
					price_children: null, price_toddler: null, price_infant: null,
					cabin_allotment: null });
				renderRows();
			});
			renderRows();
			d.show();
		}

		// ══════════════ DIALOG PADAM SCHEDULE ══════════════
		// [Dec 2026 arahan pemilik] BUANG validasi "taip nama" — pengesahan
		// frappe.confirm (modal popup) sahaja. Server menyekat pemadaman
		// bila masih dipaut (reservasi aktif / travel date / offer /
		// rooming) — mesej rujukan dipaparkan frappe.
		function cs_delete_dialog(schedule, code, onDone) {
			frappe.confirm(
				`Delete schedule <strong>${esc(code)}</strong>
					<span class="text-monospace text-small">(${esc(schedule)})</span>
					permanently, including its cabin rates?<br>
					<small class="text-muted">Deletion is BLOCKED while the schedule
					is still linked to travel dates / offers / active reservations —
					the system message will list them.</small>`,
				() => {
					csa('delete_cruise_schedule', { schedule }).then(() => {
						frappe.show_alert({ message: `Schedule ${schedule} deleted`,
							indicator: 'red' });
						if (onDone) onDone();
					}).catch(() => { /* frappe already shows it */ });
				});
		}

		// ══════════════ BULK EDIT / PADAM (senarai, Dec 2026) ══════════════
		// Ringkasan hasil bulk — alert ringkas bila bersih; msgprint dgn
		// senarai sebab bila ada skipped/failed (mirror
		// ttl_bulk_result_alert senarai Trip).
		const cs_bulk_result_alert = (fieldLabel, out) => {
			const updated = (out?.updated || out?.deleted || []).length;
			const skipped = out?.skipped || [];
			const failed = out?.failed || [];
			if (!skipped.length && !failed.length) {
				frappe.show_alert({
					message: `${fieldLabel}: ${updated} schedule${updated === 1 ? '' : 's'} updated`,
					indicator: 'green' });
				return;
			}
			const li = (arr) => arr.map((x) =>
				`<li class="text-muted text-small"><span class="text-monospace">${esc(x.name)}</span> — ${esc(x.reason || '')}</li>`).join('');
			frappe.msgprint(`
				<p><strong>${esc(fieldLabel)}</strong>: ${updated} updated,
					${skipped.length} skipped, ${failed.length} failed.</p>
				${skipped.length ? `<div class="text-small text-muted mb-1">Skipped:</div><ul class="pl-3">${li(skipped)}</ul>` : ''}
				${failed.length ? `<div class="text-small text-muted mb-1">Failed:</div><ul class="pl-3">${li(failed)}</ul>` : ''}`);
		};

		// Corak ttl_bulk_edit_dialog (senarai Trip): pilih medan → widget
		// nilai FieldGroup ikut fieldtype → Apply ke SEMUA schedule dipilih.
		// Server (bulk_update_schedules) memproses per rekod — updated/
		// skipped/failed dilaporkan; baris updated di-patch tempatan
		// (tiada fetch).
		function cs_bulk_edit_dialog() {
			const names = [...csSel];
			const d = new frappe.ui.Dialog({
				title: `✏️ Bulk Edit — ${names.length} schedule${names.length > 1 ? 's' : ''}`,
			});
			d.$body.html(`
				<div class="tm-cs-bulk">
					<div class="text-muted text-small mb-1">Select the field to update
						on all selected schedules:</div>
					<select class="form-control tm-cs-bulk-field">
						<option value="">— Select Field —</option>
						${CS_BULK_FIELDS.map((f) =>
							`<option value="${f.key}">${esc(f.label)}</option>`).join('')}
					</select>
					<div class="tm-cs-bulk-value" style="margin-top:10px;"></div>
					<div style="margin-top:10px;">
						<button type="button"
							class="btn btn-primary btn-sm tm-cs-bulk-apply" disabled>
							Apply to All</button>
					</div>
						<div class="text-muted text-small mt-2">Sellable statuses
							(Active/Running/Sailing/Full/Closed) must be linked to ≥1
							active offer — verified per record on the server. Sailing
							dates &amp; ship code are changed via the per-row ✏️
							dialog. Empty values are rejected.</div>
				</div>`);
			let fg = null;
			const $val = d.$body.find('.tm-cs-bulk-value');
			const $apply = d.$body.find('.tm-cs-bulk-apply');
			const getSel = () => CS_BULK_FIELDS.find(
				(f) => f.key === d.$body.find('.tm-cs-bulk-field').val());
			// Widget nilai ikut fieldtype medan dipilih — FieldGroup lama
			// dibuang (badan dikosongkan; instance diganti).
			const renderValue = () => {
				$val.empty(); fg = null;
				$apply.prop('disabled', true);
				const f = getSel();
				if (!f) return;
				fg = new frappe.ui.FieldGroup({
					fields: [{
						fieldtype: f.fieldtype, fieldname: 'bulk_value',
						label: f.label,
						options: Array.isArray(f.options)
							? f.options.join('\n') : f.options,
						reqd: 1,
					}],
					body: $val.get(0),
					// Enter TIDAK memicu aksi global Desk (trigger_primary_action).
					no_submit_on_enter: true,
				});
				fg.make();
				$apply.prop('disabled', false);
			};
			d.$body.find('.tm-cs-bulk-field').on('change', renderValue);

			$apply.on('click', async function () {
				const f = getSel();
				if (!f) return;
				let v = '';
				try {
					v = fg ? (fg.get_values(true)?.bulk_value ?? '') : '';
				} catch (e) {
					console.error('bulk edit get_values:', e);
					return;
				}
				if (v === '' || v == null) {
					frappe.show_alert({ message: 'Please enter a value',
						indicator: 'orange' });
					return;
				}
				const $btn = $(this).prop('disabled', true);
				try {
					const out = await csa('bulk_update_schedules', {
						schedules: names, field: f.key, value: String(v) });
					d.hide();
					// Patch baris tempatan dgn nilai EFEKTIF daripada server
					// — tiada fetch.
					const vOut = out?.value != null ? out.value : v;
					(out?.updated || []).forEach((name) => {
						const row = csRows.find((r) => r.name === name);
						if (row) row[f.key] = vOut;
					});
					renderCsTable();
					csRefreshMeta();
					cs_bulk_result_alert(f.label, out);
				} catch (e) {
					// csa() sudah papar alert ralat — benarkan cuba semula
					$btn.prop('disabled', false);
				}
			});
			d.show();
		}

		// Bulk padam — frappe.confirm dgn kiraan sahaja (arahan pemilik
		// Dec 2026: cukup modal pengesahan — TIADA validasi taip nama).
		// Server (bulk_delete_schedules) mengekang setiap schedule dgn
		// guard sama dgn padam tunggal (reservasi/tarikh/offer/rooming);
		// guard gagal = skipped (+ sebab). Baris dipadam dibuang daripada
		// csRows (in-place).
		function cs_bulk_delete_dialog() {
			const names = [...csSel];
			frappe.confirm(
				`Delete <strong>${names.length}</strong> selected schedule(s)
					along with their cabin rates? This action
					<b>cannot be undone</b>.<br>
					<small class="text-muted">Schedules still linked to travel
					dates / offers / active reservations / rooming will be skipped
					and reported.</small>`,
				() => {
					csa('bulk_delete_schedules', { schedules: names }).then((out) => {
						const deleted = out?.deleted || [];
						const del = new Set(deleted);
						for (let i = csRows.length - 1; i >= 0; i--)
							if (del.has(csRows[i].name)) csRows.splice(i, 1);
						deleted.forEach((n) => csSel.delete(n));
						renderCsTable();
						csUpdateButtons();
						csRefreshMeta();
						cs_bulk_result_alert('Delete', {
							updated: deleted,
							skipped: out?.skipped || [],
							failed: out?.failed || [] });
					}).catch(() => { /* frappe already shows it */ });
				});
		}
