// travel_booking/module_admin_portal/page/travel_manager/tm_sales_team.js
// SALES TEAM — DIREKTORI SALES GROUP + SALES PERSON + LEDGER KOMISEN
// (routes: 'sales-groups[/<NAME>]', 'sales-persons[/<NAME>|dashboard]',
//  'sales-commissions')
//
// [Dec 2026 reorganize — arahan pemilik] Semua view di sini kini ANAK
// menu INDUK "Sales Person" (dashboard = page utama, lihat
// tm_sales_dashboard.js). Label menu standard: Sales Person (senarai),
// Sales Commission (ledger), Sales Payout, Sales Groups, Sales Setting.
//
// [v80 Dis 2026] Modul Sales Team — jentera jualan sales person:
//   • Sales Groups — kumpulan jualan (Head of Sales, tier komisen mengikut
//     jualan group bulanan, prestasi bulanan/tahunan, ahli).
//   • Sales Persons — profil (syarikat berdaftar / mata wang payout /
//     keahlian group), prestasi & senarai komisen.
//   • Sales Commission — baris Sales Commission per Sales Order (status
//     Provisional → Approved → … / Denied), invois & tindakan "Semak semula".
// Model multi-syarikat: amaun komisen dalam mata wang SO; penilaian &
// pemantauan dalam mata wang HQ (MYR) — kedua-duanya dipaparkan.
//
// Di-include ke dalam scope IIFE page oleh render_include (concatenation)
// — kongsi closure dengan fail seksyen lain. Backend: sales_team_admin
// (gateway `stm`, payload dict → JSON). Susun atur = SENARAI RUJUKAN
// (tm_b2b.js).

	/* ══════════════════════════════════════════════════════════════════════
	   SEKSYEN: SALES TEAM (tm_sales_team.js)
	   ══════════════════════════════════════════════════════════════════════ */

	// Gateway API — travel_booking.api.sales_team_admin (values: dict → JSON,
	// corak b2b/cfg).
	const stm = (method, args = {}) =>
		frappe.call({ method: 'travel_booking.api.sales_team_admin.' + method,
			args, quiet: true, use_json: true })
			.then(r => r?.message ?? null);

	// Keadaan seksyen — simbol mata wang, mata wang HQ, kebenaran tulis.
	let stSymbols = {}, stHq = 'MYR', stCanWrite = false, stOptions = null;
	let _stGroupCache = null, _stPersonCache = null, _stCommissionCache = null;
	let stgRows = [], stpRows = [], stcRows = [], stcData = {};

	// Format wang TAHU MATA WANG ("RM 1,234.56" / "S$ 3,000.00") — mengganti
	// money() yang hardcode "RM" untuk seksyen ini.
	const stMoney = (n, currency) => {
		const code = currency || '';
		const sym = (stSymbols || {})[code] || code;
		const num = parseFloat(n || 0).toLocaleString('en-MY',
			{ minimumFractionDigits: 2, maximumFractionDigits: 2 });
		return `${sym ? sym + ' ' : ''}${num}`;
	};
	const stHqMoney = (n) => stMoney(n, stHq);
	const stPct = (n) => (n == null || n === '') ? '—' : `${parseFloat(n)}%`;
	const ST_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
		'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
	const stYmLabel = (ym) => {
		const parts = String(ym || '').split('-');
		if (parts.length < 2) return ym || '—';
		return `${ST_MONTHS[parseInt(parts[1], 10) - 1] || parts[1]} ${parts[0]}`;
	};
	const stDate = (v) => (v ? frappe.datetime.str_to_user(v) : '—');

	const ST_STATUS_COLORS = {
		Provisional: C.orange, Approved: C.green, 'In Payout': C.blue,
		Paid: C.gray, Denied: C.red,
	};
	const stBadge = (label) => (label && ST_STATUS_COLORS[label])
		? badge(label, ST_STATUS_COLORS[label])
		: (label ? `<span class="text-muted">${esc(label)}</span>`
			: '<span class="text-muted">—</span>');
	const stDash = (v, html) => (v ? (html || esc(v)) : '<span class="text-muted">—</span>');

	// Kad KPI — komponen stok .card + utiliti stok (corak kad KPI timeline).
	const stKpi = (label, value, sub) => `
		<div class="col-6 col-md-3 my-2">
			<div class="card h-100">
				<div class="card-body py-3">
					<span class="text-muted d-block">${esc(label)}</span>
					<span class="d-block font-weight-bold tm-st-kpi-v">${value}</span>
					${sub ? `<span class="text-muted text-small">${sub}</span>` : ''}
				</div>
			</div>
		</div>`;

	// Keping baki jualan ke tier seterusnya.
	const stOpenGroup = (name) =>
		`<a href="javascript:void(0)" class="tm-st-open-group font-weight-bold" data-group="${esc(name)}">${esc(name)}</a>`;

	const stLoadOverview = async () => {
		const o = await stm('get_sales_team_overview');
		Object.assign(stSymbols, o?.symbols || {});
		if (o?.evaluation_currency) stHq = o.evaluation_currency;
		stCanWrite = !!o?.can_write;
		return o;
	};

	const stGetOptions = async () => {
		if (!stOptions) stOptions = await stm('get_sales_team_options');
		return stOptions || {};
	};

	// ── Handler delegated — SEKALI sahaja (scope page, kekal selepas render). ──
	$body.on('click', '.tm-stg-row', function () {
		frappe.set_route('travel-manager', 'sales-groups', $(this).attr('data-group'));
	});
	$body.on('click', '#tm-stg-new', () => stGroupDialog(null));
	$body.on('click', '#tm-stg-edit', () => stGroupDialog(_stGroupCache));
	$body.on('click', '.tm-st-back-groups', () => frappe.set_route('travel-manager', 'sales-groups'));
	$body.on('click', '.tm-st-member-row, .tm-stp-row', function () {
		frappe.set_route('travel-manager', 'sales-persons', $(this).attr('data-person'));
	});
	$body.on('click', '#tm-stp-edit', () => stPersonDialog(_stPersonCache));
	$body.on('click', '.tm-st-back-persons', () => frappe.set_route('travel-manager', 'sales-persons'));
	$body.on('click', '.tm-st-open-group', function (e) {
		e.stopPropagation();
		frappe.set_route('travel-manager', 'sales-groups', $(this).attr('data-group'));
	});
	$body.on('click', '.tm-stc-row', function () {
		stCommissionDialog($(this).attr('data-commission'));
	});
	$body.on('click', '#tm-stc-resync', () => stResync(_stCommissionCache?.name));
	$body.on('click', '#tm-st-settings', () =>
		frappe.set_route('travel-manager', 'sales-settings'));
	$body.on('click', '#tm-stp-new', () => frappe.new_doc('Sales Person'));

	// ══════════════ SALES GROUPS — direktori ══════════════

	const stgSum = (key) => stgRows.reduce((s, r) => s + (parseFloat(r[key]) || 0), 0);
	const stgSummaryHtml = () => summaryStrip([
		{ label: 'Group', value: stgRows.length },
		{ label: 'Active members',
			value: fmtNum(stgRows.reduce((s, r) => s + (r.member_count || 0), 0)) },
		{ label: `Sales this month (${esc(stHq)})`, value: stHqMoney(stgSum('sales_mtd_hq')) },
		{ label: `Approved this month (${esc(stHq)})`, value: stHqMoney(stgSum('approved_mtd_hq')) },
		{ label: 'Outstanding Commission', value: stHqMoney(stgSum('commission_outstanding_hq')),
			tone: C.orange },
	]);

	const stgRowHtml = (r) => `
		<tr class="tm-stg-row" data-group="${esc(r.name)}" title="Click → group details">
			<td>
				<div class="font-weight-bold">${esc(r.group_name || r.name)}</div>
				<div class="text-muted text-small">${esc(r.name)}</div>
			</td>
			<td>${stDash(r.head_name)}</td>
			<td class="text-center">${r.member_count || 0}</td>
			<td class="text-right">${stHqMoney(r.sales_mtd_hq)}</td>
			<td class="text-right">${stHqMoney(r.sales_ytd_hq)}</td>
			<td class="text-center">${r.tier_rate != null ? stPct(r.tier_rate) : '<span class="text-muted">—</span>'}</td>
			<td class="text-right">${stHqMoney(r.commission_outstanding_hq)}</td>
			<td>${r.status === 'Active' ? badge('Active', C.green) : badge('Disabled', C.gray)}</td>
		</tr>`;

	// Dipanggil shell handle_route() untuk kata kunci 'sales-groups'.
	async function load_sales_groups() {
		$body.html(loading());
		breadcrumb([
			{ label: 'Travel Manager', route: ['travel-manager'] },
			{ label: 'Sales' },
			{ label: 'Sales Person', route: ['travel-manager', 'sales-persons'] },
			{ label: 'Sales Groups' },
		]);
		const [data] = await Promise.all([stm('get_sales_groups'), stLoadOverview()]);
		stgRows = (data?.rows || []).slice();
		$body.html(`<div id="tm-stg-dt"></div>`);

		tmDataTable('#tm-stg-dt', stgRows, {
			title: '🧑‍🤝‍🧑 Sales Groups',
			countId: 'tm-stg-count',
			actions: `${stCanWrite
				? `<button type="button" class="btn btn-xs btn-primary mr-1" id="tm-stg-new">＋ New Group</button>`
				: ''}<button type="button" class="btn btn-xs btn-default" id="tm-st-settings"
					title="Sales Team Settings">⚙️ Settings</button>`,
			summary: stgSummaryHtml,
			pageSize: 25,
			pageSizeOptions: [10, 25, 50, 100],
			headers: [
				'Group', 'Head of Sales', { text: 'Members', cls: 'text-center' },
				{ text: 'Sales This Month', cls: 'text-right' },
				{ text: 'Sales YTD', cls: 'text-right' },
				{ text: 'Tier This Month', cls: 'text-center' },
				{ text: 'Outstanding Commission', cls: 'text-right' }, 'Status',
			],
			rowHtml: stgRowHtml,
			persistKey: 'tm-stg-cols',
			searchIn: (r) => `${r.group_name || ''} ${r.name} ${r.head_name || ''}`,
			searchPlaceholder: 'Search group / Head of Sales…',
			emptyMsg: 'No Sales Groups. Click "＋ New Group" to get started.',
			filters: [
				{ key: 'status', label: 'All status', of: (r) => r.status || '' },
			],
			sortable: [
				{ key: 'name', val: (r) => (r.group_name || r.name || '').toLowerCase() },
				{ key: 'head', val: (r) => (r.head_name || '').toLowerCase() },
				{ key: 'members', val: (r) => r.member_count || 0 },
				{ key: 'mtd', val: (r) => parseFloat(r.sales_mtd_hq) || 0 },
				{ key: 'ytd', val: (r) => parseFloat(r.sales_ytd_hq) || 0 },
				{ key: 'tier', val: (r) => r.tier_rate || 0 },
				{ key: 'out', val: (r) => parseFloat(r.commission_outstanding_hq) || 0 },
				{ key: 'status', val: (r) => r.status || '' },
			],
		});
	}

	// ══════════════ SALES GROUP — dialog cipta / sunting ══════════════

	// Tutup dialog dan buang wrappernya daripada DOM — Frappe Dialog.hide()
	// membiarkan modal tersembunyi bertimbun (ID medan pendua → label
	// "for" merujuk input dialog lama; DOM membesar pada setiap bukaan).
	const stCloseDialog = (d) => {
		d.hide();
		d.$wrapper.remove();
	};

	const stOptHtml = (opts, sel) => opts.map(([v, l]) =>
		`<option value="${esc(v)}" ${String(sel || '') === String(v) ? 'selected' : ''}>${esc(l)}</option>`
	).join('');

	const stGroupDialog = async (g) => {
		const o = await stGetOptions();
		const isEdit = !!g;
		const defaults = o.default_tiers || [];
		const tiers = ((g && g.tiers && g.tiers.length) ? g.tiers : defaults)
			.map((t) => ({ min_amount: t.min_amount, rate_percent: t.rate_percent }));
		const nodeOpts = [['', '— no node —']]
			.concat((o.group_nodes || []).map((n) => [n.name, n.sales_person_name || n.name]));

		// [v82] HoS MESTI ahli group — pilihan ditapis ikut subtree node
		// terpilih (lft/rgt). Ketua sedia ada tetap dipaparkan (bertanda)
		// supaya tidak terpadam secara senyap; validasi pelayan yang menolak.
		const nodeBounds = {};
		(o.group_nodes || []).forEach((n) => { nodeBounds[n.name] = n; });
		const headOpts = (nodeName, mkNode) => {
			const current = g?.head_of_sales;
			let list = (o.persons || []);
			const n = nodeBounds[nodeName];
			if (n && n.lft != null) {
				list = list.filter((p) => p.lft != null && p.lft >= n.lft && p.rgt <= n.rgt);
			} else if (mkNode) {
				list = []; // node baharu (auto-create) — belum ada ahli lagi
			}
			const opts = [['', (mkNode && !nodeName) ? '— set after members are added —' : '— none —']]
				.concat(list.map((p) => [p.name, p.sales_person_name || p.name]));
			if (current && !list.some((p) => p.name === current)) {
				const cur = (o.persons || []).find((p) => p.name === current);
				opts.push([current, `${cur?.sales_person_name || current} (not a member — save will be rejected)`]);
			}
			return opts;
		};

		const d = new frappe.ui.Dialog({
			title: isEdit ? '✏️ Edit Sales Group' : '＋ New Sales Group',
			size: 'large',
		});
		// Frappe v17: Dialog.$body ialah <div> DI DALAM .modal-body — isi
		// terus ke d.$body (d.$body.find('.modal-body') tidak memadankan
		// apa-apa → dialog kosong secara senyap).
		d.$body.html(`
			<div class="row">
				<div class="col-12 col-md-6">
					<div class="form-group">
						<label class="text-muted d-block" for="tm-stg-name">Group Name *</label>
						<input id="tm-stg-name" class="form-control" maxlength="140"
							value="${esc(g?.group_name || '')}"
							placeholder="e.g. Team Delta (neutral name, not the HoS name)">
					</div>
					<div class="form-group">
						<label class="text-muted d-block" for="tm-stg-status">Status</label>
						<select id="tm-stg-status" class="form-control">
							${stOptHtml([['Active', 'Active'], ['Disabled', 'Disabled']], g?.status || 'Active')}
						</select>
					</div>
					<div class="form-group">
						<label class="text-muted d-block" for="tm-stg-head">Head of Sales</label>
						<select id="tm-stg-head" class="form-control">
							${stOptHtml(headOpts(g?.sales_person_node || '', !isEdit), g?.head_of_sales)}
						</select>
						<div class="text-muted text-small mt-1">Must be a member of this group — a Sales Person under the selected node.</div>
					</div>
				</div>
				<div class="col-12 col-md-6">
					<div class="row">
						<div class="col-6">
							<div class="form-group">
						<label class="text-muted d-block" for="tm-stg-base">Member Base Rate (%)</label>
						<input id="tm-stg-base" type="number" min="0" max="100" step="0.01"
							class="form-control" value="${parseFloat(g?.base_rate_percent) || ''}"
							placeholder="default ${o.default_base_rate ?? 2}">
							</div>
						</div>
						<div class="col-6">
							<div class="form-group">
								<label class="text-muted d-block" for="tm-stg-hos">Bonus HoS (%)</label>
								<input id="tm-stg-hos" type="number" min="0" max="100" step="0.01"
									class="form-control" value="${g?.head_bonus_percent ?? 4}">
							</div>
						</div>
					</div>
					<div class="form-group">
						<label class="text-muted d-block" for="tm-stg-node">Sales Person root node (group membership)</label>
						<select id="tm-stg-node" class="form-control">
							${stOptHtml(nodeOpts, g?.sales_person_node)}
						</select>
						<div class="form-check mt-1">
							<input id="tm-stg-mknode" type="checkbox" class="form-check-input"
								${isEdit ? '' : 'checked'}>
							<label class="form-check-label text-small" for="tm-stg-mknode">
								Create a new node with the group name if none is selected</label>
						</div>
					</div>
				</div>
			</div>
			<div class="form-group mb-1">
				<div class="text-muted d-block">Commission tiers — monthly group sales (${esc(stHq)}) starting from → member rate</div>
				<div class="table-responsive">
					<table class="table table-sm mb-1 tm-st-tier">
						<thead><tr>
							<th style="width:45%">Sales From (${esc(stHq)})</th>
							<th style="width:30%">Member rate (%)</th><th></th>
						</tr></thead>
						<tbody id="tm-stg-tiers"></tbody>
					</table>
				</div>
				<button type="button" class="btn btn-xs btn-default" id="tm-stg-tier-add">＋ Tier</button>
				<button type="button" class="btn btn-xs btn-default" id="tm-stg-tier-reset">Reset defaults (2 / 3 / 4)</button>
				<span class="text-muted text-small ml-1">Example: 0 → 2 · 500,000.01 → 3 · 1,000,000 → 4</span>
			</div>
			<div class="form-group">
				<label class="text-muted d-block" for="tm-stg-desc">Notes</label>
				<textarea id="tm-stg-desc" class="form-control" rows="2">${esc(g?.description || '')}</textarea>
			</div>
		`);

		const renderTiers = () => {
			d.$body.find('#tm-stg-tiers').html(tiers.map((t, idx) => `
				<tr>
				<td><input type="number" min="0" step="0.01" class="form-control form-control-sm tm-stg-min" aria-label="Tier sales from"
					data-i="${idx}" value="${t.min_amount}"></td>
				<td><input type="number" min="0" max="100" step="0.01" class="form-control form-control-sm tm-stg-rate" aria-label="Tier member rate"
					data-i="${idx}" value="${t.rate_percent}"></td>
				<td><button type="button" class="btn btn-xs btn-default tm-stg-rm" aria-label="Remove tier" data-i="${idx}"
					title="Remove tier">✕</button></td>
				</tr>`).join(''));
		};
		renderTiers();
		// [v82] pilihan Head of Sales ikut keahlian node terpilih —
		// re-render (kekalkan pilihan semasa) bila node / auto-create berubah.
		const refreshHeadOpts = () => {
			const keep = d.$body.find('#tm-stg-head').val();
			d.$body.find('#tm-stg-head').html(stOptHtml(
				headOpts(d.$body.find('#tm-stg-node').val() || '',
					d.$body.find('#tm-stg-mknode').is(':checked')),
				keep,
			));
		};
		d.$body.find('#tm-stg-node, #tm-stg-mknode').on('change', refreshHeadOpts);
		d.$body.on('input', '.tm-stg-min', function () {
			tiers[+$(this).data('i')].min_amount = parseFloat($(this).val()) || 0;
		});
		d.$body.on('input', '.tm-stg-rate', function () {
			tiers[+$(this).data('i')].rate_percent = parseFloat($(this).val()) || 0;
		});
		d.$body.on('click', '.tm-stg-rm', function () {
			tiers.splice(+$(this).data('i'), 1);
			renderTiers();
		});
		d.$body.find('#tm-stg-tier-add').on('click', () => {
			const last = tiers[tiers.length - 1];
			tiers.push({
				min_amount: last ? Math.floor(last.min_amount) + 500000 : 0,
				rate_percent: last ? last.rate_percent + 1 : 2,
			});
			renderTiers();
		});
		d.$body.find('#tm-stg-tier-reset').on('click', () => {
			tiers.length = 0;
			defaults.forEach((t) => tiers.push({ ...t }));
			renderTiers();
		});

		d.set_primary_action(isEdit ? 'Save' : 'Create', () => {
			const val = (id) => d.$body.find(id).val();
			const groupName = (val('#tm-stg-name') || '').trim();
			if (!groupName) {
				frappe.show_alert({ message: 'Group Name is required.', indicator: 'red' });
				return;
			}
			stm('save_sales_group', {
				payload: {
					name: g?.name || '',
					group_name: groupName,
					status: val('#tm-stg-status'),
					head_of_sales: val('#tm-stg-head') || '',
					base_rate_percent: val('#tm-stg-base'),
					head_bonus_percent: val('#tm-stg-hos'),
					sales_person_node: val('#tm-stg-node') || '',
					create_node: !!d.$body.find('#tm-stg-mknode').is(':checked'),
					tiers: tiers.filter((t) => t.min_amount !== '' && t.min_amount != null),
					description: val('#tm-stg-desc'),
				},
			}).then((res) => {
				stOptions = null;  // pilihan node / group berubah
				stCloseDialog(d);
				frappe.show_alert({
					message: isEdit ? 'Group updated.' : 'Group created.',
					indicator: 'green',
				});
				if (isEdit && res?.name && res.name !== g.name) {
					// Penamaan semula — route mesti ikut nama baharu, jika tidak
					// URL masih membawa nama lama (muat semula → "tidak dijumpai").
					frappe.set_route('travel-manager', 'sales-groups', res.name);
				} else if (isEdit) load_sales_group(res?.name || g.name);
				else load_sales_groups();
			});
		});
		d.show();
	};

	// ══════════════ SALES GROUP — detail ══════════════

	// Kad tier + bar progres ke tier seterusnya (bulan semasa, jualan
	// DILULUSKAN — asas pengiraan tier bulanan).
	const stTierCard = (g) => {
		const tiers = (g.tiers || []).slice()
			.sort((a, b) => parseFloat(a.min_amount) - parseFloat(b.min_amount));
		const approved = parseFloat(g.approved_mtd_hq) || 0;
		const cur = tiers.filter((t) => approved >= parseFloat(t.min_amount)).pop();
		const nxt = tiers.find((t) => approved < parseFloat(t.min_amount));
		const pct = nxt
			? Math.min(100, Math.max(0, (approved / parseFloat(nxt.min_amount)) * 100))
			: (tiers.length ? 100 : 0);
		const rows = tiers.map((t) => `
			<tr class="${cur && parseFloat(cur.min_amount) === parseFloat(t.min_amount) ? 'is-active' : ''}">
				<td>${stHqMoney(t.min_amount)}</td>
				<td class="text-right">${stPct(t.rate_percent)}</td>
			</tr>`).join('');
		let status = 'No tiers — members get the base rate only.';
		if (tiers.length && cur) {
			status = `Month ${esc(stYmLabel(g.period))}: <b>${stHqMoney(approved)}</b> approved → tier <b>${stPct(cur.rate_percent)}</b>`
				+ (nxt
					? ` · <b>${stHqMoney(parseFloat(nxt.min_amount) - approved)}</b> more to reach tier ${stPct(nxt.rate_percent)}`
					: ' · top tier reached');
		} else if (tiers.length) {
			status = `No approved sales yet in ${esc(stYmLabel(g.period))}.`;
		}
		return card(12, '🎯 Commission Tier & Progress', `
			<div class="row no-gutters">
				<div class="col-12 col-md-5">
					${tmTable([`Sales From (${stHq})`, 'Member rate'], rows, 'No tiers.')}
				</div>
				<div class="col-12 col-md-7 pl-md-3">
					<p class="mb-2">${status}</p>
					<div class="tm-st-bar" role="img"
						aria-label="Progress to next tier: ${pct.toFixed(0)}%">
						<div class="tm-st-bar-fill${nxt ? '' : ' is-top'}" style="width:${pct.toFixed(1)}%"></div>
					</div>
					<div class="text-muted text-small mt-1">
						Base rate ${stPct(g.base_rate_effective)} · HoS bonus ${stPct(g.head_bonus_percent)}
						· evaluated in ${esc(stHq)} · final rates set at month close
					</div>
				</div>
			</div>`);
	};

	const stMonthlyTable = (monthly) => tmTable(
		['Month', 'Booked', 'Approved', 'Tier', 'Commission'],
		(monthly || []).map((m) => `
			<tr>
				<td>${esc(stYmLabel(m.ym))}${m.closed ? ' 🔒' : ''}</td>
				<td class="text-right">${stHqMoney(m.booked_hq)}</td>
				<td class="text-right">${stHqMoney(m.approved_hq)}</td>
				<td class="text-center">${m.tier_rate != null ? stPct(m.tier_rate) : '<span class="text-muted">—</span>'}</td>
				<td class="text-right">${stHqMoney(m.commission_hq)}</td>
			</tr>`).join(''),
		'No data.'
	);

	const stCommissionRows = (rows) => (rows || []).map((c) => `
		<tr class="tm-stc-row" data-commission="${esc(c.name)}"
			title="Click → commission details">
			<td>${stDate(c.creation)}</td>
			<td>${esc(c.sales_person_name || c.sales_person || '')}</td>
			<td>${stDash(c.sales_order)}</td>
			<td>${esc(c.commission_type)}</td>
			<td>${stBadge(c.status)}</td>
			<td class="text-right">${stMoney(c.commission_amount, c.currency)}</td>
			<td class="text-right">${stHqMoney(c.commission_amount_hq)}</td>
		</tr>`).join('');

	// Dipanggil shell handle_route() untuk 'sales-groups/<NAME>'.
	async function load_sales_group(name) {
		breadcrumb([
			{ label: 'Travel Manager', route: ['travel-manager'] },
			{ label: 'Sales' },
			{ label: 'Sales Person', route: ['travel-manager', 'sales-persons'] },
			{ label: 'Sales Groups', route: ['travel-manager', 'sales-groups'] },
			{ label: name },
		]);
		$body.html(loading());
		const g = await stm('get_sales_group', { name });
		if (!g) {
			$body.html('<div class="alert alert-danger my-2">Group not found.</div>');
			return;
		}
		_stGroupCache = g;
		stCanWrite = !!g.can_write;
		Object.assign(stSymbols, g.symbols || {});
		if (g.evaluation_currency) stHq = g.evaluation_currency;

		const memberRows = (g.members || []).map((m) => `
			<tr class="tm-st-member-row" data-person="${esc(m.name)}" title="Click → sales person profile">
				<td>
					<div class="font-weight-bold">${esc(m.sales_person_name || m.name)}</div>
					<div class="text-muted text-small">${esc(m.name)}</div>
				</td>
				<td>${stDash(m.employee_name)}</td>
				<td>${stDash(m.paying_company)}</td>
				<td class="text-right">${stHqMoney(m.sales_mtd_hq)}</td>
				<td class="text-right">${stHqMoney(m.sales_ytd_hq)}</td>
				<td class="text-right">${stHqMoney(m.commission_outstanding_hq)}</td>
				<td>${m.enabled ? badge('Active', C.green) : badge('Disabled', C.gray)}</td>
			</tr>`).join('');

		$body.html(`
			<div class="my-2">
				<div class="d-flex flex-wrap align-items-center gap-2 mb-2">
					<h3 class="mb-0">🧑‍🤝‍🧑 ${esc(g.group_name || g.name)}</h3>
					${g.status === 'Active' ? badge('Active', C.green) : badge('Disabled', C.gray)}
					<div class="ml-auto d-flex flex-wrap gap-1">
						<button type="button" class="btn btn-xs btn-default tm-st-back-groups">← All Groups</button>
						${g.can_write ? '<button type="button" class="btn btn-xs btn-primary" id="tm-stg-edit">✏️ Edit</button>' : ''}
					</div>
				</div>
				${infoGrid('tm-stg-info', `
					${field('Head of Sales', stDash(g.head?.sales_person_name || g.head_of_sales), 'col-6 col-md-2')}
					${field('Root Node', stDash(g.sales_person_node), 'col-6 col-md-2')}
					${field('Member Base Rate', stPct(g.base_rate_effective), 'col-6 col-md-2')}
					${field('Bonus HoS', stPct(g.head_bonus_percent), 'col-6 col-md-2')}
					${field('Members', fmtNum((g.members || []).length), 'col-6 col-md-2')}
					${field('Current Period', esc(stYmLabel(g.period)), 'col-6 col-md-2')}
				`)}
				${g.description ? `<p class="text-muted small mb-2">${esc(g.description)}</p>` : ''}
				<div class="row no-gutters">
					${stKpi('Sales this month (booked)', stHqMoney(g.sales_mtd_hq), `year to date: ${stHqMoney(g.sales_ytd_hq)}`)}
					${stKpi('Approved this month', stHqMoney(g.approved_mtd_hq), 'basis for monthly tier calculation')}
					${stKpi('Tier this month', g.tier_rate != null ? stPct(g.tier_rate) : '—', 'member rate based on group performance')}
					${stKpi('Outstanding Commission', stHqMoney(g.commission_outstanding_hq), 'Member Provisional + Approved')}
				</div>
			</div>
			${stTierCard(g)}
			${card(12, `👥 Members (${(g.members || []).length})`,
				tmTable(['Sales Person', 'Employee', 'Paying Company', 'Sales This Month',
					'Sales YTD', 'Outstanding Commission', 'Status'], memberRows,
				'No members. Add Sales Persons under the root node of this group.'),
				null, null, 'py-2')}
			${card(12, `📈 12-Month Performance (${esc(stHq)})`, stMonthlyTable(g.monthly), null, null, 'py-2')}
			${card(12, '🧾 Recent Commissions',
				tmTable(['Date', 'Sales Person', 'Sales Order', 'Type', 'Status', 'Amount (original)',
					`Amount (${esc(stHq)})`], stCommissionRows(g.recent_commissions), 'No commissions yet.'),
				null, null, 'py-2')}
		`);
	}

	// ══════════════ SALES PERSONS — direktori ══════════════

	const stpSummaryHtml = () => summaryStrip([
		{ label: 'Sales Person', value: stpRows.length },
		{ label: 'Active', value: fmtNum(stpRows.filter((r) => r.enabled).length) },
		{ label: `Sales this month (${esc(stHq)})`,
			value: stHqMoney(stpRows.reduce((s, r) => s + (parseFloat(r.sales_mtd_hq) || 0), 0)) },
		{ label: `Sales YTD (${esc(stHq)})`,
			value: stHqMoney(stpRows.reduce((s, r) => s + (parseFloat(r.sales_ytd_hq) || 0), 0)) },
		{ label: 'Outstanding Commission',
			value: stHqMoney(stpRows.reduce((s, r) => s + (parseFloat(r.commission_outstanding_hq) || 0), 0)),
			tone: C.orange },
	]);

	const stpRowHtml = (r) => `
		<tr class="tm-stp-row" data-person="${esc(r.name)}" title="Click → sales person profile">
			<td>
				<div class="font-weight-bold">${esc(r.sales_person_name || r.name)}</div>
				<div class="text-muted text-small">${esc(r.name)}</div>
			</td>
			<td>${stDash(r.sales_group_name)}</td>
			<td>${stDash(r.paying_company)}</td>
			<td>${stDash(r.payout_currency)}</td>
			<td class="text-right">${stHqMoney(r.sales_mtd_hq)}</td>
			<td class="text-right">${stHqMoney(r.sales_ytd_hq)}</td>
				<td class="text-right">${fmtNum(r.bookings_ytd)} / ${fmtNum(r.sales_orders_ytd)}
					<div class="text-muted text-small">all-time: ${fmtNum(r.bookings_total)} / ${fmtNum(r.sales_orders_total)}</div></td>
			<td class="text-right">${fmtNum(r.customers_owned)}</td>
			<td class="text-center">${stPct(r.tier_rate)}</td>
			<td class="text-right">${stHqMoney(r.commission_outstanding_hq)}</td>
			<td>${r.enabled ? badge('Active', C.green) : badge('Disabled', C.gray)}</td>
		</tr>`;

	// Dipanggil shell handle_route() untuk kata kunci 'sales-persons'.
	async function load_sales_persons() {
		$body.html(loading());
		breadcrumb([
			{ label: 'Travel Manager', route: ['travel-manager'] },
			{ label: 'Sales' },
			{ label: 'Sales Person' },
		]);
		const [data] = await Promise.all([stm('get_sales_persons', { limit: 500 }), stLoadOverview()]);
		stpRows = (data?.rows || []).slice();
		Object.assign(stSymbols, data?.symbols || {});
		$body.html(`<div id="tm-stp-dt"></div>`);

		tmDataTable('#tm-stp-dt', stpRows, {
			title: '📈 Sales Persons',
			countId: 'tm-stp-count',
			actions: `${stCanWrite
				? '<button type="button" class="btn btn-xs btn-primary mr-1" id="tm-stp-new">＋ New Sales Person</button>'
				: ''}<button type="button" class="btn btn-xs btn-default" id="tm-st-settings"
					title="Sales Team Settings">⚙️ Settings</button>`,
			summary: stpSummaryHtml,
			pageSize: 25,
			pageSizeOptions: [10, 25, 50, 100],
			headers: [
				'Sales Person', 'Group', 'Registered Company', 'Payout Currency',
				{ text: 'Sales This Month', cls: 'text-right' },
				{ text: 'Sales YTD', cls: 'text-right' },
				{ text: 'Bookings / Orders (YTD)', cls: 'text-right' },
				{ text: 'Customers (PIC)', cls: 'text-right' },
				{ text: 'Tier', cls: 'text-center' },
				{ text: 'Outstanding Commission', cls: 'text-right' }, 'Status',
			],
			rowHtml: stpRowHtml,
			persistKey: 'tm-stp-cols',
			searchIn: (r) => `${r.sales_person_name || ''} ${r.name} ${r.sales_group_name || ''} ${r.paying_company || ''}`,
			searchPlaceholder: 'Search name / group / company…',
			emptyMsg: 'No Sales Persons (group nodes are not shown).',
			filters: [
				{ key: 'group', label: 'All Groups', of: (r) => r.sales_group || '' },
				{ key: 'enabled', label: 'All status', of: (r) => (r.enabled ? '1' : '0') },
			],
			sortable: [
				{ key: 'name', val: (r) => (r.sales_person_name || r.name || '').toLowerCase() },
				{ key: 'group', val: (r) => r.sales_group_name || '' },
				{ key: 'co', val: (r) => r.paying_company || '' },
				{ key: 'cur', val: (r) => r.payout_currency || '' },
				{ key: 'mtd', val: (r) => parseFloat(r.sales_mtd_hq) || 0 },
				{ key: 'ytd', val: (r) => parseFloat(r.sales_ytd_hq) || 0 },
				{ key: 'act', val: (r) => parseInt(r.sales_orders_ytd, 10) || 0 },
				{ key: 'pic', val: (r) => parseInt(r.customers_owned, 10) || 0 },
				{ key: 'tier', val: (r) => parseFloat(r.tier_rate) || 0 },
				{ key: 'out', val: (r) => parseFloat(r.commission_outstanding_hq) || 0 },
				{ key: 'status', val: (r) => (r.enabled ? 1 : 0) },
			],
		});
	}

	// ══════════════ SALES PERSON — dialog sunting profil ══════════════

	const stPersonDialog = async (p) => {
		if (!p) return;
		const o = await stGetOptions();
		const companyCur = Object.fromEntries(
			(o.companies || []).map((c) => [c.name, c.default_currency]));
		const groupOpts = [['', '— no group —']]
			.concat((o.groups || []).map((g) => [g.name, g.group_name || g.name]));
		const companyOpts = [['', `— follow Employee (${esc(p.employee_info?.company || 'none')})`]]
			.concat((o.companies || []).map((c) => [c.name, c.name]));
		const currencyOpts = [['', '— follow paying company —']]
			.concat((o.currencies || []).map((c) => [c.name, c.name]));

		const d = new frappe.ui.Dialog({
			title: `✏️ Profile: ${p.sales_person_name || p.name}`,
			size: 'small',
		});
		d.$body.html(`
			<div class="form-group">
				<label class="text-muted d-block" for="tm-stp-group">Group</label>
				<select id="tm-stp-group" class="form-control">${stOptHtml(groupOpts, p.sales_group)}</select>
				<div class="text-muted text-small">Existing commissions remain with the original group (snapshot).</div>
			</div>
			<div class="form-group">
				<label class="text-muted d-block" for="tm-stp-co">Registered company (payout payer)</label>
				<select id="tm-stp-co" class="form-control">${stOptHtml(companyOpts, p.paying_company)}</select>
			</div>
			<div class="form-group">
				<label class="text-muted d-block" for="tm-stp-cur">Payout currency</label>
				<select id="tm-stp-cur" class="form-control">${stOptHtml(currencyOpts, p.payout_currency)}</select>
			</div>
			<div class="row">
				<div class="col-6">
					<div class="form-group">
						<label class="text-muted d-block" for="tm-stp-rate">Standard rate (%)</label>
						<input id="tm-stp-rate" type="number" min="0" max="100" step="0.01"
							class="form-control" value="${p.commission_rate ?? ''}">
					</div>
				</div>
				<div class="col-6">
					<div class="form-group">
						<label class="text-muted d-block">Employee</label>
						<div id="tm-stp-emp"></div>
					</div>
				</div>
			</div>
			<div class="form-check">
				<input id="tm-stp-enabled" type="checkbox" class="form-check-input" ${p.enabled ? 'checked' : ''}>
				<label class="form-check-label" for="tm-stp-enabled">Active</label>
			</div>
			<div class="text-muted text-small mt-2">Final commission amounts are calculated by the Sales Team engine
				(not this standard rate). Name &amp; other details are managed in the Sales Person form.</div>
		`);
		let employee = p.employee || '';
		makeLink(d.$body.find('#tm-stp-emp'), {
			fieldname: 'employee', doctype: 'Employee', value: employee, small: true,
			set: (v) => { employee = v; },
		});
		// Syarikat dipilih → pratetap mata wang syarikat itu.
		d.$body.find('#tm-stp-co').on('change', function () {
			const cur = companyCur[$(this).val()];
			if (cur) d.$body.find('#tm-stp-cur').val(cur);
		});
		d.set_primary_action(__('Save'), () => {
			const val = (id) => d.$body.find(id).val();
			stm('save_sales_person_profile', {
				payload: {
					name: p.name,
					sales_group: val('#tm-stp-group') || '',
					custom_paying_company: val('#tm-stp-co') || '',
					custom_payout_currency: val('#tm-stp-cur') || '',
					commission_rate: val('#tm-stp-rate'),
					employee,
					enabled: !!d.$body.find('#tm-stp-enabled').is(':checked'),
				},
			}).then(() => {
				stOptions = null;
				stCloseDialog(d);
				frappe.show_alert({ message: 'Profile updated.', indicator: 'green' });
				load_sales_person(p.name);
			});
		});
		d.show();
	};

	// ══════════════ SALES PERSON — detail ══════════════

	// Kiraan tahun ini + "sepanjang masa" pada BARIS YANG SAMA (aktiviti jualan
	// profil) — sel grid kekal sama tinggi dengan medan lain (grid center-align).
	const stCountSub = (year, total) => `${fmtNum(year)}<span class="text-muted text-small font-weight-normal"> · all-time ${fmtNum(total)}</span>`;

	// Dipanggil shell handle_route() untuk 'sales-persons/<NAME>'.
	async function load_sales_person(name) {
		breadcrumb([
			{ label: 'Travel Manager', route: ['travel-manager'] },
			{ label: 'Sales' },
			{ label: 'Sales Person', route: ['travel-manager', 'sales-persons'] },
			{ label: name },
		]);
		$body.html(loading());
		const p = await stm('get_sales_person', { name });
		if (!p) {
			$body.html('<div class="alert alert-danger my-2">Sales Person not found.</div>');
			return;
		}
		_stPersonCache = p;
		stCanWrite = !!p.can_write;
		Object.assign(stSymbols, p.symbols || {});
		if (p.evaluation_currency) stHq = p.evaluation_currency;

		$body.html(`
			<div class="my-2">
				<div class="d-flex flex-wrap align-items-center gap-2 mb-2">
					<h3 class="mb-0">📈 ${esc(p.sales_person_name || p.name)}</h3>
					${p.enabled ? badge('Active', C.green) : badge('Disabled', C.gray)}
					<div class="ml-auto d-flex flex-wrap gap-1">
						<button type="button" class="btn btn-xs btn-default tm-st-back-persons">← All Sales Persons</button>
						${p.can_write ? '<button type="button" class="btn btn-xs btn-primary" id="tm-stp-edit">✏️ Edit Profile</button>' : ''}
					</div>
				</div>
				${infoGrid('tm-stp-info', `
					${field('Group', p.sales_group ? stOpenGroup(p.group_info?.group_name || p.sales_group) : '<span class="text-muted">No group</span>', 'col-6 col-md-2')}
					${field('Head of Sales', stDash(p.head?.sales_person_name), 'col-6 col-md-2')}
					${field('Heads', (p.heads_of || []).length ? esc(p.heads_of.join(', ')) : '<span class="text-muted">—</span>', 'col-6 col-md-2')}
					${field('Registered Company', stDash(p.paying_company), 'col-6 col-md-2')}
					${field('Payout Currency', stDash(p.payout_currency), 'col-6 col-md-2')}
					${field('Tier Rate This Month', stPct(p.tier_rate ?? p.base_rate_effective), 'col-6 col-md-2')}
				`)}
				${infoGrid('tm-stp-info2', `
					${field('Employee', stDash(p.employee_info?.employee_name || p.employee), 'col-6 col-md-2')}
					${field('ERPNext Standard Rate', stPct(p.commission_rate), 'col-6 col-md-2')}
					${field('No. of Commissions', fmtNum((p.commissions || []).length), 'col-6 col-md-2')}
					${field('Customers (PIC)', fmtNum(p.customers_owned), 'col-6 col-md-2')}
					${field('Bookings This Year', stCountSub(p.bookings_ytd, p.bookings_total), 'col-6 col-md-2')}
					${field('Sales Orders This Year', stCountSub(p.sales_orders_ytd, p.sales_orders_total), 'col-6 col-md-2')}
				`)}
				<div class="row no-gutters">
					${stKpi('Sales this month (booked)', stHqMoney(p.sales_mtd_hq), `year to date: ${stHqMoney(p.sales_ytd_hq)}`)}
					${stKpi('Approved this month', stHqMoney(p.approved_mtd_hq), 'all invoices paid')}
					${stKpi('Outstanding Commission', stHqMoney(p.commission_outstanding_hq), 'Provisional + Approved')}
					${stKpi('Current Period', esc(stYmLabel(p.period)), 'evaluation month')}
				</div>
			</div>
			${p.sales_group ? stTierCard({ ...p.group_info, tiers: p.tiers, approved_mtd_hq: p.approved_mtd_hq,
				period: p.period, base_rate_effective: p.base_rate_effective }) : ''}
			${card(12, `📈 12-Month Performance (${esc(stHq)})`, stMonthlyTable(p.monthly), null, null, 'py-2')}
			${card(12, '🧾 Commissions',
				tmTable(['Date', 'Sales Order', 'Type', 'Status', 'Period', 'Amount (original)',
					`Amount (${esc(stHq)})`], (p.commissions || []).map((c) => `
					<tr class="tm-stc-row" data-commission="${esc(c.name)}" title="Click → commission details">
						<td>${stDate(c.creation)}</td>
						<td>${stDash(c.sales_order)}</td>
						<td>${esc(c.commission_type)}</td>
						<td>${stBadge(c.status)}</td>
						<td>${stDash(c.period)}</td>
						<td class="text-right">${stMoney(c.commission_amount, c.currency)}</td>
						<td class="text-right">${stHqMoney(c.commission_amount_hq)}</td>
					</tr>`).join(''), 'No commissions yet.'), null, null, 'py-2')}
		`);
	}

	// ══════════════ COMMISSION LEDGER ══════════════

	// [v82] mod komisen per order — Estimasi (prestasi group semasa) / Akhir
	// (terkunci tutup bulan); kosong bagi baris bukan-Base (bonus HoS dll.).
	const stcModeBadge = (m) => (m === 'Akhir') ? badge('Akhir', C.green)
		: (m === 'Estimasi') ? badge('Estimasi', C.orange)
		: '<span class="text-muted">—</span>';

	const stcSum = (key) => stcRows.reduce((s, r) => s + (parseFloat(r[key]) || 0), 0);
	const stcSummaryHtml = () => summaryStrip(
		[
			{ label: 'Rows', value: fmtNum(stcRows.length) },
			{ label: `Amount (${esc(stHq)})`, value: stHqMoney(stcSum('commission_amount_hq')) },
			// [v82] jumlah NET per order (asas + bonus tier − clawback).
			{ label: `Net per order (${esc(stHq)})`,
				value: stHqMoney(stcData.net_total_hq || 0), tone: C.green },
		].concat((stcData.by_status || []).map((b) => ({
			label: `${b.status} (${b.count})`, value: stHqMoney(b.amount_hq),
			tone: ST_STATUS_COLORS[b.status],
		})))
	);

	const stcRowHtml = (r) => `
		<tr class="tm-stc-row" data-commission="${esc(r.name)}" title="Click → commission details">
			<td>${stDate(r.creation)}</td>
			<td>
				<div class="font-weight-bold">${esc(r.sales_person_name || r.sales_person || '')}</div>
				<div class="text-muted text-small">${esc(r.name)}</div>
			</td>
			<td>${stDash(r.group_name)}</td>
			<td>${stDash(r.sales_order)}</td>
			<td>${esc(r.commission_type)}</td>
			<td>${stBadge(r.status)}</td>
			<td>${stDash(r.period)}</td>
			<td class="text-right">${stMoney(r.commission_amount, r.currency)}</td>
			<td class="text-right">${stHqMoney(r.commission_amount_hq)}</td>
			<td class="text-center">${r.tier_rate != null ? stPct(r.tier_rate) : '<span class="text-muted">—</span>'}</td>
			<td class="text-right text-success">${parseFloat(r.bonus_amount) ? '+' + stMoney(r.bonus_amount, r.currency) : '—'}</td>
			<td class="text-right text-danger">${parseFloat(r.clawback_amount) ? '−' + stMoney(Math.abs(parseFloat(r.clawback_amount)), r.currency) : '—'}</td>
			<td class="text-right font-weight-bold">${r.net_amount != null ? stMoney(r.net_amount, r.currency) : '<span class="text-muted">—</span>'}</td>
			<td>${stcModeBadge(r.commission_mode)}</td>
		</tr>`;

	const stcFetch = async (extra) => {
		const res = await stm('get_sales_commissions', Object.assign({ limit: 500 }, extra || {}));
		stcData = res || {};
		stcRows = (res?.rows || []).slice();
		Object.assign(stSymbols, res?.symbols || {});
		if (res?.evaluation_currency) stHq = res.evaluation_currency;
		return stcRows;
	};

	// Dipanggil shell handle_route() untuk kata kunci 'sales-commissions'.
	async function load_sales_commissions() {
		$body.html(loading());
		breadcrumb([
			{ label: 'Travel Manager', route: ['travel-manager'] },
			{ label: 'Sales' },
			{ label: 'Sales Person', route: ['travel-manager', 'sales-persons'] },
			{ label: 'Sales Commission' },
		]);
		// Overview dimuat bersama data — stCanWrite (butang "Semak semula"
		// dialog komisen) dan simbol mata wang mesti sedia walaupun ledger
		// ialah halaman pertama yang dibuka.
		await Promise.all([stcFetch(), stLoadOverview()]);
		$body.html(`<div id="tm-stc-dt"></div>`);

		tmDataTable('#tm-stc-dt', stcRows, {
			title: '🧾 Sales Commission (Sales Person ledger)',
			countId: 'tm-stc-count',
			summary: stcSummaryHtml,
			pageSize: 25,
			pageSizeOptions: [10, 25, 50, 100],
			headers: [
				'Date', 'Sales Person', 'Group', 'Sales Order', 'Type', 'Status', 'Period',
				'Amount (original)', `Amount (${esc(stHq)})`,
				// [v82] pecahan per order — baris Base sahaja
				`Tier (${esc(stHq)})`, 'Tier Bonus', 'Clawback', 'Net Commission', 'Mode',
			],
			rowHtml: stcRowHtml,
			serverSearch: (q) => stcFetch({ search: (q || '').trim() }),
			persistKey: 'tm-stc-cols',
			searchPlaceholder: 'Search commission / SO / booking / sales person / group…',
			emptyMsg: 'No commission rows.',
			filters: [
				{ key: 'status', label: 'All status', of: (r) => r.status || '' },
				{ key: 'type', label: 'All Types', of: (r) => r.commission_type || '' },
				{ key: 'group', label: 'All Groups', of: (r) => r.sales_group || '' },
				{ key: 'mode', label: 'All Modes', of: (r) => r.commission_mode || '' },
			],
			sortable: [
				{ key: 'date', val: (r) => r.creation || '' },
				{ key: 'sp', val: (r) => (r.sales_person_name || '').toLowerCase() },
				{ key: 'group', val: (r) => r.group_name || '' },
				{ key: 'so', val: (r) => r.sales_order || '' },
				{ key: 'type', val: (r) => r.commission_type || '' },
				{ key: 'status', val: (r) => r.status || '' },
				{ key: 'period', val: (r) => r.period || '' },
				{ key: 'amt', val: (r) => parseFloat(r.commission_amount) || 0 },
				{ key: 'hq', val: (r) => parseFloat(r.commission_amount_hq) || 0 },
				{ key: 'tier', val: (r) => parseFloat(r.tier_rate) || 0 },
				{ key: 'bonus', val: (r) => parseFloat(r.bonus_amount) || 0 },
				{ key: 'claw', val: (r) => parseFloat(r.clawback_amount) || 0 },
				{ key: 'net', val: (r) => parseFloat(r.net_amount) || 0 },
				{ key: 'mode', val: (r) => r.commission_mode || '' },
			],
		});
	}

	// Dialog detail satu baris komisen — invois, syarikat, nota + tindakan
	// "Semak semula" (pengurus): jalankan semula sinkronisasi SO/SI.
	const stCommissionDialog = (name) => {
		const r = (stcRows.find((x) => x.name === name))
			|| (_stGroupCache?.recent_commissions || []).find((x) => x.name === name)
			|| (_stPersonCache?.commissions || []).find((x) => x.name === name);
		if (!r) return;
		_stCommissionCache = r;
		const inv = (r.invoices || []).map((i) => `
			<tr>
				<td>${stDash(i.sales_invoice)}</td>
				<td class="text-right">${stMoney(i.invoice_amount, i.currency)}</td>
				<td>${stBadge(i.invoice_status)}</td>
			</tr>`).join('');
		const d = new frappe.ui.Dialog({
			title: `🧾 ${r.name}`,
			size: 'small',
		});
		d.$body.html(`
			${infoGrid('tm-stc-info', `
				${field('Sales Person', esc(r.sales_person_name || r.sales_person || '—'), 'col-6')}
				${field('Type', esc(r.commission_type), 'col-6')}
				${field('Status', stBadge(r.status), 'col-6')}
				${field('Period', stDash(r.period), 'col-6')}
				${field('Sales Order', stDash(r.sales_order), 'col-6')}
				${field('Booking', stDash(r.booking), 'col-6')}
				${field('Revenue Company (cost bearer)', stDash(r.company), 'col-6')}
				${field('Paying Company (registered)',
					stDash(r.paying_company) + (r.payout_currency ? ` · ${esc(r.payout_currency)}` : ''), 'col-6')}
				${field('Commission Base', `${stMoney(r.sales_amount, r.currency)} × ${stPct(r.rate_percent)}`, 'col-6')}
				${field('Amount', `<b>${stMoney(r.commission_amount, r.currency)}</b> = ${stHqMoney(r.commission_amount_hq)}`, 'col-6')}
				${r.net_amount != null ? field(`Group Sales MTD → Tier (${esc(stHq)})`,
					`${stHqMoney(r.running_total_hq)} → ${stPct(r.tier_rate)}`, 'col-6') : ''}
				${r.net_amount != null ? field('Breakdown',
					`${stMoney(r.commission_amount, r.currency)}`
					+ (parseFloat(r.bonus_amount) ? ` + ${stMoney(r.bonus_amount, r.currency)}` : '')
					+ (parseFloat(r.clawback_amount) ? ` − ${stMoney(Math.abs(parseFloat(r.clawback_amount)), r.currency)}` : ''), 'col-6') : ''}
				${r.net_amount != null ? field('Net (on SO / SI / Booking)',
					`<b>${stMoney(r.net_amount, r.currency)}</b> · effective ${stPct(r.effective_rate)}`, 'col-6') : ''}
				${r.net_amount != null ? field('Mode', stcModeBadge(r.commission_mode), 'col-6') : ''}
				${r.stacked_affiliate ? field('Affiliate on same order', stDash(r.stacked_affiliate), 'col-12') : ''}
				${r.base_commission ? field('Base row (bonus)', stDash(r.base_commission), 'col-6') : ''}
				${r.payout ? field('Payout', stDash(r.payout), 'col-6') : ''}
			`)}
			<div class="d-flex justify-content-between align-items-baseline mt-2 mb-1">
				<span class="font-weight-bold">Invoices</span>
				${r.fx_rate_to_hq && r.currency !== (r.hq_currency || stHq)
					? `<span class="text-muted text-small">1 ${esc(r.currency || '')} = ${parseFloat(r.fx_rate_to_hq)} ${esc(r.hq_currency || stHq)}</span>` : ''}
			</div>
			${tmTable(['Sales Invoice', 'Amount', 'Status'], inv, 'No invoices yet (order not invoiced).')}
			${r.notes ? `<div class="text-muted text-small mt-2" style="white-space:pre-line">${esc(r.notes)}</div>` : ''}
		`);
		if (stCanWrite && r.sales_order) {
			d.set_primary_action(__('Review & Resync'), () => {
				stResync(r.name, d);
			});
		}
		d.show();
	};

	const stResync = (name, dialog) => {
		stm('resync_sales_commission', { name }).then((res) => {
			if (dialog) stCloseDialog(dialog);
			const n = (res?.changes || []).length;
			frappe.show_alert({
				message: n ? `Resync complete — ${n} rows changed status.` : 'Resync complete — no changes.',
				indicator: n ? 'orange' : 'green',
			});
			TravelManager.refresh();
		});
	};
