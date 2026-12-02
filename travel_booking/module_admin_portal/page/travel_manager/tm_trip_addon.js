	/* ════════════════════════════════════════════════════════════════════
	   SEKSYEN: TRIP ADDON (tm_trip_addon.js)
	   ════════════════════════════════════════════════════════════════════
	   Direktori upsell addon — sub-menu TRIP pada nav travel-manager
	   (Nov 2026): urus Trip Addon (produk) + Trip Addon Package (variant
	   harga/scoping) SEPENUHNYA tanpa akses borang doctype.
	     /trip-addon            → senarai (datatable: carian, penapis
	                               jenis + status, saiz halaman, pagination
	                               & sortable; [Dec 2026] kolum checkbox +
	                               BULK edit/padam — corak senarai Trip)
	     /trip-addon/<NAME>     → detail (info produk + senarai pakej:
	                               rate multi-currency, scoping, kuantiti
	                               & cutoff, prev/next)
	   Di-include ke dalam scope IIFE page oleh render_include
	   (concatenation server-side) — semua fungsi/const di sini HIDUP
	   dalam scope page travel_manager dan boleh merujuk closure shell
	   ($body, $bc, wrapper, state, breadcrumb, isManager, dsb.) secara
	   terus.
	   API AWAM: load_trip_addons() + load_trip_addon_detail()
	   (dipanggil oleh router shell).
	   Backend: travel_booking.api.trip_addon_admin (taa helper).
		   Komponen: senarai = tmDataTable() kongsi susun atur SENARAI RUJUKAN
		   (v10: tajuk+pill, strip ringkasan, toolbar, kad telefon <992px /
		   jadual ≥992px, pager); detail = kad/card() stok Bootstrap + jadual
		   tmTable() dalam .table-responsive, dialog borang frappe.ui.Dialog
		   + Link control makeLink() — tiada CSS baharu.
	   ════════════════════════════════════════════════════════════════════ */

		// ── Helper & konstanta seksyen ──
		const taa = (method, args = {}) =>
			frappe.call({ method: 'travel_booking.api.trip_addon_admin.' + method, args, quiet: true })
				.then(r => r?.message ?? null);
		// Jenis addon = cermin pilihan field Trip Addon.addon_type.
		const TA_TYPES = ['Activity', 'Upgrade', 'Transfer', 'Other'];
		const TA_TYPE_COLOR = {
			Activity: C.blue, Upgrade: C.green, Transfer: C.orange, Other: C.gray,
		};
		// Kebenaran (selari permission doctype): tulis = Manager/Operator,
		// padam = Tour Manager/System Manager sahaja (Operator tiada delete).
		const taCanWrite = isManager || frappe.user.has_role('Tour Operator');
		const taCanDelete = isManager;
		// Baris senarai terkini — rujukan handler delegated (dikemaskini
		// setiap load; handler sendiri HANYA dipasang sekali di bawah).
		// taRows ialah ARRAY SAMA yang dipegang tmDataTable, jadi patch/
		// splice tempatan (bulk) terus dibuat tanpa fetch.
		let taRows = [];
		const taSel = new Set();  // addon dipilih (bulk edit/padam)
		let taDt = null;

		// Katalog bulk edit — cermin ADDON_BULK_EDIT_FIELDS
		// (trip_addon_admin.py). addon_title/description SENGAJA tidak
		// ditawarkan — identiti produk diubah melalui dialog ✏️ per baris.
		const TA_BULK_FIELDS = [
			{ key: 'addon_type', label: 'Addon Type', fieldtype: 'Select',
				options: TA_TYPES },
			{ key: 'addon_organizer', label: 'Organizer', fieldtype: 'Link',
				options: 'Trip Organizer' },
			{ key: 'disable', label: 'Disable (sorok dari katalog)',
				fieldtype: 'Check' },
		];

		// Selaras checkbox select-all header dgn baris DIPAPAR semasa
		// (checked bila semua dipapar dipilih; indeterminate bila separa).
		const taSyncSelAll = () => {
			const boxes = $body.find('.tm-ta-sel').filter(':visible').toArray();
			const all = boxes.length > 0 && boxes.every((b) => b.checked);
			const some = boxes.some((b) => b.checked);
			$body.find('#tm-ta-selall').prop({ checked: all, indeterminate: some && !all });
		};

		// Kemas kini label/keadaan butang bulk (toolbar — kiri, corak senarai
		// rujukan: "Bulk Edit (n)" + ikon tong sampah sahaja).
		const taUpdateButtons = () => {
			const n = taSel.size;
			$body.find('#tm-ta-bulk-edit').prop('disabled', !n)
				.text(n ? `✏️ Bulk Edit (${n})` : '✏️ Bulk Edit');
			$body.find('#tm-ta-bulk-del').prop('disabled', !n)
				.text(n ? `🗑 ${n}` : '🗑');
		};

		// Pill kiraan tajuk selepas mutasi tempatan (bulk edit/padam).
		const taRefreshMeta = () => {
			$body.find('#tm-ta-count').text(taRows.length);
		};

		// Render semula jadual — tmDataTable.rerender jana semula tbody
		// (+thead) daripada taRows/taSel, kemudian selaras checkbox header.
		const renderTaTable = () => {
			taDt?.rerender();
			taSyncSelAll();
		};
		// Ringkasan validity pakej utk kolum jadual/detail.
		const taValidityText = (p) => {
			if (p.validity_mode === 'Relative to Departure')
				return `Departure ${p.valid_from_offset_days ?? 0}d → ${p.valid_to_offset_days ?? 0}d`;
			if (p.validity_mode === 'Fixed Dates')
				return `${webFmtDate(p.fixed_valid_from)} → ${webFmtDate(p.fixed_valid_to)}`;
			return p.validity_mode || 'One-Off';
		};

		// ── Baris jadual senarai (tmDataTable rowHtml) — kolum pertama
		// checkbox pilih bulk (Dec 2026, corak senarai Trip) ──
		const taRowHtml = (a) => `
			<tr class="tm-ta-row pointer" data-name="${esc(a.name)}"
				title="Buka detail addon">
				<td class="text-center"><input type="checkbox" class="tm-ta-sel"
					data-name="${esc(a.name)}" ${taSel.has(a.name) ? 'checked' : ''}
					title="Pilih addon utk bulk edit/padam"/></td>
				<td>
					<div class="font-weight-bold">${esc(a.addon_title || a.name)}</div>
					<div class="text-muted text-small text-monospace">${esc(a.name)}</div>
				</td>
				<td>${badge(a.addon_type || 'Other', TA_TYPE_COLOR[a.addon_type] || C.gray)}</td>
				<td>${esc(a.addon_organizer || '—')}</td>
				<td class="text-center"><strong>${a.packages_count || 0}</strong>
					<div class="text-muted text-small">${a.active_packages || 0} active</div></td>
				<td class="text-center"><strong>${a.sold_total || 0}</strong></td>
				<td class="text-nowrap">${a.min_rate != null
					? `<strong>${esc(a.min_rate_currency || '')} ${esc(fmtNum(a.min_rate))}</strong>`
					: '<span class="text-extra-muted">—</span>'}</td>
				<td>${badge(a.disable ? 'Disabled' : 'Live', a.disable ? C.gray : C.green)}</td>
				<td class="text-nowrap text-right">
					${taCanWrite ? `<button type="button" class="btn btn-xs btn-default tm-ta-edit"
						data-name="${esc(a.name)}" title="Sunting addon">✏️</button>` : ''}
					${taCanDelete ? `<button type="button" class="btn btn-xs btn-danger tm-ta-del"
						data-name="${esc(a.name)}" title="Padam addon">🗑</button>` : ''}
				</td>
			</tr>`;

		// ── Handler delegated (SEKALI sahaja — baris jadual dirender semula
		// oleh pagination/sort tmDataTable, jadi delegasi pada $body) ──
		$body.on('click', '.tm-ta-row', function (e) {
			// Klik butang aksi (✏️/🗑) & checkbox pilih BUKAN navigasi baris.
			if ($(e.target).closest('button, input[type="checkbox"]').length) return;
			const name = $(this).data('name');
			if (name) frappe.set_route('travel-manager', 'trip-addon', name);
		});
		// Checkbox baris — kemas kini Set pilihan + butang bulk.
		$body.on('change', '.tm-ta-sel', function () {
			const name = $(this).data('name');
			if (this.checked) taSel.add(name); else taSel.delete(name);
			taSyncSelAll(); taUpdateButtons();
		});
		// Select-all header — meliputi baris DIPAPAR semasa sahaja
		// (carian/penapis/pagination dihormati).
		$body.on('click', '#tm-ta-selall', function () {
			const checked = this.checked;
			$body.find('.tm-ta-sel').filter(':visible').each(function () {
				this.checked = checked;
				const name = $(this).data('name');
				if (checked) taSel.add(name); else taSel.delete(name);
			});
			taUpdateButtons();
		});
		// Re-sync header checkbox selepas re-render dalaman tmDataTable
		// (carian/penapis/sort/pagination — event bubble ke $body).
		$body.on('click input change',
			'#tm-ta-dt .tblk-pager .page-link[data-page], #tm-ta-dt th.tblk-sort[data-key], #tm-ta-dt .tblk-size, #tm-ta-dt .tblk-search, #tm-ta-dt .tblk-mf',
			() => setTimeout(taSyncSelAll, 0));
		// Butang bulk (toolbar atas) — label/keadaan dikemas kini
		// taUpdateButtons().
		$body.on('click', '#tm-ta-bulk-edit', () => { if (taSel.size) ta_bulk_edit_dialog(); });
		$body.on('click', '#tm-ta-bulk-del', () => { if (taSel.size) ta_bulk_delete_dialog(); });
		$body.on('click', '.tm-ta-edit', function (e) {
			e.stopPropagation();
			const row = taRows.find((r) => r.name === $(this).data('name'));
			if (row) trip_addon_dialog(row, () => load_trip_addons());
		});
		$body.on('click', '.tm-ta-del', function (e) {
			e.stopPropagation();
			const name = $(this).data('name');
			const row = taRows.find((r) => r.name === name);
			ta_delete_dialog(name, row?.addon_title || name,
				() => load_trip_addons());
		});

		// ══════════════ TRIP ADDON (senarai) ══════════════
		async function load_trip_addons() {
			breadcrumb([
				{ label: 'Travel Manager', route: ['travel-manager'] },
				{ label: 'Trip', route: ['travel-manager', 'trip'] },
				{ label: 'Trip Addon' },
			]);
			$body.html(loading());
			await webFmtLoad();

			const data = await taa('get_trip_addons', { limit: 500 });
			taRows = data?.addons || [];
			const rows = taRows;
			taSel.clear();
			taDt = null;

			// v10: susun atur SENARAI RUJUKAN (senarai booking) — tajuk + pill
			// kiraan + butang utama, strip ringkasan, toolbar, kad telefon /
			// jadual desktop, pager; tiada kad pembungkus.
			$body.html(`<div id="tm-ta-dt"></div>`);

			// Jadual interaktif kongsi: carian + penapis (jenis, status) +
			// sortable + pagination. Kad telefon = kad generik (kelas .pointer/
			// .tm-ta-row + data-name <tr> dibawa ke kad — handler delegated
			// kekal berfungsi; sel checkbox = kotak pilih kanan atas kad).
			taDt = tmDataTable('#tm-ta-dt', rows, {
				title: '🎁 Trip Addons',
				countId: 'tm-ta-count',
				persistKey: 'tm-ta-cols',
				actions: taCanWrite ? `
					<button type="button" class="btn btn-default btn-sm" id="tm-ta-new">+ New Addon</button>` : '',
				// Butang bulk — KIRI toolbar (corak senarai Trip / Travel Dates).
				toolbarLeft: (taCanWrite || taCanDelete) ? `
					<div class="btn-group" role="group" aria-label="Bulk actions">
						${taCanWrite ? `<button type="button"
							class="btn btn-default btn-xs" id="tm-ta-bulk-edit"
							disabled>✏️ Bulk Edit</button>` : ''}
						${taCanDelete ? `<button type="button"
							class="btn btn-default btn-xs" id="tm-ta-bulk-del" disabled
							title="Padam addon dipilih">🗑</button>` : ''}
					</div>` : '',
				summary: () => summaryStrip([
					{ label: 'Addon', value: rows.length },
					{ label: 'Live', value: rows.filter((r) => !r.disable).length, tone: C.green },
					{ label: 'Package',
						value: rows.reduce((n, r) => n + (r.packages_count || 0), 0), tone: C.blue },
				]),
				headers: [
					// EXT {raw} — HTML mentah (checkbox select-all header).
					{ raw: `<input type="checkbox" id="tm-ta-selall"
						title="Pilih semua addon dipaparkan"/>` },
					'Addon', 'Type', 'Organizer', 'Packages', 'Sold',
					'From', 'Status', '',
				],
				rowHtml: taRowHtml,
				searchIn: (r) => [r.name, r.addon_title, r.addon_type,
					r.addon_organizer].join(' '),
				searchPlaceholder: 'Search addon / organizer…',
				emptyMsg: 'No trip addons yet. Click "+ New Addon" to create one.',
				filters: [
					{ key: 'type', label: 'Type', of: (r) => r.addon_type || 'Other' },
					{ key: 'status', label: 'Status',
						of: (r) => (r.disable ? 'Disabled' : 'Live') },
				],
				sortable: [
					null,
					{ key: 'title', val: (r) => r.addon_title || r.name || '' },
					{ key: 'type', val: (r) => r.addon_type || '' },
					{ key: 'org', val: (r) => r.addon_organizer || '' },
					{ key: 'pkgs', val: (r) => r.packages_count || 0 },
					{ key: 'sold', val: (r) => r.sold_total || 0 },
					{ key: 'from', val: (r) => r.min_rate ?? 0 },
					{ key: 'status', val: (r) => (r.disable ? 1 : 0) },
					null,
				],
				sortVal: (r) => r.addon_title || r.name || '',
				pageSize: 10,
			});
			taUpdateButtons();
			taSyncSelAll();

			$body.find('#tm-ta-new').on('click', () =>
				trip_addon_dialog(null, (res) =>
					// Cipta berjaya → terus ke halaman detail addon baharu
					// (pakej harga/scoping dikemas kini dari sana).
					frappe.set_route('travel-manager', 'trip-addon', res.name)));
		}

		// ══════════════ TRIP ADDON (detail) ══════════════
		async function load_trip_addon_detail(addon) {
			breadcrumb([
				{ label: 'Travel Manager', route: ['travel-manager'] },
				{ label: 'Trip', route: ['travel-manager', 'trip'] },
				{ label: 'Trip Addon', route: ['travel-manager', 'trip-addon'] },
				{ label: addon },
			]);
			$body.html(loading());
			await webFmtLoad();

			let detail = null, listData = null;
			try {
				[detail, listData] = await Promise.all([
					taa('get_trip_addon_detail', { addon }),
					// Senarai penuh untuk nav prev/next (null-tolerant).
					taa('get_trip_addons', { limit: 500 }).catch(() => null),
				]);
			} catch (e) { /* frappe already shows it */ }
			const a = detail?.addon;
			if (!a) {
				frappe.show_alert({ message: `Addon ${addon} tidak dijumpai`,
					indicator: 'red' });
				frappe.set_route('travel-manager', 'trip-addon');
				return;
			}
			const title = a.addon_title || addon;
			breadcrumb([
				{ label: 'Travel Manager', route: ['travel-manager'] },
				{ label: 'Trip', route: ['travel-manager', 'trip'] },
				{ label: 'Trip Addon', route: ['travel-manager', 'trip-addon'] },
				{ label: title },
			]);

			// Nav prev/next — susunan sama seperti senarai (title asc).
			const list = listData?.addons || [];
			const idx = list.findIndex((x) => x.name === addon);
			const prev = idx > 0 ? list[idx - 1] : null;
			const next = (idx >= 0 && idx < list.length - 1) ? list[idx + 1] : null;
			const navRow = `
				<div id="tm-ta-navrow" class="d-flex flex-wrap align-items-center gap-2 mt-5 mb-4">
					<div class="flex-fill min-w-0">
						<button type="button" class="btn btn-default btn-sm" id="tm-ta-back">← All Addons</button>
					</div>
					<div class="d-flex align-items-center gap-2">
						<button type="button" class="btn btn-default btn-sm" id="tm-ta-prev"
							${prev ? '' : 'disabled'}
							title="${prev ? esc(prev.addon_title || prev.name) : 'Addon pertama'}">‹ Prev</button>
						<span class="text-muted text-nowrap text-small">Addon ${idx + 1} / ${list.length}</span>
						<button type="button" class="btn btn-default btn-sm" id="tm-ta-next"
							${next ? '' : 'disabled'}
							title="${next ? esc(next.addon_title || next.name) : 'Addon terakhir'}">Next ›</button>
					</div>
					<div class="d-flex flex-wrap gap-2 flex-fill min-w-0 justify-content-md-end">
						${taCanWrite ? `
						<button type="button" class="btn btn-outline btn-outline-primary btn-sm" id="tm-ta-edit">✏️ Edit Addon</button>` : ''}
						${taCanDelete ? `
						<button type="button" class="btn btn-danger btn-sm" id="tm-ta-del">🗑 Delete Addon</button>` : ''}
					</div>
				</div>`;

			// ── Kad ADDON INFORMATION ──
			const gallery = detail.gallery_images || [];
			const infoCard = card(12, `🎁 ADDON INFORMATION
				<span class="ml-auto">${badge(a.disable ? 'Disabled' : 'Live',
					a.disable ? C.gray : C.green)}</span>`, `
				<div class="row">
					${a.cover_image ? `
					<div class="col-12 col-md-3 mb-2">
						<img src="${esc(a.cover_image)}" alt="Cover"
							class="img-fluid rounded"
							style="max-height:140px;object-fit:cover">
					</div>` : ''}
					<div class="${a.cover_image ? 'col-12 col-md-9' : 'col-12'}">
						<div class="row">
							<div class="col-12">
								<h2 class="text-truncate mb-2" style="font-size:1.15rem"
									title="${esc(title)}">${esc(title)}</h2>
							</div>
							${field('Addon ID', `<span class="text-monospace">${esc(a.name)}</span>`, 'col-6 col-md-3', true)}
							${field('Type', badge(a.addon_type || 'Other',
								TA_TYPE_COLOR[a.addon_type] || C.gray), 'col-6 col-md-3', true)}
							${field('Organizer', esc(a.addon_organizer || '—'), 'col-6 col-md-3', true)}
							${field('Created', esc(webFmtDate(String(a.creation || '').slice(0, 10))), 'col-6 col-md-3', true)}
							${field('YouTube', a.youtube_video_url
								? `<a href="${esc(a.youtube_video_url)}" target="_blank" rel="noopener">${esc(a.youtube_video_url)}</a>`
								: '—', 'col-12', true)}
						</div>
					</div>
					${a.description ? `
					<div class="col-12">
						<span class="text-muted d-block">Description</span>
						<div class="tm-ta-desc break-words">${a.description}</div>
					</div>` : ''}
					${gallery.length ? field('Gallery', `${gallery.length} photo(s)`, 'col-12', true) : ''}
				</div>`);

			// ── Kad ADDON PACKAGES ──
			const pkgs = detail.packages || [];
			const pkgRows = pkgs.map((p) => {
				const rates = (p.currency_rates || [])
					.map((r) => `${esc(r.currency)} ${esc(fmtNum(r.unit_price))}${r.enabled ? '' : ' ⛔'}`)
					.join('<br>') || '<span class="text-extra-muted">—</span>';
				const scopeRows = (p.trip_scoping || []);
				const applicability = p.applicable_to === 'All Trips'
					? badge('All Trips', C.blue)
					: `<span title="${esc(scopeRows.map((s) =>
						[s.trip_name || s.trip, s.travel_date_name || s.travel_date,
							s.offer_name || s.package_offer].filter(Boolean).join(' › ')).join('\n'))}"
						style="cursor:help">${badge(`${scopeRows.length} scoped`, C.orange)}</span>`;
				const qty = `<strong>${p.current_qty_sold || 0}</strong>${p.max_total_qty
					? ` / ${p.max_total_qty}` : ' / ∞'}<div class="text-muted text-small">
					${p.max_qty_per_booking ? `max ${p.max_qty_per_booking}/booking` : 'no per-booking cap'}</div>`;
				return `
				<tr class="tm-ta-pkg pointer" data-name="${esc(p.name)}"
					title="Sunting pakej ini">
					<td>
						<div class="font-weight-bold">${esc(p.addon_package_name || '(no name)')}</div>
						<div class="text-muted text-small text-monospace">${esc(p.name)}</div>
					</td>
					<td>${badge(p.status, p.status === 'Active' ? C.green : C.gray)}</td>
					<td>${esc(p.scope || '—')}</td>
					<td>${applicability}</td>
					<td>${rates}</td>
					<td class="text-center">${qty}</td>
					<td class="text-nowrap">${esc(taValidityText(p))}${p.sales_cutoff_enabled
						? `<div class="text-muted text-small">cutoff −${p.sales_cutoff_days_before_departure ?? 0}d</div>` : ''}</td>
					<td class="text-center"><strong>${p.sold_items || 0}</strong></td>
					<td class="text-nowrap text-right">
						${taCanWrite ? `<button type="button" class="btn btn-xs btn-default tm-ta-pkg-edit"
							data-name="${esc(p.name)}" title="Sunting pakej">✏️</button>` : ''}
						${taCanDelete ? `<button type="button" class="btn btn-xs btn-danger tm-ta-pkg-del"
							data-name="${esc(p.name)}" title="Padam pakej">🗑</button>` : ''}
					</td>
				</tr>`;
			}).join('');
			const pkgsCard = card(12, `📦 ADDON PACKAGES <span class="text-muted">(${pkgs.length})</span>
				${taCanWrite ? `
				<button type="button" class="btn btn-outline btn-outline-primary btn-sm ml-auto"
					id="tm-ta-pkg-new">＋ New Package</button>` : ''}`, `
				<div class="table-responsive">
				${tmTable(['Package', 'Status', 'Scope', 'Applicable', 'Rates',
					'Qty Sold', 'Validity', 'Sold Items', ''],
					pkgRows,
					'No packages yet. Click "+ New Package" to add pricing & scoping variants.')}
				</div>`);

			$body.html(navRow + infoCard + pkgsCard);

			// ── Pendawaian butang halaman (elemen segar — direct binding) ──
			$body.find('#tm-ta-back').on('click', () =>
				frappe.set_route('travel-manager', 'trip-addon'));
			if (prev) $body.find('#tm-ta-prev').on('click', () =>
				frappe.set_route('travel-manager', 'trip-addon', prev.name));
			if (next) $body.find('#tm-ta-next').on('click', () =>
				frappe.set_route('travel-manager', 'trip-addon', next.name));
			$body.find('#tm-ta-edit').on('click', () =>
				trip_addon_dialog({ ...a, name: a.name },
					() => load_trip_addon_detail(addon)));
			$body.find('#tm-ta-del').on('click', () =>
				ta_delete_dialog(addon, title,
					() => frappe.set_route('travel-manager', 'trip-addon')));
			$body.find('#tm-ta-pkg-new').on('click', () =>
				addon_package_dialog(addon, title, null,
					() => load_trip_addon_detail(addon)));
			$body.find('.tm-ta-pkg').on('click', function (e) {
				// Klik butang aksi (✏️/🗑) BUKAN buka dialog sunting.
				if ($(e.target).closest('button').length) return;
				if (!taCanWrite) return;
				const p = pkgs.find((x) => x.name === $(this).data('name'));
				if (p) addon_package_dialog(addon, title, p,
					() => load_trip_addon_detail(addon));
			});
			$body.find('.tm-ta-pkg-edit').on('click', function (e) {
				e.stopPropagation();
				const p = pkgs.find((x) => x.name === $(this).data('name'));
				if (p) addon_package_dialog(addon, title, p,
					() => load_trip_addon_detail(addon));
			});
			$body.find('.tm-ta-pkg-del').on('click', function (e) {
				e.stopPropagation();
				const name = $(this).data('name');
				const p = pkgs.find((x) => x.name === name);
				tap_delete_dialog(name,
					p?.addon_package_name || name,
					() => load_trip_addon_detail(addon));
			});
		}

		// ══════════════ DIALOG TAMBAH / SUNTING ADDON ══════════════
		// existing = baris senarai ATAU rekod detail (edit); null = cipta.
		// Medan produk sahaja — pakej (harga/scoping) diurus berasingan
		// (addon_package_dialog) supaya dialog kekal ringkas.
		function trip_addon_dialog(existing, onDone) {
			const isEdit = !!existing?.name;
			const d = new frappe.ui.Dialog({
				title: isEdit
					? `✏️ Edit Trip Addon — ${existing.name}`
					: '🎁 New Trip Addon',
				fields: [
					{ fieldname: 'addon_title', fieldtype: 'Data', label: 'Addon Title',
						reqd: 1, default: existing?.addon_title,
						description: 'Nama produk yang dipaparkan — mesti unik.' },
					{ fieldname: 'addon_type', fieldtype: 'Select', label: 'Addon Type',
						reqd: 1, options: TA_TYPES.join('\n'),
						default: existing?.addon_type || 'Other',
						description: 'Kategori am untuk laporan/penapisan (tak menentukan item code SO).' },
					{ fieldname: 'addon_organizer', fieldtype: 'Link',
						label: 'Organizer', options: 'Trip Organizer',
						default: existing?.addon_organizer },
					{ fieldname: 'disable', fieldtype: 'Check', label: 'Disable',
						default: existing?.disable ? 1 : 0,
						description: 'Addon berflag disable disembunyikan daripada katalog portal.' },
					{ fieldname: 'cover_image', fieldtype: 'Attach Image',
						label: 'Cover Image', default: existing?.cover_image || '' },
					{ fieldname: 'youtube_video_url', fieldtype: 'Data',
						label: 'YouTube Video URL',
						default: existing?.youtube_video_url,
						description: 'YouTube video URL atau video ID.' },
					{ fieldname: 'description', fieldtype: 'Text Editor',
						label: 'Description', default: existing?.description || '' },
				],
				primary_action_label: isEdit ? '💾 Simpan' : '🎁 Cipta Addon',
				primary_action: (values) => {
					const $btn = d.get_primary_btn().prop('disabled', true);
					taa('save_trip_addon', {
						values: JSON.stringify({ name: existing?.name || '', ...values }),
					}).then((res) => {
						d.hide();
						frappe.show_alert({
							message: `Addon ${res.name} ${isEdit ? 'disimpan' : 'dicipta'}`,
							indicator: 'green',
						});
						if (onDone) onDone(res);
					}).catch(() => { /* frappe already shows it */ })
						.always(() => $btn.prop('disabled', false));
				},
			});
			d.show();
		}

		// ══════════════ DIALOG TAMBAH / SUNTING PACKAGE ══════════════
		// Variant jualan addon: medan ringkas dalam fields dialog + DUA grid
		// biasa di bawah body — Currency Rates (baris: currency terhad kepada
		// paksi yang diisytiharkan, harga, enabled) & Trip Scoping (baris:
		// trip → group date → package, link bersiri difilter ikut trip).
		// Grid dimutate dalam state temp (rates/scoping) — batal = tiada
		// perubahan; Simpan hantar keseluruhan set (server ganti baris).
		function addon_package_dialog(addonName, addonTitle, existing, onDone) {
			const isEdit = !!existing?.name;
			const rates = (existing?.currency_rates || []).map((r) => ({
				currency: r.currency || '', unit_price: r.unit_price ?? null,
				enabled: r.enabled ?? 1,
			}));
			const scoping = (existing?.trip_scoping || []).map((s) => ({
				trip: s.trip || '', travel_date: s.travel_date || '',
				package_offer: s.package_offer || '',
			}));
			// Opsyen currency rate — terhad kepada paksi yang diisytiharkan
			// (validasi server akan menolak yang lain; had di UI lebih awal).
			let taCurOpts = [];

			const d = new frappe.ui.Dialog({
				title: isEdit
					? `✏️ Edit Package — ${existing.name}`
					: `＋ New Package — ${addonTitle}`,
				fields: [
					{ fieldname: 'addon_package_name', fieldtype: 'Data',
						label: 'Package Name', reqd: 1,
						default: existing?.addon_package_name,
						description: 'Nama variant (cth. Standard / VIP) — dipaparkan bersama produk semasa checkout.' },
					{ fieldname: 'status', fieldtype: 'Select', label: 'Status',
						reqd: 1, options: 'Active\nInactive',
						default: existing?.status || 'Active' },
					{ fieldname: 'scope', fieldtype: 'Select', label: 'Scope',
						reqd: 1, options: 'Per Booking\nPer Pax',
						default: existing?.scope || 'Per Pax',
						description: 'Per Pax: setiap traveller = 1 kuantiti (assign semasa checkout). Per Booking: kuantiti aras booking.' },
					{ fieldname: 'applicable_to', fieldtype: 'Select',
						label: 'Applicable To', reqd: 1,
						options: 'All Trips\nSpecific Trips Only',
						default: existing?.applicable_to || 'All Trips',
						description: 'Specific Trips Only: mesti ada ≥1 baris dalam grid Trip Scoping di bawah.' },
					{ fieldname: 'validity_mode', fieldtype: 'Select',
						label: 'Validity Mode',
						options: 'One-Off\nSame as Trip\nRelative to Departure\nFixed Dates',
						default: existing?.validity_mode || 'One-Off' },
					{ fieldname: 'valid_from_offset_days', fieldtype: 'Int',
						label: 'Valid From Offset (days)',
						depends_on: "eval:doc.validity_mode=='Relative to Departure'",
						mandatory_depends_on: "eval:doc.validity_mode=='Relative to Departure'",
						default: existing?.valid_from_offset_days,
						description: 'Contoh -3 = sah bermula 3 hari sebelum berlepas.' },
					{ fieldname: 'valid_to_offset_days', fieldtype: 'Int',
						label: 'Valid To Offset (days)',
						depends_on: "eval:doc.validity_mode=='Relative to Departure'",
						mandatory_depends_on: "eval:doc.validity_mode=='Relative to Departure'",
						default: existing?.valid_to_offset_days },
					{ fieldname: 'fixed_valid_from', fieldtype: 'Date',
						label: 'Fixed Valid From',
						depends_on: "eval:doc.validity_mode=='Fixed Dates'",
						mandatory_depends_on: "eval:doc.validity_mode=='Fixed Dates'",
						default: existing?.fixed_valid_from },
					{ fieldname: 'fixed_valid_to', fieldtype: 'Date',
						label: 'Fixed Valid To',
						depends_on: "eval:doc.validity_mode=='Fixed Dates'",
						mandatory_depends_on: "eval:doc.validity_mode=='Fixed Dates'",
						default: existing?.fixed_valid_to },
					{ fieldname: 'max_qty_per_booking', fieldtype: 'Int',
						label: 'Max Qty Per Booking', default: existing?.max_qty_per_booking,
						description: '0 = tiada had.' },
					{ fieldname: 'max_total_qty', fieldtype: 'Int',
						label: 'Max Total Qty', default: existing?.max_total_qty,
						description: '0 = tiada had (kuantiti terjual dikira automatik).' },
					{ fieldname: 'sales_cutoff_enabled', fieldtype: 'Check',
						label: 'Enable Sales Cutoff',
						default: existing?.sales_cutoff_enabled ? 1 : 0 },
					{ fieldname: 'sales_cutoff_days_before_departure', fieldtype: 'Int',
						label: 'Cutoff (days before departure)',
						depends_on: 'eval:doc.sales_cutoff_enabled',
						mandatory_depends_on: 'eval:doc.sales_cutoff_enabled',
						default: existing?.sales_cutoff_days_before_departure ?? 7 },
				],
				primary_action_label: isEdit ? '💾 Simpan' : '＋ Cipta Package',
				primary_action: (values) => {
					// Pantas gagal — server mengesahkan semula kesemuanya.
					const cleanRates = rates.filter((r) => r.currency);
					if (!cleanRates.length) {
						frappe.msgprint('Sekurang-kurangnya satu baris Currency Rate diperlukan.');
						return;
					}
				if (values.applicable_to === 'Specific Trips Only'
						&& !scoping.filter((s) => s.trip || s.travel_date || s.package_offer).length) {
					frappe.msgprint('"Specific Trips Only" memerlukan sekurang-kurangnya satu baris Trip Scoping.');
					return;
				}
				const $btn = d.get_primary_btn().prop('disabled', true);
				taa('save_addon_package', {
					values: JSON.stringify({
						name: existing?.name || '', addon: addonName,
						...values,
						currency_rates: cleanRates,
						trip_scoping: scoping.filter((s) =>
							s.trip || s.travel_date || s.package_offer),
					}),
					}).then((res) => {
						d.hide();
						frappe.show_alert({
							message: `Package ${res.name} ${isEdit ? 'disimpan' : 'dicipta'}`,
							indicator: 'green',
						});
						if (onDone) onDone(res);
					}).catch(() => { /* frappe already shows it */ })
						.always(() => $btn.prop('disabled', false));
				},
			});
			d.$wrapper.addClass('tm-dim-modal');
			d.$wrapper.find('.modal-dialog').addClass('modal-lg');
			d.$body.append(`
				<p class="text-muted small mt-3 mb-2"><strong>💰 Currency Rates</strong> —
					satu baris per currency yang diisytiharkan (Travel Settings ›
					Multi Currency Account). SO addon dikeluarkan oleh company
					yang sepadan dengan currency rate dipilih customer.</p>
				<div class="table-responsive">
					<table class="table table-sm mb-0">
						<thead><tr>
							<th style="min-width:140px">Currency</th>
							<th style="min-width:120px">Unit Price</th>
							<th>Enabled</th>
							<th></th>
						</tr></thead>
						<tbody id="tm-tar-rows"></tbody>
					</table>
				</div>
				<button type="button" class="btn btn-outline btn-outline-primary btn-sm mt-2"
					id="tm-tar-add">+ Add Rate</button>
				<p class="text-muted small mt-4 mb-2"><strong>🎯 Trip Scoping</strong> —
					hadkan pakej kepada trip / Travel Date / Package Offer tertentu
					(hanya wajib bila Applicable To = Specific Trips Only).
					Pilih Trip dahulu untuk menapis Travel Date &amp; Offer.</p>
				<div class="table-responsive">
					<table class="table table-sm mb-0">
						<thead><tr>
							<th style="min-width:180px">Trip</th>
							<th style="min-width:180px">Travel Date</th>
							<th style="min-width:180px">Package Offer</th>
							<th></th>
						</tr></thead>
						<tbody id="tm-tsc-rows"></tbody>
					</table>
				</div>
				<button type="button" class="btn btn-outline btn-outline-primary btn-sm mt-2"
					id="tm-tsc-add">+ Add Scoping</button>
			`);

			// ── Grid CURRENCY RATES ──
			const renderRates = () => {
				const $rows = d.$body.find('#tm-tar-rows');
				// Opsyen paksi belum dimuat / tiada langsung — papar nota
				// (select tanpa <option> tidak boleh dipakai).
				if (!taCurOpts.length) {
					$rows.html('<tr><td colspan="4" class="text-muted small py-2">Memuat senarai currency… — jika kekal kosong, konfigurasikan Travel Settings › Multi Currency Account dahulu.</td></tr>');
					return;
				}
				$rows.html(rates.length ? rates.map((r, i) => `
					<tr data-i="${i}">
						<td><select class="form-control form-control-sm tm-tar-cur"
							data-i="${i}">
							${taCurOpts.map((o) => `
								<option value="${esc(o.currency)}" ${o.currency === r.currency ? 'selected' : ''}>
									${esc(o.currency)}${o.symbol ? ' (' + esc(o.symbol) + ')' : ''}</option>`).join('')}
						</select></td>
						<td><input type="number" step="0.01" min="0"
							class="form-control form-control-sm tm-tar-price"
							data-i="${i}" value="${r.unit_price ?? ''}"></td>
						<td class="text-center"><input type="checkbox"
							class="tm-tar-en" data-i="${i}" ${r.enabled ? 'checked' : ''}></td>
						<td><button type="button" class="btn btn-xs btn-danger tm-tar-del"
							data-i="${i}" title="Buang baris">✕</button></td>
					</tr>`).join('')
					: '<tr><td colspan="4" class="text-muted small py-2">Tiada baris — klik "+ Add Rate".</td></tr>');
			};
			d.$body.on('change', '.tm-tar-cur', function () {
				rates[$(this).data('i')].currency = $(this).val() || '';
			});
			d.$body.on('input', '.tm-tar-price', function () {
				const v = String(this.value).trim();
				rates[$(this).data('i')].unit_price = v === '' ? null : parseFloat(v);
			});
			d.$body.on('change', '.tm-tar-en', function () {
				rates[$(this).data('i')].enabled = $(this).is(':checked') ? 1 : 0;
			});
			d.$body.on('click', '.tm-tar-del', function () {
				rates.splice(parseInt($(this).attr('data-i'), 10), 1);
				renderRates();
			});
			d.$body.find('#tm-tar-add').on('click', () => {
				// Lalai: currency pertama yang belum dipakai (elak duplikasi
				// — validate doctype menolak currency berulang).
				const used = new Set(rates.map((r) => r.currency).filter(Boolean));
				const free = (taCurOpts || []).find((o) => o.currency && !used.has(o.currency));
				rates.push({ currency: free?.currency || '',
					unit_price: null, enabled: 1 });
				renderRates();
			});

			// ── Grid TRIP SCOPING ──
			// Link control dibina semula setiap render; nilai disimpan dulu
			// ke state `scoping` melalui callback change supaya tidak hilang.
			// RECONDITION Nov 2026: Travel Date difilter ikut trip baris
			// (status_editorial Active); Package Offer guna carian
			// search_package_offers_by_travel_date (offer berpaut TERUS
			// kepada Travel Date).
			const renderScoping = () => {
				const $rows = d.$body.find('#tm-tsc-rows');
				$rows.html(scoping.length ? scoping.map((s, i) => `
					<tr data-i="${i}">
						<td><div class="tm-tsc-trip"></div></td>
						<td><div class="tm-tsc-td"></div></td>
						<td><div class="tm-tsc-pkg"></div></td>
						<td><button type="button" class="btn btn-xs btn-danger tm-tsc-del"
							data-i="${i}" title="Buang baris">✕</button></td>
					</tr>`).join('')
					: '<tr><td colspan="4" class="text-muted small py-2">Tiada baris — pakej terbuka untuk SEMUA trip (All Trips).</td></tr>');
				$rows.find('tr[data-i]').each(function () {
					const i = parseInt($(this).attr('data-i'), 10);
					makeLink($(this).find('.tm-tsc-trip'), {
						fieldname: 'trip', doctype: 'Trip',
						value: scoping[i].trip, small: true,
						// GUARD nilai sama: set_value awal (mod edit) turut
						// menyalakan change — jangan kosongkan travel date /
						// offer melainkan trip BENAR-BENAR bertukar.
						set: (v) => {
							if (v === scoping[i].trip) { updateTdFilter(i); return; }
							scoping[i].trip = v;
							// Trip berubah → travel date & offer lama mungkin
							// tak lagi sah; kosongkan & refilter.
							if (scoping[i].travel_date || scoping[i].package_offer) {
								scoping[i].travel_date = '';
								scoping[i].package_offer = '';
								renderScoping();
							} else {
								updateTdFilter(i);
							}
						},
					});
					// Kawalan Link tambahan (bukan makeLink) supaya boleh bawa
					// filters DINAMIK / get_query custom:
					const tdCtrl = frappe.ui.form.make_control({
						parent: $(this).find('.tm-tsc-td'),
						df: {
							fieldtype: 'Link', fieldname: 'travel_date',
							options: 'Travel Date',
							filters: scoping[i].trip
								? { trip: scoping[i].trip, status_editorial: 'Active' }
								: { status_editorial: 'Active' },
							change: () => {
								const v = tdCtrl.get_value() || '';
								if (v === scoping[i].travel_date) return;  // guard set_value awal
								scoping[i].travel_date = v;
								scoping[i].package_offer = '';  // offer ikut date
								renderScoping();
							},
						},
						render_input: true, only_input: true,
					});
					tdCtrl.$input.addClass('form-control-sm');
					if (scoping[i].travel_date) tdCtrl.set_value(scoping[i].travel_date);
					const pkgCtrl = frappe.ui.form.make_control({
						parent: $(this).find('.tm-tsc-pkg'),
						df: {
							fieldtype: 'Link', fieldname: 'package_offer',
							options: 'Package Offer',
							get_query: () => ({
								query: 'travel_booking.api.addon_manager.search_package_offers_by_travel_date',
								filters: {
									trip: scoping[i].trip || '',
									travel_date: scoping[i].travel_date || '',
								},
							}),
							change: () => { scoping[i].package_offer = pkgCtrl.get_value() || ''; },
						},
						render_input: true, only_input: true,
					});
					pkgCtrl.$input.addClass('form-control-sm');
					if (scoping[i].package_offer) pkgCtrl.set_value(scoping[i].package_offer);
					// Simpan ref utk refilter travel date bila trip bertukar.
					$(this).data('td-ctrl', tdCtrl);
				});
			};
			const updateTdFilter = (i) => {
				const $tr = d.$body.find(`#tm-tsc-rows tr[data-i="${i}"]`);
				const tdCtrl = $tr.data('td-ctrl');
				if (tdCtrl) tdCtrl.df.filters = {
					status_editorial: 'Active',
					...(scoping[i].trip ? { trip: scoping[i].trip } : {}),
				};
			};
			d.$body.on('click', '.tm-tsc-del', function () {
				scoping.splice(parseInt($(this).attr('data-i'), 10), 1);
				renderScoping();
			});
			d.$body.find('#tm-tsc-add').on('click', () => {
				scoping.push({ trip: '', travel_date: '', package_offer: '' });
				renderScoping();
			});

			renderRates();
			renderScoping();
			d.show();
			// Muat opsyen currency paksi selepas dialog dibuka (select
			// dirender semula dengan pilihan sebenar).
			taa('get_rate_currency_options').then((opts) => {
				taCurOpts = opts || [];
				renderRates();
			}).catch(() => { taCurOpts = []; });
		}

		// ══════════════ DIALOG PADAM ADDON / PACKAGE ══════════════
		// [Dec 2026 arahan pemilik] BUANG validasi "taip nama" — pengesahan
		// frappe.confirm (modal popup) sahaja. Server menyekat pemadaman
		// bila masih dipaut (pakej / item jualan) — mesej rujukan
		// dipaparkan frappe.
		function ta_delete_dialog(addon, title, onDone) {
			frappe.confirm(
				`Padam addon <strong>${esc(title)}</strong>
					<span class="text-monospace text-small">(${esc(addon)})</span>
					selama-lamanya?<br>
					<small class="text-muted">Pemadaman DISEKAT bila masih ada
					pakej atau item jualan yang merujuknya — mesej sistem akan
					menyenaraikannya.</small>`,
				() => {
					taa('delete_trip_addon', { addon }).then(() => {
						frappe.show_alert({ message: `Addon ${addon} dipadam`,
							indicator: 'red' });
						if (onDone) onDone();
					}).catch(() => { /* frappe already shows it */ });
				});
		}

		function tap_delete_dialog(pkg, label, onDone) {
			frappe.confirm(
				`Padam package <strong>${esc(label)}</strong>
					<span class="text-monospace text-small">(${esc(pkg)})</span>
					selama-lamanya?<br>
					<small class="text-muted">Pemadaman DISEKAT bila masih ada
					Booking Addon Item yang merujuknya (sejarah jualan).</small>`,
				() => {
					taa('delete_addon_package', { package: pkg }).then(() => {
						frappe.show_alert({ message: `Package ${pkg} dipadam`,
							indicator: 'red' });
						if (onDone) onDone();
					}).catch(() => { /* frappe already shows it */ });
				});
		}

		// ══════════════ BULK EDIT / PADAM (senarai, Dec 2026) ══════════════
		// Ringkasan hasil bulk — alert ringkas bila bersih; msgprint dgn
		// senarai sebab bila ada skipped/failed (mirror
		// ttl_bulk_result_alert senarai Trip).
		const ta_bulk_result_alert = (fieldLabel, out) => {
			const updated = (out?.updated || out?.deleted || []).length;
			const skipped = out?.skipped || [];
			const failed = out?.failed || [];
			if (!skipped.length && !failed.length) {
				frappe.show_alert({
					message: `${fieldLabel}: ${updated} addon${updated === 1 ? '' : 's'} updated`,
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
		// nilai FieldGroup ikut fieldtype → Apply ke SEMUA addon dipilih.
		// Server (bulk_update_addons) memproses per rekod — updated/skipped/
		// failed dilaporkan; baris updated di-patch tempatan (tiada fetch).
		function ta_bulk_edit_dialog() {
			const names = [...taSel];
			const d = new frappe.ui.Dialog({
				title: `✏️ Bulk Edit — ${names.length} addon${names.length > 1 ? 's' : ''}`,
			});
			d.$body.html(`
				<div class="tm-ta-bulk">
					<div class="text-muted text-small mb-1">Pilih medan untuk dikemas
						kini pada semua addon dipilih:</div>
					<select class="form-control tm-ta-bulk-field">
						<option value="">— Select Field —</option>
						${TA_BULK_FIELDS.map((f) =>
							`<option value="${f.key}">${esc(f.label)}</option>`).join('')}
					</select>
					<div class="tm-ta-bulk-value" style="margin-top:10px;"></div>
					<div style="margin-top:10px;">
						<button type="button"
							class="btn btn-primary btn-sm tm-ta-bulk-apply" disabled>
							Apply to All</button>
					</div>
					<div class="text-muted text-small mt-2">Identiti addon (tajuk,
						deskripsi, imej) diubah melalui dialog ✏️ per baris. Nilai
						kosong ditolak.</div>
				</div>`);
			let fg = null;
			const $val = d.$body.find('.tm-ta-bulk-value');
			const $apply = d.$body.find('.tm-ta-bulk-apply');
			const getSel = () => TA_BULK_FIELDS.find(
				(f) => f.key === d.$body.find('.tm-ta-bulk-field').val());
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
						// Check: 0 (unchecked) ialah nilai sah — jangan reqd
						// (frappe papar "wajib" pada checkbox yang tidak ditanda).
						reqd: f.fieldtype === 'Check' ? 0 : 1,
					}],
					body: $val.get(0),
					// Enter TIDAK memicu aksi global Desk (trigger_primary_action).
					no_submit_on_enter: true,
				});
				fg.make();
				$apply.prop('disabled', false);
			};
			d.$body.find('.tm-ta-bulk-field').on('change', renderValue);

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
				// Check → normalkan ke 1/0 (0 = "tidak" adalah nilai sah);
				// medan lain kosong = ditolak.
				if (f.fieldtype === 'Check') v = v ? 1 : 0;
				if (v === '' || v == null) {
					frappe.show_alert({ message: 'Please enter a value',
						indicator: 'orange' });
					return;
				}
				const $btn = $(this).prop('disabled', true);
				try {
					const out = await taa('bulk_update_addons', {
						addons: names, field: f.key, value: String(v) });
					d.hide();
					// Patch baris tempatan dgn nilai EFEKTIF daripada server
					// (Check → int 0/1; teks → string) — tiada fetch.
					const vOut = out?.value != null ? out.value : v;
					(out?.updated || []).forEach((name) => {
						const row = taRows.find((r) => r.name === name);
						if (row) row[f.key] = vOut;
					});
					renderTaTable();
					taRefreshMeta();
					ta_bulk_result_alert(f.label, out);
				} catch (e) {
					// taa() sudah papar alert ralat — benarkan cuba semula
					$btn.prop('disabled', false);
				}
			});
			d.show();
		}

		// Bulk padam — frappe.confirm dgn kiraan sahaja (arahan pemilik
		// Dec 2026: cukup modal pengesahan — TIADA validasi taip nama).
		// Server (bulk_delete_addons) mengekang setiap addon dgn guard sama
		// dgn padam tunggal (pakej / item jualan); guard gagal = skipped
		// (+ sebab). Baris dipadam dibuang daripada taRows (in-place).
		function ta_bulk_delete_dialog() {
			const names = [...taSel];
			frappe.confirm(
				`Padam <strong>${names.length}</strong> addon terpilih?
					Tindakan ini <b>tidak boleh dibatalkan</b>.<br>
					<small class="text-muted">Addon yang masih ada pakej atau
					item jualan akan dilangkau (skipped) dan dilaporkan.</small>`,
				() => {
					taa('bulk_delete_addons', { addons: names }).then((out) => {
						const deleted = out?.deleted || [];
						const del = new Set(deleted);
						for (let i = taRows.length - 1; i >= 0; i--)
							if (del.has(taRows[i].name)) taRows.splice(i, 1);
						deleted.forEach((n) => taSel.delete(n));
						renderTaTable();
						taUpdateButtons();
						taRefreshMeta();
						ta_bulk_result_alert('Delete', {
							updated: deleted,
							skipped: out?.skipped || [],
							failed: out?.failed || [] });
					}).catch(() => { /* frappe already shows it */ });
				});
		}
