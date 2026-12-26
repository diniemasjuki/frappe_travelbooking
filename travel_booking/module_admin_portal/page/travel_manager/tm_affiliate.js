// travel_booking/module_admin_portal/page/travel_manager/tm_affiliate.js
// AFFILIATES (SALES PARTNER) — DIREKTORI BACA SAHAJA (route 'affiliates')
//
// [v12 Dec 2026] Menu Sales: direktori SEMUA affiliate — asas Sales
// Partner (ERPNext: sumber attribution Booking.affiliate + kod referral)
// dengan profil Affiliate Profile (app 'affiliate') disertakan bila
// wujud. BACAAN SAHAJA: pengurusan penuh affiliate (profil, verifikasi,
// komisen, payout) masih diuruskan app 'affiliate' sehingga migrasi
// pemilikan ke TravelBooking diluluskan — baris membawa deep-link ke
// borang doctype sedia ada (/app/affiliate-profile, /app/affiliate-
// commission) dan dialog detail menunjukkan komisen/payout/bookings
// terkini.
//
// Di-include ke dalam scope IIFE page oleh render_include (concatenation)
// — kongsi closure dengan fail seksyen lain. Backend: affiliate_admin
// (gateway `aff` kongsi tm_shared) — get_affiliates / affiliate_info.
//
// Susun atur = SENARAI RUJUKAN (tm_addon_booking.js).

	/* ══════════════════════════════════════════════════════════════════════
	   SEKSYEN: AFFILIATES DIREKTORI (tm_affiliate.js)
	   ══════════════════════════════════════════════════════════════════════ */

	// ── Keadaan seksyen ──
	let affRows = [], affTotal = 0, affByStatus = {}, affApp = true;

	const AFF_STATUS_COLORS = {
		'Verified': C.green, 'Pending Verification': C.orange,
		'No Profile': C.gray,
	};
	const affBadge = (label) => (label && AFF_STATUS_COLORS[label])
		? badge(label, AFF_STATUS_COLORS[label])
		: badge(label || '—', 'gray');

	const affSyncCount = () => $body.find('#tm-aff-count')
		.text(countPillText(affRows.length, affTotal));

	const affSummaryHtml = () => summaryStrip([
		{ label: 'Sales Partner',
			value: affTotal ? `${affRows.length} / ${affTotal}` : affRows.length },
		...Object.entries(affByStatus).filter(([, n]) => n)
			.map(([st, n]) => ({ label: st, value: n })),
		{ label: 'Komisen pending (senarai)',
			value: fmtNum(affRows.reduce((s, r) => s + (r.commission_pending_count || 0), 0)) },
		{ label: 'Komisen paid (senarai)',
			value: fmtNum(affRows.reduce((s, r) => s + (r.commission_paid_count || 0), 0)) },
		...(affApp ? [] : [{ value: '⚠ App "affiliate" tidak terpasang — paparan Sales Partner sahaja', tone: C.orange }]),
	]);

	const affRowHtml = (r) => `
		<tr class="tm-aff-row" data-partner="${esc(r.name)}"
			title="Klik → dialog detail affiliate">
			<td>
				<div class="font-weight-bold">${esc(r.partner_name || r.name)}</div>
				<div class="text-muted text-small">${esc(r.name)}</div>
			</td>
			<td>
				${r.referral_code
					? `<span class="font-weight-bold">${esc(r.referral_code)}</span>`
					: '<span class="text-muted">—</span>'}
			</td>
			<td class="text-center">${r.commission_rate ?? 0}%</td>
			<td>${affBadge(r.profile_status || 'No Profile')}</td>
			<td class="text-center">${r.commission_pending_count || 0}</td>
			<td class="text-center">${r.commission_approved_count || 0}</td>
			<td class="text-center">${r.commission_paid_count || 0}</td>
			<td class="text-right text-nowrap">
				${esc(r.default_currency || '')} ${fmtNum(r.total_commission)}
				<div class="text-muted text-small">${esc(r.default_currency || '')} ${fmtNum(r.available_balance)} tersedia</div>
			</td>
			<td>${esc(r.payout_mode || '—')}</td>
		</tr>`;

	// Handler delegated — SEKALI sahaja.
	$body.on('click', '.tm-aff-row', function () {
		affDetailDialog($(this).data('partner'));
	});

	// Dialog detail — profil + komisen/payout/bookings terkini (BACA).
	const affDetailDialog = async (partner) => {
		const d = new frappe.ui.Dialog({
			title: '🤝 ' + partner,
			size: 'large',
		});
		d.$body.find('.modal-body').html(loading());
		d.show();

		const info = await aff('affiliate_info', { partner });
		const p = info?.profile;
		const sp = info?.partner || {};
		const hasProfile = !!(p && p.name);

		d.$body.find('.modal-body').html(`
			${infoGrid('tm-aff-info', `
				${field('Sales Partner', esc(sp.partner_name || partner), 'col-12 col-md-4')}
				${field('Kod Referral', esc(sp.referral_code || '—'), 'col-12 col-md-4')}
				${field('Rate', (sp.commission_rate ?? 0) + '%', 'col-12 col-md-4')}
				${hasProfile ? `
				${field('Profil', esc(p.name), 'col-12 col-md-4')}
				${field('Status', affBadge(p.status), 'col-12 col-md-4')}
				${field('Payout Mode', esc(p.payout_mode || '—'), 'col-12 col-md-4')}
				${field('Jualan (cached)', esc(p.default_currency || '') + ' ' + fmtNum(p.total_sales), 'col-12 col-md-4')}
				${field('Komisen (cached)', esc(p.default_currency || '') + ' ' + fmtNum(p.total_commission), 'col-12 col-md-4')}
				${field('Baki tersedia', esc(p.default_currency || '') + ' ' + fmtNum(p.available_balance), 'col-12 col-md-4')}
				${field('Kontak', esc(p.email_id || '—'), 'col-12 col-md-4')}
				${field('Telefon', esc(p.phone || '—'), 'col-12 col-md-4')}
				${field('Komisen Base', esc(p.commission_base || '—'), 'col-12 col-md-4')}
				` : `<div class="col-12 my-2">
					<div class="alert alert-info mb-0">Tiada profil Affiliate (app
					"affiliate") berpaut kepada partner ini — attribution masih
					berfungsi melalui kod referral Sales Partner.</div></div>`}
			`)}
			${hasProfile ? `
			<div class="d-flex flex-wrap gap-2 my-2">
				<a href="/app/affiliate-profile/${encodeURIComponent(p.name)}"
					class="btn btn-xs btn-default" target="_blank">Buka Affiliate Profile</a>
				<a href="/app/affiliate-commission?affiliate=${encodeURIComponent(p.name)}"
					class="btn btn-xs btn-default" target="_blank">Komisen (app Affiliate)</a>
			</div>
			<div class="my-2">
				<strong>Komisen terkini</strong>
				<div class="table-responsive mt-1">
					<table class="table table-sm mb-0">
						<thead><tr>
							<th>ID</th><th>Booking / SO</th><th class="text-right">Amaun</th>
							<th>Status</th><th>Tarikh</th>
						</tr></thead>
						<tbody>
							${(info.commissions || []).map((c) => `
							<tr>
								<td>${esc(c.name)}</td>
								<td>${esc(c.booking || c.sales_order || '—')}</td>
								<td class="text-right text-nowrap">${esc(c.currency || '')} ${fmtNum(c.commission_amount)}</td>
								<td>${badge(c.status, c.status === 'Paid' ? C.green
									: (c.status === 'Denied' ? C.red : C.orange))}</td>
								<td class="text-nowrap">${esc(webFmtDate(c.creation))}</td>
							</tr>`).join('')
							|| '<tr><td colspan="5" class="text-muted text-center">Tiada komisen.</td></tr>'}
						</tbody>
					</table>
				</div>
			</div>
			<div class="my-2">
				<strong>Payout terkini</strong>
				<div class="table-responsive mt-1">
					<table class="table table-sm mb-0">
						<thead><tr>
							<th>ID</th><th>Status</th><th>Sumber</th>
							<th class="text-right">Amaun</th><th>Tarikh</th>
						</tr></thead>
						<tbody>
							${(info.payouts || []).map((o) => `
							<tr>
								<td>${esc(o.name)}</td>
								<td>${badge(o.status, o.status === 'Paid' ? C.green : C.orange)}</td>
								<td>${esc(o.source || '—')}</td>
								<td class="text-right text-nowrap">${esc(o.currency || '')} ${fmtNum(o.amount)}</td>
								<td class="text-nowrap">${esc(webFmtDate(o.generated_date))}</td>
							</tr>`).join('')
							|| '<tr><td colspan="5" class="text-muted text-center">Tiada payout.</td></tr>'}
						</tbody>
					</table>
				</div>
			</div>` : ''}
			<div class="my-2">
				<strong>Booking ber-attribusi (10 terkini)</strong>
				<div class="mt-1">
					${(info.bookings || []).map((b) => `
					<div class="d-flex align-items-center gap-2 my-1">
						<a href="javascript:void(0)" class="tm-aff-bk font-weight-bold"
							data-bk="${esc(b.name)}">${esc(b.booking_number || b.name)}</a>
						<span class="text-muted text-small">${esc(b.status || '')} ·
							${esc(b.currency || '')} ${fmtNum(b.total_amount)}</span>
					</div>`).join('')
					|| '<span class="text-muted text-small">Tiada booking.</span>'}
				</div>
			</div>
			<div class="text-muted text-small">Nota: pengurusan penuh affiliate
			(verifikasi, komisen, payout) diuruskan app "affiliate" sehingga
			migrasi pemilikan ke TravelBooking dilaksanakan.</div>
		`);
	};
	// Booking dalam dialog → Booking Order view.
	$body.on('click', '.tm-aff-bk', function (e) {
		e.stopPropagation();
		const bk = $(this).data('bk');
		if (bk) frappe.set_route('travel-manager', 'booking', bk);
	});

	// Dipanggil shell handle_route() untuk kata kunci 'affiliates'.
	async function load_affiliates() {
		$body.html(loading());
		await webFmtLoad();

		const data = await aff('get_affiliates', { limit: 500 });
		affRows = (data?.rows || []).slice();
		affTotal = data?.total || affRows.length;
		affByStatus = data?.by_status || {};
		affApp = data?.affiliate_app !== false;
		affSyncCount();

		$body.html(`<div id="tm-aff-dt"></div>`);

		tmDataTable('#tm-aff-dt', affRows, {
			title: '🤝 Affiliates (Sales Partner)',
			countId: 'tm-aff-count',
			summary: affSummaryHtml,
			pageSize: 25,
			pageSizeOptions: [10, 25, 50, 100],
			headers: [
				'Sales Partner', 'Kod Referral', { text: 'Rate', cls: 'text-center' },
				'Status Profil', { text: 'Pending', cls: 'text-center' },
				{ text: 'Approved', cls: 'text-center' },
				{ text: 'Paid', cls: 'text-center' },
				{ text: 'Komisen (cached)', cls: 'text-right' }, 'Payout',
			],
			rowHtml: affRowHtml,
			serverSearch: (q) => aff('get_affiliates', {
				search: (q || '').trim(), limit: 500,
			}).then((res) => {
				affRows = (res?.rows || []).slice();
				affTotal = res?.total || affRows.length;
				affSyncCount();
				return affRows;
			}),
			persistKey: 'tm-aff-cols',
			searchPlaceholder: 'Search partner / kod referral / email…',
			emptyMsg: 'Tiada affiliate dijumpai.',
			filters: [
				{ key: 'status', label: 'All status',
					of: (r) => r.profile_status || 'No Profile' },
			],
			sortable: [
				{ key: 'partner', val: (r) => (r.partner_name || r.name || '').toLowerCase() },
				{ key: 'code', val: (r) => r.referral_code || '' },
				{ key: 'rate', val: (r) => r.commission_rate || 0 },
				{ key: 'status', val: (r) => r.profile_status || '' },
				{ key: 'pending', val: (r) => r.commission_pending_count || 0 },
				{ key: 'approved', val: (r) => r.commission_approved_count || 0 },
				{ key: 'paid', val: (r) => r.commission_paid_count || 0 },
				{ key: 'comm', val: (r) => r.total_commission || 0 },
			],
		});
		affSyncCount();
	}
