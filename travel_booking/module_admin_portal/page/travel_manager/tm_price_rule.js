// travel_booking/module_admin_portal/page/travel_manager/tm_price_rule.js
// PRICE RULES — DIREKTORI TRAVEL PRICE RULE (route 'price-rules')
//
// [v12 Dec 2026] Menu Sales: direktori SEMUA doctype Travel Price Rule
// (enjin diskaun harga — api/price_rule.py ialah engine dalaman).
// Carian server-side (nama/label promo), penapis aktif, strip ringkasan,
// ringkasan skop per baris (trips/group dates/packages/guest types) dan
// toggle is_active (Tour Manager / System Manager — berkesan serta-merta
// pada harga baharu; enjin membaca is_active terus).
// Sunting penuh peraturan (amount per guest type, prioriti) kekal di
// borang doctype standard — butang "Edit" baris deep-link.
//
// Di-include ke dalam scope IIFE page oleh render_include (concatenation)
// — kongsi closure dengan fail seksyen lain. Backend: price_rule_admin
// (gateway `prl` kongsi tm_shared).
//
// Susun atur = SENARAI RUJUKAN (tm_addon_booking.js).

	/* ══════════════════════════════════════════════════════════════════════
	   SEKSYEN: PRICE RULE DIREKTORI (tm_price_rule.js)
	   ══════════════════════════════════════════════════════════════════════ */

	// ── Keadaan seksyen ──
	let prlRows = [], prlTotal = 0, prlByActive = { active: 0, inactive: 0 };
	let prlCanToggle = () =>
		frappe.user.has_role('Tour Manager')
		|| frappe.user.has_role('System Manager');

	const prlSyncCount = () => $body.find('#tm-prl-count')
		.text(countPillText(prlRows.length, prlTotal));

	const prlSummaryHtml = () => summaryStrip([
		{ label: 'Price Rule',
			value: prlTotal ? `${prlRows.length} / ${prlTotal}` : prlRows.length },
		{ label: 'Aktif', value: prlByActive.active || 0, tone: C.green },
		{ label: 'Tidak aktif', value: prlByActive.inactive || 0, tone: C.gray },
	]);

	const prlRowHtml = (r) => `
		<tr class="tm-prl-row" data-rule="${esc(r.name)}">
			<td>
				<div class="font-weight-bold">${esc(r.rule_name || r.name)}</div>
				<div class="text-muted text-small">${esc(r.name)}${r.promo_label
					? ' · ' + esc(r.promo_label) : ''}</div>
			</td>
			<td class="text-center">${r.priority ?? 0}</td>
			<td class="text-nowrap">
				${esc(r.valid_from ? webFmtDate(r.valid_from) : '—')} →
				${esc(r.valid_until ? webFmtDate(r.valid_until) : '—')}
				${r.min_days_before_departure
					? `<div class="text-muted text-small">≥ ${r.min_days_before_departure} hari sebelum</div>`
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
					? badge('Aktif', C.green) : badge('Tidak Aktif', C.gray)}
			</td>
			<td class="text-nowrap">
				${prlCanToggle()
					? `<button type="button" class="btn btn-xs btn-default tm-prl-toggle"
						data-rule="${esc(r.name)}"
						data-next="${r.is_active ? 0 : 1}">
						${r.is_active ? 'Nyahaktif' : 'Aktifkan'}</button>`
					: ''}
				<a href="/app/travel-price-rule/${encodeURIComponent(r.name)}"
					class="btn btn-xs btn-default" target="_blank"
					title="Buka borang doctype standard (skop penuh)">Edit</a>
			</td>
		</tr>`;

	// Handler delegated — SEKALI sahaja.
	$body.on('click', '.tm-prl-toggle', function () {
		const $b = $(this);
		prl('set_price_rule_active', {
			rule: $b.data('rule'), is_active: $b.data('next'),
		}).then(() => {
			frappe.show_alert({
				message: `Price rule ${$b.data('rule')} → ` +
					($b.data('next') === 1 ? 'Aktif' : 'Tidak aktif'),
				indicator: 'green',
			});
			load_price_rules();
		});
	});

	// Dipanggil shell handle_route() untuk kata kunci 'price-rules'.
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
			summary: prlSummaryHtml,
			pageSize: 25,
			pageSizeOptions: [10, 25, 50, 100],
			headers: [
				'Peraturan', { text: 'Prioriti', cls: 'text-center' }, 'Sah',
				'Diskaun', 'Skop', { text: 'Status', cls: 'text-center' }, '',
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
			searchPlaceholder: 'Search nama peraturan / label promo…',
			emptyMsg: 'Tiada price rule dijumpai.',
			filters: [
				{ key: 'active', label: 'All status',
					of: (r) => (r.is_active ? 'Aktif' : 'Tidak Aktif') },
				{ key: 'type', label: 'All types', of: (r) => r.discount_type || '' },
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
