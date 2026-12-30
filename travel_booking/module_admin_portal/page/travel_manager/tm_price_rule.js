// travel_booking/module_admin_portal/page/travel_manager/tm_price_rule.js
// PRICE RULES — DIREKTORI + SEJARAH PENGGUNAAN (routes 'price-rules/list',
// 'price-rules/history[/<RULE>]')
//
// [v12 Dec 2026] Menu Sales: direktori SEMUA doctype Travel Price Rule
// (enjin diskaun harga — api/price_rule.py ialah engine dalaman).
// Carian server-side (nama/label promo), penapis aktif, strip ringkasan,
// ringkasan skop per baris dan toggle is_active (Tour Manager / System
// Manager — berkesan serta-merta pada harga baharu; enjin membaca
// is_active terus).
// [v15 Dec 2026] LENGKAPKAN AKSES + PECAHAN DIREKTORI (konsep voucher,
// arahan pemilik):
//   • price-rules/list   — senarai urus. ＋ New Price Rule (dialog medan
//     teras); klik baris → MODAL DETAIL; footer modal = Usage History /
//     Deactivate(-Activate) / Edit / Delete. Server SEKAT padaman bila
//     rule masih dirujuk snapshot Booking.applied_price_rules.
//   • price-rules/history[/<RULE>] — sejarah penggunaan: booking yang
//     membawa rule dalam snapshot promosi (carian server, penapis rule,
//     strip ringkasan).
//   Skop penuh (trips/group dates/packages/guest types) & Discount
//   Amounts (Fixed Amount) kekal borang doctype standard — Edit deep-link.
// [Dec 2026] RULE TAMBAHAN (is_stackable): lalai rule = Rule Tunggal
//   (best-only). Rule ditanda Stackable ditambah ATAS rule tunggal yang
//   menang — enjin api/price_rule.py. GUARD validate doctype: rule
//   Tambahan WAJIB ada scope, jadi ia hanya boleh ditanda di BORANG
//   doctype (Edit) bersama scope-nya — bukan dalam dialog cipta.
//   Badge "Stackable" pada senarai & modal detail (paparan sahaja).
//
// Di-include ke dalam scope IIFE page oleh render_include (concatenation)
// — kongsi closure dengan fail seksyen lain. Backend: price_rule_admin
// (gateway `prl` kongsi tm_shared).
//
// Susun atur = SENARAI RUJUKAN (tm_voucher.js — konsep direktori sama).

	/* ══════════════════════════════════════════════════════════════════════
	   SEKSYEN: PRICE RULE DIREKTORI + SEJARAH (tm_price_rule.js)
	   ══════════════════════════════════════════════════════════════════════ */

	// ── Keadaan seksyen ──
	let prlRows = [], prlTotal = 0, prlByActive = { active: 0, inactive: 0 };
	let prlUsageRows = [], prlUsageTotal = 0, prlUsageSummary = {},
		prlUsageFilter = null;
	// Semua mutasi price rule (toggle/cipta/padam) — manager sahaja.
	let prlCanManage = () =>
		frappe.user.has_role('Tour Manager')
		|| frappe.user.has_role('System Manager');

	const PRL_STATUS_COLORS = { Active: C.green, Inactive: C.gray };
	const prlBadge = (label) => (label && PRL_STATUS_COLORS[label])
		? badge(label, PRL_STATUS_COLORS[label])
		: (label ? `<span class="text-muted">${esc(label)}</span>` : '<span class="text-muted">—</span>');

	// Nilai medan dalam grid info — kosong → em dash (corak vchDash).
	const prlDash = (v, html) => (v ? (html || esc(v)) : '<span class="text-muted">—</span>');

	const prlSyncCount = () => $body.find('#tm-prl-count')
		.text(countPillText(prlRows.length, prlTotal));
	const prlUsageSyncCount = () => $body.find('#tm-pru-count')
		.text(countPillText(prlUsageRows.length, prlUsageTotal));

	const prlSummaryHtml = () => summaryStrip([
		{ label: 'Price Rule',
			value: prlTotal ? `${prlRows.length} / ${prlTotal}` : prlRows.length },
		{ label: 'Active', value: prlByActive.active || 0, tone: C.green },
		{ label: 'Inactive', value: prlByActive.inactive || 0, tone: C.gray },
	]);

	// Mode gabungan rule — Stackable (Rule Tambahan, ditambah atas rule
	// tunggal) vs Single (Rule Tunggal, best-only).
	const prlModeBadge = (r) => (r.is_stackable
		? badge('Stackable', C.blue) : '<span class="text-muted">Single rule</span>');

	const prlUsageSummaryHtml = () => summaryStrip([
		{ label: 'Booking',
			value: prlUsageTotal
				? `${prlUsageRows.length} / ${prlUsageTotal}` : prlUsageRows.length },
		{ label: 'Customers', value: fmtNum(prlUsageSummary.customers || 0) },
	]);

	// Ringkasan diskaun satu entri snapshot rule ("10%" / amount).
	const prlRuleDisc = (e) => e.discount_type === 'Fixed Amount'
		? fmtNum(e.value) : `${e.value ?? 0}%`;

	const prlRowHtml = (r) => `
		<tr class="tm-prl-row" data-rule="${esc(r.name)}"
			title="Click → price rule details">
			<td>
				<div class="font-weight-bold">${esc(r.rule_name || r.name)}
					${r.is_stackable ? prlModeBadge(r) : ''}</div>
				<div class="text-muted text-small">${esc(r.name)}${r.promo_label
					? ' · ' + esc(r.promo_label) : ''}</div>
			</td>
			<td class="text-center">${r.priority ?? 0}</td>
			<td class="text-nowrap">
				${esc(r.valid_from ? webFmtDate(r.valid_from) : '—')} →
				${esc(r.valid_until ? webFmtDate(r.valid_until) : '—')}
				${r.min_days_before_departure
					? `<div class="text-muted text-small">≥ ${r.min_days_before_departure} days before</div>`
					: ''}
			</td>
			<td class="text-nowrap">
				${r.discount_type === 'Fixed Amount' ? '<span class="text-muted">amount rows:</span> ' : ''}
				${r.discount_type === 'Fixed Amount'
					? `${r.amount_count || 0}`
					: `<strong>${r.discount_percent ?? 0}%</strong>`}
				<div class="text-muted text-small">${esc(r.discount_type || '')}</div>
			</td>
			<td>
				<div class="text-muted text-small">
					${r.trip_count || 0} trip · ${r.group_date_count || 0} date ·
					${r.package_count || 0} offer · ${r.guest_type_count || 0} guest</div>
			</td>
			<td class="text-center">
				${r.is_active
					? badge('Active', C.green) : badge('Inactive', C.gray)}
			</td>
			<td class="text-nowrap">
				${prlCanManage()
					? `<button type="button" class="btn btn-xs btn-default tm-prl-toggle"
						data-rule="${esc(r.name)}"
						data-next="${r.is_active ? 0 : 1}">
						${r.is_active ? 'Deactivate' : 'Activate'}</button>`
					: ''}
				<a href="/app/travel-price-rule/${encodeURIComponent(r.name)}"
					class="btn btn-xs btn-default" target="_blank"
					title="Open the standard doctype form (full scope)">Edit</a>
			</td>
		</tr>`;

	const prlUsageRowHtml = (r) => {
		const applied = (r.rules_applied || []);
		const first = applied[0];
		const rulesCell = applied.length
			? `<div class="font-weight-bold">${esc(first.rule || '')}
				${first.discount_type
					? `<span class="text-muted text-small"> ${esc(prlRuleDisc(first))}</span>` : ''}</div>
				${first.label ? `<div class="text-muted text-small">${esc(first.label)}</div>` : ''}
				${applied.length > 1
					? `<div class="text-muted text-small">+${applied.length - 1} more rule(s)</div>` : ''}`
			: '<span class="text-muted">—</span>';
		return `
		<tr class="tm-pru-row">
			<td class="text-nowrap">${esc(webFmtDate(r.creation))}</td>
			<td>
				<div class="font-weight-bold">${esc(r.name)}</div>
				${r.booking_number && r.booking_number !== r.name
					? `<div class="text-muted text-small">${esc(r.booking_number)}</div>` : ''}
			</td>
			<td>${prlDash(r.customer || r.customer_name,
				esc(r.customer_name || '') +
				(r.customer_name && r.customer
					? ` <span class="text-muted text-small">(${esc(r.customer)})</span>` : ''))}</td>
			<td>${prlDash(r.status)}</td>
			<td>${rulesCell}</td>
			<td class="text-right text-nowrap">${fmtNum(r.price_rule_discount)}
				${r.snapshot_currency
					? `<div class="text-muted text-small">${esc(r.snapshot_currency)}</div>` : ''}</td>
		</tr>`;
	};

	// ── Handler delegated — SEKALI sahaja. ──
	$body.on('click', '.tm-prl-toggle', function () {
		const $b = $(this);
		prl('set_price_rule_active', {
			rule: $b.data('rule'), is_active: $b.data('next'),
		}).then(() => {
			frappe.show_alert({
				message: `Price rule ${$b.data('rule')} → ` +
					($b.data('next') === 1 ? 'Active' : 'Inactive'),
				indicator: 'green',
			});
			load_price_rules();
		});
	});
	// Klik baris senarai → MODAL DETAIL. Klik pada butang/pautan dalam
	// baris TIDAK buka modal.
	$body.on('click', '.tm-prl-row', function (e) {
		if ($(e.target).closest('a, button').length) return;
		prlDetailDialog($(this).attr('data-rule'));
	});
	$body.on('click', '#tm-prl-new', () => prlNewDialog());
	$body.on('click', '#tm-pru-history', () =>
		frappe.set_route('travel-manager', 'price-rules', 'history'));
	$body.on('click', '#tm-pru-clear', () =>
		frappe.set_route('travel-manager', 'price-rules', 'history'));
	$body.on('click', '#tm-pru-back', () =>
		frappe.set_route('travel-manager', 'price-rules', 'list'));

	// Tutup dialog dan buang wrappernya daripada DOM — corak vchCloseDialog.
	const prlCloseDialog = (d) => {
		d.hide();
		d.$wrapper.remove();
	};

	// ══════════════ MODAL DETAIL PRICE RULE ══════════════
	// Klik baris senarai → maklumat penuh rule. FOOTER modal = tindakan:
	// Usage History (→ price-rules/history/<rule>), Deactivate/Activate,
	// Edit (borang doctype, tab baharu) dan Delete (frappe.confirm —
	// [v15] padam HANYA dari sini). Server SEKAT padaman bila rule masih
	// dirujuk snapshot Booking.applied_price_rules.
	const prlDetailDialog = (name) => {
		const r = prlRows.find((x) => x.name === name);
		if (!r) return;
		const d = new frappe.ui.Dialog({
			title: `💹 ${r.rule_name || r.name}`,
			size: 'large',
		});
		d.$body.html(`
			${infoGrid('tm-prl-info', `
				${field('Status', r.is_active ? badge('Active', C.green)
					: badge('Inactive', C.gray), 'col-6 col-md-3')}
				${field('Discount', r.discount_type === 'Fixed Amount'
					? `${r.amount_count || 0} amount row(s)
						<span class="text-muted text-small font-weight-normal"> (Fixed Amount — rows in the doctype form)</span>`
					: `<strong>${r.discount_percent ?? 0}%</strong>
						<span class="text-muted text-small font-weight-normal"> (Percentage)</span>`,
					'col-6 col-md-3')}
				${field('Priority', r.priority ?? 0, 'col-6 col-md-3')}
				${field('Stacking', prlModeBadge(r), 'col-6 col-md-3')}
				${field('Last Modified', esc(webFmtDate(r.modified)), 'col-6 col-md-3')}
				${field('Valid From', esc(webFmtDate(r.valid_from)), 'col-6 col-md-3')}
				${field('Valid Until', esc(webFmtDate(r.valid_until)), 'col-6 col-md-3')}
				${field('Min Days Before Departure', r.min_days_before_departure || '—', 'col-6 col-md-3')}
				${field('Promo Label', prlDash(r.promo_label), 'col-6 col-md-3')}
				${field('Scope', `${r.trip_count || 0} trip · ${r.group_date_count || 0} group date ·
					${r.package_count || 0} offer · ${r.guest_type_count || 0} guest type
					<span class="text-muted text-small font-weight-normal">— full scope in the doctype form (Edit)</span>`,
					'col-12 col-md-6')}
			`)}
			<div class="text-muted text-small mt-2">Usage history and all actions are in the
				footer below. The engine reads is_active live — toggling is
				effective immediately for new prices.</div>
		`);

		// FOOTER — 4 tindakan (corak vchDetailDialog — append terus ke
		// .modal-footer, kiri → kanan).
		const close = () => prlCloseDialog(d);
		const footBtn = (label, cls, cb) => $('<button type="button"></button>')
			.addClass(`btn btn-sm ${cls}`).text(label).on('click', cb)
			.appendTo(d.footer.removeClass('hide'));

		footBtn('Usage History', 'btn-default', () => {
			close();
			frappe.set_route('travel-manager', 'price-rules', 'history', r.name);
		});
		footBtn(r.is_active ? 'Deactivate' : 'Activate', 'btn-default', () => {
			const next = r.is_active ? 0 : 1;
			prl('set_price_rule_active', {
				rule: r.name, is_active: next,
			}).then(() => {
				close();
				frappe.show_alert({
					message: `Price rule ${r.name} → ${next ? 'Active' : 'Inactive'}`,
					indicator: 'green',
				});
				load_price_rules();
			});
		});
		footBtn('Edit', 'btn-primary', () =>
			window.open('/app/travel-price-rule/' + encodeURIComponent(r.name), '_blank'));
		if (prlCanManage()) {
			footBtn('🗑 Delete', 'btn-danger', () => {
				close();
				prlDeleteDialog(r.name, r.rule_name);
			});
		}
		d.show();
	};

	// ══════════════ DIALOG ＋ NEW PRICE RULE ══════════════
	// PERCENTAGE sahaja — medan teras (nama/percent/validiti/prioriti).
	// Fixed Amount WAJIB rows Discount Amount (currency + amount) per
	// validate doctype → diurus di borang doctype standard (butang Edit
	// modal), sama seperti skop trips/packages/guest types.
	const prlNewDialog = () => {
		const d = new frappe.ui.Dialog({
			title: '＋ New Price Rule',
			size: 'large',
		});
		d.$body.html(`
			<div class="row">
				<div class="col-12 col-md-6">
					<div class="form-group">
						<label class="text-muted d-block" for="tm-prl-name">Rule Name *</label>
						<input id="tm-prl-name" class="form-control" maxlength="140"
							placeholder="e.g. Ramadan Early Bird">
					</div>
					<div class="form-group">
						<label class="text-muted d-block" for="tm-prl-label">Promo Label</label>
						<input id="tm-prl-label" class="form-control" maxlength="140"
							placeholder="Shown on the website, e.g. SAVE 10%">
					</div>
					<div class="form-group">
						<label class="text-muted d-block" for="tm-prl-pct">Discount Percent *</label>
						<input id="tm-prl-pct" type="number" min="0.01" max="100" step="0.01"
							class="form-control" placeholder="e.g. 10">
						<div class="text-muted text-small">Percentage only — Fixed Amount rules need
							Discount Amount rows (currency + amount) and are managed in the
							standard doctype form.</div>
					</div>
					<div class="form-check">
						<input id="tm-prl-active" type="checkbox" class="form-check-input" checked>
						<label class="form-check-label" for="tm-prl-active">
							Active — effective immediately for new prices</label>
					</div>
					<div class="text-muted text-small mt-2">To make this an <strong>additional
						(stackable)</strong> rule instead of a single best-only rule, tick
						"Stackable" in the doctype form together with its scope — a stackable
						rule must have at least one scope (validate enforces it).</div>
				</div>
				<div class="col-12 col-md-6">
					<div class="row">
						<div class="col-6">
							<div class="form-group">
								<label class="text-muted d-block" for="tm-prl-from">Valid From *</label>
								<input id="tm-prl-from" type="date" class="form-control">
							</div>
						</div>
						<div class="col-6">
							<div class="form-group">
								<label class="text-muted d-block" for="tm-prl-until">Valid Until *</label>
								<input id="tm-prl-until" type="date" class="form-control">
							</div>
						</div>
					</div>
					<div class="row">
						<div class="col-6">
							<div class="form-group">
								<label class="text-muted d-block" for="tm-prl-prio">Priority</label>
								<input id="tm-prl-prio" type="number" step="1"
									class="form-control" value="0">
							</div>
						</div>
						<div class="col-6">
							<div class="form-group">
								<label class="text-muted d-block" for="tm-prl-mind">Min Days Before Departure</label>
								<input id="tm-prl-mind" type="number" min="0" step="1"
									class="form-control" value="0">
							</div>
						</div>
					</div>
					<div class="text-muted text-small">Scope (trips / group dates / packages /
						guest types) is empty by default — set it after creation via the
						modal "Edit" (doctype form).</div>
				</div>
			</div>
		`);

		d.set_primary_action('Create', () => {
			const val = (id) => (d.$body.find(id).val() || '').trim();
			const args = {
				rule_name: val('#tm-prl-name'),
				promo_label: val('#tm-prl-label'),
				discount_type: 'Percentage',
				discount_percent: val('#tm-prl-pct'),
				valid_from: val('#tm-prl-from'),
				valid_until: val('#tm-prl-until'),
				priority: val('#tm-prl-prio') || 0,
				min_days_before_departure: val('#tm-prl-mind') || 0,
				is_active: d.$body.find('#tm-prl-active').is(':checked') ? 1 : 0,
			};
			if (!args.rule_name || !args.discount_percent
				|| !args.valid_from || !args.valid_until) {
				frappe.show_alert({
					message: 'Fill the required fields (*) — including Discount Percent.',
					indicator: 'red',
				});
				return;
			}
			prl('create_price_rule', args).then((res) => {
				prlCloseDialog(d);
				frappe.show_alert({
					message: `Price rule ${res?.name || args.rule_name} created.`,
					indicator: 'green',
				});
				load_price_rules();
			}).catch(() => { /* frappe already shows it */ });
		});
		d.show();
	};

	// ══════════════ DIALOG PADAM PRICE RULE ══════════════
	// Pengesahan frappe.confirm sahaja (corak vchDeleteDialog). Server
	// SEKAT pemadaman bila rule masih dirujuk snapshot
	// Booking.applied_price_rules — mesej rujukan dipaparkan frappe.
	const prlDeleteDialog = (name, ruleName) => {
		frappe.confirm(
			`Delete price rule <strong>${esc(ruleName || name)}</strong>
				<span class="text-monospace text-small">(${esc(name)})</span>
				permanently?<br>
				<small class="text-muted">Deletion is BLOCKED while bookings still carry this
				rule in their applied-rules snapshot — deactivate it instead;
				the system message will list the references.</small>`,
			() => {
				prl('delete_price_rule', { rule: name }).then(() => {
					frappe.show_alert({
						message: `Price rule ${name} deleted`,
						indicator: 'red',
					});
					load_price_rules();
				}).catch(() => { /* frappe already shows it */ });
			});
	};

	// Dipanggil shell handle_route() untuk kata kunci 'price-rules'
	// (segmen 'list' — lalai).
	async function load_price_rules() {
		$body.html(loading());
		await webFmtLoad();

		const data = await prl('get_price_rules', { limit: 500 });
		prlRows = (data?.rows || []).slice();
		prlTotal = data?.total || prlRows.length;
		prlByActive = data?.by_active || { active: 0, inactive: 0 };
		prlSyncCount();

		$body.html(`<div id="tm-prl-dt"></div>`);

		tmDataTable('#tm-prl-dt', prlRows, {
			title: '💹 Price Rules',
			countId: 'tm-prl-count',
			actions: `
				${prlCanManage()
					? '<button type="button" class="btn btn-xs btn-primary" id="tm-prl-new">＋ New Price Rule</button>'
					: ''}
				<button type="button" class="btn btn-xs btn-default" id="tm-pru-history"
					title="Price rule usage history">🧾 Usage History</button>`,
			summary: prlSummaryHtml,
			pageSize: 25,
			pageSizeOptions: [10, 25, 50, 100],
			headers: [
				'Rule', { text: 'Priority', cls: 'text-center' }, 'Valid',
				'Discount', 'Scope', { text: 'Status', cls: 'text-center' }, '',
			],
			rowHtml: prlRowHtml,
			serverSearch: (q) => prl('get_price_rules', {
				search: (q || '').trim(), limit: 500,
			}).then((res) => {
				prlRows = (res?.rows || []).slice();
				prlTotal = res?.total || prlRows.length;
				prlSyncCount();
				return prlRows;
			}),
			persistKey: 'tm-prl-cols',
			searchPlaceholder: 'Search rule name / promo label…',
			emptyMsg: 'No price rules found.',
			filters: [
				{ key: 'active', label: 'All status',
					of: (r) => (r.is_active ? 'Active' : 'Inactive') },
				{ key: 'type', label: 'All types', of: (r) => r.discount_type || '' },
				{ key: 'stack', label: 'All modes',
					of: (r) => (r.is_stackable ? 'Stackable' : 'Single rule') },
			],
			sortable: [
				{ key: 'name', val: (r) => (r.rule_name || r.name || '').toLowerCase() },
				{ key: 'prio', val: (r) => r.priority || 0 },
				{ key: 'from', val: (r) => r.valid_from || '' },
				{ key: 'until', val: (r) => r.valid_until || '' },
				{ key: 'disc', val: (r) => r.discount_percent || 0 },
				{ key: 'status', val: (r) => (r.is_active ? 1 : 0) },
			],
		});
		prlSyncCount();
	}

	// ══════════════ SEJARAH PENGGUNAAN (price-rules/history) ══════════════
	// Dipanggil shell handle_route(): 'price-rules/history' → SEMUA;
	// 'price-rules/history/<RULE>' → TAPIS satu rule (pautan footer modal
	// detail). Sumber = snapshot Booking.applied_price_rules.
	async function load_price_rule_history(rule = null) {
		prlUsageFilter = rule || null;
		$body.html(loading());
		breadcrumb([
			{ label: 'Travel Manager', route: ['travel-manager'] },
			{ label: 'Sales' },
			{ label: 'Price Rule Usage History',
				route: prlUsageFilter
					? ['travel-manager', 'price-rules', 'history'] : null },
			...(prlUsageFilter ? [{ label: prlUsageFilter }] : []),
		]);
		await webFmtLoad();

		const data = await prl('get_price_rule_usage', {
			rule: prlUsageFilter || '', limit: 500 });
		prlUsageRows = (data?.rows || []).slice();
		prlUsageTotal = data?.total || prlUsageRows.length;
		prlUsageSummary = data?.summary || {};

		$body.html(`<div id="tm-pru-dt"></div>`);

		tmDataTable('#tm-pru-dt', prlUsageRows, {
			title: prlUsageFilter
				? `🧾 Price Rule Usage — ${esc(prlUsageFilter)}`
				: '🧾 Price Rule Usage History',
			countId: 'tm-pru-count',
			actions: `
				${prlUsageFilter
					? `<button type="button" class="btn btn-xs btn-default" id="tm-pru-clear"
						title="Show usage of all rules">⬅ All Rules</button>`
					: ''}
				<button type="button" class="btn btn-xs btn-default" id="tm-pru-back"
					title="Back to price rule directory">💹 Price Rule List</button>`,
			summary: prlUsageSummaryHtml,
			pageSize: 25,
			pageSizeOptions: [10, 25, 50, 100],
			headers: [
				'Date', 'Booking', 'Customer', 'Status', 'Rule Applied',
				{ text: 'Rule Discount', cls: 'text-right' },
			],
			rowHtml: prlUsageRowHtml,
			serverSearch: (q) => prl('get_price_rule_usage', {
				rule: prlUsageFilter || '', search: (q || '').trim(),
				limit: 500,
			}).then((res) => {
				prlUsageRows = (res?.rows || []).slice();
				prlUsageTotal = res?.total || prlUsageRows.length;
				prlUsageSummary = res?.summary || {};
				prlUsageSyncCount();
				return prlUsageRows;
			}),
			persistKey: 'tm-pru-cols',
			searchPlaceholder: 'Search booking / customer…',
			emptyMsg: prlUsageFilter
				? `No usage recorded yet for ${esc(prlUsageFilter)}.`
				: 'No price rule usage recorded yet.',
			filters: prlUsageFilter ? [] : [
				{ key: 'status', label: 'All booking status',
					of: (r) => r.status || '' },
			],
			sortable: [
				{ key: 'date', val: (r) => r.creation || '' },
				{ key: 'booking', val: (r) => (r.name || '').toLowerCase() },
				{ key: 'customer',
					val: (r) => (r.customer_name || r.customer || '').toLowerCase() },
				{ key: 'status', val: (r) => r.status || '' },
				{ key: 'rules', val: (r) => r.rules_count || 0 },
				{ key: 'disc', val: (r) => parseFloat(r.price_rule_discount) || 0 },
			],
		});
		prlUsageSyncCount();
	}
