// travel_booking/module_admin_portal/page/travel_manager/tm_booking_timeline.js
// BOOKING DASHBOARD TIMELINE (route 'booking-timeline')
//
// [v12 Dec 2026] Menu Booking Management item pertama: papan pemuka
// booking — kad KPI (rev/bookings/pax/tunggakan daripada
// dashboard_reports.get_kpi_data), chip status booking (get_bookings_
// by_status — klik → senarai All Booking ber-tapis status), TIMELINE
// keberangkatan akan datang (get_upcoming_departures — garis masa menegak
// ikut tarikh, baris → Booking Order view) + recent bookings
// (get_recent_bookings).
//
// Monitor penuh harian (Gantt) kekal di halaman /app/ongoing-today —
// butang "Monitor Penuh" menghala ke sana (dua permukaan berbeza).
//
// Di-include ke dalam scope IIFE page oleh render_include (concatenation)
// — kongsi closure $body/breadcrumb/esc/badge/C/summaryStrip/webFmtDate/
// webFmtLoad dengan fail seksyen lain. Backend: dashboard_reports
// (gateway baru `drp` kongsi tm_shared).

	/* ══════════════════════════════════════════════════════════════════════
	   SEKSYEN: BOOKING DASHBOARD TIMELINE (tm_booking_timeline.js)
	   ══════════════════════════════════════════════════════════════════════ */

	// Tona chip status booking (cermin BKG_COLORS shell/booking list).
	const BTL_STATUS_COLORS = {
		'Pending': C.orange, 'Accepted': C.blue, 'Processing': C.blue,
		'Confirmed': C.green, 'Completed': C.green, 'Cancelled': C.red,
		'Abandoned': C.gray, 'On Hold': C.orange,
	};
	const btlBadge = (label) => (label && BTL_STATUS_COLORS[label])
		? badge(label, BTL_STATUS_COLORS[label])
		: (label ? `<span class="text-muted">${esc(label)}</span>` : '<span class="text-muted">—</span>');

	// Kad KPI — komponen stok .card + utiliti stok (corak kad KPI desk).
	const btlKpiCard = (label, value, sub) => `
		<div class="col-6 col-md-3 my-2">
			<div class="card h-100">
				<div class="card-body py-3">
					<span class="text-muted d-block">${esc(label)}</span>
					<span class="d-block font-weight-bold" style="font-size:1.35rem;line-height:1.25">${value}</span>
					${sub ? `<span class="text-muted text-small">${sub}</span>` : ''}
				</div>
			</div>
		</div>`;

	// Baris timeline keberangkatan — garis masa menegak ringkas (CSS stok:
	// border-left + dot utiliti; tiada CSS custom baharu).
	const btlTimelineRow = (d) => `
		<div class="btl-dep-row d-flex align-items-start gap-3 my-2">
			<div class="text-nowrap text-center" style="min-width:86px">
				<div class="font-weight-bold">${esc(webFmtDate(d.departure_date))}</div>
				<div class="text-muted text-small">${esc(d.days_label || '')}</div>
			</div>
			<div class="border-left pl-3 flex-grow-1">
				<div class="font-weight-bold">${esc(d.trip_name || '—')}</div>
				<div class="text-muted text-small">${esc(d.booking_number || d.booking_name)} · ${fmtNum(d.booked_pax)} pax</div>
			</div>
			<button type="button" class="btn btn-xs btn-default btl-open-bk"
				data-bk="${esc(d.booking_name)}">Buka</button>
		</div>`;

	// Handler delegated — SEKALI sahaja.
	$body.on('click', '.btl-open-bk', function () {
		const bk = $(this).data('bk');
		if (bk) frappe.set_route('travel-manager', 'booking', bk);
	});
	// Chip status → senarai All Booking ber-tapis status (BKL.state ialah
	// initial state komponen TravelBookingBookingList — kunci `status`
	// dibaca filter_args()/load() semasa route 'booking').
	$body.on('click', '.btl-status-chip', function () {
		const st = $(this).data('status');
		if (typeof BKL !== 'undefined' && BKL) {
			BKL.state = { status: st || '' };
		}
		frappe.set_route('travel-manager', 'booking');
	});

	// Dipanggil shell handle_route() untuk kata kunci 'booking-timeline'.
	async function load_booking_timeline() {
		$body.html(loading());
		await webFmtLoad();

		const [kpi, statuses, departures, recent] = await Promise.all([
			drp('get_kpi_data'),
			drp('get_bookings_by_status'),
			drp('get_upcoming_departures', { limit: 12 }),
			drp('get_recent_bookings', { limit: 8 }),
		]);

		const k = kpi || {};
		const revDelta = (k.revenue_change || 0) >= 0 ? '+' : '';
		const bkDelta = (k.booking_change || 0) >= 0 ? '+' : '';
		const today = frappe.datetime.get_today();
		const deps = (departures || []).map((d) => ({
			...d,
			days_label: (() => {
				const diff = frappe.datetime.get_diff(d.departure_date, today);
				if (diff === 0) return 'Hari ini';
				if (diff === 1) return 'Esok';
				return diff > 1 ? `${diff} hari lagi` : `${-diff} hari lepas`;
			})(),
		}));

		$body.html(`
			<div class="my-2">
				<div class="d-flex flex-wrap align-items-center gap-2 mb-2">
					<h3 class="mb-0">📊 Booking Dashboard Timeline</h3>
					<button type="button" id="tm-btl-monitor"
						class="btn btn-xs btn-default ml-auto"
						title="Buka monitor harian penuh (Gantt)">
						🛰️ Monitor Penuh (/app/ongoing-today)
					</button>
				</div>
				<div class="row no-gutters">
					${btlKpiCard('Revenue (30 hari)', money(k.total_revenue),
						`${revDelta}${k.revenue_change ?? 0}% vs tempoh sebelum`)}
					${btlKpiCard('Booking baharu (30 hari)', fmtNum(k.total_bookings),
						`${bkDelta}${k.booking_change ?? 0}% vs tempoh sebelum`)}
					${btlKpiCard('Pax (30 hari)', fmtNum(k.total_travellers),
						`purata ${k.avg_pax_per_booking ?? 0} pax / booking`)}
					${btlKpiCard('Tunggakan aktif', money(k.pending_payments),
						`${k.pending_count ?? 0} booking berbaki`)}
				</div>
			</div>
			<div class="card my-2">
				<div class="card-header d-flex flex-wrap align-items-center">
					<strong>Status Booking (30 hari)</strong>
					<span class="text-muted text-small ml-2">klik chip → senarai ber-tapis</span>
				</div>
				<div class="card-body d-flex flex-wrap gap-2">
					${(statuses || []).map((s) => `
					<button type="button" class="btn btn-xs btn-default btl-status-chip"
						data-status="${esc(s.status)}">
						${btlBadge(s.status)} <strong>${fmtNum(s.count)}</strong>
					</button>`).join('') || '<span class="text-muted">Tiada data.</span>'}
				</div>
			</div>
			<div class="row no-gutters">
				<div class="col-12 col-lg-7 my-2">
					<div class="card h-100">
						<div class="card-header"><strong>🗓️ Keberangkatan Akan Datang</strong></div>
						<div class="card-body">
							${deps.length ? deps.map(btlTimelineRow).join('')
								: '<span class="text-muted">Tiada keberangkatan akan datang.</span>'}
						</div>
					</div>
				</div>
				<div class="col-12 col-lg-5 my-2">
					<div class="card h-100">
						<div class="card-header"><strong>🧾 Booking Terkini</strong></div>
						<div class="card-body">
							${(recent || []).map((b) => `
							<div class="d-flex align-items-center gap-2 my-1">
								<a href="javascript:void(0)" class="btl-open-bk font-weight-bold"
									data-bk="${esc(b.name)}">${esc(b.name)}</a>
								<span class="text-muted text-small text-nowrap">${esc(b.customer_name || '')}</span>
								<span class="ml-auto">${btlBadge(b.status)}</span>
							</div>
							<div class="text-muted text-small mb-1">${esc(b.trip_name || '—')}
								· ${money(b.total_amount)}</div>`).join('')
							|| '<span class="text-muted">Tiada booking.</span>'}
						</div>
					</div>
				</div>
			</div>
		`);

		$body.find('#tm-btl-monitor').on('click', () => {
			frappe.set_route('ongoing-today');
		});
	}
