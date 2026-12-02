	/* ════════════════════════════════════════════════════════════════════
	   SEKSYEN: TRIP LIST — L1 (tm_trip_list.js)
	   ════════════════════════════════════════════════════════════════════
	   Senarai trip + ringkasan readiness + carian + kad jadual/telefon
	   dan pintu masuk wizard "New Trip".

	   [v10 Nov 2026] Susun atur SENARAI RUJUKAN (senarai booking) melalui
	   tmDataTable: tajuk + pill kiraan + butang utama (+ New Trip) → strip
	   ringkasan (.tblk-summary) → toolbar → kad telefon (<992px, kad
	   sendiri — bentuk kad rujukan) / jadual desktop (≥992px) → pager.
	   Carian kekal di SERVER (get_trips_list?search=) — corak asal.

	   [Dec 2026] BULK EDIT & DELETE (arahan pemilik — corak direktori
	   Travel Dates tm_dates_directory.js): kolum checkbox + select-all
	   header, butang ✏️ Bulk Edit / 🗑 di KIRI toolbar. Bulk edit terhad
	   kepada medan pentadbiran (status editorial, published, featured —
	   TRIP_BULK_EDIT_FIELDS server); identiti trip kekal di wizard/halaman
	   trip. Bulk delete guna pengesahan frappe.confirm sahaja (validasi
	   "taip nama" diBUANG — arahan pemilik); guard booking aktif/jualan
	   kekal di server (skipped + sebab).

	   Di-include ke dalam scope IIFE page oleh render_include
	   (concatenation server-side) — semua fungsi/const di sini HIDUP
	   dalam scope page travel_manager dan boleh merujuk closure shell
	   ($body, $bc, wrapper, state, breadcrumb, dsb.) secara terus.
	   API AWAM: load_trips() (dipanggil oleh router shell).
	   Backend: travel_booking.api.package_admin (helper `api` kongsi) —
	     bulk_update_trips / bulk_delete_trips.
	   ════════════════════════════════════════════════════════════════════ */

	// ── Helper & konstanta seksyen ──
	// Kebenaran (selari gate server): tulis = Manager/Operator,
	// padam = Tour Manager/System Manager sahaja.
	const ttlCanWrite = isManager || frappe.user.has_role('Tour Operator');
	const ttlCanDelete = isManager;
	// Katalog bulk edit — cermin TRIP_BULK_EDIT_FIELDS (package_admin.py).
	// Identiti trip (nama/organizer) SENGAJA tidak ditawarkan — diubah
	// melalui wizard/halaman trip.
	const TTL_BULK_FIELDS = [
		{ key: 'status', label: 'Status', fieldtype: 'Select',
			options: ['Pending Review', 'Active', 'Completed', 'Cancelled'] },
		{ key: 'published', label: 'Published (Web)', fieldtype: 'Check' },
		{ key: 'featured_trip', label: 'Featured Trip', fieldtype: 'Check' },
	];

	// Baris senarai terkini + pilihan (Set) — rujukan handler delegated
	// (dikemaskini setiap load; handler dipasang SEKALI di bawah — baris
	// dirender semula oleh pagination/sort/search). ttlRows ialah ARRAY
	// SAMA yang dipegang tmDataTable (serverSearch mengganti kandungan
	// in-place), jadi patch/splice tempatan terus dibuat tanpa fetch.
	let ttlRows = [];
	const ttlSel = new Set();
	let ttlDt = null;

	// Selaras checkbox select-all header dgn baris DIPAPAR semasa
	// (checked bila semua dipapar dipilih; indeterminate bila separa).
	const ttlSyncSelAll = () => {
		const boxes = $body.find('.tm-trip-sel').filter(':visible').toArray();
		const all = boxes.length > 0 && boxes.every((b) => b.checked);
		const some = boxes.some((b) => b.checked);
		$body.find('#tm-trip-selall').prop({ checked: all, indeterminate: some && !all });
	};

	// Kemas kini label/keadaan butang bulk (toolbar — kiri, corak senarai
	// rujukan: "Bulk Edit (n)" + ikon tong sampah sahaja).
	const ttlUpdateButtons = () => {
		const n = ttlSel.size;
		$body.find('#tm-trip-bulk-edit').prop('disabled', !n)
			.text(n ? `✏️ Bulk Edit (${n})` : '✏️ Bulk Edit');
		$body.find('#tm-trip-bulk-del').prop('disabled', !n)
			.text(n ? `🗑 ${n}` : '🗑');
	};

	// Pill kiraan tajuk selepas mutasi tempatan (bulk edit/padam).
	const ttlRefreshMeta = () => {
		$body.find('#tm-trips-count').text(ttlRows.length);
	};

	// Render semula jadual — tmDataTable.rerender jana semula tbody
	// (+thead) daripada ttlRows/ttlSel, kemudian selaras checkbox header.
	const renderTtlTable = () => {
		ttlDt?.rerender();
		ttlSyncSelAll();
	};

	// ════════════ TRIP (list) ════════════
	// Handler delegated (SEKALI sahaja) — baris jadual & kad telefon
	// dirender semula oleh carian/sort/pagination tmDataTable. Klik baris
	// → halaman trip; klik checkbox pilih DILANGKAAU (bulk, bukan navigasi).
	$body.off('click.tmTripList').on('click.tmTripList', '.tm-trip', function (ev) {
		if ($(ev.target).closest('input[type="checkbox"], button, a').length) return;
		frappe.set_route('travel-manager', 'trip', $(this).data('trip'));
	});
	// Checkbox baris — kemas kini Set pilihan + butang bulk.
	$body.on('change.tmTripList', '.tm-trip-sel', function () {
		const name = $(this).data('name');
		if (this.checked) ttlSel.add(name); else ttlSel.delete(name);
		ttlSyncSelAll(); ttlUpdateButtons();
	});
	// Select-all header — meliputi baris DIPAPAR semasa sahaja
	// (carian/penapis/pagination dihormati).
	$body.on('click.tmTripList', '#tm-trip-selall', function () {
		const checked = this.checked;
		$body.find('.tm-trip-sel').filter(':visible').each(function () {
			this.checked = checked;
			const name = $(this).data('name');
			if (checked) ttlSel.add(name); else ttlSel.delete(name);
		});
		ttlUpdateButtons();
	});
	// Re-sync header checkbox selepas re-render dalaman tmDataTable
	// (carian/penapis/sort/pagination — event bubble ke $body).
	$body.on('click.tmTripList input.tmTripList change.tmTripList',
		'#tm-trips-dt .tblk-pager .page-link[data-page], #tm-trips-dt th.tblk-sort[data-key], #tm-trips-dt .tblk-size, #tm-trips-dt .tblk-search, #tm-trips-dt .tblk-filter',
		() => setTimeout(ttlSyncSelAll, 0));
	// Butang bulk (toolbar atas) — label/keadaan dikemas kini
	// ttlUpdateButtons().
	$body.on('click.tmTripList', '#tm-trip-bulk-edit', () => { if (ttlSel.size) ttl_bulk_edit_dialog(); });
	$body.on('click.tmTripList', '#tm-trip-bulk-del', () => { if (ttlSel.size) ttl_bulk_delete_dialog(); });

	async function load_trips() {
		breadcrumb([
			{ label: 'Travel Manager', route: ['travel-manager'] },
			{ label: 'Trip' },
		]);
		$body.html(loading());

		const [tripsData, ready] = await Promise.all([
			tcc('get_trips_list', { limit: 60 }),
			tcc('get_readiness_summary', {}),
		]);
		const trips = tripsData?.trips || [];
		const s = ready?.summary || { ready: 0, warning: 0, error: 0 };
		// ttlRows pegang array SAMA yang dipegang tmDataTable (serverSearch
		// mengganti kandungan in-place) — pilihan dikosongkan setiap load.
		ttlRows = trips;
		ttlSel.clear();
		ttlDt = null;

		$body.html(`<div id="tm-trips-dt"></div>`);

		ttlDt = tmDataTable('#tm-trips-dt', trips, {
			title: '🧭 Trips',
			countId: 'tm-trips-count',
			persistKey: 'tm-trips-cols',
			actions: `<button type="button" class="btn btn-default btn-sm tm-new-trip">+ New Trip</button>`,
			// Butang bulk — diletakkan di KIRI toolbar (corak Bulk
			// Edit/Delete direktori Travel Dates / senarai rujukan).
			toolbarLeft: (ttlCanWrite || ttlCanDelete) ? `
				<div class="btn-group" role="group" aria-label="Bulk actions">
					${ttlCanWrite ? `<button type="button"
						class="btn btn-default btn-xs" id="tm-trip-bulk-edit"
						disabled>✏️ Bulk Edit</button>` : ''}
					${ttlCanDelete ? `<button type="button"
						class="btn btn-default btn-xs" id="tm-trip-bulk-del" disabled
						title="Padam trip dipilih (+ travel dates, offers, flight arrangement)">🗑</button>` : ''}
				</div>` : '',
			// Ringkasan readiness — skop PENUH (tidak dipengaruhi carian).
			summary: () => summaryStrip([
				{ label: 'Ready', value: s.ready || 0, tone: C.green },
				{ label: 'Warnings', value: s.warning || 0, tone: C.orange },
				{ label: 'Need action', value: s.error || 0, tone: C.red },
			]),
			headers: [
				// EXT {raw} — HTML mentah (checkbox select-all header).
				{ raw: `<input type="checkbox" id="tm-trip-selall"
					title="Pilih semua trip dipaparkan"/>` },
				'Trip', 'Type', 'Status', { text: 'Dates', cls: 'text-center' },
				{ text: 'Price from', cls: 'text-right' }, 'Route', 'Web',
			],
			rowHtml: (t) => `
				<tr class="tm-trip pointer" data-trip="${esc(t.name)}">
					<td class="text-center"><input type="checkbox" class="tm-trip-sel"
						data-name="${esc(t.name)}" ${ttlSel.has(t.name) ? 'checked' : ''}
						title="Pilih trip utk bulk edit/padam"/></td>
					<td>
						<div class="font-weight-bold">${esc(t.trip_name)}</div>
						<div class="text-muted text-small">${esc(t.name)}</div>
					</td>
					<td>${t.is_a_cruise_trip ? badge('🚢 Cruise', C.blue) : badge('✈️ Tour', C.orange)}</td>
					<td>${badge(t.status || 'Active', DEP_COLOR[t.status] || C.gray)}</td>
					<td class="text-center"><strong>${t.dates_count || 0}</strong></td>
					<td class="text-right">${t.min_price != null
						? esc(fmtNum(t.min_price)) : '<span class="text-extra-muted">—</span>'}</td>
					<td><div class="text-truncate tm-trip-route" style="max-width:260px"
						title="${esc(t.route || '-')}">${esc((t.route || '-').slice(0, 30))}</div></td>
					<td>${badge(t.published ? '🌐 Web' : '📝 Draft', t.published ? C.green : C.gray)}</td>
				</tr>`,
			// Kad telefon — bentuk kad rujukan (nama + status di atas, ID,
			// kiraan tarikh & harga dari, jenis + web di kaki). Checkbox
			// pilih disisip di kepala kad (kanan) — selari kad generik
			// tmDataTable (sel checkbox → kotak pilih kanan atas).
			card: (t) => `
				<div class="tblk-bkcard-top">
					<div class="tblk-bkcard-no">${esc(t.trip_name)}</div>
					<span class="tblk-bkcard-badges">${badge(t.status || 'Active',
						DEP_COLOR[t.status] || C.gray)}
						<input type="checkbox" class="tm-trip-sel ml-2"
							data-name="${esc(t.name)}" ${ttlSel.has(t.name) ? 'checked' : ''}
							title="Pilih trip utk bulk edit/padam"/></span>
				</div>
				<div class="tblk-bkcard-cust">${esc(t.name)}</div>
				<div class="tblk-bkcard-meta">
					📅 <b>${t.dates_count || 0}</b> dates${t.min_price != null
						? ` · 💰 from <b>${esc(fmtNum(t.min_price))}</b>` : ''}
				</div>
				<div class="tblk-bkcard-foot">
					<span>${t.is_a_cruise_trip ? badge('🚢 Cruise', C.blue) : badge('✈️ Tour', C.orange)}</span>
					${badge(t.published ? '🌐 Web' : '📝 Draft', t.published ? C.green : C.gray)}
				</div>`,
			serverSearch: (q) => tcc('get_trips_list', { search: q, limit: 60 })
				.then((res) => {
					const found = res?.trips || [];
					$body.find('#tm-trips-count').text(found.length);
					return found;
				}),
			searchPlaceholder: 'Search trips…',
			emptyMsg: 'No trips yet. Click "+ New Trip" to create one.',
			sortable: [
				null,
				{ key: 'name', val: (t) => (t.trip_name || '').toLowerCase() },
				{ key: 'type', val: (t) => (t.is_a_cruise_trip ? 1 : 0) },
				{ key: 'status', val: (t) => t.status || '' },
				{ key: 'dates', val: (t) => t.dates_count || 0 },
				{ key: 'price', val: (t) => t.min_price ?? -1 },
				{ key: 'route', val: (t) => t.route || '' },
				{ key: 'web', val: (t) => (t.published ? 1 : 0) },
			],
		});
		ttlUpdateButtons();
		ttlSyncSelAll();

		$body.find('.tm-new-trip').on('click', () =>
			frappe.set_route('travel-manager', 'trip', 'new-trip'));
	}

	// Ringkasan hasil bulk — alert ringkas bila bersih; msgprint dgn
	// senarai sebab bila ada skipped/failed (mirror tdd_bulk_result_alert).
	const ttl_bulk_result_alert = (fieldLabel, out) => {
		const updated = (out?.updated || out?.deleted || []).length;
		const skipped = out?.skipped || [];
		const failed = out?.failed || [];
		if (!skipped.length && !failed.length) {
			frappe.show_alert({
				message: `${fieldLabel}: ${updated} trip${updated === 1 ? '' : 's'} updated`,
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

	// ════════════ DIALOG BULK EDIT ════════════
	// Corak tdd_bulk_edit_dialog (direktori Travel Dates): pilih medan →
	// widget nilai FieldGroup ikut fieldtype → Apply ke SEMUA trip dipilih.
	// Server (bulk_update_trips) memproses per rekod — updated/skipped/
	// failed dilaporkan; baris updated di-patch tempatan (tiada fetch).
	function ttl_bulk_edit_dialog() {
		const names = [...ttlSel];
		const d = new frappe.ui.Dialog({
			title: `✏️ Bulk Edit — ${names.length} trip${names.length > 1 ? 's' : ''}`,
		});
		d.$body.html(`
			<div class="tm-trip-bulk">
				<div class="text-muted text-small mb-1">Pilih medan untuk dikemas
					kini pada semua trip dipilih:</div>
				<select class="form-control tm-trip-bulk-field">
					<option value="">— Select Field —</option>
					${TTL_BULK_FIELDS.map((f) =>
						`<option value="${f.key}">${esc(f.label)}</option>`).join('')}
				</select>
				<div class="tm-trip-bulk-value" style="margin-top:10px;"></div>
				<div style="margin-top:10px;">
					<button type="button"
						class="btn btn-primary btn-sm tm-trip-bulk-apply" disabled>
						Apply to All</button>
				</div>
				<div class="text-muted text-small mt-2">Status Active/Cancelled
					memerlukan Tour Manager (gate server). Identiti trip (nama,
					organizer) diubah pada halaman trip. Nilai kosong ditolak.</div>
			</div>`);
		let fg = null;
		const $val = d.$body.find('.tm-trip-bulk-value');
		const $apply = d.$body.find('.tm-trip-bulk-apply');
		const getSel = () => TTL_BULK_FIELDS.find(
			(f) => f.key === d.$body.find('.tm-trip-bulk-field').val());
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
		d.$body.find('.tm-trip-bulk-field').on('change', renderValue);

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
				const out = await api('bulk_update_trips', {
					trips: names, field: f.key, value: String(v) });
				d.hide();
				// Patch baris tempatan dgn nilai EFEKTIF daripada server
				// (Check → int 0/1; status → string) — tiada fetch.
				const vOut = out?.value != null ? out.value : v;
				(out?.updated || []).forEach((name) => {
					const row = ttlRows.find((r) => r.name === name);
					if (row) row[f.key] = vOut;
				});
				renderTtlTable();
				ttlRefreshMeta();
				ttl_bulk_result_alert(f.label, out);
			} catch (e) {
				// api() sudah papar alert ralat — benarkan cuba semula
				$btn.prop('disabled', false);
			}
		});
		d.show();
	}

	// ════════════ BULK PADAM ════════════
	// frappe.confirm dgn kiraan (arahan pemilik Dec 2026: cukup modal
	// pengesahan — TIADA validasi taip nama). Server (bulk_delete_trips)
	// mengekang setiap trip dgn guard sama dgn padam tunggal (booking
	// aktif / jualan live); guard gagal = skipped (+ sebab). Travel dates,
	// offers & flight arrangement ikut terpadam (totals dilaporkan).
	// Baris dipadam dibuang daripada ttlRows (in-place — tmDataTable
	// memegang rujukan array yang sama).
	function ttl_bulk_delete_dialog() {
		const names = [...ttlSel];
		frappe.confirm(
			`Padam <strong>${names.length}</strong> trip terpilih beserta
				SEMUA travel dates, offers & flight arrangement di dalamnya?
				Tindakan ini <b>tidak boleh dibatalkan</b>.<br>
				<small class="text-muted">Trip yang masih dipaut booking aktif
				atau jualan live akan dilangkau (skipped) dan dilaporkan.</small>`,
			() => {
				api('bulk_delete_trips', { trips: names }).then((out) => {
					const deleted = out?.deleted || [];
					const del = new Set(deleted);
					for (let i = ttlRows.length - 1; i >= 0; i--)
						if (del.has(ttlRows[i].name)) ttlRows.splice(i, 1);
					deleted.forEach((n) => ttlSel.delete(n));
					renderTtlTable();
					ttlUpdateButtons();
					ttlRefreshMeta();
					ttl_bulk_result_alert('Delete', {
						updated: deleted,
						skipped: out?.skipped || [],
						failed: out?.failed || [] });
					const t = out?.totals || {};
					if (t.travel_dates || t.offers)
						frappe.show_alert({
							message: `${t.travel_dates || 0} travel date & `
								+ `${t.offers || 0} offer ikut terpadam`,
							indicator: 'orange' });
				}).catch(() => { /* frappe already shows it */ });
			});
	}
