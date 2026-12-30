// travel_booking/module_admin_portal/page/travel_manager/tm_sales_dashboard.js
// DASHBOARD BERASINGAN SALES PERSON & AFFILIATE (routes
// 'sales-persons/dashboard' & 'affiliates/dashboard')
//
// [Dec 2026 reorganize — arahan pemilik] Setiap menu INDUK Sales ada
// dashboard SENDIRI sebagai PAGE UTAMA sidebar (corak tm_promotions.js —
// Voucher / Price Rules):
//   • sales-persons/dashboard — KPI (person/group, jualan MTD/YTD, approved,
//     komisen tertunggak), TOP 5 sales person ikut jualan YTD + TOP 5 Sales
//     Group ikut jualan bulan (bar perkadaran), pecahan status komisen,
//     status tutup bulan (period semasa, pending approved, payout terbuka)
//     dan komisen terkini.
//   • affiliates/dashboard    — KPI (Sales Partner / profil Verified &
//     Pending, komisen & payout), TOP 5 affiliate ikut komisen seumur
//     hidup, komisen & payout terkini.
// Anak menu lain (list / commission / payout / groups / setting) kekal
// seperti sedia ada; label standard: Sales Person, Sales Commission,
// Sales Payout, Sales Groups, Sales Setting, Affiliate Setting.
// Sumber & gate = endpoint dashboard (BACAAN — 4 role desk).
//
// Di-include ke dalam scope IIFE page oleh render_include (concatenation)
// — kongsi closure dengan fail seksyen lain (gateway `stm` tm_sales_team,
// `aff` tm_shared). Semua simbol awalan `sd` — skop page kongsi satu
// IIFE, elak langgar dengan pm*/st*/aff*.
//
// Susun atur = kad KPI (corak pmKpi) + leaderboard bar perkadaran
// (corak pmTopRows) + mini table (tmTable).

	/* ══════════════════════════════════════════════════════════════════════
	   SEKSYEN: DASHBOARD SALES PERSON + AFFILIATE (tm_sales_dashboard.js)
	   ══════════════════════════════════════════════════════════════════════ */

	// ── Keadaan seksyen ──
	let sdPerson = null, sdAffiliate = null;

	// Kad KPI — corak pmKpi (tm_promotions.js).
	const sdKpi = (label, value, sub) => `
		<div class="col-6 col-md-2 my-2">
			<div class="card h-100">
				<div class="card-body py-3">
					<span class="text-muted d-block">${esc(label)}</span>
					<span class="d-block font-weight-bold">${value}</span>
					${sub ? `<span class="text-muted text-small">${sub}</span>` : ''}
				</div>
			</div>
		</div>`;

	// Bar perkadaran leaderboard — inline style (corak pmBar).
	const sdBar = (share, color) => `
		<div style="background:#e9ecef;border-radius:4px;height:6px;
			overflow:hidden;margin-top:4px">
			<div style="width:${Math.max(4, Math.round(share * 100))}%;
				background:${color};height:6px;border-radius:4px"></div>
		</div>`;

	// Leaderboard rows — corak pmTopRows (nombor = metrik utama).
	const sdTopRows = (rows, metricOf, labelOf, subOf, color, emptyMsg) => {
		if (!rows || !rows.length) {
			return `<div class="text-muted text-small">${esc(emptyMsg)}</div>`;
		}
		const max = Math.max(...rows.map(metricOf), 1);
		return rows.map((r, i) => `
			<div class="d-flex align-items-baseline gap-2 mb-2">
				<span class="text-muted font-weight-bold"
					style="width:18px">${i + 1}.</span>
				<div class="flex-grow-1">
					<div class="d-flex justify-content-between">
						<span class="font-weight-bold break-words">${labelOf(r)}</span>
						<span class="text-nowrap font-weight-bold">${metricOf(r)}</span>
					</div>
					${subOf(r) ? `<div class="text-muted text-small">${subOf(r)}</div>` : ''}
					${sdBar(parseFloat(String(metricOf(r)).replace(/[^\d.-]/g, '')) / max, color)}
				</div>
			</div>`).join('');
	};

	// Tarikh & status — pembantu tempatan (self-contained, tidak bergantung
	// pada simbol seksyen lain).
	const SD_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
		'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
	const sdDate = (v) => (v ? frappe.datetime.str_to_user(v) : '—');
	const sdYm = (ym) => {
		const p = String(ym || '').split('-');
		return p.length >= 2
			? `${SD_MONTHS[parseInt(p[1], 10) - 1] || p[1]} ${p[0]}` : (ym || '—');
	};
	const SD_ST_COLORS = {
		Provisional: C.orange, Approved: C.green, 'In Payout': C.blue,
		Paid: C.gray, Denied: C.red,
	};
	const sdStBadge = (label) => (label && SD_ST_COLORS[label])
		? badge(label, SD_ST_COLORS[label])
		: (label ? `<span class="text-muted">${esc(label)}</span>`
			: '<span class="text-muted">—</span>');
	const SD_AFF_COM_COLORS = {
		Pending: C.orange, Invoiced: C.blue, Approved: C.green,
		Paid: C.green, Denied: C.red,
	};
	const SD_AFF_PAY_COLORS = {
		Pending: C.orange, Processing: C.blue, Paid: C.green,
	};
	const sdAffBadge = (label, colors) => badge(label || '—',
		(colors[label] || 'gray'));

	// ── Handler delegated — SEKALI sahaja (pautan navigasi kad). ──
	$body.on('click', '#tm-sd-persons', () =>
		frappe.set_route('travel-manager', 'sales-persons'));
	$body.on('click', '#tm-sd-commissions', () =>
		frappe.set_route('travel-manager', 'sales-commissions'));
	$body.on('click', '#tm-sd-payouts', () =>
		frappe.set_route('travel-manager', 'sales-payouts'));
	$body.on('click', '#tm-sd-groups', () =>
		frappe.set_route('travel-manager', 'sales-groups'));
	// Setting guna handler sedia ada #tm-st-settings (tm_sales_team.js —
	// halaman khas 'sales-settings'). Affiliate Setting — halaman khas
	// 'affiliate-settings' (tm_sales_settings.js).
	$body.on('click', '#tm-sd-aff-list', () =>
		frappe.set_route('travel-manager', 'affiliates', 'list'));
	$body.on('click', '#tm-sd-aff-commissions', () =>
		frappe.set_route('travel-manager', 'affiliates', 'commission'));
	$body.on('click', '#tm-sd-aff-payouts', () =>
		frappe.set_route('travel-manager', 'affiliates', 'payout'));
	$body.on('click', '#tm-sd-aff-settings', () =>
		frappe.set_route('travel-manager', 'affiliate-settings'));

	// ══════════════ DASHBOARD SALES PERSON (sales-persons/dashboard) ══
	// Dipanggil shell handle_route() — sub-view 'dashboard' kata kunci
	// 'sales-persons'; PAGE UTAMA menu sidebar Sales Person.
	async function load_sales_person_dashboard() {
		state.view = 'sales-persons-dashboard';
		render_nav();
		breadcrumb([
			{ label: 'Travel Manager', route: ['travel-manager'] },
			{ label: 'Sales' },
			{ label: 'Sales Person', route: ['travel-manager', 'sales-persons'] },
			{ label: 'Dashboard' },
		]);
		$body.html(loading());

		const d = sdPerson = await stm('get_sales_person_dashboard') || {};
		const hq = d.evaluation_currency || 'MYR';
		const sym = (d.symbols || {})[hq] || hq;
		const hqMoney = (n) => `${sym} ${fmtNum(n)}`;
		const st = (s) => (d.commission_by_status || []).find((x) => x.status === s) || {};

		// Leaderboard label/sub.
		const personLabel = (r) => esc(r.sales_person_name || r.name || '—');
		const personSub = (r) => [r.group_name, `MTD ${hqMoney(r.sales_mtd_hq)}`,
			`outstanding ${hqMoney(r.commission_outstanding_hq)}`]
			.filter(Boolean).map(esc).join(' · ');
		const groupLabel = (r) => esc(r.group_name || r.name || '—');
		const groupSub = (r) => [r.head_name ? `HoS ${r.head_name}` : '',
			`tier ${r.tier_rate != null ? r.tier_rate + '%' : '—'}`,
			`YTD ${hqMoney(r.sales_ytd_hq)}`,
			`outstanding ${hqMoney(r.commission_outstanding_hq)}`]
			.filter(Boolean).map(esc).join(' · ');

		// Baris komisen terkini.
		const recentRows = (d.recent_commissions || []).map((r) => `
			<tr>
				<td class="text-nowrap">${esc(sdDate(r.creation))}</td>
				<td class="font-weight-bold">${esc(r.sales_person_name || r.sales_person || '—')}</td>
				<td>${esc(r.group_name || '—')}</td>
				<td>${esc(r.sales_order || '—')}</td>
				<td>${esc(r.commission_type || '—')}</td>
				<td>${sdStBadge(r.status)}</td>
				<td class="text-right text-nowrap">${esc(r.currency || '')} ${fmtNum(r.commission_amount)}</td>
				<td class="text-right text-nowrap">${hqMoney(r.commission_amount_hq)}</td>
			</tr>`).join('');

		// Baris status komisen.
		const statusRows = (d.commission_by_status || []).map((r) => `
			<tr>
				<td>${sdStBadge(r.status)}</td>
				<td class="text-center">${fmtNum(r.count)}</td>
				<td class="text-right text-nowrap">${hqMoney(r.amount_hq)}</td>
			</tr>`).join('');

		// Tutup bulan — period semasa & riwayat terkini.
		const closeRows = (d.recent_closes || []).map((r) => `
			<tr>
				<td class="text-nowrap font-weight-bold">${esc(sdYm(r.period))}</td>
				<td class="text-nowrap">${esc(sdDate(r.closed_on))}</td>
				<td class="text-center">${fmtNum(r.groups_closed)}</td>
				<td class="text-right text-nowrap">${hqMoney(r.tier_bonus_hq)}</td>
				<td class="text-right text-nowrap">${hqMoney(r.head_bonus_hq)}</td>
			</tr>`).join('');

		$body.html(`
			${summaryStrip([
				{ label: 'Sales Persons', value: fmtNum(d.persons_total || 0),
					tone: C.blue },
				{ label: 'Groups', value: fmtNum(d.groups_total || 0) },
				{ label: `Sales MTD (${esc(hq)})`, value: hqMoney(d.sales_mtd_hq || 0) },
				{ label: `Approved MTD (${esc(hq)})`,
					value: hqMoney(d.approved_mtd_hq || 0), tone: C.green },
				{ label: 'Outstanding Commission',
					value: hqMoney(d.commission_outstanding_hq || 0), tone: C.orange },
				{ label: `Period ${esc(sdYm(d.period))}`,
					value: d.period_closed ? '🔒 Closed' : 'Open' },
			])}
			${card(12, '📈 Sales Person Overview', `
				<div class="row no-gutters">
					${sdKpi('Sales Persons', fmtNum(d.persons_total || 0),
						`active ${fmtNum(d.persons_active || 0)}`)}
					${sdKpi('Sales Groups', fmtNum(d.groups_total || 0),
						`active ${fmtNum(d.groups_active || 0)}`)}
					${sdKpi(`Sales MTD (${esc(hq)})`, hqMoney(d.sales_mtd_hq || 0),
						'booked, this month')}
					${sdKpi(`Sales YTD (${esc(hq)})`, hqMoney(d.sales_ytd_hq || 0),
						'booked, year to date')}
					${sdKpi(`Approved MTD (${esc(hq)})`, hqMoney(d.approved_mtd_hq || 0),
						'approved / in payout / paid')}
					${sdKpi('Outstanding Commission', hqMoney(d.commission_outstanding_hq || 0),
						'Provisional + Approved')}
				</div>
				<div class="row no-gutters">
					<div class="col-12 col-md-6 pr-md-3">
						<div class="font-weight-bold mb-2">🏆 Top 5 Sales Persons (Sales YTD)</div>
						${sdTopRows(d.top_persons || [],
							(r) => hqMoney(r.sales_ytd_hq || 0),
							personLabel, personSub, C.blue,
							'No sales commissions yet — attribution comes from Sales Orders.')}
					</div>
					<div class="col-12 col-md-6">
						<div class="font-weight-bold mb-2">🧑‍🤝‍🧑 Top 5 Sales Groups (Sales This Month)</div>
						${sdTopRows(d.top_groups || [],
							(r) => hqMoney(r.sales_mtd_hq || 0),
							groupLabel, groupSub, C.green,
							'No Sales Groups yet — create one from Sales Groups.')}
					</div>
				</div>
				<div class="row no-gutters">
					<div class="col-12 col-md-6 pr-md-3">
						<div class="font-weight-bold mb-2">🧾 Commission by status</div>
						${tmTable(['Status', 'Rows', `Amount (${esc(hq)})`], statusRows,
							'No commission rows.')}
					</div>
					<div class="col-12 col-md-6">
						<div class="font-weight-bold mb-2">💰 Month-end close</div>
						${tmTable(['Period', 'Closed On', 'Groups', `Tier Bonus (${esc(hq)})`,
							`HoS Bonus (${esc(hq)})`], closeRows,
							'No period closed yet — current period stays open.')}
						<div class="text-muted text-small mt-1">
							Period ${esc(sdYm(d.period))}:
							${d.period_closed ? 'closed 🔒'
								: `${fmtNum(d.pending_approved || 0)} approved commission(s) awaiting close · ${fmtNum(d.payouts_open || 0)} payout(s) unpaid`}
						</div>
					</div>
				</div>
				<div class="font-weight-bold mt-3 mb-2">🕒 Recent commissions</div>
				${tmTable(['Date', 'Sales Person', 'Group', 'Sales Order', 'Type', 'Status',
					'Amount (original)', `Amount (${esc(hq)})`], recentRows,
					'No commissions yet.')}
				<div class="mt-2">
					<button type="button" class="btn btn-xs btn-primary mr-1"
						id="tm-sd-persons">📈 Manage Sales Persons</button>
					<button type="button" class="btn btn-xs btn-default mr-1"
						id="tm-sd-commissions">🧾 Sales Commission</button>
					<button type="button" class="btn btn-xs btn-default mr-1"
						id="tm-sd-payouts">💰 Sales Payout</button>
					<button type="button" class="btn btn-xs btn-default mr-1"
						id="tm-sd-groups">🧑‍🤝‍🧑 Sales Groups</button>
					<button type="button" class="btn btn-xs btn-default"
						id="tm-st-settings"
						title="Sales Team Settings">⚙️ Sales Setting</button>
				</div>`, null, null, 'py-2')}
		`);
	}

	// ══════════════ DASHBOARD AFFILIATE (affiliates/dashboard) ══════════
	// Dipanggil shell handle_route() — sub-view 'dashboard' kata kunci
	// 'affiliates'; PAGE UTAMA menu sidebar Affiliate.
	async function load_affiliate_dashboard() {
		state.view = 'affiliates-dashboard';
		render_nav();
		breadcrumb([
			{ label: 'Travel Manager', route: ['travel-manager'] },
			{ label: 'Sales' },
			{ label: 'Affiliate' },
			{ label: 'Dashboard' },
		]);
		$body.html(loading());
		await webFmtLoad();

		const d = sdAffiliate = await aff('get_affiliate_dashboard') || {};
		if (!d.affiliate_app) {
			$body.html('<div class="alert alert-warning my-2">'
				+ 'Affiliate feature doctypes are not installed on this site.</div>');
			return;
		}
		const comCount = (s) => (d.commission_by_status || [])
			.find((x) => x.status === s)?.count || 0;
		const payCount = (s) => (d.payout_by_status || [])
			.find((x) => x.status === s)?.count || 0;
		const payAmount = (s) => (d.payout_by_status || [])
			.find((x) => x.status === s)?.amount || 0;
		const comTotal = (d.commission_by_status || [])
			.reduce((s, r) => s + (r.count || 0), 0);

		// Amaun komisen dalam mata wang asal setiap baris — papar ikut
		// status (bukan jumlah mata wang campur).
		const comStatusRows = (d.commission_by_status || []).map((r) => `
			<tr>
				<td>${sdAffBadge(r.status, SD_AFF_COM_COLORS)}</td>
				<td class="text-center">${fmtNum(r.count)}</td>
				<td class="text-right text-nowrap">${fmtNum(r.amount)}
					<span class="text-muted text-small">original currencies</span></td>
			</tr>`).join('');
		const payStatusRows = (d.payout_by_status || []).map((r) => `
			<tr>
				<td>${sdAffBadge(r.status, SD_AFF_PAY_COLORS)}</td>
				<td class="text-center">${fmtNum(r.count)}</td>
				<td class="text-right text-nowrap">${fmtNum(r.amount)}
					<span class="text-muted text-small">original currencies</span></td>
			</tr>`).join('');

		const topLabel = (r) => esc(r.affiliate_name || r.sales_partner || r.name || '—');
		const topSub = (r) => [r.partner_name ? `SP ${r.partner_name}` : '',
			`${fmtNum(r.commission_count || 0)} commission(s)`,
			r.profile_status ? esc(r.profile_status) : '']
			.filter(Boolean).join(' · ');

		const recentComRows = (d.recent_commissions || []).map((r) => `
			<tr>
				<td class="text-nowrap">${esc(sdDate(r.creation))}</td>
				<td class="font-weight-bold">${esc(r.affiliate_name || r.affiliate || '—')}</td>
				<td>${esc(r.partner_name || '—')}</td>
				<td>${esc(r.sales_order || r.booking || '—')}</td>
				<td class="text-right text-nowrap">${esc(r.currency || '')} ${fmtNum(r.commission_amount)}</td>
				<td>${r.is_reversal
					? badge('Reversal', C.red)
					: sdAffBadge(r.status, SD_AFF_COM_COLORS)}</td>
			</tr>`).join('');
		const recentPayRows = (d.recent_payouts || []).map((r) => `
			<tr>
				<td class="text-nowrap">${esc(sdDate(r.generated_date))}</td>
				<td class="font-weight-bold">${esc(r.name)}</td>
				<td>${esc(r.affiliate_name || r.affiliate || '—')}</td>
				<td class="text-right text-nowrap">${esc(r.currency || '')} ${fmtNum(r.amount)}</td>
				<td class="text-center">${fmtNum(r.commission_count || 0)}</td>
				<td>${sdAffBadge(r.status, SD_AFF_PAY_COLORS)}</td>
			</tr>`).join('');

		$body.html(`
			${summaryStrip([
				{ label: 'Sales Partners', value: fmtNum(d.partners_total || 0),
					tone: C.blue },
				{ label: 'Verified', value: fmtNum(d.by_status?.Verified || 0),
					tone: C.green },
				{ label: 'Pending Verification',
					value: fmtNum(d.by_status?.['Pending Verification'] || 0),
					tone: C.orange },
				{ label: 'Commissions', value: fmtNum(comTotal) },
				{ label: 'Pending commissions', value: fmtNum(comCount('Pending')) },
				{ label: 'Payouts paid', value: fmtNum(payCount('Paid')) },
			])}
			${card(12, '🤝 Affiliate Overview', `
				<div class="row no-gutters">
					${sdKpi('Sales Partners', fmtNum(d.partners_total || 0),
						'ERPNext Sales Partner + profil')}
					${sdKpi('Verified Profiles', fmtNum(d.by_status?.Verified || 0),
						`pending ${fmtNum(d.by_status?.['Pending Verification'] || 0)}`)}
					${sdKpi('Commissions (all time)', fmtNum(comTotal),
						`pending ${fmtNum(comCount('Pending'))} · approved ${fmtNum(comCount('Approved'))}`)}
					${sdKpi('Commission Pending Amount', fmtNum(d.commission_pending_amount || 0),
						'Pending + Invoiced + Approved')}
					${sdKpi('Payouts Pending', fmtNum(payCount('Pending') + payCount('Processing')),
						`paid ${fmtNum(payCount('Paid'))}`)}
					${sdKpi('Paid Payout Amount', fmtNum(payAmount('Paid')),
						'original currencies')}
				</div>
				<div class="row no-gutters">
					<div class="col-12 col-md-6 pr-md-3">
						<div class="font-weight-bold mb-2">🏆 Top 5 Affiliates (commission all time)</div>
						${sdTopRows(d.top_affiliates || [],
							(r) => fmtNum(r.lifetime_amount || 0),
							topLabel, topSub, C.green,
							'No affiliate commissions yet — attribution comes from bookings with an affiliate.')}
					</div>
					<div class="col-12 col-md-6">
						<div class="font-weight-bold mb-2">🧾 Commission by status</div>
						${tmTable(['Status', 'Rows', 'Amount'], comStatusRows,
							'No affiliate commission rows.')}
						<div class="font-weight-bold mt-3 mb-2">💸 Payout by status</div>
						${tmTable(['Status', 'Payouts', 'Amount'], payStatusRows,
							'No affiliate payout rows.')}
					</div>
				</div>
				<div class="row no-gutters">
					<div class="col-12 col-md-6 pr-md-3">
						<div class="font-weight-bold mb-2">🕒 Recent commissions</div>
						${tmTable(['Date', 'Affiliate', 'Sales Partner', 'Order', 'Amount', 'Status'],
							recentComRows, 'No commissions yet.')}
					</div>
					<div class="col-12 col-md-6">
						<div class="font-weight-bold mb-2">💸 Recent payouts</div>
						${tmTable(['Generated', 'Payout', 'Affiliate', 'Amount', 'Commissions', 'Status'],
							recentPayRows, 'No payouts yet.')}
					</div>
				</div>
				<div class="mt-2">
					<button type="button" class="btn btn-xs btn-primary mr-1"
						id="tm-sd-aff-list">🤝 Manage Affiliates</button>
					<button type="button" class="btn btn-xs btn-default mr-1"
						id="tm-sd-aff-commissions">🧾 Affiliate Commission</button>
					<button type="button" class="btn btn-xs btn-default mr-1"
						id="tm-sd-aff-payouts">💸 Affiliate Payout</button>
					<button type="button" class="btn btn-xs btn-default"
						id="tm-sd-aff-settings"
						title="Affiliate Settings">⚙️ Affiliate Setting</button>
				</div>`, null, null, 'py-2')}
		`);
	}
