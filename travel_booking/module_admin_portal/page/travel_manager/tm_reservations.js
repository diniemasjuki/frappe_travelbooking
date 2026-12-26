// travel_booking/module_admin_portal/page/travel_manager/tm_reservations.js
// ALL BOOKING RESERVATIONS + ALL ADDON RESERVATION (route 'reservations'
// dan 'addon-reservations')
//
// [v12 Dec 2026] Menu Booking Management:
//   • 'reservations' — direktori SEMUA Booking Reservation (satu baris
//     setiap pencarters/traveller atas booking): carian server-side
//     (reservation/booking/traveller/guest_label), penapis status + flight
//     (masuk dari direktori Flight Schedule melalui rsvPreflightFlight),
//     strip ringkasan agregat ikut status.
//   • 'addon-reservations' — direktori SEMUA Booking Addon Item (baris
//     tempahan addon aras-booking/reservation — tiada doctype berasingan;
//     "reservation addon" = baris ini di bawah order Booking Addon):
//     carian server-side, penapis status baris + status order, nilai.
//
// Baris deep-link → Booking Order view (booking/<BK>) & halaman tarikh.
// Di-include ke dalam scope IIFE page oleh render_include (concatenation)
// — kongsi closure dengan fail seksyen lain. Backend: reservation_admin
// (gateway `rsv` kongsi tm_shared).
//
// Susun atur = SENARAI RUJUKAN (tm_addon_booking.js).

	/* ══════════════════════════════════════════════════════════════════════
	   SEKSYEN: RESERVATIONS + ADDON RESERVATIONS (tm_reservations.js)
	   ══════════════════════════════════════════════════════════════════════ */

	// ── Keadaan kongsi: tapisan flight masuk daripada Flight Schedule ──
	let rsvPreflightFlight = '';

	// ── ALL BOOKING RESERVATIONS ──
	const RSV_STATUS_COLORS = {
		'Waiting Document': C.orange, 'Document Completed': C.blue,
		'Document Expired': C.red, 'Preparation Completed': C.blue,
		'Trip On Progress': C.green, 'Completed': C.green,
		'Cancelled': C.red,
	};
	const rsvBadge = (label) => (label && RSV_STATUS_COLORS[label])
		? badge(label, RSV_STATUS_COLORS[label])
		: (label ? `<span class="text-muted">${esc(label)}</span>` : '<span class="text-muted">—</span>');

	let rsvRows = [], rsvTotal = 0, rsvByStatus = {};
	const rsvSyncCount = () => $body.find('#tm-rsv-count')
		.text(countPillText(rsvRows.length, rsvTotal));

	const rsvSummaryHtml = () => summaryStrip([
		{ label: 'Reservation',
			value: rsvTotal ? `${rsvRows.length} / ${rsvTotal}` : rsvRows.length },
		...Object.entries(rsvByStatus).filter(([, n]) => n)
			.map(([st, n]) => ({ label: st, value: n })),
		...(rsvPreflightFlight
			? [{ label: 'Tapisan Flight', value: esc(rsvPreflightFlight),
				tone: C.blue }] : []),
	]);

	const rsvRowHtml = (r) => `
		<tr class="tm-rsv-row" data-bk="${esc(r.booking || '')}"
			data-date="${esc(r.travel_date || '')}"
			title="Booking No → buka Booking Info">
			<td>
				<div class="font-weight-bold">${esc(r.name)}</div>
				<div class="text-muted text-small">${esc(r.guest_label || '')}</div>
			</td>
			<td>
				<a href="javascript:void(0)" class="tm-rsv-bklink font-weight-bold"
					title="Buka Booking Info (L3)">${esc(r.booking_number || r.booking || '—')}</a>
			</td>
			<td>
				<div>${esc(r.traveller_name || '—')}</div>
				<div class="text-muted text-small">${esc(r.pax_type || '')}</div>
			</td>
			<td>${esc(r.room_category || '—')}
				${r.stateroom_no ? `<div class="text-muted text-small">${esc(r.stateroom_no)}</div>` : ''}</td>
			<td>${esc(r.flight || '—')}
				${r.flight_title ? `<div class="text-muted text-small">${esc(r.flight_title)}</div>` : ''}</td>
			<td class="text-nowrap">${esc(r.travel_date || '—')}</td>
			<td class="text-nowrap">${esc(r.trip_cruise_schedule || '—')}</td>
			<td>${rsvBadge(r.status)}</td>
		</tr>`;

	// Handler delegated — SEKALI sahaja (kongsi kedua-dua direktori).
	$body.on('click', '.tm-rsv-bklink', function (e) {
		e.stopPropagation();
		const bk = $(this).closest('[data-bk]').data('bk');
		if (bk) frappe.set_route('travel-manager', 'booking', bk);
	});

	async function load_reservations() {
		$body.html(loading());
		await webFmtLoad();

		const data = await rsv('get_reservations', {
			flight: rsvPreflightFlight, limit: 500,
		});
		rsvRows = (data?.rows || []).slice();
		rsvTotal = data?.total || rsvRows.length;
		rsvByStatus = data?.by_status || {};
		rsvSyncCount();

		$body.html(`<div id="tm-rsv-dt"></div>`);

		tmDataTable('#tm-rsv-dt', rsvRows, {
			title: '🎫 All Booking Reservations',
			countId: 'tm-rsv-count',
			summary: rsvSummaryHtml,
			pageSize: 25,
			pageSizeOptions: [10, 25, 50, 100],
			headers: [
				'Reservation', 'Booking No', 'Traveller', 'Room / Stateroom',
				'Flight', 'Travel Date', 'Cruise Schedule', 'Status',
			],
			rowHtml: rsvRowHtml,
			serverSearch: (q) => rsv('get_reservations', {
				search: (q || '').trim(),
				flight: rsvPreflightFlight, limit: 500,
			}).then((res) => {
				rsvRows = (res?.rows || []).slice();
				rsvTotal = res?.total || rsvRows.length;
				rsvSyncCount();
				return rsvRows;
			}),
			persistKey: 'tm-rsv-cols',
			searchPlaceholder: 'Search reservation / booking / traveller…',
			emptyMsg: 'Tiada reservation dijumpai.',
			filters: [
				{ key: 'status', label: 'All status', of: (r) => r.status || '' },
				{ key: 'flight', label: 'All flights', of: (r) => r.flight || '' },
				{ key: 'travel_date', label: 'All travel dates', of: (r) => r.travel_date || '' },
			],
			sortable: [
				{ key: 'res', val: (r) => (r.name || '').toLowerCase() },
				{ key: 'bkno', val: (r) => (r.booking_number || r.booking || '').toLowerCase() },
				{ key: 'trav', val: (r) => (r.traveller_name || '').toLowerCase() },
				{ key: 'room', val: (r) => r.room_category || '' },
				{ key: 'flight', val: (r) => r.flight || '' },
				{ key: 'date', val: (r) => r.travel_date || '' },
				{ key: 'sched', val: (r) => r.trip_cruise_schedule || '' },
				{ key: 'status', val: (r) => r.status || '' },
			],
		});
		// Tapisan flight sekali guna (masuk dari Flight Schedule) —
		// kosongkan selepas dipaparkan supaya lawatan seterusnya semua.
		if (rsvPreflightFlight) {
			$body.find('#tm-rsv-count').attr('title',
				'Ditapis ikut flight ' + rsvPreflightFlight);
			rsvPreflightFlight = '';
		}
	}

	// ── ALL ADDON RESERVATION (baris Booking Addon Item) ──
	const ARSV_STATUS_COLORS = {
		'Pending': C.orange, 'Confirmed': C.green, 'Cancelled': C.red,
	};
	const ARSV_PAY_COLORS = {
		'Pending': C.orange, 'Partially Paid': C.blue, 'Paid': C.green,
	};
	const arsvBadge = (label, colors) => (label && colors[label])
		? badge(label, colors[label])
		: (label ? `<span class="text-muted">${esc(label)}</span>` : '<span class="text-muted">—</span>');

	let arsvRows = [], arsvTotal = 0, arsvByStatus = {};
	const arsvSyncCount = () => $body.find('#tm-arsv-count')
		.text(countPillText(arsvRows.length, arsvTotal));

	const arsvSummaryHtml = () => {
		const perCur = {};
		arsvRows.forEach((r) => {
			const cur = r.currency || 'MYR';
			perCur[cur] = (perCur[cur] || 0) + (r.amount || 0);
		});
		return summaryStrip([
			{ label: 'Baris',
				value: arsvTotal ? `${arsvRows.length} / ${arsvTotal}` : arsvRows.length },
			...Object.entries(perCur).map(([cur, amt]) => ({
				label: `Nilai ${cur}`, value: fmtNum(amt) })),
			...Object.entries(arsvByStatus).filter(([, n]) => n)
				.map(([st, n]) => ({ label: st, value: n })),
		]);
	};

	const arsvRowHtml = (r) => `
		<tr class="tm-arsv-row" data-bk="${esc(r.booking || '')}"
			title="Booking No → buka Booking Info">
			<td>
				<div class="font-weight-bold">${esc(r.name)}</div>
				<div class="text-muted text-small">${esc(r.scope || '')}</div>
			</td>
			<td>
				<a href="javascript:void(0)" class="tm-rsv-bklink font-weight-bold"
					title="Buka Booking Info (L3)">${esc(r.booking_number || r.booking || '—')}</a>
				<div class="text-muted text-small">${esc(r.addon_order || '')}</div>
			</td>
			<td>
				<div>${esc(r.addon_title || r.addon || '—')}</div>
				<div class="text-muted text-small">${esc(r.traveller_name || '')}</div>
			</td>
			<td class="text-center">${r.qty || 0}</td>
			<td class="text-right text-nowrap">
				<strong>${esc(r.currency || '')} ${fmtNum(r.amount)}</strong>
			</td>
			<td>${arsvBadge(r.item_status, ARSV_STATUS_COLORS)}</td>
			<td>
				${arsvBadge(r.order_status, ARSV_STATUS_COLORS)}
				<div class="text-muted text-small">${esc(r.payment_status || '')}</div>
			</td>
			<td class="text-nowrap">${esc(r.travel_date || '—')}</td>
			<td class="text-nowrap">${esc(r.departure_date ? webFmtDate(r.departure_date) : '—')}</td>
		</tr>`;

	async function load_addon_reservations() {
		$body.html(loading());
		await webFmtLoad();

		const data = await rsv('get_addon_reservations', { limit: 500 });
		arsvRows = (data?.rows || []).slice();
		arsvTotal = data?.total || arsvRows.length;
		arsvByStatus = data?.by_status || {};
		arsvSyncCount();

		$body.html(`<div id="tm-arsv-dt"></div>`);

		tmDataTable('#tm-arsv-dt', arsvRows, {
			title: '🎟️ All Addon Reservation',
			countId: 'tm-arsv-count',
			summary: arsvSummaryHtml,
			pageSize: 25,
			pageSizeOptions: [10, 25, 50, 100],
			headers: [
				'Baris', 'Booking / Order', 'Addon / Traveller',
				{ text: 'Qty', cls: 'text-center' },
				{ text: 'Nilai', cls: 'text-right' },
				'Status Baris', 'Status Order', 'Travel Date', 'Berangkat',
			],
			rowHtml: arsvRowHtml,
			serverSearch: (q) => rsv('get_addon_reservations', {
				search: (q || '').trim(), limit: 500,
			}).then((res) => {
				arsvRows = (res?.rows || []).slice();
				arsvTotal = res?.total || arsvRows.length;
				arsvSyncCount();
				return arsvRows;
			}),
			persistKey: 'tm-arsv-cols',
			searchPlaceholder: 'Search baris / booking / addon / traveller…',
			emptyMsg: 'Tiada tempahan addon dijumpai.',
			filters: [
				{ key: 'item', label: 'All line status', of: (r) => r.item_status || '' },
				{ key: 'order', label: 'All order status', of: (r) => r.order_status || '' },
				{ key: 'addon', label: 'All addons', of: (r) => r.addon_title || r.addon || '' },
			],
			sortable: [
				{ key: 'line', val: (r) => (r.name || '').toLowerCase() },
				{ key: 'bkno', val: (r) => (r.booking_number || r.booking || '').toLowerCase() },
				{ key: 'addon', val: (r) => (r.addon_title || r.addon || '').toLowerCase() },
				{ key: 'qty', val: (r) => r.qty || 0 },
				{ key: 'amount', val: (r) => r.amount || 0 },
				{ key: 'item', val: (r) => r.item_status || '' },
				{ key: 'order', val: (r) => r.order_status || '' },
				{ key: 'date', val: (r) => r.travel_date || '' },
				{ key: 'dep', val: (r) => r.departure_date || '' },
			],
		});
		arsvSyncCount();
	}
