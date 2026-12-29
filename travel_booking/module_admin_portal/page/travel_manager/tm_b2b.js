// travel_booking/module_admin_portal/page/travel_manager/tm_b2b.js
// CUSTOMERS B2B — DIREKTORI TRAVEL B2B PARTNER (route 'b2b-partners')
//
// [v12 Dec 2026] Menu Individuals: direktori SEMUA Travel B2B Partner
// (sebelum ini hanya permukaan baca dalam detail customer). Carian
// server-side (partner/customer/email), penapis status, strip ringkasan;
// dialog detail (pengguna portal + diskaun pakej) dan suntingan ringkas
// in-page (nama/kontak/diskaun lalai/status) — skop penuh partner kekal
// di borang doctype standard (deep-link).
//
// Di-include ke dalam scope IIFE page oleh render_include (concatenation)
// — kongsi closure dengan fail seksyen lain. Backend: b2b_admin (gateway
// `b2b` kongsi tm_shared).
//
// Susun atur = SENARAI RUJUKAN (tm_addon_booking.js).

	/* ══════════════════════════════════════════════════════════════════════
	   SEKSYEN: CUSTOMERS B2B (tm_b2b.js)
	   ══════════════════════════════════════════════════════════════════════ */

	// ── Keadaan seksyen ──
	let b2bRows = [], b2bTotal = 0, b2bByStatus = {};
	let b2bCanWrite = () =>
		frappe.user.has_role('Tour Manager')
		|| frappe.user.has_role('System Manager');

	const B2B_STATUS_COLORS = { 'Active': C.green, 'Disabled': C.red };
	const b2bBadge = (label) => (label && B2B_STATUS_COLORS[label])
		? badge(label, B2B_STATUS_COLORS[label])
		: (label ? `<span class="text-muted">${esc(label)}</span>` : '<span class="text-muted">—</span>');

	const b2bSyncCount = () => $body.find('#tm-b2b-count')
		.text(countPillText(b2bRows.length, b2bTotal));

	const b2bSummaryHtml = () => summaryStrip([
		{ label: 'Partner',
			value: b2bTotal ? `${b2bRows.length} / ${b2bTotal}` : b2bRows.length },
		...Object.entries(b2bByStatus).filter(([, n]) => n)
			.map(([st, n]) => ({ label: st, value: n })),
		{ label: 'Portal users (list)',
			value: fmtNum(b2bRows.reduce((s, r) => s + (r.user_count || 0), 0)) },
		{ label: 'Customer bookings (list)',
			value: fmtNum(b2bRows.reduce((s, r) => s + (r.booking_count || 0), 0)) },
	]);

	const b2bRowHtml = (r) => `
		<tr class="tm-b2b-row" data-partner="${esc(r.name)}"
			title="Click → partner detail dialog">
			<td>
				<div class="font-weight-bold">${esc(r.partner_name || r.name)}</div>
				<div class="text-muted text-small">${esc(r.name)}</div>
			</td>
			<td>
				<div>${esc(r.customer_name || r.customer || '—')}</div>
				<div class="text-muted text-small">${esc(r.contact_email || '')}</div>
			</td>
			<td class="text-center">
				<a href="javascript:void(0)" class="tm-b2b-open font-weight-bold"
					title="Open details">${r.user_count || 0}</a>
			</td>
			<td class="text-center">${r.package_discount_count || 0}</td>
			<td class="text-center">
				<strong>${r.default_discount_percent != null
					? r.default_discount_percent + '%' : '—'}</strong>
			</td>
			<td class="text-center">${r.booking_count || 0}</td>
			<td>${b2bBadge(r.status)}</td>
		</tr>`;

	// Handler delegated — SEKALI sahaja.
	$body.on('click', '.tm-b2b-row', function () {
		b2bDetailDialog($(this).data('partner'));
	});

	// Dialog detail + suntingan ringkas.
	const b2bDetailDialog = async (name) => {
		const r = b2bRows.find((x) => x.name === name);
		if (!r) return;
		const d = new frappe.ui.Dialog({
			title: '🏢 ' + (r.partner_name || name),
			size: 'small',
		});
		const editable = b2bCanWrite();
		// Frappe v17: isi terus d.$body (lihat komen di tm_sales_team.js).
		d.$body.html(`
			${infoGrid('tm-b2b-info', `
				${field('Parent Customer',
					esc(r.customer_name || r.customer || '—'), 'col-12 col-md-6')}
				${field('Customer bookings', fmtNum(r.booking_count || 0), 'col-12 col-md-6')}
			`)}
			<div class="form-group my-2">
				<label class="text-muted d-block">Partner Name</label>
				<input id="tm-b2b-name" class="form-control"
					value="${esc(r.partner_name || '')}" ${editable ? '' : 'disabled'}>
			</div>
			<div class="form-group">
				<label class="text-muted d-block">Contact Email</label>
				<input id="tm-b2b-email" type="email" class="form-control"
					value="${esc(r.contact_email || '')}" ${editable ? '' : 'disabled'}>
			</div>
			<div class="form-group">
				<label class="text-muted d-block">Default Discount (%)</label>
				<input id="tm-b2b-disc" type="number" min="0" max="100" step="0.5"
					class="form-control"
					value="${r.default_discount_percent ?? 0}" ${editable ? '' : 'disabled'}>
			</div>
			${editable ? `
			<div class="form-group">
				<label class="text-muted d-block">Status</label>
				<select id="tm-b2b-status" class="form-control">
					${['Active', 'Disabled'].map((s) =>
						`<option value="${s}" ${r.status === s ? 'selected' : ''}>${s}</option>`).join('')}
				</select>
			</div>` : ''}
				<div class="text-muted text-small">Full scope (portal users &
				package discounts) is managed in the standard doctype form.</div>
		`);
		if (editable) {
			d.set_primary_action(__('Save'), () => {
				b2b('save_b2b_partner', {
					name,
					values: {
						partner_name: d.$body.find('#tm-b2b-name').val(),
						contact_email: d.$body.find('#tm-b2b-email').val(),
						default_discount_percent:
							parseFloat(d.$body.find('#tm-b2b-disc').val()) || 0,
						status: d.$body.find('#tm-b2b-status').val(),
					},
				}).then((res) => {
					d.hide();
					frappe.show_alert({
						message: 'Partner updated.', indicator: 'green' });
					load_b2b_partners();
				});
			});
		}
		d.show();
	};

	// Dipanggil shell handle_route() untuk kata kunci 'b2b-partners'.
	async function load_b2b_partners() {
		$body.html(loading());
		await webFmtLoad();

		const data = await b2b('get_b2b_partners', { limit: 500 });
		b2bRows = (data?.rows || []).slice();
		b2bTotal = data?.total || b2bRows.length;
		b2bByStatus = data?.by_status || {};
		b2bSyncCount();

		$body.html(`<div id="tm-b2b-dt"></div>`);

		tmDataTable('#tm-b2b-dt', b2bRows, {
			title: '🏢 Customers B2B',
			countId: 'tm-b2b-count',
			summary: b2bSummaryHtml,
			pageSize: 25,
			pageSizeOptions: [10, 25, 50, 100],
			headers: [
				'Partner', 'Customer / Contact',
				{ text: 'Users', cls: 'text-center' },
				{ text: 'Package Discounts', cls: 'text-center' },
				{ text: 'Default Discount', cls: 'text-center' },
				{ text: 'Bookings', cls: 'text-center' }, 'Status',
			],
			rowHtml: b2bRowHtml,
			serverSearch: (q) => b2b('get_b2b_partners', {
				search: (q || '').trim(), limit: 500,
			}).then((res) => {
				b2bRows = (res?.rows || []).slice();
				b2bTotal = res?.total || b2bRows.length;
				b2bSyncCount();
				return b2bRows;
			}),
			persistKey: 'tm-b2b-cols',
			searchPlaceholder: 'Search partner / customer / email…',
			emptyMsg: 'No B2B partners found.',
			filters: [
				{ key: 'status', label: 'All status', of: (r) => r.status || '' },
			],
			sortable: [
				{ key: 'partner', val: (r) => (r.partner_name || r.name || '').toLowerCase() },
				{ key: 'cust', val: (r) => (r.customer_name || r.customer || '').toLowerCase() },
				{ key: 'users', val: (r) => r.user_count || 0 },
				{ key: 'pkg', val: (r) => r.package_discount_count || 0 },
				{ key: 'disc', val: (r) => r.default_discount_percent || 0 },
				{ key: 'bk', val: (r) => r.booking_count || 0 },
				{ key: 'status', val: (r) => r.status || '' },
			],
		});
		b2bSyncCount();
	}
