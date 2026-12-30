// travel_booking/module_admin_portal/page/travel_manager/tm_affiliate.js
// AFFILIATES (SALES PARTNER) — DIREKTORI PENUH (route 'affiliates')
//
// [v12 Dec 2026] Menu Sales: direktori SEMUA affiliate — asas Sales
// Partner (ERPNext: sumber attribution Booking.affiliate + kod referral)
// dengan profil Affiliate Profile disertakan bila wujud (termasuk profil
// TANPA Sales Partner — Pending Verification).
//
// [Dec 2026] DIREKTORI 3 SUB-DIREKTORI (konsep direktori, corak
// vouchers): 'affiliates/list' (senarai + TAMBAH AFFILIATE baharu —
// cipta User role 'Affiliate' + Affiliate Profile sekali panggil),
// 'affiliates/commission' (senarai komisen — status auto-sync dari
// SO/SI/PE; tindakan Regenerate Payout) & 'affiliates/payout' (senarai
// payout — tindakan Mark as Paid). Tulis = System Manager / Tour
// Manager (gate backend sama, create_affiliate / payout_set_paid).
// Dialog detail membawa deep-link borang doctype Desk.
//
// FIX Frappe v17: Dialog.$body ialah <div> DI DALAM .modal-body — isi
// terus ke d.$body (d.$body.find('.modal-body') tidak memadankan
// apa-apa → dialog kosong secara senyap; lihat komen sama di
// tm_sales_team.js). Handler klik DALAM dialog diikat pada d.$body —
// modal di-append ke document.body, di luar $body page (delegasi
// $body tidak terkesan).
//
// Di-include ke dalam scope IIFE page oleh render_include (concatenation)
// — kongsi closure dengan fail seksyen lain. Backend: affiliate_admin
// (gateway `aff` kongsi tm_shared) — get_affiliates / affiliate_info /
// list_commissions / list_payouts / create_affiliate / payout_set_paid.
// [Dis 2026] Doctype feature affiliate dimiliki modul 'Affiliate' app
// ini sejak v79; app lama 'affiliate' telah dibuang. Laman tetap
// feature-detect doctype Affiliate Profile untuk tapak tanpa feature.
//
// Susun atur = SENARAI RUJUKAN (tm_addon_booking.js).

	/* ══════════════════════════════════════════════════════════════════════
	   SEKSYEN: AFFILIATES DIREKTORI (tm_affiliate.js)
	   ══════════════════════════════════════════════════════════════════════ */

	// ── Keadaan seksyen ──
	let affRows = [], affTotal = 0, affByStatus = {}, affApp = true;
	// Sub-direktori commission / payout (state + tapis affiliate dari
	// dialog detail — route 'affiliates/commission/<PROFILE>').
	let affComRows = [], affComTotal = 0, affComByStatus = {}, affComAffiliate = null;
	// RELEASE EARLY (Dec 2026) — pilihan baris Pending/Invoiced untuk
	// diluluskan awal oleh admin (endpoint release_affiliate_commissions).
	let affComSel = new Set();
	let affPayRows = [], affPayTotal = 0, affPayByStatus = {}, affPayAffiliate = null;

	// Tulis dalam halaman — gate backend sama (create_affiliate /
	// payout_set_paid: System Manager / Tour Manager).
	const affCanWrite = () => frappe.user.has_role('Tour Manager')
		|| frappe.user.has_role('System Manager');
	// Regenerate payout — System Manager sahaja (payout_batch.only_for).
	const affIsSM = () => frappe.user.has_role('System Manager');

	const AFF_STATUS_COLORS = {
		'Verified': C.green, 'Pending Verification': C.orange,
		'No Profile': C.gray,
	};
	const affBadge = (label) => (label && AFF_STATUS_COLORS[label])
		? badge(label, AFF_STATUS_COLORS[label])
		: badge(label || '—', 'gray');

	const AFF_COM_COLORS = {
		'Pending': C.orange, 'Invoiced': C.blue, 'Approved': C.green,
		'Paid': C.green, 'Denied': C.red,
	};
	const affComBadge = (label) => badge(label || '—', AFF_COM_COLORS[label] || 'gray');

	const AFF_PAY_COLORS = {
		'Pending': C.orange, 'Processing': C.blue, 'Paid': C.green,
	};
	const affPayBadge = (label) => badge(label || '—', AFF_PAY_COLORS[label] || 'gray');

	// ── LIST: keadaan + paparan ──
	const affSyncCount = () => $body.find('#tm-aff-count')
		.text(countPillText(affRows.length, affTotal));

	const affSummaryHtml = () => summaryStrip([
		{ label: 'Sales Partner',
			value: affTotal ? `${affRows.length} / ${affTotal}` : affRows.length },
		...Object.entries(affByStatus).filter(([, n]) => n)
			.map(([st, n]) => ({ label: st, value: n })),
		{ label: 'Pending commissions (list)',
			value: fmtNum(affRows.reduce((s, r) => s + (r.commission_pending_count || 0), 0)) },
		{ label: 'Paid commissions (list)',
			value: fmtNum(affRows.reduce((s, r) => s + (r.commission_paid_count || 0), 0)) },
			...(affApp ? [] : [{ value: '⚠ App "affiliate" not installed — Sales Partner view only', tone: C.orange }]),
	]);

	const affRowHtml = (r) => `
		<tr class="tm-aff-row" data-partner="${esc(r.name)}"
			title="Click → affiliate detail dialog">
			<td>
				<div class="font-weight-bold">${esc(r.partner_name || r.name)}</div>
				<div class="text-muted text-small">${esc(r.name)}${r.is_profile_only ? ' · <span class="text-ink-amber-7">no Sales Partner</span>' : ''}</div>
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
				<div class="text-muted text-small">${esc(r.default_currency || '')} ${fmtNum(r.available_balance)} available</div>
			</td>
			<td>${esc(r.payout_mode || '—')}</td>
		</tr>`;

	// Handler delegated pada senarai — SEKALI sahaja. Klik baris →
	// dialog detail (menerima nama Sales Partner ATAU nama profil yatim).
	$body.on('click', '.tm-aff-row', function () {
		affDetailDialog($(this).data('partner'));
	});
	// Butang tindakan "+ New Affiliate" (ruang actions tmDataTable —
	// di dalam .tm-body, delegasi $body berkesan).
	$body.on('click', '.tm-aff-new', () => affNewDialog());

	// Dialog TAMBAH AFFILIATE — cipta User (role 'Affiliate') + Affiliate
	// Profile dalam satu panggilan (backend create_affiliate). Status
	// 'Verified' → rantai controller: default rate, referral code, Sales
	// Partner auto. Dialog fields API — Link Currency betul-betul lookup.
	const affNewDialog = () => {
		const d = new frappe.ui.Dialog({
			title: '＋ New Affiliate',
			size: 'small',
			fields: [
				{ fieldname: 'first_name', label: 'First Name',
					fieldtype: 'Data', reqd: 1 },
				{ fieldname: 'last_name', label: 'Last Name', fieldtype: 'Data' },
				{ fieldname: 'email', label: 'Email (login portal affiliate)',
					fieldtype: 'Data', options: 'Email', reqd: 1 },
				{ fieldname: 'phone', label: 'Phone', fieldtype: 'Phone' },
				{ fieldname: 'gender', label: 'Gender', fieldtype: 'Select',
					options: ['', 'Male', 'Female'] },
				{ fieldname: 'default_currency', label: 'Default Currency',
					fieldtype: 'Link', options: 'Currency' },
				{ fieldname: 'payout_mode', label: 'Payout Mode',
					fieldtype: 'Select', options: ['Manual Claim', 'Monthly'],
					default: 'Manual Claim' },
				{ fieldname: 'commission_rate', label: 'Commission Rate (%)',
					fieldtype: 'Percent', default: 0 },
				{ fieldname: 'status', label: 'Status', fieldtype: 'Select',
					options: ['Pending Verification', 'Verified'],
					default: 'Pending Verification',
					description: 'Verified — referral code & Sales Partner dicipta serta-merta; Pending — verify kemudian dari dialog detail.' },
			],
			primary_action_label: 'Create',
			primary_action: async (values) => {
				try {
					const res = await aff('create_affiliate', { values });
					d.hide();
					frappe.show_alert({
						message: res?.referral_code
							? `Affiliate ${res.profile} created — referral code ${res.referral_code}`
							: `Affiliate ${res?.profile} created (pending verification)`,
						indicator: 'green',
					});
					await load_affiliates();
					affDetailDialog(res?.sales_partner || res?.profile);
				} catch (e) { /* dialog kekal terbuka — ralat server dipapar */ }
			},
		});
		d.show();
	};

	// Dialog detail — profil + komisen/payout/bookings terkini (BACA).
	// FIX v17: isi d.$body terus; handler dalam dialog diikat pada
	// d.$body (modal di luar $body page).
	const affDetailDialog = async (partner) => {
		const d = new frappe.ui.Dialog({
			title: '🤝 ' + partner,
			size: 'large',
		});
		d.$body.html(loading());
		d.show();

		const info = await aff('affiliate_info', { partner });
		const p = info?.profile;
		const sp = info?.partner || {};
		const hasProfile = !!(p && p.name);

		d.$body.html(`
			${infoGrid('tm-aff-info', `
				${field('Sales Partner', esc(sp.partner_name || sp.name || '—'), 'col-12 col-md-4')}
				${field('Referral Code', esc(sp.referral_code || p?.referral_code || '—'), 'col-12 col-md-4')}
				${field('Rate', (sp.commission_rate ?? p?.commission_rate ?? 0) + '%', 'col-12 col-md-4')}
				${hasProfile ? `
				${field('Profile', esc(p.name), 'col-12 col-md-4')}
				${field('Status', affBadge(p.status), 'col-12 col-md-4')}
				${field('Payout Mode', esc(p.payout_mode || '—'), 'col-12 col-md-4')}
				${field('Sales (cached)', esc(p.default_currency || '') + ' ' + fmtNum(p.total_sales), 'col-12 col-md-4')}
				${field('Commission (cached)', esc(p.default_currency || '') + ' ' + fmtNum(p.total_commission), 'col-12 col-md-4')}
				${field('Available Balance', esc(p.default_currency || '') + ' ' + fmtNum(p.available_balance), 'col-12 col-md-4')}
				${field('Contact', esc(p.email_id || '—'), 'col-12 col-md-4')}
				${field('Phone', esc(p.phone || '—'), 'col-12 col-md-4')}
				${field('Commission Base', esc(p.commission_base || '—'), 'col-12 col-md-4')}
				` : `<div class="col-12 my-2">
					<div class="alert alert-info mb-0">No Affiliate Profile linked to
					this partner — attribution still works via the Sales Partner
					referral code.</div></div>`}
			`)}
			${hasProfile ? `
			<div class="d-flex flex-wrap gap-2 my-2">
				<a href="/app/affiliate-profile/${encodeURIComponent(p.name)}"
					class="btn btn-xs btn-default" target="_blank">Open Affiliate Profile</a>
				<button type="button" class="btn btn-xs btn-primary tm-aff-go-com"
					data-profile="${esc(p.name)}">Commissions</button>
				<button type="button" class="btn btn-xs btn-primary tm-aff-go-pay"
					data-profile="${esc(p.name)}">Payouts</button>
				<a href="/app/affiliate-commission?affiliate=${encodeURIComponent(p.name)}"
					class="btn btn-xs btn-default" target="_blank">Commissions (Desk)</a>
			</div>
			<div class="my-2">
				<strong>Recent Commissions</strong>
				<div class="table-responsive mt-1">
					<table class="table table-sm mb-0">
						<thead><tr>
							<th>ID</th><th>Booking / SO</th><th class="text-right">Amount</th>
							<th>Status</th><th>Date</th>
						</tr></thead>
						<tbody>
							${(info.commissions || []).map((c) => `
							<tr>
								<td>${esc(c.name)}</td>
								<td>${esc(c.booking || c.sales_order || '—')}</td>
								<td class="text-right text-nowrap">${esc(c.currency || '')} ${fmtNum(c.commission_amount)}</td>
								<td>${affComBadge(c.status)}</td>
								<td class="text-nowrap">${esc(webFmtDate(c.creation))}</td>
							</tr>`).join('')
							|| '<tr><td colspan="5" class="text-muted text-center">No commissions.</td></tr>'}
						</tbody>
					</table>
				</div>
			</div>
			<div class="my-2">
				<strong>Recent Payouts</strong>
				<div class="table-responsive mt-1">
					<table class="table table-sm mb-0">
						<thead><tr>
							<th>ID</th><th>Status</th><th>Source</th>
							<th class="text-right">Amount</th><th>Date</th>
						</tr></thead>
						<tbody>
							${(info.payouts || []).map((o) => `
							<tr>
								<td>${esc(o.name)}</td>
								<td>${affPayBadge(o.status)}</td>
								<td>${esc(o.source || '—')}</td>
								<td class="text-right text-nowrap">${esc(o.currency || '')} ${fmtNum(o.amount)}</td>
								<td class="text-nowrap">${esc(webFmtDate(o.generated_date))}</td>
							</tr>`).join('')
							|| '<tr><td colspan="5" class="text-muted text-center">No payouts.</td></tr>'}
						</tbody>
					</table>
				</div>
			</div>` : ''}
			${sp.name ? `
			<div class="my-2">
				<strong>Attributed Bookings (Last 10)</strong>
				<div class="mt-1">
					${(info.bookings || []).map((b) => `
					<div class="d-flex align-items-center gap-2 my-1">
						<a href="javascript:void(0)" class="tm-aff-bk font-weight-bold"
							data-bk="${esc(b.name)}">${esc(b.booking_number || b.name)}</a>
						<span class="text-muted text-small">${esc(b.status || '')} ·
							${esc(b.currency || '')} ${fmtNum(b.total_amount)}</span>
					</div>`).join('')
					|| '<span class="text-muted text-small">No bookings.</span>'}
				</div>
			</div>` : ''}
			<div class="text-muted text-small">Commissions & payouts diurus dalam
			halaman ini (Affiliates › Commissions / Payouts); status komisen
			kekal auto-sync dari Sales Order / Sales Invoice / Payment Entry.</div>
		`);

		// Handler DALAM dialog — modal di-append ke document.body (di luar
		// $body page), jadi ikat pada d.$body, bukan delegasi $body.
		d.$body.on('click', '.tm-aff-bk', function () {
			const bk = $(this).data('bk');
			if (bk) { d.hide(); frappe.set_route('travel-manager', 'booking', bk); }
		});
		d.$body.on('click', '.tm-aff-go-com', function () {
			d.hide();
			frappe.set_route('travel-manager', 'affiliates', 'commission', $(this).data('profile'));
		});
		d.$body.on('click', '.tm-aff-go-pay', function () {
			d.hide();
			frappe.set_route('travel-manager', 'affiliates', 'payout', $(this).data('profile'));
		});
	};

	// ── COMMISSION: keadaan + paparan ──
	const affComSyncCount = () => $body.find('#tm-aff-com-count')
		.text(countPillText(affComRows.length, affComTotal));

	const affComSummaryHtml = () => summaryStrip([
		{ label: 'Commissions',
			value: affComTotal ? `${affComRows.length} / ${affComTotal}` : affComRows.length },
		...Object.entries(affComByStatus).filter(([, n]) => n)
			.map(([st, n]) => ({ label: st, value: n })),
		...(affComAffiliate ? [{ label: 'Filtered affiliate',
			value: `<a href="javascript:void(0)" class="tm-aff-com-clear">✕ ${esc(affComAffiliate)}</a>` }] : []),
	]);

	// Baris layak dilepaskan awal: belum diluluskan & bukan reversal.
	const affComReleasable = (r) => !r.is_reversal
		&& (r.status === 'Pending' || r.status === 'Invoiced');

	// Selaraskan butang release + checkbox select-all (paparan semasa).
	const affComSyncRelease = () => {
		const $btn = $body.find('#tm-aff-com-release');
		$btn.prop('disabled', !affComSel.size)
			.text(`🔓 Release (${affComSel.size})`);
		const $rows = $body.find('.tm-aff-com-sel');
		const checked = $rows.filter(':checked').length;
		$body.find('#tm-aff-com-selall').prop('checked', !!$rows.length && checked === $rows.length)
			.prop('indeterminate', checked > 0 && checked < $rows.length);
	};

	// ── RELEASE EARLY — bulk lulus awal baris Pending/Invoiced terpilih.
	// Backend release_affiliate_commissions; baris dilepaskan kekal
	// Approved (pengawal sync) & masuk sweep payout seterusnya.
	$body.on('change', '.tm-aff-com-sel', function () {
		const name = $(this).attr('data-name');
		if ($(this).is(':checked')) affComSel.add(name); else affComSel.delete(name);
		affComSyncRelease();
	});
	$body.on('change', '#tm-aff-com-selall', function () {
		const on = $(this).is(':checked');
		$body.find('.tm-aff-com-sel').each(function () {
			const name = $(this).attr('data-name');
			if (on) affComSel.add(name); else affComSel.delete(name);
			$(this).prop('checked', on);
		});
		affComSyncRelease();
	});
	$body.on('click', '#tm-aff-com-release', () => {
		const names = [...affComSel];
		if (!names.length) return;
		const sum = affComRows
			.filter((r) => affComSel.has(r.name))
			.reduce((s, r) => s + (parseFloat(r.commission_amount) || 0), 0);
		frappe.confirm(
			`Release <b>${names.length}</b> affiliate commission(s) early? `
			+ `They become Approved immediately and are swept into the next payout `
			+ `(minimum cashout still applies). Auto-sync will keep them Approved `
			+ `unless the order is cancelled.`,
			async () => {
				try {
					const res = await aff('release_affiliate_commissions', { names });
					const n = (res?.released || []).length;
					const sk = (res?.skipped || []).length;
					frappe.show_alert({
						message: `Released ${n} commission(s) early`
							+ (sk ? ` — ${sk} skipped.` : '.'),
						indicator: n ? 'green' : 'orange',
					});
					affComSel.clear();
					load_aff_commissions(affComAffiliate);
				} catch (e) { /* ralat dipapar frappe.call */ }
			});
	});

	const affComRowHtml = (r) => `
		<tr class="tm-aff-com-row" data-name="${esc(r.name)}"
			title="Click → commission detail dialog">
			<td class="tm-aff-com-check">${affComReleasable(r)
				? `<input type="checkbox" class="tm-aff-com-sel" data-name="${esc(r.name)}"
					aria-label="Select ${esc(r.name)}" ${affComSel.has(r.name) ? 'checked' : ''}>` : ''}</td>
			<td>
				<div class="font-weight-bold">${esc(r.name)}</div>
				<div class="text-muted text-small">${esc(r.affiliate_name || r.affiliate || '—')}</div>
			</td>
			<td>${esc(r.partner_name || r.sales_partner || '—')}</td>
			<td>${esc(r.booking || r.sales_order || '—')}</td>
			<td class="text-right text-nowrap">${esc(r.currency || '')} ${fmtNum(r.commission_amount)}</td>
			<td class="text-center">${r.commission_rate ?? 0}%</td>
			<td class="text-center">${r.is_reversal ? badge('Reversal', C.red) : ''}</td>
			<td>${affComBadge(r.status)}</td>
			<td class="text-nowrap">${esc(webFmtDate(r.creation))}</td>
		</tr>`;

	$body.on('click', '.tm-aff-com-row', function (e) {
		// Klik checkbox = pilihan release, BUKAN buka dialog (corak
		// tm_cruise_schedule.js).
		if ($(e.target).closest('input[type="checkbox"]').length) return;
		affCommissionDialog($(this).data('name'));
	});

	// Dialog detail komisen — tindakan ringkas (Regenerate Payout, SM
	// sahaja). Status TIDAK boleh disunting di sini — auto-sync
	// doc_events. Pengecualian: RELEASE EARLY pukal (butang 🔧 Release
	// pada toolbar senarai) — lulus awal baris Pending/Invoiced terpilih
	// dengan bendera released_early; auto-sync kekal Approved.
	const affCommissionDialog = (name) => {
		const c = affComRows.find((x) => x.name === name);
		if (!c) return;
		const d = new frappe.ui.Dialog({
			title: '🧾 ' + name,
			size: 'large',
		});
		d.$body.html(`
			${infoGrid('tm-aff-com-info', `
				${field('Commission', esc(c.name), 'col-12 col-md-4')}
				${field('Status', affComBadge(c.status), 'col-12 col-md-4')}
				${field('Amount', esc(c.currency || '') + ' ' + fmtNum(c.commission_amount), 'col-12 col-md-4')}
				${field('Affiliate', esc(c.affiliate_name || c.affiliate || '—'), 'col-12 col-md-4')}
				${field('Sales Partner', esc(c.partner_name || c.sales_partner || '—'), 'col-12 col-md-4')}
				${field('Rate', (c.commission_rate ?? 0) + '%', 'col-12 col-md-4')}
				${field('Commission Base', esc(c.commission_base || '—'), 'col-12 col-md-4')}
				${field('Sales Order', esc(c.sales_order || '—'), 'col-12 col-md-4')}
				${field('Booking', c.booking
					? `<a href="javascript:void(0)" class="tm-aff-bk" data-bk="${esc(c.booking)}">${esc(c.booking)}</a>`
					: '—', 'col-12 col-md-4')}
				${c.is_reversal
					? field('Reversal', badge('Reversal', C.red) + (c.reverses
						? ` <span class="text-muted text-small">reverses ${esc(c.reverses)}</span>` : ''),
						'col-12 col-md-4') : ''}
				${field('Created', esc(webFmtDate(c.creation)), 'col-12 col-md-4')}
			`)}
			<div class="d-flex flex-wrap gap-2 my-2">
				${c.booking ? `<a href="javascript:void(0)" class="btn btn-xs btn-default tm-aff-bk"
					data-bk="${esc(c.booking)}">Open Booking</a>` : ''}
				<a href="/app/affiliate-commission/${encodeURIComponent(c.name)}"
					class="btn btn-xs btn-default" target="_blank">Open in Desk</a>
				${affIsSM() ? `<button type="button" class="btn btn-xs btn-primary tm-aff-regen"
					data-name="${esc(c.name)}">Check & Regenerate Payout</button>` : ''}
			</div>
			<div class="text-muted text-small">Status komisen di-auto-sync dari
			Sales Order / Sales Invoice / Payment Entry (threshold dalam
			Affiliate Settings) — tiada suntingan manual dari halaman ini.
			Regenerate = re-sync status affiliate ini + jana payout dari
			komisen Approved yang belum ber-payout (System Manager).</div>
		`);

		d.$body.on('click', '.tm-aff-bk', function () {
			const bk = $(this).data('bk');
			if (bk) { d.hide(); frappe.set_route('travel-manager', 'booking', bk); }
		});
		d.$body.on('click', '.tm-aff-regen', function () {
			const commission = $(this).data('name');
			frappe.confirm(
				`Re-sync status komisen affiliate ini & jana semula payout?`,
				async () => {
					try {
						const res = await frappe.call({
							method: 'travel_booking.api.affiliate.payout_batch.check_and_regenerate_payout',
							args: { commission },
						}).then((r) => r?.message);
						d.hide();
						frappe.show_alert({
							message: `Payouts — created: ${res?.payouts_created ?? 0}, updated: ${res?.payouts_updated ?? 0}`,
							indicator: (res?.payouts_created || res?.payouts_updated) ? 'green' : 'orange',
						});
						load_aff_commissions(affComAffiliate);
					} catch (e) { /* ralat dipapar frappe.call */ }
				});
		});
		d.show();
	};

	// ── PAYOUT: keadaan + paparan ──
	const affPaySyncCount = () => $body.find('#tm-aff-pay-count')
		.text(countPillText(affPayRows.length, affPayTotal));

	const affPaySummaryHtml = () => summaryStrip([
		{ label: 'Payouts',
			value: affPayTotal ? `${affPayRows.length} / ${affPayTotal}` : affPayRows.length },
		...Object.entries(affPayByStatus).filter(([, n]) => n)
			.map(([st, n]) => ({ label: st, value: n })),
		{ label: 'Amount (list)',
			value: fmtNum(affPayRows.reduce((s, r) => s + (r.amount || 0), 0)) },
		...(affPayAffiliate ? [{ label: 'Filtered affiliate',
			value: `<a href="javascript:void(0)" class="tm-aff-pay-clear">✕ ${esc(affPayAffiliate)}</a>` }] : []),
	]);

	const affPayRowHtml = (r) => `
		<tr class="tm-aff-pay-row" data-name="${esc(r.name)}"
			title="Click → payout detail dialog">
			<td>
				<div class="font-weight-bold">${esc(r.name)}</div>
				<div class="text-muted text-small">${esc(r.affiliate_name || r.affiliate || '—')}</div>
			</td>
			<td>${esc(r.partner_name || r.sales_partner || '—')}</td>
			<td>${affPayBadge(r.status)}</td>
			<td>${esc(r.source || '—')}</td>
			<td class="text-right text-nowrap">${esc(r.currency || '')} ${fmtNum(r.amount)}</td>
			<td class="text-center">${r.commission_count || 0}</td>
			<td class="text-nowrap">${esc(webFmtDate(r.generated_date))}</td>
		</tr>`;

	$body.on('click', '.tm-aff-pay-row', function () {
		affPayoutDialog($(this).data('name'));
	});

	// Dialog detail payout — Mark as Paid (System Manager / Tour Manager;
	// backend payout_set_paid → on_update payout menanda komisen child
	// Paid + refresh cached totals).
	const affPayoutDialog = (name) => {
		const r = affPayRows.find((x) => x.name === name);
		if (!r) return;
		const d = new frappe.ui.Dialog({
			title: '💸 ' + name,
			size: 'large',
		});
		d.$body.html(`
			${infoGrid('tm-aff-pay-info', `
				${field('Payout', esc(r.name), 'col-12 col-md-4')}
				${field('Status', affPayBadge(r.status), 'col-12 col-md-4')}
				${field('Amount', esc(r.currency || '') + ' ' + fmtNum(r.amount), 'col-12 col-md-4')}
				${field('Affiliate', esc(r.affiliate_name || r.affiliate || '—'), 'col-12 col-md-4')}
				${field('Sales Partner', esc(r.partner_name || r.sales_partner || '—'), 'col-12 col-md-4')}
				${field('Source', esc(r.source || '—'), 'col-12 col-md-4')}
				${field('Payment Method', esc(r.payment_method || '—'), 'col-12 col-md-4')}
				${field('Period', (r.period_start || r.period_end)
					? `${esc(webFmtDate(r.period_start))} → ${esc(webFmtDate(r.period_end))}`
					: '—', 'col-12 col-md-4')}
				${field('Commissions', fmtNum(r.commission_count || 0), 'col-12 col-md-4')}
				${field('Generated', esc(webFmtDate(r.generated_date)), 'col-12 col-md-4')}
			`)}
			<div class="d-flex flex-wrap gap-2 my-2">
				<a href="/app/affiliate-payout/${encodeURIComponent(r.name)}"
					class="btn btn-xs btn-default" target="_blank">Open in Desk</a>
				${r.status !== 'Paid' && affCanWrite() ? `<button type="button"
					class="btn btn-xs btn-primary tm-aff-pay-paid"
					data-name="${esc(r.name)}">Mark as Paid</button>` : ''}
			</div>
			<div class="text-muted text-small">Mark as Paid — sahkan payout
			telah dipindahkan. Semua komisen dalam payout ditanda Paid dan
			baki cached affiliate dikira semula (Affiliate Payout.on_update).</div>
		`);

		d.$body.on('click', '.tm-aff-pay-paid', function () {
			const payout = $(this).data('name');
			frappe.confirm(
				'Sahkan payout ini telah dibayar? Semua komisen di dalamnya akan ditanda Paid.',
				async () => {
					try {
						const res = await aff('payout_set_paid', { payout_name: payout });
						d.hide();
						frappe.show_alert({
							message: `Payout ${res?.payout || payout} paid — ${res?.commissions_updated ?? 0} commissions updated`,
							indicator: 'green',
						});
						load_aff_payouts(affPayAffiliate);
					} catch (e) { /* ralat dipapar frappe.call */ }
				});
		});
		d.show();
	};

	// Dipanggil shell handle_route() untuk 'affiliates/list' (lalai).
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
			actions: affCanWrite()
				? `<button type="button" class="btn btn-primary btn-sm tm-aff-new">+ New Affiliate</button>`
				: '',
			pageSize: 25,
			pageSizeOptions: [10, 25, 50, 100],
			headers: [
				'Sales Partner', 'Referral Code', { text: 'Rate', cls: 'text-center' },
				'Profile Status', { text: 'Pending', cls: 'text-center' },
				{ text: 'Approved', cls: 'text-center' },
				{ text: 'Paid', cls: 'text-center' },
				{ text: 'Commission (cached)', cls: 'text-right' }, 'Payout',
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
			searchPlaceholder: 'Search partner / referral code / email…',
			emptyMsg: 'No affiliates found.',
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

	// Dipanggil shell handle_route() untuk 'affiliates/commission'
	// [/<PROFILE>] — tapis satu affiliate (dari dialog detail).
	async function load_aff_commissions(affiliate = null) {
		affComAffiliate = affiliate || null;
		$body.html(loading());
		await webFmtLoad();

		const data = await aff('list_commissions', {
			...(affComAffiliate ? { affiliate: affComAffiliate } : {}),
			limit: 500,
		});
		affComRows = (data?.rows || []).slice();
		affComTotal = data?.total || affComRows.length;
		affComByStatus = data?.by_status || {};
		affComSel.clear();  // set senarai baharu — pilihan lama dibuang

		$body.html(`<div id="tm-aff-com-dt"></div>`);

		tmDataTable('#tm-aff-com-dt', affComRows, {
			title: '🧾 Affiliate Commissions',
			countId: 'tm-aff-com-count',
			summary: affComSummaryHtml,
			toolbarLeft: affCanWrite()
				? `<button type="button" class="btn btn-xs btn-primary" id="tm-aff-com-release"
					disabled title="Release selected Pending/Invoiced commissions early">🔓 Release (0)</button>
					<span class="text-muted text-small ml-1">select held (Pending / Invoiced) rows — released rows
					payout at the next sweep</span>`
				: '',
			pageSize: 25,
			pageSizeOptions: [10, 25, 50, 100],
			headers: [
				{ raw: '<input type="checkbox" id="tm-aff-com-selall" aria-label="Select all displayed">' },
				'Commission', 'Affiliate', 'Sales Partner', 'Booking / SO',
				{ text: 'Amount', cls: 'text-right' },
				{ text: 'Rate', cls: 'text-center' },
				{ text: 'Rev', cls: 'text-center' }, 'Status', 'Date',
			],
			rowHtml: affComRowHtml,
			serverSearch: (q) => aff('list_commissions', {
				search: (q || '').trim(),
				...(affComAffiliate ? { affiliate: affComAffiliate } : {}),
				limit: 500,
			}).then((res) => {
				affComRows = (res?.rows || []).slice();
				affComTotal = res?.total || affComRows.length;
				affComSel.clear();  // senarai server berubah — kosongkan
				affComSyncCount();
				return affComRows;
			}),
			persistKey: 'tm-aff-com-cols',
			searchPlaceholder: 'Search ID / affiliate / partner / booking / SO…',
			emptyMsg: 'No commissions found.',
			filters: [
				{ key: 'status', label: 'All status', of: (r) => r.status || '—' },
				{ key: 'currency', label: 'All currency', of: (r) => r.currency || '—' },
				{ key: 'type', label: 'All type', of: (r) => r.is_reversal ? 'Reversal' : 'Commission' },
			],
			sortable: [
				{ key: 'id', val: (r) => r.name || '' },
				{ key: 'affiliate', val: (r) => (r.affiliate_name || r.affiliate || '').toLowerCase() },
				{ key: 'partner', val: (r) => (r.partner_name || r.sales_partner || '').toLowerCase() },
				{ key: 'amount', val: (r) => r.commission_amount || 0 },
				{ key: 'rate', val: (r) => r.commission_rate || 0 },
				{ key: 'status', val: (r) => r.status || '' },
				{ key: 'date', val: (r) => r.creation || '' },
			],
		});
		affComSyncCount();
		affComSyncRelease();
	}
	// Buang tapis affiliate (chip ✕ dalam strip ringkasan).
	$body.on('click', '.tm-aff-com-clear', () =>
		frappe.set_route('travel-manager', 'affiliates', 'commission'));

	// Dipanggil shell handle_route() untuk 'affiliates/payout'
	// [/<PROFILE>] — tapis satu affiliate (dari dialog detail).
	async function load_aff_payouts(affiliate = null) {
		affPayAffiliate = affiliate || null;
		$body.html(loading());
		await webFmtLoad();

		const data = await aff('list_payouts', {
			...(affPayAffiliate ? { affiliate: affPayAffiliate } : {}),
			limit: 500,
		});
		affPayRows = (data?.rows || []).slice();
		affPayTotal = data?.total || affPayRows.length;
		affPayByStatus = data?.by_status || {};
		affPaySyncCount();

		$body.html(`<div id="tm-aff-pay-dt"></div>`);

		tmDataTable('#tm-aff-pay-dt', affPayRows, {
			title: '💸 Affiliate Payouts',
			countId: 'tm-aff-pay-count',
			summary: affPaySummaryHtml,
			pageSize: 25,
			pageSizeOptions: [10, 25, 50, 100],
			headers: [
				'Payout', 'Affiliate', 'Sales Partner', 'Status', 'Source',
				{ text: 'Amount', cls: 'text-right' },
				{ text: 'Commissions', cls: 'text-center' }, 'Generated',
			],
			rowHtml: affPayRowHtml,
			serverSearch: (q) => aff('list_payouts', {
				search: (q || '').trim(),
				...(affPayAffiliate ? { affiliate: affPayAffiliate } : {}),
				limit: 500,
			}).then((res) => {
				affPayRows = (res?.rows || []).slice();
				affPayTotal = res?.total || affPayRows.length;
				affPaySyncCount();
				return affPayRows;
			}),
			persistKey: 'tm-aff-pay-cols',
			searchPlaceholder: 'Search payout / bill no / affiliate / partner…',
			emptyMsg: 'No payouts found.',
			filters: [
				{ key: 'status', label: 'All status', of: (r) => r.status || '—' },
				{ key: 'currency', label: 'All currency', of: (r) => r.currency || '—' },
				{ key: 'source', label: 'All source', of: (r) => r.source || '—' },
			],
			sortable: [
				{ key: 'id', val: (r) => r.name || '' },
				{ key: 'affiliate', val: (r) => (r.affiliate_name || r.affiliate || '').toLowerCase() },
				{ key: 'partner', val: (r) => (r.partner_name || r.sales_partner || '').toLowerCase() },
				{ key: 'status', val: (r) => r.status || '' },
				{ key: 'amount', val: (r) => r.amount || 0 },
				{ key: 'date', val: (r) => r.generated_date || '' },
			],
		});
		affPaySyncCount();
	}
	// Buang tapis affiliate (chip ✕ dalam strip ringkasan).
	$body.on('click', '.tm-aff-pay-clear', () =>
		frappe.set_route('travel-manager', 'affiliates', 'payout'));
