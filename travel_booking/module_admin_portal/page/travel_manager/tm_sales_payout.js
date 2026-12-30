// travel_booking/module_admin_portal/page/travel_manager/tm_sales_payout.js
// [Dec 2026] RELEASE EARLY (advanced payout) — kad "🔓 Release Early"
// pada overview: admin pilih baris komisen Provisional (base) dan
// lepaskan awal ke period bulan semasa (bendera released_early; bahagian
// base sahaja — bonus tier/HoS tetap ketika tutup bulan).
// SALES TEAM — TUTUP BULAN & PAYOUT
// (routes: 'sales-payouts', 'sales-payouts/<PERIOD>', 'sales-payouts/<PAYOUT>')
//
// [v81 Dis 2026] Fasa 2 modul Sales Team — jentera komisen sales person:
//   • Tutup Bulan — pra-tonton & tutup period (Tier Bonus ahli + Bonus Head
//     of Sales), snapshot setiap group, penutupan semula (idempoten).
//   • Payout — pra-tonton baris Approved → Hantar (Journal Entry peruntukan
//     pada syarikat pembayar) → Rekod Bayaran (Payment Entry) → Baucar
//     Bayaran (PDF). Batal memulangkan baris komisen.
//   • Cas semula antara syarikat — syarikat pembayar → syarikat hasil.
// Di-include SELEPAS tm_sales_team.js (kongsi gateway stm, stMoney, dialog).
// Backend: travel_booking.api.sales_team_admin (period close + payout).

	/* ══════════════════════════════════════════════════════════════════════
	   SEKSYEN: TUTUP BULAN & PAYOUT (tm_sales_payout.js)
	   ══════════════════════════════════════════════════════════════════════ */

	const STY_STATUS_COLORS = {
		Draft: C.gray, 'In Payout': C.blue, Paid: C.green, Cancelled: C.red,
	};
	const styBadge = (s) => (s && STY_STATUS_COLORS[s])
		? badge(s, STY_STATUS_COLORS[s])
		: (s ? `<span class="text-muted">${esc(s)}</span>` : '<span class="text-muted">—</span>');
	const styIsPeriod = (seg) => /^\d{4}-\d{2}$/.test(String(seg || ''));

	// Pilihan bulan berakhir pada `closable` (14 bulan ke belakang).
	const styMonthOptions = (closable) => {
		const parts = String(closable || frappe.datetime.get_today().slice(0, 7)).split('-');
		let y = parseInt(parts[0], 10), m = parseInt(parts[1], 10);
		const out = [];
		for (let i = 0; i < 14; i++) {
			const ym = `${y}-${String(m).padStart(2, '0')}`;
			out.push([ym, stYmLabel(ym)]);
			m -= 1;
			if (m === 0) { m = 12; y -= 1; }
		}
		return out;
	};

	// Selepas tindakan berjaya → paparan detail period. Jika sudah berada pada
	// laluan itu, muat semula terus: set_route ke laluan sama tidak mencetuskan
	// router dan senarai akan kekal lapuk.
	const styGo = (period) => {
		const route = (frappe.get_route() || []).map(String);
		if (route[0] === 'travel-manager' && route[1] === 'sales-payouts' && route[2] === String(period)) {
			load_sales_period(period);
		} else {
			frappe.set_route('travel-manager', 'sales-payouts', period);
		}
	};

	const styPrintBtn = (p) => (p.print_url
		? `<button type="button" class="btn btn-xs btn-default tm-sty-print" data-url="${esc(p.print_url)}" title="Payment voucher (PDF)">🧾 Voucher</button>`
		: '');

	// ── Handler delegated — SEKALI sahaja (scope page). ──
	$body.on('click', '#tm-sty-preview', function () {
		stm('get_sales_period_preview', { period: $body.find('#tm-sty-period').val() })
			.then(stClosePeriodDialog).catch(() => {});
	});
	$body.on('click', '#tm-sty-close', function () {
		const period = $body.find('#tm-sty-period').val();
		frappe.confirm(__('Close month {0}? Member tier bonus & HoS bonus will be calculated.', [stYmLabel(period)]),
			() => stm('close_sales_period', { period }).then((out) => {
				frappe.show_alert({ message: `Month ${stYmLabel(out.period)} closed — ${out.created} new bonus rows.`,
					indicator: 'green' });
				styGo(out.period);
			}).catch(() => {}));
	});
	$body.on('click', '.tm-sty-period-row', function () {
		frappe.set_route('travel-manager', 'sales-payouts', $(this).attr('data-period'));
	});
	$body.on('click', '.tm-sty-back-periods', () => frappe.set_route('travel-manager', 'sales-payouts'));
	$body.on('click', '#tm-sty-reclose', function () {
		const period = $(this).attr('data-period');
		frappe.confirm(__('Re-close month {0}? Bonus rows NOT yet in a payout will be rewritten; paid rows are handled via Adjustment.', [stYmLabel(period)]),
			() => stm('close_sales_period', { period }).then((out) => {
				frappe.show_alert({ message: `Month ${stYmLabel(period)} re-closed — ${out.created} bonus rows, ${out.adjustments_hq ? 'adjustments ' + stHqMoney(out.adjustments_hq) : 'no adjustments'}.`,
					indicator: 'green' });
				styGo(period);
			}).catch(() => {}));
	});
	$body.on('click', '#tm-sty-new', () => stNewPayoutDialog(styPeriodCache.period, styPeriodCache.options, null));
	$body.on('click', '.tm-sty-recipient', function () {
		const [sales_person, paying_company] = ($(this).attr('data-key') || '').split('|');
		stNewPayoutDialog(styPeriodCache.period, styPeriodCache.options, { sales_person, paying_company });
	});
	$body.on('click', '.tm-sty-payout-row', function () {
		stPayoutDialog($(this).attr('data-payout'), $(this).attr('data-period'));
	});
	$body.on('click', '.tm-sty-print', function (e) {
		e.stopPropagation();
		window.open($(this).attr('data-url'), '_blank');
	});
	$body.on('click', '.tm-sty-pay', function (e) {
		e.stopPropagation();
		stPayoutDialog($(this).attr('data-payout'), $(this).attr('data-period'));
	});

	// ══════════════ TUTUP BULAN — dialog pra-tonton / tutup ══════════════

	const stClosePeriodDialog = (res) => {
		if (!res) return;
		Object.assign(stSymbols, res.symbols || {});
		const d = new frappe.ui.Dialog({
			title: `🔒 Close Month — ${esc(stYmLabel(res.period))}`,
			size: 'large',
		});
		const rows = (res.groups || []).map((g) => `
			<tr>
				<td>${esc(g.group_name || g.sales_group || '(no group)')}
					<div class="text-muted text-small">${g.head_name ? 'HoS: ' + esc(g.head_name) : ''}${g.note ? ' · ' + esc(g.note) : ''}</div></td>
				<td class="text-right">${fmtNum(g.base_rows)}</td>
				<td class="text-right">${stHqMoney(g.approved_sales_hq)}</td>
				<td class="text-center">${stPct(g.base_rate_percent)}</td>
				<td class="text-center">${stPct(g.tier_rate_percent)}</td>
				<td class="text-center">${stPct(g.bonus_rate_percent)}</td>
				<td class="text-right">${stHqMoney(g.tier_bonus_hq)}</td>
				<td class="text-right">${stHqMoney(g.head_bonus_hq)}</td>
			</tr>`).join('');
		d.$body.html(`
			${res.closed
				? '<div class="alert alert-info py-2">This period is already closed — this action rewrites the snapshot and bonus rows not yet included in a payout.</div>'
				: ''}
			${!res.period_ended
				? '<div class="alert alert-warning py-2">This month has not ended — preview only (month in progress).</div>'
				: ''}
			${(res.warnings || []).map((w) => `<div class="alert alert-warning py-2">${esc(w)}</div>`).join('')}
			${tmTable(['Group', 'Base Rows', 'Approved Sales', 'Base', 'Tier Rate', 'Member Bonus Rate', 'Member Bonus Amount', 'HoS Bonus Amount'],
				rows, 'No approved sales for this period.')}
			${summaryStrip([
				{ label: 'Member tier bonus', value: stHqMoney(res.tier_bonus_hq) },
				{ label: 'Bonus HoS', value: stHqMoney(res.head_bonus_hq) },
				{ label: 'Adjustment', value: stHqMoney(res.adjustments_hq) },
				{ label: res.dry_run ? 'To be created' : 'Created', value: fmtNum(res.created) },
				{ label: 'Updated', value: fmtNum(res.updated) },
				{ label: 'Already paid (unchanged)', value: fmtNum(res.skipped_settled) },
				// [v82] write-back komisen muktamad ke SO/SI/Booking.
				{ label: res.dry_run ? 'Orders to write back' : 'Orders written back',
					value: fmtNum(res.orders_written_back || 0) },
				{ label: res.dry_run ? 'Bookings affected' : 'Bookings updated',
					value: fmtNum(res.bookings_written_back || 0) },
			])}
			<div class="text-muted text-small mt-2">Amounts in ${esc(res.evaluation_currency || stHq)}. HoS bonus is
				HoS rate × group approved sales; tier bonus = (tier − base) × each row's sales base.
				[v82] Closing also writes the final commission (base + locked tier) back onto Sales Order / Sales Invoice / Booking records.</div>
		`);
		if (stCanWrite && res.period_ended) {
			d.set_primary_action(__(res.closed ? 'Re-close This Month' : 'Close Month'), () => {
				stm('close_sales_period', { period: res.period }).then((out) => {
					stCloseDialog(d);
					frappe.show_alert({ message: `Month ${stYmLabel(out.period)} closed — ${out.created} new bonus rows.`,
						indicator: 'green' });
					styGo(out.period);
				}).catch(() => {});
			});
		}
		d.show();
	};

	// ══════════════ PAYOUT — badan paparan (pra-tonton & sedia ada) ══════════════

	const styPayoutBody = (p) => `
		${infoGrid('tm-sty-info', `
			${field('Sales Person', esc(p.sales_person_name || p.sales_person || ''), 'col-6 col-md-2')}
			${field('Paid To', esc(p.party_name || p.party || '—')
				+ `<span class="d-block text-muted text-small font-weight-normal">${esc(p.party_type || '')}</span>`, 'col-6 col-md-2')}
			${field('Paying Company', esc(p.paying_company || ''), 'col-6 col-md-3')}
			${field('Payout Currency', esc(p.payout_currency || ''), 'col-6 col-md-2')}
			${field('Status', styBadge(p.status), 'col-6 col-md-3')}
		`)}
		${tmTable(['#', 'Reference', 'Description', 'Type', 'Original', 'Rate', `Amount (${esc(p.payout_currency || '')})`],
			(p.items || []).map((it, i) => `
			<tr>
				<td>${i + 1}</td>
				<td class="text-muted text-small">${esc(it.sales_order || it.booking || '')}</td>
				<td>${esc(it.description || '')}</td>
				<td>${esc(it.commission_type || '')}</td>
				<td class="text-right ${it.is_deduction ? 'text-danger' : ''}">${stMoney(it.amount, it.currency)}</td>
				<td class="text-right text-muted">${it.fx_rate_to_payout != null
					? parseFloat(it.fx_rate_to_payout).toFixed(4) : '—'}</td>
				<td class="text-right ${it.is_deduction ? 'text-danger' : 'font-weight-bold'}">${stMoney(it.amount_payout, p.payout_currency)}</td>
			</tr>`).join(''), 'No rows.')}
		<div class="d-flex justify-content-end mt-2">
			<dl class="mb-0 text-right" style="min-width:280px">
				<div class="d-flex justify-content-between"><dt class="font-weight-normal text-muted">Total commission & bonus</dt><dd class="mb-0 ml-3">${stMoney(p.gross_amount, p.payout_currency)}</dd></div>
				${parseFloat(p.deduction_amount) ? `<div class="d-flex justify-content-between"><dt class="font-weight-normal text-muted">Deduction</dt><dd class="mb-0 ml-3 text-danger">− ${stMoney(p.deduction_amount, p.payout_currency)}</dd></div>` : ''}
				<div class="d-flex justify-content-between border-top mt-1 pt-1"><dt>Net Payable</dt><dd class="mb-0 ml-3 font-weight-bold">${stMoney(p.net_amount, p.payout_currency)}</dd></div>
				<div class="d-flex justify-content-between"><dt class="font-weight-normal text-muted">Equivalent (${esc(p.evaluation_currency || stHq)})</dt><dd class="mb-0 ml-3 text-muted">${stMoney(p.net_amount_hq, p.evaluation_currency)}</dd></div>
			</dl>
		</div>
		${(p.company_split || []).length ? `<div class="text-muted text-small mt-2">Cost allocation: ${(p.company_split || []).map((s) => `${esc(s.company)} — ${stMoney(s.amount_payout, p.payout_currency)}${s.inter_company ? ' (inter-company)' : ''}`).join(' · ')}</div>` : ''}
		${!p.preview && parseFloat(p.je_amount) !== parseFloat(p.net_amount_company)
			? `<div class="text-muted text-small">JE provision ${stMoney(p.je_amount, p.company_currency)} · cash payment ${stMoney(p.net_amount_company, p.company_currency)} (prior outstanding balance deducted).</div>`
			: ''}
		${p.status === 'In Payout' && parseFloat(p.net_amount) <= 0
			? '<div class="alert alert-warning py-2 mt-2 mb-0">Net amount is not positive — no cash payment; the balance is recorded as payable and deducted in the next payout.</div>'
			: ''}`;

	// ══════════════ PAYOUT — dialog baharu (pra-tonton → hantar) ══════════════

	const stNewPayoutDialog = async (period, options, preselect) => {
		const recipients = (options && options.recipients) || [];
		if (!recipients.length) {
			frappe.msgprint(__('No Approved commission rows for month {0}.', [stYmLabel(period)]));
			return;
		}
		const opt = recipients.map((r) => [
			`${r.sales_person}|${r.paying_company || ''}`,
			`${r.sales_person_name || r.sales_person}${r.paying_company ? ' — ' + r.paying_company : ''}`,
		]);
		const selected = preselect ? `${preselect.sales_person}|${preselect.paying_company || ''}` : null;
		const d = new frappe.ui.Dialog({
			title: `🧾 New Payout — ${esc(stYmLabel(period))}`,
			size: 'large',
		});
		d.$body.html(`
			<div class="form-group">
				<label class="text-muted d-block" for="tm-sty-recipient">Sales Person (paying company)</label>
				<select id="tm-sty-recipient" class="form-control">${stOptHtml(opt, selected)}</select>
			</div>
			<div id="tm-sty-preview">${loading()}</div>
		`);
		let current = null, busy = false;
		const load = async () => {
			const [sales_person, paying_company] = String(d.$body.find('#tm-sty-recipient').val() || '').split('|');
			current = null;
			d.$body.find('#tm-sty-preview').html(loading());
			try {
				current = await stm('get_sales_payout_preview', {
					sales_person, period, paying_company: paying_company || '',
				});
				Object.assign(stSymbols, current.symbols || {});
				d.$body.find('#tm-sty-preview').html(styPayoutBody(current));
			} catch (e) {
				d.$body.find('#tm-sty-preview').html('<div class="alert alert-danger py-2 mb-0">Preview failed — error logged.</div>');
			}
		};
		d.$body.find('#tm-sty-recipient').on('change', load);
		d.set_primary_action(__('Submit Payout (JE + Voucher)'), () => {
			if (!current || busy || !current.items || !current.items.length) return;
			busy = true;
			const [sales_person, paying_company] = String(d.$body.find('#tm-sty-recipient').val() || '').split('|');
			stm('create_sales_payout', {
				payload: { sales_person, period, paying_company: paying_company || '' },
			}).then((created) => {
				stCloseDialog(d);
				frappe.show_alert({ message: `Payout ${created.name} submitted — Journal Entry ${created.journal_entry || ''}.`,
					indicator: 'green' });
				if (created.print_url) setTimeout(() => window.open(created.print_url, '_blank'), 300);
				styGo(period);
			}).catch(() => { busy = false; });
		});
		d.show();
		await load();
	};

	// ══════════════ PAYOUT — dialog sedia ada + rekod bayaran ══════════════

	const stPayDialog = (p, period) => {
		const banks = (p.bank_accounts || []).filter((a) => !a.account_currency || a.account_currency === p.payout_currency);
		if (!banks.length) {
			frappe.msgprint(__('No bank / cash account in {0} for company {1}.', [p.payout_currency, p.paying_company]));
			return;
		}
		const modes = [['', '—']].concat((p.modes_of_payment || []).map((m) => [m, m]));
		const today = frappe.datetime.get_today();
		const d = new frappe.ui.Dialog({ title: `💳 Record Payment — ${esc(p.name)}`, size: 'small' });
		d.$body.html(`
			<p class="text-muted">Pay <b>${stMoney(p.net_amount, p.payout_currency)}</b> to
				<b>${esc(p.party_name || p.party)}</b> (${esc(p.paying_company)}) — Payment Entry
				references Journal Entry ${esc(p.journal_entry || '')}.</p>
			<div class="form-group">
				<label for="tm-sty-bank">Bank / cash account</label>
				<select id="tm-sty-bank" class="form-control">${stOptHtml(banks.map((a) => [a.name, `${a.name} (${a.account_currency})`]), banks[0].name)}</select>
			</div>
			<div class="form-group">
				<label for="tm-sty-mop">Mode of Payment</label>
				<select id="tm-sty-mop" class="form-control">${stOptHtml(modes, '')}</select>
			</div>
			<div class="row">
				<div class="col-6"><div class="form-group">
					<label for="tm-sty-ref">Reference No.</label>
					<input id="tm-sty-ref" type="text" class="form-control" placeholder="e.g. TT / cheque">
				</div></div>
				<div class="col-6"><div class="form-group">
					<label for="tm-sty-date">Payment Date</label>
					<input id="tm-sty-date" type="date" class="form-control" value="${today}">
				</div></div>
			</div>
		`);
		d.set_primary_action(__('Record Payment'), () => {
			const val = (id) => d.$body.find(id).val();
			stm('record_sales_payout_payment', {
				payload: {
					name: p.name, paid_from: val('#tm-sty-bank'), mode_of_payment: val('#tm-sty-mop'),
					reference_no: val('#tm-sty-ref'), posting_date: val('#tm-sty-date'),
				},
			}).then((res) => {
				stCloseDialog(d);
				frappe.show_alert({ message: `Payment recorded — Payment Entry ${res.payment_entry}.`,
					indicator: 'green' });
				styGo(period);
			}).catch(() => {});
		});
		d.show();
	};

	const styCancel = (name, period, dialog) => {
		frappe.confirm(__('Cancel payout {0}? The Payment Entry & Journal Entry will be cancelled and commission rows revert to "Approved".', [name]),
			() => stm('cancel_sales_payout', { name }).then(() => {
				if (dialog) stCloseDialog(dialog);
				frappe.show_alert({ message: __('Payout cancelled.'), indicator: 'orange' });
				styGo(period);
			}).catch(() => {}));
	};

	const stPayoutDialog = async (name, period) => {
		const p = await stm('get_sales_payout', { name });
		if (!p) return;
		Object.assign(stSymbols, p.symbols || {});
		// v17: secondary action diberi melalui opsyen konstruktor (label +
		// klik) — set_secondary_action() hanya menerima pengendali klik.
		const d = new frappe.ui.Dialog({
			title: `🧾 ${esc(p.name)}`,
			size: 'large',
			secondary_action: p.print_url ? () => window.open(p.print_url, '_blank') : null,
			secondary_action_label: p.print_url ? __('Print Voucher') : null,
		});
		d.$body.html(styPayoutBody(p)
			+ (p.status === 'In Payout' && p.can_write
				? '<div class="text-right mt-2"><button type="button" class="btn btn-xs btn-danger" id="tm-sty-cancel">Cancel payout</button></div>'
				: ''));
		if (p.status === 'In Payout' && p.can_pay && parseFloat(p.net_amount) > 0) {
			d.set_primary_action(__('Record Payment'), () => {
				stCloseDialog(d);
				stPayDialog(p, period);
			});
		}
		d.$body.find('#tm-sty-cancel').on('click', () => styCancel(name, period, d));
		d.show();
	};

	// ══════════════ TUTUP BULAN & PAYOUT — gambaran keseluruhan ══════════════

	let styPeriodCache = { period: null, options: null };

	// Dipanggil shell handle_route() untuk kata kunci 'sales-payouts'.
	async function load_sales_payouts() {
		$body.html(loading());
		breadcrumb([
			{ label: 'Travel Manager', route: ['travel-manager'] },
			{ label: 'Sales' },
			{ label: 'Sales Person', route: ['travel-manager', 'sales-persons'] },
			{ label: 'Sales Payout' },
		]);
		const [data, payouts] = await Promise.all([
			stm('get_sales_period_closes'), stm('get_sales_payouts'),
		]);
		const recharge = await stm('get_inter_company_recharge');
		Object.assign(stSymbols, data?.symbols || {}, payouts?.symbols || {}, recharge?.symbols || {});
		stCanWrite = !!data?.can_write;
		const closable = data?.closable_period || frappe.datetime.get_today().slice(0, 7);
		const pending = data?.pending_approved || {};

		const periodRows = (data?.rows || []).map((r) => `
			<tr class="tm-sty-period-row" data-period="${esc(r.period)}" title="Click → period details">
				<td class="font-weight-bold">${esc(stYmLabel(r.period))}</td>
				<td class="text-muted text-small">${r.closed_on ? esc(stDate(r.closed_on.slice(0, 10))) : '—'}<div>${esc(r.closed_by_name || r.closed_by || '')}</div></td>
				<td class="text-center">${fmtNum(r.groups_closed)}</td>
				<td class="text-right">${stHqMoney(r.tier_bonus_hq)}</td>
				<td class="text-right">${stHqMoney(r.head_bonus_hq)}</td>
				<td class="text-right">${stHqMoney(r.adjustments_hq)}</td>
				<td class="text-center">${fmtNum(r.payouts_open)} / ${fmtNum(r.payouts_paid)}</td>
				<td class="text-right">${stHqMoney(r.payouts_net_hq)}</td>
			</tr>`).join('');
		const unclosed = Object.keys(pending).filter((p) => !(data?.rows || []).some((r) => r.period === p));
		const payoutRows = (payouts?.rows || []).slice(0, 12).map((p) => `
			<tr class="tm-sty-payout-row" data-payout="${esc(p.name)}" data-period="${esc(p.period)}" title="Click → payout details">
				<td><div class="font-weight-bold">${esc(p.name)}</div><div class="text-muted text-small">${esc(stYmLabel(p.period))}</div></td>
				<td>${esc(p.sales_person_name || p.sales_person)}<div class="text-muted text-small">${esc(p.paying_company || '')}</div></td>
				<td class="text-right">${stMoney(p.net_amount, p.payout_currency)}<div class="text-muted text-small">${stHqMoney(p.net_amount_hq)}</div></td>
				<td>${styBadge(p.status)}</td>
				<td class="text-right text-nowrap">${styPrintBtn(p)}
					${p.status === 'In Payout' && parseFloat(p.net_amount) > 0 && payouts?.can_pay
						? `<button type="button" class="btn btn-xs btn-primary tm-sty-pay" data-payout="${esc(p.name)}" data-period="${esc(p.period)}">💳 Record Payment</button>` : ''}</td>
			</tr>`).join('');
		const rechargeRows = (recharge?.rows || []).map((r) => `
			<tr>
				<td>${esc(stYmLabel(r.period))}</td>
				<td>${esc(r.paying_company)}</td>
				<td>${esc(r.revenue_company)}</td>
				<td class="text-right">${stMoney(r.amount, r.payout_currency)}<div class="text-muted text-small">${stHqMoney(r.amount_hq)}</div></td>
				<td class="text-center">${fmtNum(r.payouts)}</td>
			</tr>`).join('');

		$body.html(`
			<div class="my-2">
				<h3 class="mb-2">💰 Sales Payout</h3>
				${stCanWrite ? card(12, '🔓 Release Early (Advanced Payout)', `
					<div class="d-flex flex-wrap align-items-center gap-2">
						<button type="button" class="btn btn-primary btn-sm" id="tm-sty-release">
							🔓 Pick Transactions to Release</button>
						<span class="text-muted text-small">Commission still Provisional (invoices not fully paid)
							can be released early for chosen orders — it joins <b>this month's</b> period and pays the
							<b>base rate</b> at this month's payout; the tier / HoS bonus is still decided at month close
							from the month's real totals. Cancellation later still denies the row (clawback rules apply).</span>
					</div>`, null, null, 'py-2') : ''}
				${card(12, '🗓️ Close Month', `
					<div class="d-flex flex-wrap align-items-end gap-2">
						<div class="form-group mb-0">
							<label class="text-muted d-block" for="tm-sty-period">Period (month)</label>
							<select id="tm-sty-period" class="form-control">${stOptHtml(styMonthOptions(closable), closable)}</select>
						</div>
						<button type="button" class="btn btn-primary btn-sm" id="tm-sty-preview">👁️ Preview</button>
						${stCanWrite ? '<button type="button" class="btn btn-success btn-sm" id="tm-sty-close">🔒 Close Month</button>' : ''}
					</div>
					<div class="text-muted text-small mt-2">Month close applies only to months that have ended and can be repeated:
						it calculates member tier bonus &amp; Head of Sales bonus, and must be done <b>before payouts</b> for that month.</div>
					${unclosed.length ? `<div class="alert alert-warning py-2 mt-2 mb-0">Approved rows still exist for periods not yet closed:
						${unclosed.map((p) => `<b>${esc(stYmLabel(p))}</b> (${fmtNum(pending[p])} rows)`).join(', ')}.</div>` : ''}
				`, null, null, 'py-2')}
				${card(12, '🗓️ Closed Periods',
					tmTable(['Period', 'Closed On', 'Groups', 'Tier Bonus', 'HoS Bonus', 'Adjustment', 'Payouts Open / Paid', `Net Payout (${esc(stHq)})`],
						periodRows, 'No months closed yet.'),
					null, null, 'py-2')}
				${card(12, '🧾 Recent Payouts', tmTable(['Voucher', 'Sales Person', 'Net', 'Status', 'Actions'], payoutRows,
					'No payouts yet.'), null, null, 'py-2')}
				${card(12, '🔁 Inter-Company Recharge',
					`<div class="text-muted text-small mb-1">Commission paid by the paying company but cost borne by another revenue company — monthly recharge basis.</div>`
					+ tmTable(['Period', 'Paying Company', 'Revenue Company (Cost Bearer)', 'Amount', 'Payouts'], rechargeRows,
						'No inter-company amounts.'),
					null, null, 'py-2')}
			</div>
		`);
	}

	// ══════════════ LEPUSSKAN AWAL (advanced payout) ══════════════
	// Dialog pilih baris komisen Provisional untuk diluluskan awal ke
	// period bulan semasa. Backend: get_releasable_sales_commissions /
	// release_sales_commissions (sales_team_admin). Baris dilepaskan
	// membawa bendera released_early — auto-sync kekal Approved.

	const stReleaseDialog = async () => {
		const o = await stGetOptions();
		const d = new frappe.ui.Dialog({
			title: '🔓 Release Commission Early — pick held transactions',
			size: 'large',
		});
		let relRows = [];
		const relSel = new Set();
		const personOpts = [['', 'All Sales Persons']]
			.concat((o.persons || []).map((p) => [p.name, p.sales_person_name || p.name]));
		const groupOpts = [['', 'All Groups']]
			.concat((o.groups || []).map((g) => [g.name, g.group_name || g.name]));

		d.$body.html(`
			<div class="d-flex flex-wrap align-items-end gap-2 mb-2">
				<div class="form-group mb-0 flex-grow-1">
					<label class="text-muted d-block" for="tm-sty-rel-q">Search commission / SO / booking / person / customer</label>
					<input id="tm-sty-rel-q" class="form-control" placeholder="Search…">
				</div>
				<div class="form-group mb-0">
					<label class="text-muted d-block" for="tm-sty-rel-person">Sales Person</label>
					<select id="tm-sty-rel-person" class="form-control">${stOptHtml(personOpts, '')}</select>
				</div>
				<div class="form-group mb-0">
					<label class="text-muted d-block" for="tm-sty-rel-group">Group</label>
					<select id="tm-sty-rel-group" class="form-control">${stOptHtml(groupOpts, '')}</select>
				</div>
				<button type="button" class="btn btn-xs btn-default" id="tm-sty-rel-refresh">↻ Refresh</button>
			</div>
			<div class="alert alert-info py-2">Released rows join <b>this month's</b> period
				(<span id="tm-sty-rel-period" class="font-weight-bold">…</span>) and pay the <b>base rate</b> at this
				month's payout. Tier / HoS bonus is still decided at month close. Cancel later → Denied (clawback).</div>
			<div style="max-height:55vh;overflow:auto">
				<table class="table table-sm table-hover mb-1">
					<thead><tr>
						<th style="width:28px"><input type="checkbox" id="tm-sty-rel-selall" aria-label="Select all displayed"></th>
						<th>Commission</th><th>Sales Person</th><th>Sales Order</th>
						<th>Invoices</th><th class="text-right">Amount</th>
					</tr></thead>
					<tbody id="tm-sty-rel-tbody">
						<tr><td colspan="6" class="text-muted text-center py-3">Loading…</td></tr>
					</tbody>
				</table>
			</div>
			<div class="d-flex justify-content-between align-items-baseline mt-1">
				<span class="text-muted text-small" id="tm-sty-rel-count">0 rows</span>
				<span class="font-weight-bold" id="tm-sty-rel-total"></span>
			</div>
		`);

		const relFetch = async () => {
			const q = (d.$body.find('#tm-sty-rel-q').val() || '').trim();
			d.$body.find('#tm-sty-rel-tbody').html(
				'<tr><td colspan="6" class="text-muted text-center py-3">Loading…</td></tr>');
			const res = await stm('get_releasable_sales_commissions', {
				search: q,
				sales_person: d.$body.find('#tm-sty-rel-person').val() || '',
				sales_group: d.$body.find('#tm-sty-rel-group').val() || '',
				limit: 500,
			});
			relRows = res?.rows || [];
			if (res?.evaluation_currency) stHq = res.evaluation_currency;
			if (res?.period) d.$body.find('#tm-sty-rel-period').text(stYmLabel(res.period));
			relSel.clear();
			relRender();
		};

		const relFooter = () => {
			d.$body.find('#tm-sty-rel-count').text(
				`${relRows.length} row(s) held — ${relSel.size} selected`);
			const sum = relRows
				.filter((r) => relSel.has(r.name))
				.reduce((s, r) => s + (parseFloat(r.commission_amount_hq) || 0), 0);
			d.$body.find('#tm-sty-rel-total').text(
				relSel.size ? `Selected base commission (${esc(stHq)}): ${stHqMoney(sum)}` : '');
			d.set_primary_label(`🔓 Release (${relSel.size})`);
		};

		const relRender = () => {
			const rowsHtml = relRows.length ? relRows.map((r) => `
				<tr class="tm-sty-rel-row">
					<td><input type="checkbox" class="tm-sty-rel-sel" data-name="${esc(r.name)}"
						${relSel.has(r.name) ? 'checked' : ''}></td>
					<td><div class="font-weight-bold">${esc(r.name)}</div>
						<div class="text-muted text-small">${esc(stDate(r.creation?.slice(0, 10)))}</div></td>
					<td>${esc(r.sales_person_name || r.sales_person || '—')}
						<div class="text-muted text-small">${esc(r.group_name || 'no group')}</div></td>
					<td><div class="font-weight-bold">${esc(r.sales_order || '—')}</div>
						<div class="text-muted text-small">${esc(r.so_status || '—')}
							${r.transaction_date ? '· ' + esc(stDate(r.transaction_date)) : ''}
							${r.customer ? '<br>' + esc(r.customer) : ''}</div></td>
					<td class="text-small">${esc(r.si_summary || '—')}</td>
					<td class="text-right"><div class="font-weight-bold">${stMoney(r.commission_amount, r.currency)}</div>
						<div class="text-muted text-small">${stHqMoney(r.commission_amount_hq)} · base ${stPct(r.rate_percent)}</div></td>
				</tr>`).join('')
				: '<tr><td colspan="6" class="text-muted text-center py-3">Nothing held — no Provisional commission rows.</td></tr>';
			d.$body.find('#tm-sty-rel-tbody').html(rowsHtml);
			const allChecked = relRows.length && relRows.every((r) => relSel.has(r.name));
			d.$body.find('#tm-sty-rel-selall').prop('checked', allChecked)
				.prop('indeterminate', !allChecked && relRows.some((r) => relSel.has(r.name)));
			relFooter();
		};

		// Handler DALAM dialog — modal di-append ke document.body (di luar
		// $body page); ikat pada d.$body (corak dialog sedia ada).
		d.$body.on('change', '.tm-sty-rel-sel', function () {
			const name = $(this).attr('data-name');
			if ($(this).is(':checked')) relSel.add(name); else relSel.delete(name);
			relFooter();
			const allChecked = relRows.length && relRows.every((r) => relSel.has(r.name));
			d.$body.find('#tm-sty-rel-selall').prop('checked', allChecked)
				.prop('indeterminate', !allChecked && relRows.some((r) => relSel.has(r.name)));
		});
		d.$body.on('change', '#tm-sty-rel-selall', function () {
			if ($(this).is(':checked')) relRows.forEach((r) => relSel.add(r.name));
			else relSel.clear();
			relRender();
		});
		d.$body.on('change', '#tm-sty-rel-person, #tm-sty-rel-group', relFetch);
		let relTimer = null;
		d.$body.find('#tm-sty-rel-q').on('input', () => {
			clearTimeout(relTimer);
			relTimer = setTimeout(relFetch, 300);
		});
		d.$body.find('#tm-sty-rel-refresh').on('click', relFetch);

		d.set_primary_action('🔓 Release (0)', async () => {
			if (!relSel.size) {
				frappe.show_alert({ message: 'Select at least one row.', indicator: 'orange' });
				return;
			}
			const sum = relRows
				.filter((r) => relSel.has(r.name))
				.reduce((s, r) => s + (parseFloat(r.commission_amount_hq) || 0), 0);
			frappe.confirm(
				`Release <b>${relSel.size}</b> commission row(s) early? `
				+ `Base commission ${esc(stHq)} <b>${stHqMoney(sum)}</b> joins this month's period `
				+ `and the auto-sync will keep them Approved.`,
				async () => {
					try {
						const res = await stm('release_sales_commissions', {
							names: [...relSel],
							note: '',
						});
						stCloseDialog(d);
						const n = (res?.released || []).length;
						const sk = (res?.skipped || []).length;
						frappe.show_alert({
							message: `Released ${n} row(s) to ${stYmLabel(res?.period)}`
								+ (sk ? ` — ${sk} skipped.` : '.'),
							indicator: n ? 'green' : 'orange',
						});
						load_sales_payouts();
					} catch (e) { /* ralat dipapar frappe.call */ }
				});
		});
		d.show();
		relFetch();
	};

	$body.on('click', '#tm-sty-release', () => stReleaseDialog());

	// ══════════════ TUTUP BULAN & PAYOUT — detail satu period ══════════════

	// Dipanggil shell handle_route() untuk 'sales-payouts/<NAMA>' — buka
	// butiran payout pada periodnya.
	async function open_sales_payout(name) {
		const p = await stm('get_sales_payout', { name });
		if (!p) return;
		return load_sales_period(p.period, name);
	}

	// Dipanggil shell handle_route() untuk 'sales-payouts/<PERIOD>'; segmen
	// yang bukan YYYY-MM = nama payout → buka butirannya.
	async function load_sales_period(period, openPayout) {
		$body.html(loading());
		breadcrumb([
			{ label: 'Travel Manager', route: ['travel-manager'] },
			{ label: 'Sales' },
			{ label: 'Sales Person', route: ['travel-manager', 'sales-persons'] },
			{ label: 'Sales Payout', route: ['travel-manager', 'sales-payouts'] },
			{ label: stYmLabel(period) },
		]);
		const [d, options] = await Promise.all([
			stm('get_sales_period_close', { period }),
			stm('get_sales_payout_options', { period }).catch(() => null),
		]);
		if (!d) return;
		Object.assign(stSymbols, d.symbols || {}, options?.symbols || {});
		stCanWrite = !!d.can_write;
		styPeriodCache = { period, options };

		const groupRows = (d.groups || []).map((g) => `
			<tr>
				<td class="font-weight-bold">${esc(g.group_name || g.sales_group)}
					<div class="text-muted text-small font-weight-normal">${esc(g.head_name ? 'HoS: ' + g.head_name : 'no HoS')}</div></td>
				<td class="text-center">${fmtNum(g.members)}</td>
				<td class="text-center">${fmtNum(g.base_rows)}</td>
				<td class="text-right">${stHqMoney(g.approved_sales_hq)}</td>
				<td class="text-center">${stPct(g.base_rate_percent)}</td>
				<td class="text-center">${stPct(g.tier_rate_percent)}</td>
				<td class="text-center">${stPct(g.bonus_rate_percent)}</td>
				<td class="text-right">${stHqMoney(g.tier_bonus_hq)}</td>
				<td class="text-center">${stPct(g.head_bonus_percent)}</td>
				<td class="text-right">${stHqMoney(g.head_bonus_hq)}</td>
				<td class="text-muted text-small">${esc(g.note || '')}</td>
			</tr>`).join('');
		const payoutRows = (d.payouts || []).map((p) => `
			<tr class="tm-sty-payout-row" data-payout="${esc(p.name)}" data-period="${esc(d.period)}" title="Click → payout details">
				<td class="font-weight-bold">${esc(p.name)}</td>
				<td>${esc(p.sales_person_name || p.sales_person)}<div class="text-muted text-small">${esc(p.party_name || '')}</div></td>
				<td>${esc(p.paying_company || '')}<div class="text-muted text-small">${esc(p.payout_currency || '')}</div></td>
				<td class="text-center">${fmtNum(p.row_count)}</td>
				<td class="text-right">${stMoney(p.gross_amount, p.payout_currency)}<div class="text-muted text-small">− ${stMoney(p.deduction_amount, p.payout_currency)}</div></td>
				<td class="text-right font-weight-bold">${stMoney(p.net_amount, p.payout_currency)}<div class="text-muted text-small">${stHqMoney(p.net_amount_hq)}</div></td>
				<td>${styBadge(p.status)}<div class="text-muted text-small">${esc(p.payment_entry || p.journal_entry || '')}</div></td>
				<td class="text-right text-nowrap">${styPrintBtn(p)}
					${p.status === 'In Payout' && parseFloat(p.net_amount) > 0
						? '<button type="button" class="btn btn-xs btn-primary tm-sty-pay" data-payout="' + esc(p.name) + '" data-period="' + esc(d.period) + '">💳 Record Payment</button>' : ''}</td>
			</tr>`).join('');
		const recipients = ((options && options.recipients) || []).map((r) => `
			<tr>
				<td class="font-weight-bold">${esc(r.sales_person_name || r.sales_person)}<div class="text-muted text-small">${esc(r.sales_person)}</div></td>
				<td>${esc(r.paying_company || '—')}<div class="text-muted text-small">${esc(r.payout_currency || '')}</div></td>
				<td class="text-center">${fmtNum(r.rows_pending)}</td>
				<td class="text-right">${stHqMoney(r.net_hq)}</td>
				<td>${r.party_ready ? badge('Ready', C.green) : badge('No Employee / Supplier', C.red)}</td>
				<td class="text-right">${stCanWrite && r.party_ready
					? `<button type="button" class="btn btn-xs btn-primary tm-sty-recipient" data-key="${esc(r.sales_person)}|${esc(r.paying_company || '')}">🧾 Payout</button>` : ''}</td>
			</tr>`).join('');
		const rechargeRows = (d.recharge || []).map((r) => `
			<tr>
				<td>${esc(r.paying_company)}</td>
				<td>${esc(r.revenue_company)}</td>
				<td class="text-right">${stMoney(r.amount, r.payout_currency)}<div class="text-muted text-small">${stHqMoney(r.amount_hq)}</div></td>
				<td class="text-center">${fmtNum(r.payouts)}</td>
			</tr>`).join('');

		$body.html(`
			<div class="my-2">
				<div class="d-flex flex-wrap align-items-center gap-2 mb-2">
					<h3 class="mb-0">💰 Sales Payout — ${esc(stYmLabel(d.period))}</h3>
					${badge('Closed ' + esc(stDate((d.closed_on || '').slice(0, 10))), C.green)}
					<div class="ml-auto d-flex flex-wrap gap-1">
						<button type="button" class="btn btn-xs btn-default tm-sty-back-periods">← All Periods</button>
						${stCanWrite ? `<button type="button" class="btn btn-xs btn-default" id="tm-sty-reclose" data-period="${esc(d.period)}">🔒 Re-close</button>` : ''}
						${stCanWrite && recipients ? '<button type="button" class="btn btn-xs btn-primary" id="tm-sty-new">＋ New Payout</button>' : ''}
					</div>
				</div>
				<div class="row no-gutters">
					${stKpi('Groups closed', fmtNum(d.groups_closed), `approved Base rows: ${fmtNum(d.base_rows)}`)}
					${stKpi('Member tier bonus', stHqMoney(d.tier_bonus_hq), `(${esc(stHq)})`)}
					${stKpi('Bonus HoS', stHqMoney(d.head_bonus_hq), `(${esc(stHq)})`)}
					${stKpi('Adjustment', stHqMoney(d.adjustments_hq), `net payout: ${stHqMoney((d.payouts || []).reduce((s, p) => s + (parseFloat(p.net_amount_hq) || 0), 0))}`)}
				</div>
				${card(12, '🎯 Group Snapshot', tmTable(['Group', 'Members', 'Rows', 'Approved Sales', 'Base', 'Tier Rate', 'Member Bonus Rate', 'Member Bonus Amount', 'HoS Rate', 'HoS Bonus Amount', 'Notes'], groupRows,
					'No groups with approved sales.'), null, null, 'py-2')}
				${card(12, `🧾 Payout (${(d.payouts || []).length})`, tmTable(['Voucher', 'Sales Person', 'Paying Company', 'Rows', 'Gross / Deduction', 'Net', 'Status / GL', 'Actions'], payoutRows,
					'No payouts for this month.'), null, null, 'py-2')}
				${card(12, '⏳ Unpaid (Approved rows)', tmTable(['Sales Person', 'Paying Company', 'Rows', 'Net Amount (HQ)', 'Party', 'Actions'], recipients,
					options ? 'All Approved rows for this month are already included in a payout.' : '—'), null, null, 'py-2')}
				${d.recharge && d.recharge.length ? card(12, '🔁 Inter-Company Recharge', tmTable(['Paying Company', 'Revenue Company', 'Amount', 'Payouts'], rechargeRows, ''),
					null, null, 'py-2') : ''}
			</div>
		`);
		if (openPayout) stPayoutDialog(openPayout, period);
	}
