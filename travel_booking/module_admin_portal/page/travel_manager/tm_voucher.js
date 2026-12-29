// travel_booking/module_admin_portal/page/travel_manager/tm_voucher.js
// VOUCHER — DIREKTORI + SEJARAH PENGGUNAAN (routes 'vouchers/list',
// 'vouchers/history[/<VOUCHER>]')
//
// [v12 Dec 2026] Menu Sales: direktori SEMUA doctype Voucher. Carian
// server-side (kod/jenis/mata wang), penapis status, strip ringkasan,
// jumlah PENGGUNAAN SEBENAR (jadual Voucher Usage) dan toggle status
// Active/Inactive (Tour Manager / System Manager — server menguatkuasa).
// [v13 Dec 2026] LENGKAPKAN AKSES: ＋ New Voucher (dialog medan teras —
// kod/diskaun/validiti/had; skop trips/packages kekal borang doctype
// standard) dan Delete baris.
// [v14 Dec 2026] PECAHAN DIREKTORI (arahan pemilik):
//   • vouchers/list   — senarai pengurusan. Klik baris → MODAL DETAIL
//     (maklumat voucher); footer modal = Usage History / Deactivate(-
//     Activate) / Edit / Delete. Butang Delete baris DIBUANG — padam
//     hanya dari modal. Server SEKAT padaman bila voucher masih dipakai
//     (Voucher Usage / Booking / Reservation).
//   • vouchers/history[/<VOUCHER>] — sejarah penggunaan (Voucher Usage):
//     carian server (voucher/pelanggan/booking), penapis voucher, strip
//     ringkasan (jumlah diskaun + pelanggan).
//
// Di-include ke dalam scope IIFE page oleh render_include (concatenation)
// — kongsi closure dengan fail seksyen lain. Backend: voucher_admin
// (gateway `vch` kongsi tm_shared).
//
// Susun atur = SENARAI RUJUKAN (tm_addon_booking.js).

	/* ══════════════════════════════════════════════════════════════════════
	   SEKSYEN: VOUCHER DIREKTORI + SEJARAH (tm_voucher.js)
	   ══════════════════════════════════════════════════════════════════════ */

	// ── Keadaan seksyen ──
	let vchRows = [], vchTotal = 0, vchByStatus = {}, vchCurrencies = [];
	let vchUsageRows = [], vchUsageTotal = 0, vchUsageSummary = {},
		vchUsageFilter = null;
	// Semua mutasi voucher (toggle/cipta/padam) — manager sahaja.
	let vchCanManage = () =>
		frappe.user.has_role('Tour Manager')
		|| frappe.user.has_role('System Manager');

	const VCH_STATUS_COLORS = {
		'Active': C.green, 'Inactive': C.gray, 'Expired': C.orange,
	};
	const vchBadge = (label) => (label && VCH_STATUS_COLORS[label])
		? badge(label, VCH_STATUS_COLORS[label])
		: (label ? `<span class="text-muted">${esc(label)}</span>` : '<span class="text-muted">—</span>');

	// Nilai medan dalam grid info — kosong → em dash (corak stDash).
	const vchDash = (v, html) => (v ? (html || esc(v)) : '<span class="text-muted">—</span>');

	const vchSyncCount = () => $body.find('#tm-vch-count')
		.text(countPillText(vchRows.length, vchTotal));
	const vchUsageSyncCount = () => $body.find('#tm-vuh-count')
		.text(countPillText(vchUsageRows.length, vchUsageTotal));

	const vchSummaryHtml = () => summaryStrip([
		{ label: 'Voucher',
			value: vchTotal ? `${vchRows.length} / ${vchTotal}` : vchRows.length },
		...Object.entries(vchByStatus).filter(([, n]) => n)
			.map(([st, n]) => ({ label: st, value: n })),
		{ label: 'Usage (list)',
			value: fmtNum(vchRows.reduce((s, r) => s + (r.usage_count || 0), 0)) },
	]);

	const vchUsageSummaryHtml = () => summaryStrip([
		{ label: 'Usage',
			value: vchUsageTotal
				? `${vchUsageRows.length} / ${vchUsageTotal}` : vchUsageRows.length },
		{ label: 'Total Discount',
			value: fmtNum(vchUsageSummary.total_discount || 0) },
		{ label: 'Customers',
			value: fmtNum(vchUsageSummary.customers || 0) },
	]);

	const vchRowHtml = (r) => `
		<tr class="tm-vch-row" data-voucher="${esc(r.name)}"
			title="Click → voucher details">
			<td>
				<div class="font-weight-bold">${esc(r.name)}</div>
				<div class="text-muted text-small">${esc(r.currency || '')}</div>
			</td>
			<td class="text-nowrap">
				${r.discount_type === 'Fixed Amount'
					? esc(r.currency || '') + ' ' + fmtNum(r.discount_value)
					: (r.discount_value ?? 0) + '%'}
				<div class="text-muted text-small">${esc(r.discount_type || '')}</div>
			</td>
			<td class="text-nowrap">
				${esc(r.valid_from ? webFmtDate(r.valid_from) : '—')} →
				${esc(r.valid_until ? webFmtDate(r.valid_until) : '—')}
			</td>
			<td class="text-center">
				${r.max_usage || '∞'}
				${r.max_usage_per_customer
					? `<div class="text-muted text-small">${r.max_usage_per_customer} / customer</div>`
					: ''}
			</td>
			<td class="text-center">
				<strong class="${(r.usage_count || 0) > 0 ? '' : 'text-muted'}">
					${r.usage_count || 0}</strong>
				${(r.max_usage || 0) > 0
					? `<div class="text-muted text-small">/ ${r.max_usage}</div>` : ''}
			</td>
			<td>
				<div class="text-muted text-small">
					${r.trip_count || 0} trip · ${r.package_count || 0} offer ·
					${r.room_category_count || 0} room</div>
			</td>
			<td>${vchBadge(r.status)}</td>
			<td class="text-nowrap">
				${(r.status === 'Active' || r.status === 'Inactive') && vchCanManage()
					? `<button type="button" class="btn btn-xs btn-default tm-vch-toggle"
						data-voucher="${esc(r.name)}"
						data-next="${r.status === 'Active' ? 'Inactive' : 'Active'}">
						${r.status === 'Active' ? 'Deactivate' : 'Activate'}</button>`
					: ''}
				<a href="/app/voucher/${encodeURIComponent(r.name)}"
					class="btn btn-xs btn-default" target="_blank"
					title="Open the standard doctype form (full scope)">Edit</a>
			</td>
		</tr>`;

	const vchUsageRowHtml = (r) => `
		<tr class="tm-vuh-row">
			<td class="text-nowrap">${esc(webFmtDate(r.creation))}</td>
			<td>
				<div class="font-weight-bold">${esc(r.name)}</div>
				<div class="text-muted text-small">${esc(r.owner || '')}</div>
			</td>
			<td class="text-nowrap">${vchDash(r.voucher)}</td>
			<td>${vchDash(r.customer || r.customer_name,
				esc(r.customer_name || '') +
				(r.customer_name && r.customer
					? ` <span class="text-muted text-small">(${esc(r.customer)})</span>` : ''))}</td>
			<td>${vchDash(r.booking)}</td>
			<td class="text-right text-nowrap">${fmtNum(r.discount_amount)}</td>
		</tr>`;

	// ── Handler delegated — SEKALI sahaja. ──
	$body.on('click', '.tm-vch-toggle', function () {
		const $b = $(this);
		vch('set_voucher_status', {
			voucher: $b.data('voucher'), new_status: $b.data('next'),
		}).then(() => {
			frappe.show_alert({
				message: `Voucher ${$b.data('voucher')} → ${$b.data('next')}`,
				indicator: 'green',
			});
			load_vouchers();
		});
	});
	// Klik baris senarai → MODAL DETAIL. Klik pada butang/pautan dalam
	// baris TIDAK buka modal.
	$body.on('click', '.tm-vch-row', function (e) {
		if ($(e.target).closest('a, button').length) return;
		vchDetailDialog($(this).attr('data-voucher'));
	});
	$body.on('click', '#tm-vch-new', () => vchNewDialog());
	$body.on('click', '#tm-vuh-history', () =>
		frappe.set_route('travel-manager', 'vouchers', 'history'));
	$body.on('click', '#tm-vuh-clear', () =>
		frappe.set_route('travel-manager', 'vouchers', 'history'));
	$body.on('click', '#tm-vuh-back', () =>
		frappe.set_route('travel-manager', 'vouchers', 'list'));

	// Tutup dialog dan buang wrappernya daripada DOM — corak stCloseDialog
	// (tm_sales_team): Frappe Dialog.hide() membiarkan modal tersembunyi
	// bertimbun (DOM membesar pada setiap bukaan).
	const vchCloseDialog = (d) => {
		d.hide();
		d.$wrapper.remove();
	};

	// ══════════════ MODAL DETAIL VOUCHER ══════════════
	// Klik baris senarai → maklumat penuh voucher. FOOTER modal =
	// tindakan: Usage History (→ vouchers/history/<voucher>),
	// Deactivate/Activate, Edit (borang doctype, tab baharu) dan Delete
	// (pengesahan frappe.confirm — [v14] padam HANYA dari sini, bukan
	// pada baris senarai).
	const vchDetailDialog = (name) => {
		const r = vchRows.find((x) => x.name === name);
		if (!r) return;
		const d = new frappe.ui.Dialog({
			title: `🏷️ ${r.voucher_code || r.name}`,
			size: 'large',
		});
		d.$body.html(`
			${infoGrid('tm-vch-info', `
				${field('Status', vchBadge(r.status), 'col-6 col-md-3')}
				${field('Discount', r.discount_type === 'Fixed Amount'
					? vchDash(r.currency, esc(r.currency) + ' ' + fmtNum(r.discount_value))
					: (r.discount_value ?? 0) + '%'
						+ `<span class="text-muted text-small font-weight-normal"> (${esc(r.discount_type || '')})</span>`,
					'col-6 col-md-3')}
				${field('Currency', vchDash(r.currency), 'col-6 col-md-3')}
				${field('Last Modified', esc(webFmtDate(r.modified)), 'col-6 col-md-3')}
				${field('Valid From', esc(webFmtDate(r.valid_from)), 'col-6 col-md-3')}
				${field('Valid Until', esc(webFmtDate(r.valid_until)), 'col-6 col-md-3')}
				${field('Max Usage', r.max_usage || '∞', 'col-6 col-md-3')}
				${field('Max Usage / Customer', r.max_usage_per_customer || '∞', 'col-6 col-md-3')}
				${field('Usage (actual)', `<strong>${r.usage_count || 0}</strong>
					<span class="text-muted text-small font-weight-normal">by
					${r.usage_customers || 0} customer(s) — see Usage History</span>`,
					'col-6 col-md-6')}
				${field('Scope', `${r.trip_count || 0} trip · ${r.package_count || 0} offer ·
					${r.room_category_count || 0} room category
					<span class="text-muted text-small font-weight-normal">— full scope in the doctype form (Edit)</span>`,
					'col-12 col-md-6')}
			`)}
			<div class="text-muted text-small mt-2">Usage history and all actions are in the
				footer below.</div>
		`);

		// FOOTER — 4 tindakan (set_primary_action v17 = satu butang
		// sahaja; butang diappend terus ke .modal-footer, kiri → kanan).
		const close = () => vchCloseDialog(d);
		const footBtn = (label, cls, cb) => $('<button type="button"></button>')
			.addClass(`btn btn-sm ${cls}`).text(label).on('click', cb)
			.appendTo(d.footer.removeClass('hide'));

		footBtn('Usage History', 'btn-default', () => {
			close();
			frappe.set_route('travel-manager', 'vouchers', 'history', r.name);
		});
		if ((r.status === 'Active' || r.status === 'Inactive') && vchCanManage()) {
			footBtn(r.status === 'Active' ? 'Deactivate' : 'Activate',
				'btn-default', () => {
					const next = r.status === 'Active' ? 'Inactive' : 'Active';
					vch('set_voucher_status', {
						voucher: r.name, new_status: next,
					}).then(() => {
						close();
						frappe.show_alert({
							message: `Voucher ${r.name} → ${next}`,
							indicator: 'green',
						});
						load_vouchers();
					});
				});
		}
		footBtn('Edit', 'btn-primary', () =>
			window.open('/app/voucher/' + encodeURIComponent(r.name), '_blank'));
		if (vchCanManage()) {
			footBtn('🗑 Delete', 'btn-danger', () => {
				close();
				vchDeleteDialog(r.name, r.voucher_code);
			});
		}
		d.show();
	};

	// ══════════════ DIALOG ＋ NEW VOUCHER ══════════════
	// Medan teras sahaja (kod/diskaun/validiti/had) — skop trips/packages/
	// room categories kekal borang doctype standard (butang Edit modal).
	// Mata wang = pilihan paksi axis (get_vouchers → currencies); Fixed
	// Amount wajib currency (validate doctype menguatkuasakan).
	const vchNewDialog = () => {
		const d = new frappe.ui.Dialog({
			title: '＋ New Voucher',
			size: 'large',
		});
		const optHtml = (opts, sel) => opts.map(([v, l]) =>
			`<option value="${esc(v)}" ${String(sel || '') === String(v) ? 'selected' : ''}>${esc(l)}</option>`
		).join('');
		const curOpts = [['', '— none —']]
			.concat((vchCurrencies || []).map((c) => [c, c]));
		d.$body.html(`
			<div class="row">
				<div class="col-12 col-md-6">
					<div class="form-group">
						<label class="text-muted d-block" for="tm-vch-code">Voucher Code *</label>
						<input id="tm-vch-code" class="form-control" maxlength="140"
							style="text-transform:uppercase"
							placeholder="e.g. SUMMER10 (auto-uppercase)">
					</div>
					<div class="form-group">
						<label class="text-muted d-block" for="tm-vch-type">Discount Type *</label>
						<select id="tm-vch-type" class="form-control">
							${optHtml([['Percentage', 'Percentage'],
								['Fixed Amount', 'Fixed Amount']], 'Percentage')}
						</select>
					</div>
					<div class="form-group">
						<label class="text-muted d-block" for="tm-vch-value">Discount Value *</label>
						<input id="tm-vch-value" type="number" min="0" step="0.01"
							class="form-control" placeholder="e.g. 10">
					</div>
					<div class="form-group" id="tm-vch-cur-wrap">
						<label class="text-muted d-block" for="tm-vch-currency">Currency (Fixed Amount) *</label>
						${vchCurrencies.length
							? `<select id="tm-vch-currency" class="form-control">
								${optHtml(curOpts, vchCurrencies[0])}</select>`
							: `<input id="tm-vch-currency" class="form-control" maxlength="10"
								placeholder="e.g. MYR">`}
						<div class="text-muted text-small">Fixed Amount vouchers need a currency declared in
							Travel Settings &gt; Multi Currency Account.</div>
					</div>
				</div>
				<div class="col-12 col-md-6">
					<div class="form-group">
						<label class="text-muted d-block" for="tm-vch-status">Status</label>
						<select id="tm-vch-status" class="form-control">
							${optHtml([['Active', 'Active'], ['Inactive', 'Inactive']], 'Active')}
						</select>
					</div>
					<div class="row">
						<div class="col-6">
							<div class="form-group">
								<label class="text-muted d-block" for="tm-vch-from">Valid From *</label>
								<input id="tm-vch-from" type="date" class="form-control">
							</div>
						</div>
						<div class="col-6">
							<div class="form-group">
								<label class="text-muted d-block" for="tm-vch-until">Valid Until *</label>
								<input id="tm-vch-until" type="date" class="form-control">
							</div>
						</div>
					</div>
					<div class="row">
						<div class="col-6">
							<div class="form-group">
								<label class="text-muted d-block" for="tm-vch-max">Max Usage (total)</label>
								<input id="tm-vch-max" type="number" min="0" step="1"
									class="form-control" placeholder="∞ if empty">
							</div>
						</div>
						<div class="col-6">
							<div class="form-group">
								<label class="text-muted d-block" for="tm-vch-maxc">Max Usage / Customer</label>
								<input id="tm-vch-maxc" type="number" min="0" step="1"
									class="form-control">
							</div>
						</div>
					</div>
				</div>
			</div>
			<div class="text-muted text-small">Scope (trips / packages / room categories) can be set after
				creation — row modal → "Edit" opens the standard doctype form.</div>
		`);

		// Percentage tidak ber-currency (depends_on doctype) — sembunyi.
		const syncCur = () => d.$body.find('#tm-vch-cur-wrap').toggle(
			d.$body.find('#tm-vch-type').val() === 'Fixed Amount');
		d.$body.find('#tm-vch-type').on('change', syncCur);
		syncCur();

		d.set_primary_action('Create', () => {
			const val = (id) => (d.$body.find(id).val() || '').trim();
			const type = val('#tm-vch-type');
			const currency = val('#tm-vch-currency');
			const args = {
				voucher_code: val('#tm-vch-code'),
				discount_type: type,
				discount_value: val('#tm-vch-value'),
				currency: type === 'Fixed Amount' ? currency : '',
				status: val('#tm-vch-status'),
				valid_from: val('#tm-vch-from'),
				valid_until: val('#tm-vch-until'),
			};
			// Had pilihan — hantar HANYA bila diisi (API Optional[int]).
			if (val('#tm-vch-max')) args.max_usage = val('#tm-vch-max');
			if (val('#tm-vch-maxc')) args.max_usage_per_customer = val('#tm-vch-maxc');
			if (!args.voucher_code || !args.discount_value
				|| !args.valid_from || !args.valid_until
				|| (type === 'Fixed Amount' && !currency)) {
				frappe.show_alert({
					message: 'Fill the required fields (*) — Fixed Amount also needs a currency.',
					indicator: 'red',
				});
				return;
			}
			vch('create_voucher', args).then(() => {
				vchCloseDialog(d);
				frappe.show_alert({
					message: `Voucher ${args.voucher_code.toUpperCase()} created.`,
					indicator: 'green',
				});
				load_vouchers();
			}).catch(() => { /* frappe already shows it */ });
		});
		d.show();
	};

	// ══════════════ DIALOG PADAM VOUCHER ══════════════
	// Pengesahan frappe.confirm sahaja (corak cs_delete_dialog tm_cruise_
	// schedule). Server SEKAT pemadaman bila voucher masih dirujuk
	// (Voucher Usage / Booking / Booking Reservation) — mesej rujukan
	// dipaparkan frappe.
	const vchDeleteDialog = (name, code) => {
		frappe.confirm(
			`Delete voucher <strong>${esc(code || name)}</strong>
				<span class="text-monospace text-small">(${esc(name)})</span>
				permanently?<br>
				<small class="text-muted">Deletion is BLOCKED while the voucher still has
				usage history (Voucher Usage) or is linked to bookings / reservations —
				set it to Inactive instead; the system message will list the references.</small>`,
			() => {
				vch('delete_voucher', { voucher: name }).then(() => {
					frappe.show_alert({
						message: `Voucher ${name} deleted`,
						indicator: 'red',
					});
					load_vouchers();
				}).catch(() => { /* frappe already shows it */ });
			});
	};

	// Dipanggil shell handle_route() untuk kata kunci 'vouchers'
	// (segmen 'list' — lalai).
	async function load_vouchers() {
		$body.html(loading());
		await webFmtLoad();

		const data = await vch('get_vouchers', { limit: 500 });
		vchRows = (data?.rows || []).slice();
		vchTotal = data?.total || vchRows.length;
		vchByStatus = data?.by_status || {};
		vchCurrencies = data?.currencies || [];
		vchSyncCount();

		$body.html(`<div id="tm-vch-dt"></div>`);

		tmDataTable('#tm-vch-dt', vchRows, {
			title: '🏷️ Voucher',
			countId: 'tm-vch-count',
			actions: `
				${vchCanManage()
					? '<button type="button" class="btn btn-xs btn-primary" id="tm-vch-new">＋ New Voucher</button>'
					: ''}
				<button type="button" class="btn btn-xs btn-default" id="tm-vuh-history"
					title="Voucher usage history">🧾 Usage History</button>`,
			summary: vchSummaryHtml,
			pageSize: 25,
			pageSizeOptions: [10, 25, 50, 100],
			headers: [
				'Voucher', 'Discount', 'Valid', { text: 'Limit', cls: 'text-center' },
				{ text: 'Usage', cls: 'text-center' }, 'Scope', 'Status', '',
			],
			rowHtml: vchRowHtml,
			serverSearch: (q) => vch('get_vouchers', {
				search: (q || '').trim(), limit: 500,
			}).then((res) => {
				vchRows = (res?.rows || []).slice();
				vchTotal = res?.total || vchRows.length;
				vchSyncCount();
				return vchRows;
			}),
			persistKey: 'tm-vch-cols',
			searchPlaceholder: 'Search voucher code / type / currency…',
			emptyMsg: 'No vouchers found.',
			filters: [
				{ key: 'status', label: 'All status', of: (r) => r.status || '' },
				{ key: 'type', label: 'All types', of: (r) => r.discount_type || '' },
			],
			sortable: [
				{ key: 'code', val: (r) => (r.name || '').toLowerCase() },
				{ key: 'value', val: (r) => r.discount_value || 0 },
				{ key: 'from', val: (r) => r.valid_from || '' },
				{ key: 'until', val: (r) => r.valid_until || '' },
				{ key: 'max', val: (r) => r.max_usage || 0 },
				{ key: 'used', val: (r) => r.usage_count || 0 },
				{ key: 'status', val: (r) => r.status || '' },
			],
		});
		vchSyncCount();
	}

	// ══════════════ SEJARAH PENGGUNAAN (vouchers/history) ══════════════
	// Dipanggil shell handle_route(): 'vouchers/history' → SEMUA;
	// 'vouchers/history/<VOUCHER>' → TAPIS satu voucher (pautan footer
	// modal detail). Carian server-side, strip ringkasan agregat.
	async function load_voucher_history(voucher = null) {
		vchUsageFilter = voucher || null;
		$body.html(loading());
		breadcrumb([
			{ label: 'Travel Manager', route: ['travel-manager'] },
			{ label: 'Sales' },
			{ label: 'Voucher Usage History',
				route: vchUsageFilter
					? ['travel-manager', 'vouchers', 'history'] : null },
			...(vchUsageFilter ? [{ label: vchUsageFilter }] : []),
		]);
		await webFmtLoad();

		const data = await vch('get_voucher_usage', {
			voucher: vchUsageFilter || '', limit: 500 });
		vchUsageRows = (data?.rows || []).slice();
		vchUsageTotal = data?.total || vchUsageRows.length;
		vchUsageSummary = data?.summary || {};

		$body.html(`<div id="tm-vuh-dt"></div>`);

		tmDataTable('#tm-vuh-dt', vchUsageRows, {
			title: vchUsageFilter
				? `🧾 Voucher Usage — ${esc(vchUsageFilter)}`
				: '🧾 Voucher Usage History',
			countId: 'tm-vuh-count',
			actions: `
				${vchUsageFilter
					? `<button type="button" class="btn btn-xs btn-default" id="tm-vuh-clear"
						title="Show usage of all vouchers">⬅ All Vouchers</button>`
					: ''}
				<button type="button" class="btn btn-xs btn-default" id="tm-vuh-back"
					title="Back to voucher directory">🏷️ Voucher List</button>`,
			summary: vchUsageSummaryHtml,
			pageSize: 25,
			pageSizeOptions: [10, 25, 50, 100],
			headers: [
				'Date', 'Usage', 'Voucher', 'Customer', 'Booking',
				{ text: 'Discount', cls: 'text-right' },
			],
			rowHtml: vchUsageRowHtml,
			serverSearch: (q) => vch('get_voucher_usage', {
				voucher: vchUsageFilter || '', search: (q || '').trim(),
				limit: 500,
			}).then((res) => {
				vchUsageRows = (res?.rows || []).slice();
				vchUsageTotal = res?.total || vchUsageRows.length;
				vchUsageSummary = res?.summary || {};
				vchUsageSyncCount();
				return vchUsageRows;
			}),
			persistKey: 'tm-vuh-cols',
			searchPlaceholder: 'Search voucher / customer / booking…',
			emptyMsg: vchUsageFilter
				? `No usage recorded yet for ${esc(vchUsageFilter)}.`
				: 'No voucher usage recorded yet.',
			filters: vchUsageFilter ? [] : [
				{ key: 'voucher', label: 'All vouchers', of: (r) => r.voucher || '' },
			],
			sortable: [
				{ key: 'date', val: (r) => r.creation || '' },
				{ key: 'usage', val: (r) => (r.name || '').toLowerCase() },
				{ key: 'voucher', val: (r) => (r.voucher || '').toLowerCase() },
				{ key: 'customer',
					val: (r) => (r.customer_name || r.customer || '').toLowerCase() },
				{ key: 'booking', val: (r) => (r.booking || '').toLowerCase() },
				{ key: 'amount', val: (r) => parseFloat(r.discount_amount) || 0 },
			],
		});
		vchUsageSyncCount();
	}
