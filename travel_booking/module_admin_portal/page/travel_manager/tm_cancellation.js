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
	let ccxType = 'Booking';   // tab aktif — Booking | Addon
	let ccxStatusFilter = '';  // penapis status (select toolbar)
	let ccxManageable = false; // boleh keputusan (Tour Manager + / Operator)

	const CCX_STATUS_COLORS = {
		'Requested': C.orange, 'Approved': C.green, 'Rejected': C.red,
		'Withdrawn': C.gray, 'Closed': C.gray,
	};
	const CCX_PAY_COLORS = {
		'Pending': C.orange, 'Partially Paid': C.blue, 'Paid': C.green,
	};
	const ccxBadge = (label, colors) => (label && (colors || {})[label])
		? badge(label, (colors || {})[label])
		: (label ? `<span class="text-muted">${esc(label)}</span>` : '<span class="text-muted">—</span>');

	const ccxSyncCount = () => $body.find('#tm-ccx-count')
		.text(countPillText(ccxRows.length, ccxTotal));

	// Aksi keputusan — hanya Tour Manager / System Manager (corak
	// isManager shell; server menguatkuasakan semula).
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
	]);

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
			<td class="text-nowrap">
				${r.status === 'Requested' && ccxCanDecide()
					? `<button type="button" class="btn btn-xs btn-primary tm-ccx-decide"
						data-req="${esc(r.name)}">Decision</button>`
					: `<div class="text-muted text-small">${esc(r.decided_by || '')}</div>
					   <div class="text-muted text-small break-words">${esc(r.decision_reason || '')}</div>`}
			</td>
		</tr>`;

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
				frappe.show_alert({
					message: `Request ${name}: ${res.status}` +
						(res.refund_needed ? ' — REFUND REQUIRED (manual)' : ''),
					indicator: res.refund_needed ? 'orange' : 'green',
				});
			}
			ccxReload();
		}).catch(() => { /* frappe toast ralat — panel kekal */ });
	};

	// Muat semula ikut tab + penapis status.
	const ccxReload = () => ccx('get_cancellation_requests', {
		request_type: ccxType, status: ccxStatusFilter, limit: 500,
	}).then((data) => {
		ccxRows = (data?.rows || []).slice();
		ccxTotal = data?.total || ccxRows.length;
		ccxByStatus = data?.by_status || {};
		ccxByType = data?.by_type || {};
		ccxSyncCount();
		$body.find('#tm-ccx-tbody').html(
			ccxRows.map(ccxRowHtml).join('')
			|| `<tr><td colspan="9" class="text-muted text-center py-3">
				No ${esc(ccxType.toLowerCase())} requests.</td></tr>`);
	});

	// Dipanggil shell handle_route() untuk kata kunci 'cancellation-requests'.
	async function load_cancellation_requests() {
		$body.html(loading());
		await webFmtLoad();

		ccxType = 'Booking';
		ccxStatusFilter = '';
		const data = await ccx('get_cancellation_requests', {
			request_type: ccxType, limit: 500,
		});
		ccxRows = (data?.rows || []).slice();
		ccxTotal = data?.total || ccxRows.length;
		ccxByStatus = data?.by_status || {};
		ccxByType = data?.by_type || {};

		$body.html(`
			<div class="card my-2">
				<div class="card-header d-flex flex-wrap align-items-center gap-2 pb-0 border-bottom-0">
					<ul class="nav nav-tabs card-header-tabs" role="tablist">
						<li class="nav-item"><button type="button"
							class="nav-link tm-ccx-tab active" data-type="Booking">
							📄 Booking <strong>(${ccxByType.Booking || 0})</strong></button></li>
						<li class="nav-item"><button type="button"
							class="nav-link tm-ccx-tab" data-type="Addon">
							🎁 Addon <strong>(${ccxByType.Addon || 0})</strong></button></li>
					</ul>
					<select id="tm-ccx-status" class="form-control form-control-sm w-auto ml-auto"
						aria-label="Status filter">
						<option value="">All status</option>
						${['Requested', 'Approved', 'Rejected', 'Withdrawn', 'Closed']
							.map((s) => `<option value="${s}">${s}</option>`).join('')}
					</select>
					<span id="tm-ccx-count" class="tblk-count-pill">0</span>
				</div>
				<div class="card-body pt-2">
					${summaryStrip(Object.entries(ccxByStatus)
						.filter(([, n]) => n)
						.map(([st, n]) => ({ label: st, value: n })))}
					<div class="table-responsive">
						<table class="table table-sm table-hover mb-0">
							<thead><tr>
								<th>Request</th><th>Booking No</th><th>Customer</th>
								<th>Type</th><th class="text-right">Addon Value</th>
								<th>Reason</th><th>Requested</th><th>Status</th>
								<th>Decision</th>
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
		ccxSyncCount();
		// Baris pertama tab aktif — render terus.
		$body.find('#tm-ccx-tbody').html(
			ccxRows.map(ccxRowHtml).join('')
			|| `<tr><td colspan="9" class="text-muted text-center py-3">
				No ${esc(ccxType.toLowerCase())} requests.</td></tr>`);
	}
