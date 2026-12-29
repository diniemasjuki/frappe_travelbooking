// travel_booking/module_admin_portal/page/travel_manager/tm_promotions.js
// PROMOTIONS DASHBOARD — RINGKASAN VOUCHER + PRICE RULE (route
// 'promotions')
//
// [v15 Dec 2026] Satu halaman dashboard untuk DUA enjin promosi (arahan
// pemilik — "dashboard summary yang menarik"):
//   • Vouchers — KPI (jumlah/status/penggunaan/pelanggan/discaj diberi),
//     TOP 5 voucher ikut penggunaan sebenar (Voucher Usage) dgn bar
//     perkadaran, voucher Active hampir tamat (30 hari), aktiviti
//     penggunaan terkini.
//   • Price Rules — KPI (jumlah/status/booking ber-snapshot/pelanggan),
//     TOP 5 rule ikut bilangan booking yang membawanya (snapshot
//     Booking.applied_price_rules), rule Active hampir tamat, aktiviti
//     terkini.
// Setiap bahagian ada pautan terus: Manage → list, Usage History →
// sejarah. Bacaan sahaja — backend gate sama dengan direktori.
//
// Di-include ke dalam scope IIFE page oleh render_include (concatenation)
// — kongsi closure dengan fail seksyen lain (gateway `vch` + `prl`).
//
// Susun atur = kad KPI (corak stKpi tm_sales_team) + bar perkadaran.

	/* ══════════════════════════════════════════════════════════════════════
	   SEKSYEN: PROMOTIONS DASHBOARD (tm_promotions.js)
	   ══════════════════════════════════════════════════════════════════════ */

	// ── Keadaan seksyen ──
	let pmVoucher = null, pmRule = null;

	// Kad KPI — corak stKpi (tm_sales_team) dgn nama local sendiri.
	const pmKpi = (label, value, sub) => `
		<div class="col-6 col-md-2 my-2">
			<div class="card h-100">
				<div class="card-body py-3">
					<span class="text-muted d-block">${esc(label)}</span>
					<span class="d-block font-weight-bold">${value}</span>
					${sub ? `<span class="text-muted text-small">${sub}</span>` : ''}
				</div>
			</div>
		</div>`;

	// Bar perkadaran TOP promo — inline style (tanpa kebergantungan CSS
	// baharu); warna ikut palet tone halaman (C.green / C.blue).
	const pmBar = (share, color) => `
		<div style="background:#e9ecef;border-radius:4px;height:6px;
			overflow:hidden;margin-top:4px">
			<div style="width:${Math.max(4, Math.round(share * 100))}%;
				background:${color};height:6px;border-radius:4px"></div>
		</div>`;

	// Status badge kecil untuk senarai dashboard (Active/Inactive sahaja).
	const pmStatus = (on) => on
		? badge('Active', C.green) : badge('Inactive', C.gray);

	// ── Handler delegated — SEKALI sahaja (pautan navigasi kad). ──
	$body.on('click', '#tm-pm-vouchers', () =>
		frappe.set_route('travel-manager', 'vouchers', 'list'));
	$body.on('click', '#tm-pm-vch-history', () =>
		frappe.set_route('travel-manager', 'vouchers', 'history'));
	$body.on('click', '#tm-pm-rules', () =>
		frappe.set_route('travel-manager', 'price-rules', 'list'));
	$body.on('click', '#tm-pm-prl-history', () =>
		frappe.set_route('travel-manager', 'price-rules', 'history'));

	// TOP promo — baris leaderboard dgn bar perkadaran penggunaan.
	const pmTopRows = (rows, usesOf, labelOf, subOf, color) => {
		if (!rows || !rows.length) {
			return '<div class="text-muted text-small">No promotions yet — '
				+ 'create one from the list page.</div>';
		}
		const max = Math.max(...rows.map(usesOf), 1);
		return rows.map((r, i) => `
			<div class="d-flex align-items-baseline gap-2 mb-2">
				<span class="text-muted font-weight-bold"
					style="width:18px">${i + 1}.</span>
				<div class="flex-grow-1">
					<div class="d-flex justify-content-between">
						<span class="font-weight-bold break-words">${labelOf(r)}</span>
						<span class="text-nowrap font-weight-bold">${fmtNum(usesOf(r))}</span>
					</div>
					${subOf(r) ? `<div class="text-muted text-small">${subOf(r)}</div>` : ''}
					${pmBar(usesOf(r) / max, color)}
				</div>
			</div>`).join('');
	};

	// Hampir tamat — mini table (30 hari akan datang).
	const pmExpiringTable = (rows, nameOf, codeOf, discOf, dateOf) => {
		if (!rows || !rows.length) {
			return '<div class="text-muted text-small">Nothing expiring in '
				+ 'the next 30 days.</div>';
		}
		return tmTable(['Promo', 'Discount', 'Valid Until'],
			rows.map((r) => `
				<tr>
					<td><div class="font-weight-bold">${esc(nameOf(r) || '')}</div>
						<div class="text-muted text-small">${esc(codeOf(r) || '')}</div></td>
					<td>${discOf(r)}</td>
					<td class="text-nowrap">${esc(webFmtDate(dateOf(r)))}</td>
				</tr>`).join(''));
	};

	// Aktiviti terkini — mini table.
	const pmRecentTable = (emptyMsg, rowsHtml) => tmTable(
		['Date', 'Promo', 'Customer', 'Booking/Amount'], rowsHtml,
		emptyMsg);

	// ══════════════ BAHAGIAN VOUCHER ══════════════
	const pmVoucherSection = (v) => {
		const st = v?.by_status || {};
		const u = v?.usage || {};
		const recent = (v?.recent_usage || []).map((r) => `
			<tr>
				<td class="text-nowrap">${esc(webFmtDate(r.creation))}</td>
				<td class="font-weight-bold">${esc(r.voucher || '—')}</td>
				<td>${esc(r.customer_name || r.customer || '—')}</td>
				<td>${esc(r.booking || '—')}
					${r.discount_amount
						? `<div class="text-muted text-small">− ${fmtNum(r.discount_amount)}</div>` : ''}</td>
			</tr>`).join('');
		return card(12, '🏷️ Vouchers', `
			<div class="row no-gutters">
				${pmKpi('Total Vouchers', fmtNum(v?.total || 0))}
				${pmKpi('Active', fmtNum(st.Active || 0), `inactive ${fmtNum(st.Inactive || 0)} · expired ${fmtNum(st.Expired || 0)}`)}
				${pmKpi('Total Uses', fmtNum(u.uses || 0), 'Voucher Usage rows')}
				${pmKpi('Customers', fmtNum(u.customers || 0), 'distinct users')}
				${pmKpi('Discount Given', fmtNum(u.total_discount || 0), 'sum of usage')}
				${pmKpi('Expiring (30d)', fmtNum((v?.expiring || []).length), 'active, ending soon')}
			</div>
			<div class="row no-gutters">
				<div class="col-12 col-md-6 pr-md-3">
					<div class="font-weight-bold mb-2">🏆 Top 5 by usage</div>
					${pmTopRows(
						v?.top_vouchers || [],
						(r) => r.uses || 0,
						(r) => esc(r.voucher_code || r.name || ''),
						(r) => [r.status,
							r.discount_type === 'Fixed Amount'
								? `${r.currency || ''} ${fmtNum(r.discount_value)}`
								: `${r.discount_value ?? 0}%`].filter(Boolean).join(' · '),
						C.green)}
				</div>
				<div class="col-12 col-md-6">
					<div class="font-weight-bold mb-2">⏳ Expiring soon (30 days)</div>
					${pmExpiringTable(v?.expiring || [],
						(r) => r.voucher_code, (r) => r.name,
						(r) => r.discount_type === 'Fixed Amount'
							? `${r.currency || ''} ${fmtNum(r.discount_value)}`
							: `${r.discount_value ?? 0}%`,
						(r) => r.valid_until)}
					<div class="font-weight-bold mt-3 mb-2">🕒 Recent usage</div>
					${pmRecentTable('No voucher usage recorded yet.', recent)}
				</div>
			</div>
			<div class="mt-2">
				<button type="button" class="btn btn-xs btn-primary mr-1"
					id="tm-pm-vouchers">🏷️ Manage Vouchers</button>
				<button type="button" class="btn btn-xs btn-default"
					id="tm-pm-vch-history">🧾 Voucher Usage History</button>
			</div>`, null, null, 'py-2');
	};

	// ══════════════ BAHAGIAN PRICE RULE ══════════════
	const pmRuleSection = (p) => {
		const st = p?.by_active || {};
		const u = p?.usage || {};
		const recent = (p?.recent_usage || []).map((r) => {
			const first = (r.rules || [])[0];
			return `
				<tr>
					<td class="text-nowrap">${esc(webFmtDate(r.creation))}</td>
					<td class="font-weight-bold">${esc(first?.rule || '—')}
						${first?.label ? `<div class="text-muted text-small">${esc(first.label)}</div>` : ''}
						${(r.rules_count || 0) > 1
							? `<div class="text-muted text-small">+${r.rules_count - 1} more rule(s)</div>` : ''}</td>
					<td>${esc(r.customer || '—')}</td>
					<td>${esc(r.booking || '—')}
						${r.status ? `<div class="text-muted text-small">${esc(r.status)}</div>` : ''}</td>
				</tr>`;
		}).join('');
		return card(12, '💹 Price Rules', `
			<div class="row no-gutters">
				${pmKpi('Total Rules', fmtNum(p?.total || 0))}
				${pmKpi('Active', fmtNum(st.active || 0), `inactive ${fmtNum(st.inactive || 0)}`)}
				${pmKpi('Bookings w/ Rules', fmtNum(u.bookings || 0), 'recent snapshot scan')}
				${pmKpi('Customers', fmtNum(u.customers || 0), 'distinct users')}
				${pmKpi('Top Rule Bookings', fmtNum((p?.top_rules || [])[0]?.bookings || 0),
					(p?.top_rules || [])[0]
						? esc((p.top_rules[0].rule_name || p.top_rules[0].name || '')) : '')}
				${pmKpi('Expiring (30d)', fmtNum((p?.expiring || []).length), 'active, ending soon')}
			</div>
			<div class="row no-gutters">
				<div class="col-12 col-md-6 pr-md-3">
					<div class="font-weight-bold mb-2">🏆 Top 5 by bookings</div>
					${pmTopRows(
						p?.top_rules || [],
						(r) => r.bookings || 0,
						(r) => esc(r.rule_name || r.name || ''),
						(r) => [r.is_active ? 'Active' : 'Inactive',
							r.discount_type === 'Percentage'
								? `${r.discount_percent ?? 0}%` : (r.discount_type || ''),
							r.label].filter(Boolean).join(' · '),
						C.blue)}
				</div>
				<div class="col-12 col-md-6">
					<div class="font-weight-bold mb-2">⏳ Expiring soon (30 days)</div>
					${pmExpiringTable(p?.expiring || [],
						(r) => r.rule_name, (r) => r.name,
						(r) => r.discount_type === 'Percentage'
							? `${r.discount_percent ?? 0}%` : (r.discount_type || ''),
						(r) => r.valid_until)}
					<div class="font-weight-bold mt-3 mb-2">🕒 Recent usage (booking snapshots)</div>
					${pmRecentTable('No price rule usage recorded yet.', recent)}
				</div>
			</div>
			<div class="mt-2">
				<button type="button" class="btn btn-xs btn-primary mr-1"
					id="tm-pm-rules">💹 Manage Price Rules</button>
				<button type="button" class="btn btn-xs btn-default"
					id="tm-pm-prl-history">🧾 Price Rule Usage History</button>
			</div>`, null, null, 'py-2');
	};

	// Dipanggil shell handle_route() untuk kata kunci 'promotions'.
	async function load_promotions_dashboard() {
		state.view = 'promotions';
		render_nav();
		breadcrumb([
			{ label: 'Travel Manager', route: ['travel-manager'] },
			{ label: 'Sales' },
			{ label: 'Promotions Dashboard' },
		]);
		$body.html(loading());
		await webFmtLoad();

		[pmVoucher, pmRule] = await Promise.all([
			vch('get_voucher_dashboard'),
			prl('get_price_rule_dashboard'),
		]);

		$body.html(`
			${summaryStrip([
				{ label: 'Vouchers', value: fmtNum(pmVoucher?.total || 0),
					tone: C.green },
				{ label: 'Voucher uses', value: fmtNum(pmVoucher?.usage?.uses || 0) },
				{ label: 'Price Rules', value: fmtNum(pmRule?.total || 0),
					tone: C.blue },
				{ label: 'Bookings w/ rules', value: fmtNum(pmRule?.usage?.bookings || 0) },
			])}
			${pmVoucherSection(pmVoucher)}
			${pmRuleSection(pmRule)}
		`);
	}
