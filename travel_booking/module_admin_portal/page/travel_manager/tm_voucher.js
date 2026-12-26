// travel_booking/module_admin_portal/page/travel_manager/tm_voucher.js
// VOUCHER — DIREKTORI VOUCHER PROMO (route 'vouchers')
//
// [v12 Dec 2026] Menu Sales: direktori SEMUA doctype Voucher. Carian
// server-side (kod/jenis/mata wang), penapis status, strip ringkasan,
// jumlah PENGGUNAAN SEBENAR (jadual Voucher Usage) dan toggle status
// Active/Inactive (Tour Manager / System Manager — server menguatkuasa).
// Sunting penuh (skop trips/packages/had) kekal di borang doctype
// standard — butang "Edit" baris deep-link.
//
// Di-include ke dalam scope IIFE page oleh render_include (concatenation)
// — kongsi closure dengan fail seksyen lain. Backend: voucher_admin
// (gateway `vch` kongsi tm_shared).
//
// Susun atur = SENARAI RUJUKAN (tm_addon_booking.js).

	/* ══════════════════════════════════════════════════════════════════════
	   SEKSYEN: VOUCHER DIREKTORI (tm_voucher.js)
	   ══════════════════════════════════════════════════════════════════════ */

	// ── Keadaan seksyen ──
	let vchRows = [], vchTotal = 0, vchByStatus = {};
	let vchCanToggle = () =>
		frappe.user.has_role('Tour Manager')
		|| frappe.user.has_role('System Manager');

	const VCH_STATUS_COLORS = {
		'Active': C.green, 'Inactive': C.gray, 'Expired': C.orange,
	};
	const vchBadge = (label) => (label && VCH_STATUS_COLORS[label])
		? badge(label, VCH_STATUS_COLORS[label])
		: (label ? `<span class="text-muted">${esc(label)}</span>` : '<span class="text-muted">—</span>');

	const vchSyncCount = () => $body.find('#tm-vch-count')
		.text(countPillText(vchRows.length, vchTotal));

	const vchSummaryHtml = () => summaryStrip([
		{ label: 'Voucher',
			value: vchTotal ? `${vchRows.length} / ${vchTotal}` : vchRows.length },
		...Object.entries(vchByStatus).filter(([, n]) => n)
			.map(([st, n]) => ({ label: st, value: n })),
		{ label: 'Penggunaan (senarai)',
			value: fmtNum(vchRows.reduce((s, r) => s + (r.usage_count || 0), 0)) },
	]);

	const vchRowHtml = (r) => `
		<tr class="tm-vch-row" data-voucher="${esc(r.name)}">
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
					? `<div class="text-muted text-small">${r.max_usage_per_customer} / pelanggan</div>`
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
				${(r.status === 'Active' || r.status === 'Inactive') && vchCanToggle()
					? `<button type="button" class="btn btn-xs btn-default tm-vch-toggle"
						data-voucher="${esc(r.name)}"
						data-next="${r.status === 'Active' ? 'Inactive' : 'Active'}">
						${r.status === 'Active' ? 'Nyahaktif' : 'Aktifkan'}</button>`
					: ''}
				<a href="/app/voucher/${encodeURIComponent(r.name)}"
					class="btn btn-xs btn-default" target="_blank"
					title="Buka borang doctype standard (skop penuh)">Edit</a>
			</td>
		</tr>`;

	// Handler delegated — SEKALI sahaja.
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

	// Dipanggil shell handle_route() untuk kata kunci 'vouchers'.
	async function load_vouchers() {
		$body.html(loading());
		await webFmtLoad();

		const data = await vch('get_vouchers', { limit: 500 });
		vchRows = (data?.rows || []).slice();
		vchTotal = data?.total || vchRows.length;
		vchByStatus = data?.by_status || {};
		vchSyncCount();

		$body.html(`<div id="tm-vch-dt"></div>`);

		tmDataTable('#tm-vch-dt', vchRows, {
			title: '🏷️ Voucher',
			countId: 'tm-vch-count',
			summary: vchSummaryHtml,
			pageSize: 25,
			pageSizeOptions: [10, 25, 50, 100],
			headers: [
				'Voucher', 'Diskaun', 'Sah', { text: 'Had', cls: 'text-center' },
				{ text: 'Penggunaan', cls: 'text-center' }, 'Skop', 'Status', '',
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
			searchPlaceholder: 'Search kod voucher / jenis / mata wang…',
			emptyMsg: 'Tiada voucher dijumpai.',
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
