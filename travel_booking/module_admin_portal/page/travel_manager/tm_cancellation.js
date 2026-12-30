// travel_booking/module_admin_portal/page/travel_manager/tm_cancellation.js
// CANCELLATION REQUEST: BOOKING | ADDON (route 'cancellation-requests')
//
// [v12 Dec 2026] Menu Booking Management: direktori SEMUA Booking
// Cancellation Request — tab Booking | Addon (request_type), carian
// server-side, penapis status, dan KEPUTUSAN (Approve/Reject + sebab)
// melalui cancellation_admin.decide_request — SATU pintu: Booking-type
// delegate ke laluan portal sedia ada (cascade/emel/audit); Addon-type
// cancel order Booking Addon + barisnya (peraturan cascade addon).
//
// [Dec 2026] REFUND TRACKING — selepas Approved, admin memantau & merekod
// pembayaran refund manual (boleh SEPARA) melalui lajur Refund + dialog
// "Refund" pada baris Approved bergaji: sejarah entri Booking Refund Entry
// + borang rekod (jumlah / kaedah / rujukan / tarikh). Status dikira
// server (Pending → Partially Refunded → Refunded; Not Required bila
// approval tanpa bayaran); Booking.payment_status Booking-type disinkron
// (Pending Refund / Refunded). Gate rekod = Tour Manager / System Manager
// (server menguatkuasakan semula).
//
// Baris Booking → Booking Order view (booking/<BK>); baris Addon →
// booking induk juga. Permohonan Addon dicipta di Desk borang doctype
// (request_type=Addon + Booking Addon) sehingga portal addon ada.
//
// Di-include ke dalam scope IIFE page oleh render_include (concatenation)
// — kongsi closure dengan fail seksyen lain. Backend: cancellation_admin
// (gateway `ccx` kongsi tm_shared).

	/* ══════════════════════════════════════════════════════════════════════
	   SEKSYEN: CANCELLATION REQUEST (tm_cancellation.js)
	   ══════════════════════════════════════════════════════════════════════ */

	// ── Keadaan seksyen ──
	let ccxRows = [], ccxTotal = 0, ccxByStatus = {}, ccxByType = {};
	let ccxByRefund = {}, ccxOutstanding = 0;
	let ccxType = 'Booking';    // tab aktif — Booking | Addon
	let ccxStatusFilter = '';   // penapis status (select toolbar)
	let ccxRefundFilter = '';   // penapis refund (client-side atas rows dimuat)
	let ccxManageable = false;  // boleh keputusan (Tour Manager + / Operator)

	const CCX_STATUS_COLORS = {
		'Requested': C.orange, 'Approved': C.green, 'Rejected': C.red,
		'Withdrawn': C.gray, 'Closed': C.gray,
	};
	const CCX_PAY_COLORS = {
		'Pending': C.orange, 'Partially Paid': C.blue, 'Paid': C.green,
	};
	const CCX_REFUND_COLORS = {
		'Not Required': C.gray, 'Pending': C.orange,
		'Partially Refunded': C.blue, 'Refunded': C.green,
	};
	const CCX_REFUND_KEYS = ['Not Required', 'Pending', 'Partially Refunded', 'Refunded'];
	const ccxBadge = (label, colors) => (label && (colors || {})[label])
		? badge(label, (colors || {})[label])
		: (label ? `<span class="text-muted">${esc(label)}</span>` : '<span class="text-muted">—</span>');

	const ccxSyncCount = () => $body.find('#tm-ccx-count')
		.text(countPillText(ccxRows.length, ccxTotal));

	// Aksi keputusan & rekod refund — hanya Tour Manager / System Manager
	// (corak isManager shell; server menguatkuasakan semula).
	let ccxCanDecide = () =>
		frappe.user.has_role('Tour Manager')
		|| frappe.user.has_role('System Manager');

	const ccxSummaryHtml = () => summaryStrip([
		{ label: 'Requests',
			value: ccxTotal ? `${ccxRows.length} / ${ccxTotal}` : ccxRows.length },
		{ label: 'Booking', value: ccxByType.Booking || 0 },
		{ label: 'Addon', value: ccxByType.Addon || 0 },
		...Object.entries(ccxByStatus).filter(([, n]) => n)
			.map(([st, n]) => ({ label: st, value: n })),
		// [Dec 2026] chip refund — barisan kerja admin (approved sahaja).
		...(ccxByRefund.Pending ? [{ label: 'Refund Pending',
			value: ccxByRefund.Pending, tone: 'amber' }] : []),
		...(ccxByRefund['Partially Refunded'] ? [{ label: 'Partially Refunded',
			value: ccxByRefund['Partially Refunded'] }] : []),
		...(ccxByRefund.Refunded ? [{ label: 'Refunded',
			value: ccxByRefund.Refunded }] : []),
		...(ccxOutstanding ? [{ label: 'Refund Outstanding',
			value: 'RM ' + fmtNum(ccxOutstanding) }] : []),
	]);

	const ccxRefundCell = (r) => {
		if (r.status !== 'Approved') return '<span class="text-muted">—</span>';
		const cur = r.refund_currency || '';
		const st = r.refund_status || 'Pending';
		const bal = (r.refundable_amount || 0) - (r.refund_amount || 0);
		if (st === 'Not Required') {
			return ccxBadge(st, CCX_REFUND_COLORS)
				+ '<div class="text-muted text-small">No payment</div>';
		}
		return ccxBadge(st, CCX_REFUND_COLORS)
			+ `<div class="text-muted text-small text-nowrap">${esc(cur)} ${fmtNum(r.refund_amount || 0)}
				of ${esc(cur)} ${fmtNum(r.refundable_amount || 0)}</div>`
			+ (st !== 'Refunded' && bal > 0 && ccxCanDecide()
				? `<button type="button" class="btn btn-xs btn-outline-primary
					tm-ccx-refund mt-1" data-req="${esc(r.name)}">Refund</button>`
				: '');
	};

	const ccxRowHtml = (r) => `
		<tr class="tm-ccx-row" data-req="${esc(r.name)}"
			data-bk="${esc(r.booking || '')}"
			title="${r.status === 'Requested' ? 'Click → decision dialog' : 'Click Booking No → Booking Info'}">
			<td>
				<div class="font-weight-bold">${esc(r.name)}</div>
				<div class="text-muted text-small">${esc(webFmtDate(r.requested_at))}</div>
			</td>
			<td>
				<a href="javascript:void(0)" class="tm-ccx-bklink font-weight-bold"
					title="Open Booking Info (L3)">${esc(r.booking_number || r.booking || '—')}</a>
			</td>
			<td>${esc(r.customer || '—')}</td>
			<td>${(r.request_type || 'Booking') === 'Addon'
				? `<div class="font-weight-bold">${esc(r.booking_addon || '—')}</div>
				   <div class="text-muted text-small">${esc(r.addon_status || '')}</div>`
				: badge('Booking', C.blue)}</td>
			<td class="text-right text-nowrap">${(r.request_type || 'Booking') === 'Addon'
				? `${esc(r.currency || '')} ${fmtNum(r.total_amount)}
				   <div class="text-muted text-small">${esc(r.payment_status || '')}</div>`
				: '—'}</td>
			<td style="max-width:260px">
				<span class="d-block break-words text-small">${esc((r.reason || '').slice(0, 120))
					+ ((r.reason || '').length > 120 ? '…' : '')}</span>
			</td>
			<td class="text-nowrap">${esc(r.requested_by || '—')}</td>
			<td>${ccxBadge(r.status, CCX_STATUS_COLORS)}</td>
			<td class="text-nowrap">${ccxRefundCell(r)}</td>
			<td class="text-nowrap">
				${r.status === 'Requested' && ccxCanDecide()
					? `<button type="button" class="btn btn-xs btn-primary tm-ccx-decide"
						data-req="${esc(r.name)}">Decision</button>`
					: `<div class="text-muted text-small">${esc(r.decided_by || '')}</div>
					   <div class="text-muted text-small break-words">${esc(r.decision_reason || '')}</div>`}
			</td>
		</tr>`;

	// Penapis refund — client-side atas rows tab aktif (list limit 500).
	const ccxRenderRows = () => {
		const rows = ccxRows.filter((r) => !ccxRefundFilter
			|| (r.refund_status || 'Pending') === ccxRefundFilter);
		$body.find('#tm-ccx-tbody').html(rows.map(ccxRowHtml).join('')
			|| `<tr><td colspan="10" class="text-muted text-center py-3">
				No ${esc(ccxType.toLowerCase())} requests.</td></tr>`);
	};

	// Handler delegated — SEKALI sahaja.
	$body.on('click', '.tm-ccx-bklink', function (e) {
		e.stopPropagation();
		const bk = $(this).closest('[data-bk]').data('bk');
		if (bk) frappe.set_route('travel-manager', 'booking', bk);
	});
	$body.on('click', '.tm-ccx-row', function () {
		const r = ccxRows.find((x) => x.name === $(this).data('req'));
		if (r && r.status === 'Requested' && ccxCanDecide()) ccxDecideDialog(r);
	});
	$body.on('click', '.tm-ccx-decide', function (e) {
		e.stopPropagation();
		const r = ccxRows.find((x) => x.name === $(this).data('req'));
		if (r) ccxDecideDialog(r);
	});
	$body.on('click', '.tm-ccx-refund', function (e) {
		e.stopPropagation();
		const r = ccxRows.find((x) => x.name === $(this).data('req'));
		if (r) ccxRefundDialog(r);
	});
	// Tab Booking | Addon — muat semula dengan request_type.
	$body.on('click', '.tm-ccx-tab', function () {
		ccxType = $(this).data('type') || 'Booking';
		$body.find('.tm-ccx-tab').removeClass('active');
		$(this).addClass('active');
		ccxReload();
	});

	// Dialog keputusan (Approve / Reject + sebab).
	const ccxDecideDialog = (r) => {
		const isAddon = (r.request_type || 'Booking') === 'Addon';
		const d = new frappe.ui.Dialog({
			title: 'Cancellation Decision — ' + r.name,
			size: 'small',
		});
		// Frappe v17: isi terus d.$body (lihat komen di tm_sales_team.js).
		d.$body.html(`
			${infoGrid('tm-ccx-info', `
				${field('Type', isAddon ? 'Addon — ' + esc(r.booking_addon || '')
					: 'Booking — ' + esc(r.booking_number || r.booking || ''))}
				${isAddon ? field('Order Value',
					`${esc(r.currency || '')} ${fmtNum(r.total_amount)} · ${esc(r.payment_status || '')}`)
					: ''}
				${field('Customer Reason',
					`<span class="break-words">${esc(r.reason || '—')}</span>`, 'col-12')}
			`)}
			${isAddon && (r.payment_status || 'Pending') !== 'Pending'
				? `<div class="alert alert-warning my-2">This order already has a payment
					(${esc(r.payment_status)}) — approval CANCELS the order and
					any refund must still be processed manually.</div>` : ''}
			<div class="form-group">
				<label class="text-muted d-block">Decision Reason / Notes</label>
				<textarea id="tm-ccx-reason" class="form-control" rows="2"
					placeholder="Optional — recorded on the request"></textarea>
			</div>
		`);
		d.set_primary_action(__('Approve'), () => {
			ccxSubmit(r.name, 'Approved',
				d.$body.find('#tm-ccx-reason').val(), d);
		});
		d.set_secondary_action_label(__('Reject'));
		d.set_secondary_action(() => {
			ccxSubmit(r.name, 'Rejected',
				d.$body.find('#tm-ccx-reason').val(), d);
		});
		d.show();
	};

	const ccxSubmit = (name, decision, reason, dlg) => {
		return ccx('decide_request', {
			request: name, decision, decision_reason: (reason || '').trim(),
		}).then((res) => {
			dlg && dlg.hide();
			if (res?.success) {
				const tracking = (res.refund_status && res.refundable > 0)
					? ` · Refund tracking: ${res.refund_status} (${esc(res.refund_currency || '')} ${fmtNum(res.refundable)})`
					: '';
				frappe.show_alert({
					message: `Request ${name}: ${res.status}` +
						(res.refund_needed ? ' — REFUND REQUIRED (manual)' : '') + tracking,
					indicator: res.refund_needed || res.refundable > 0 ? 'orange' : 'green',
				});
			}
			ccxReload();
		}).catch(() => { /* frappe toast ralat — panel kekal */ });
	};

	// [Dec 2026] Dialog URUS REFUND — sejarah entri + borang rekod
	// (corak stPayDialog tm_sales_payout.js: jumlah/kaedah/rujukan/tarikh;
	// separa dibenarkan — status dikira server). Tutup penuh selepas POST
	// (hide + $wrapper.remove() — elak modal tertungak dalam SPA DOM).
	const ccxRefundDialog = async (r) => {
		const d = new frappe.ui.Dialog({
			title: 'Refund Tracking — ' + r.name,
			size: 'medium',
		});
		const cur = r.refund_currency || '';
		const bal = (r.refundable_amount || 0) - (r.refund_amount || 0);
		const ent = await ccx('get_refund_entries', { request: r.name });
		const entries = ent?.rows || [];
		d.$body.html(`
			${infoGrid('tm-ccx-rf-info', `
				${field('Booking', esc(r.booking_number || r.booking || '—'))}
				${field('Customer', esc(r.customer || '—'))}
				${field('Paid / Refundable', `${esc(cur)} ${fmtNum(r.refundable_amount || 0)}`)}
				${field('Refunded', `${esc(cur)} ${fmtNum(r.refund_amount || 0)}`)}
				${field('Balance', `<b>${esc(cur)} ${fmtNum(bal)}</b>`)}
				${field('Status', ccxBadge(r.refund_status || 'Pending', CCX_REFUND_COLORS))}
				${field('Request Type', (r.request_type || 'Booking') === 'Addon'
					? 'Addon — ' + esc(r.booking_addon || '') : 'Booking', 'col-12')}
			`)}
			${entries.length ? `
				<div class="mt-2 mb-1 text-muted text-small text-uppercase">
					Refund Entries (${entries.length})</div>
				${tmTable(['Amount', 'Method', 'Reference', 'Date', 'Recorded By'],
					entries.map((en) => `
						<tr>
							<td class="text-nowrap">${esc(en.currency || cur)} ${fmtNum(en.amount)}</td>
							<td>${esc(en.method || '—')}</td>
							<td class="break-words">${esc(en.reference_no || '—')}</td>
							<td class="text-nowrap">${esc(en.refund_date || '—')}</td>
							<td class="text-muted text-small">${esc(en.recorded_by || '—')}</td>
						</tr>`),
					'No refund entries yet.')}
				` : '<div class="text-muted text-small my-2">No refund entries yet.</div>'}
			<div class="alert alert-info text-small my-2">
				Record refunds that have ALREADY been paid out (bank transfer, cash,
				Stripe Dashboard, credit note). Partial refunds are allowed — record
				each payment as its own entry; the status updates automatically.
			</div>
			<div class="row">
				<div class="col-6 col-md-4">
					<div class="form-group">
						<label class="text-muted d-block" for="tm-ccx-rf-amt">Refund Amount *</label>
						<input id="tm-ccx-rf-amt" type="number" min="0" step="0.01"
							class="form-control" value="${bal.toFixed(2)}">
					</div>
				</div>
				<div class="col-6 col-md-4">
					<div class="form-group">
						<label class="text-muted d-block" for="tm-ccx-rf-method">Method</label>
						<select id="tm-ccx-rf-method" class="form-control">
							${['Bank Transfer', 'Cash', 'Stripe Dashboard', 'Credit Note', 'Other']
								.map((m) => `<option>${m}</option>`).join('')}
						</select>
					</div>
				</div>
				<div class="col-6 col-md-4">
					<div class="form-group">
						<label class="text-muted d-block" for="tm-ccx-rf-date">Refund Date</label>
						<input id="tm-ccx-rf-date" type="date" class="form-control"
							value="${frappe.datetime.now_date()}">
					</div>
				</div>
				<div class="col-6 col-md-4">
					<div class="form-group">
						<label class="text-muted d-block" for="tm-ccx-rf-ref">Reference No.</label>
						<input id="tm-ccx-rf-ref" type="text" class="form-control"
							placeholder="transfer ref / receipt / Stripe refund id">
					</div>
				</div>
				<div class="col-12 col-md-8">
					<div class="form-group">
						<label class="text-muted d-block" for="tm-ccx-rf-notes">Notes</label>
						<input id="tm-ccx-rf-notes" type="text" class="form-control">
					</div>
				</div>
			</div>
		`);
		d.set_primary_action(__('Record Refund'), () => {
			const v = (id) => d.$body.find(id).val();
			const amt = parseFloat(v('#tm-ccx-rf-amt'));
			if (!(amt > 0)) {
				frappe.show_alert({ message: 'Enter a refund amount.', indicator: 'red' });
				return;
			}
			const $btn = d.get_primary_btn().prop('disabled', true);
			ccx('record_refund', {
				request: r.name, amount: amt, method: v('#tm-ccx-rf-method'),
				reference_no: v('#tm-ccx-rf-ref'), refund_date: v('#tm-ccx-rf-date'),
				notes: v('#tm-ccx-rf-notes'),
			}).then((res) => {
				d.hide();
				d.$wrapper.remove();
				if (res?.success) {
					frappe.show_alert({
						message: `Refund recorded — ${res.refund_status} `
							+ `(balance ${res.balance})`
							+ (res.booking_payment_status
								? ` · Booking payment_status → ${res.booking_payment_status}`
								: ''),
						indicator: res.refund_status === 'Refunded' ? 'green' : 'orange',
					});
				}
				ccxReload();
			}).catch(() => $btn.prop('disabled', false));
		});
		d.show();
	};

	// Muat semula ikut tab + penapis status.
	const ccxReload = () => ccx('get_cancellation_requests', {
		request_type: ccxType, status: ccxStatusFilter, limit: 500,
	}).then((data) => {
		ccxRows = (data?.rows || []).slice();
		ccxTotal = data?.total || ccxRows.length;
		ccxByStatus = data?.by_status || {};
		ccxByType = data?.by_type || {};
		ccxByRefund = data?.by_refund || {};
		ccxOutstanding = data?.outstanding_refund || 0;
		ccxSyncCount();
		// Strip ringkasan & kiraan tab turut segar (chip refund berubah
		// selepas rekod refund — jangan biarkan lapuk).
		$body.find('#tm-ccx-summary').html(ccxSummaryHtml());
		$body.find('#tm-ccx-ct-b').text(`(${ccxByType.Booking || 0})`);
		$body.find('#tm-ccx-ct-a').text(`(${ccxByType.Addon || 0})`);
		ccxRenderRows();
	});

	// Dipanggil shell handle_route() untuk kata kunci 'cancellation-requests'.
	async function load_cancellation_requests() {
		$body.html(loading());
		await webFmtLoad();

		ccxType = 'Booking';
		ccxStatusFilter = '';
		ccxRefundFilter = '';
		const data = await ccx('get_cancellation_requests', {
			request_type: ccxType, limit: 500,
		});
		ccxRows = (data?.rows || []).slice();
		ccxTotal = data?.total || ccxRows.length;
		ccxByStatus = data?.by_status || {};
		ccxByType = data?.by_type || {};
		ccxByRefund = data?.by_refund || {};
		ccxOutstanding = data?.outstanding_refund || 0;

		$body.html(`
			<div class="card my-2">
				<div class="card-header d-flex flex-wrap align-items-center gap-2 pb-0 border-bottom-0">
					<ul class="nav nav-tabs card-header-tabs" role="tablist">
						<li class="nav-item"><button type="button"
							class="nav-link tm-ccx-tab active" data-type="Booking">
							📄 Booking <strong id="tm-ccx-ct-b">(${ccxByType.Booking || 0})</strong></button></li>
						<li class="nav-item"><button type="button"
							class="nav-link tm-ccx-tab" data-type="Addon">
							🎁 Addon <strong id="tm-ccx-ct-a">(${ccxByType.Addon || 0})</strong></button></li>
					</ul>
					<select id="tm-ccx-refund" class="form-control form-control-sm w-auto ml-auto"
						aria-label="Refund filter">
						<option value="">All refunds</option>
						${CCX_REFUND_KEYS.map((s) => `<option value="${s}">${s}</option>`).join('')}
					</select>
					<select id="tm-ccx-status" class="form-control form-control-sm w-auto"
						aria-label="Status filter">
						<option value="">All status</option>
						${['Requested', 'Approved', 'Rejected', 'Withdrawn', 'Closed']
							.map((s) => `<option value="${s}">${s}</option>`).join('')}
					</select>
					<span id="tm-ccx-count" class="tblk-count-pill">0</span>
				</div>
				<div class="card-body pt-2">
					<div id="tm-ccx-summary">${ccxSummaryHtml()}</div>
					<div class="table-responsive">
						<table class="table table-sm table-hover mb-0">
							<thead><tr>
								<th>Request</th><th>Booking No</th><th>Customer</th>
								<th>Type</th><th class="text-right">Addon Value</th>
								<th>Reason</th><th>Requested</th><th>Status</th>
								<th>Refund</th><th>Decision</th>
							</tr></thead>
							<tbody id="tm-ccx-tbody"></tbody>
						</table>
					</div>
				</div>
			</div>
		`);
		$body.find('#tm-ccx-status').on('change', function () {
			ccxStatusFilter = $(this).val();
			ccxReload();
		});
		$body.find('#tm-ccx-refund').on('change', function () {
			ccxRefundFilter = $(this).val();
			ccxRenderRows();
		});
		ccxSyncCount();
		// Baris pertama tab aktif — render terus.
		ccxRenderRows();
	}
