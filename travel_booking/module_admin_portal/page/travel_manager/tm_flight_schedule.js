// travel_booking/module_admin_portal/page/travel_manager/tm_flight_schedule.js
// FLIGHT SCHEDULE — DIREKTORI FLIGHT (route 'flight-schedule')
//
// [v12 Dec 2026] Menu Product Management: direktori SEMUA dokumen Flight
// (jadual penerbangan ikut PNR — doctype Flight, autoname field:pnr).
// Carian SERVER-SIDE (PNR/tajuk/airline/lapangan terbang), penapis status
// + airline, strip ringkasan agregat ikut status, kolum muatan tempat
// duduk (seats_occupied/max_seat) & bilangan reservation.
// Klik baris → dialog maklumat flight + pautan ke direktori reservations
// ber-tapis flight (rsvPreflightFlight kongsi scope page — tm_reservations).
//
// Di-include ke dalam scope IIFE page oleh render_include (concatenation)
// — kongsi closure $body/breadcrumb/esc/badge/C/tmDataTable/summaryStrip/
// webFmtLoad/webFmtDate dengan fail seksyen lain. Backend: flight_admin
// (gateway `fga` kongsi tm_shared).
//
// Susun atur = SENARAI RUJUKAN (tm_addon_booking.js): tajuk + pill →
// strip ringkasan → toolbar → kad telefon / jadual ≥992px → pager.

	/* ══════════════════════════════════════════════════════════════════════
	   SEKSYEN: FLIGHT SCHEDULE — DIREKTORI (tm_flight_schedule.js)
	   ══════════════════════════════════════════════════════════════════════ */

	// ── Keadaan seksyen ──
	let fltRows = [];
	let fltTotal = 0;
	let fltByStatus = {};
	let fltAirlines = [];
	let fltDt = null;
	let fltStatus = '';   // penapis status aktif (select toolbar)
	let fltAirline = '';  // penapis airline aktif (select toolbar)

	// Tona badge status Flight (Open/Full/Closed/Completed).
	const FLT_STATUS_COLORS = {
		'Open': C.green, 'Full': C.orange, 'Closed': C.gray,
		'Completed': C.blue,
	};
	const fltBadge = (label) => (label && FLT_STATUS_COLORS[label])
		? badge(label, FLT_STATUS_COLORS[label])
		: (label ? `<span class="text-muted">${esc(label)}</span>` : '<span class="text-muted">—</span>');

	const fltSyncCount = () => $body.find('#tm-flt-count')
		.text(countPillText(fltRows.length, fltTotal));

	// ── Strip ringkasan — agregat server (by_status) + muatan ──
	const fltSummaryHtml = () => {
		const seats = fltRows.reduce((s, r) => s + (r.seats_occupied || 0), 0);
		const resv = fltRows.reduce((s, r) => s + (r.reservation_count || 0), 0);
		return summaryStrip([
			{ label: 'Flight', value: fltTotal ? `${fltRows.length} / ${fltTotal}` : fltRows.length },
			...Object.entries(fltByStatus)
				.filter(([, n]) => n)
				.map(([st, n]) => ({ label: st, value: n })),
			{ label: 'Seats Occupied (list)', value: fmtNum(seats) },
			{ label: 'Reservations (list)', value: fmtNum(resv) },
		]);
	};

	// ── Baris jadual ──
	const fltRowHtml = (r) => `
		<tr class="tm-flt-row" data-flight="${esc(r.name)}">
			<td>
				<div class="font-weight-bold">${esc(r.name)}</div>
				<div class="text-muted text-small">${esc(r.flight_title || '')}</div>
			</td>
			<td>${esc(r.airline_name || r.airline || '—')}</td>
			<td class="text-nowrap">
				${esc(r.home_airport || '—')} <span class="text-muted">→</span>
				${esc(r.destination_airport || '—')}
			</td>
			<td class="text-nowrap">${esc(webFmtDate(r.departure_date))}</td>
			<td class="text-nowrap">${esc(r.arrival_date ? webFmtDate(r.arrival_date) : '—')}</td>
			<td>${esc(r.ticket_type || '—')}</td>
			<td class="text-center text-nowrap">
				${r.max_seat ? `${r.seats_occupied || 0} / ${r.max_seat}` : '—'}
			</td>
			<td class="text-center">
				<a href="javascript:void(0)" class="tm-flt-resv font-weight-bold"
					title="Open reservations filtered by this flight">${r.reservation_count || 0}</a>
			</td>
			<td>${fltBadge(r.status)}</td>
		</tr>`;

	// Muat semula senarai (carian/penapis di SERVER — debounce tmDataTable).
	const fltFetch = (q) => fga('get_flights', {
		search: (q || '').trim(),
		status: fltStatus,
		airline: fltAirline,
		limit: 500,
	}).then((data) => {
		fltRows = (data?.rows || []).slice();
		fltTotal = data?.total || fltRows.length;
		fltByStatus = data?.by_status || {};
		if (!q) fltAirlines = data?.airlines || [];
		fltSyncCount();
		return fltRows;
	});

	// Dialog maklumat flight (baris klik) — ringkasan + deep-link.
	const fltInfoDialog = (name) => {
		const r = fltRows.find((x) => x.name === name);
		if (!r) return;
		const d = new frappe.ui.Dialog({
			title: '✈️ ' + name,
			size: 'small',
		});
		// Frappe v17: isi terus d.$body (lihat komen di tm_sales_team.js).
		d.$body.html(`
			${infoGrid('tm-flt-info', `
				${field('Title', esc(r.flight_title || '—'), 'col-12 col-md-6')}
				${field('Airline', esc(r.airline_name || r.airline || '—'), 'col-12 col-md-6')}
				${field('Route', esc((r.home_airport || '—') + ' → ' + (r.destination_airport || '—')), 'col-12 col-md-6')}
				${field('Class', esc(r.flight_class || '—'), 'col-12 col-md-6')}
				${field('Departure', esc(webFmtDate(r.departure_date)), 'col-12 col-md-6')}
				${field('Arrival', esc(r.arrival_date ? webFmtDate(r.arrival_date) : '—'), 'col-12 col-md-6')}
				${field('Type', esc(r.ticket_type || '—'), 'col-12 col-md-6')}
				${field('Seats', r.max_seat ? `${r.seats_occupied || 0} / ${r.max_seat}` : '—', 'col-12 col-md-6')}
				${field('Status', fltBadge(r.status), 'col-12')}
			`)}
		`);
		d.set_primary_action(__('View Reservations'), () => {
			d.hide();
			// Tapis direktori reservations ikut flight (kongsi scope).
			rsvPreflightFlight = name;
			frappe.set_route('travel-manager', 'reservations');
		});
		d.show();
	};

	// Handler delegated — SEKALI sahaja (corak tm_addon_booking).
	$body.on('click', '.tm-flt-row', function () {
		fltInfoDialog($(this).data('flight'));
	});
	$body.on('click', '.tm-flt-resv', function (e) {
		e.stopPropagation();
		rsvPreflightFlight = $(this).closest('[data-flight]').data('flight');
		frappe.set_route('travel-manager', 'reservations');
	});

	// Dipanggil shell handle_route() untuk kata kunci 'flight-schedule'.
	async function load_flight_schedule() {
		$body.html(loading());
		await webFmtLoad();

		fltStatus = '';
		fltAirline = '';
		await fltFetch();
		fltDt = null;

		$body.html(`<div id="tm-flt-dt"></div>`);

		fltDt = tmDataTable('#tm-flt-dt', fltRows, {
			title: '✈️ Flight Schedule',
			countId: 'tm-flt-count',
			summary: fltSummaryHtml,
			pageSize: 25,
			pageSizeOptions: [10, 25, 50, 100],
			headers: [
				'PNR', 'Airline', 'Route', 'Departure', 'Arrival',
				'Type', { text: 'Seats', cls: 'text-center' },
				{ text: 'Resv', cls: 'text-center' }, 'Status',
			],
			rowHtml: fltRowHtml,
			serverSearch: (q) => fltFetch(q),
			persistKey: 'tm-flt-cols',
			searchPlaceholder: 'Search PNR / title / airline / airport…',
			emptyMsg: 'No flights found.',
			filters: [
				{ key: 'status', label: 'All status', of: (r) => r.status || '' },
				{ key: 'airline', label: 'All airlines', of: (r) => r.airline_name || r.airline || '' },
			],
			sortable: [
				{ key: 'pnr', val: (r) => (r.name || '').toLowerCase() },
				{ key: 'airline', val: (r) => (r.airline_name || r.airline || '').toLowerCase() },
				{ key: 'route', val: (r) => (r.home_airport || '') + (r.destination_airport || '') },
				{ key: 'dep', val: (r) => r.departure_date || '' },
				{ key: 'arr', val: (r) => r.arrival_date || '' },
				{ key: 'type', val: (r) => r.ticket_type || '' },
				{ key: 'seats', val: (r) => r.seats_occupied || 0 },
				{ key: 'resv', val: (r) => r.reservation_count || 0 },
				{ key: 'status', val: (r) => r.status || '' },
			],
		});
		fltSyncCount();
	}
