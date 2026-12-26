// travel_booking/module_admin_portal/page/travel_manager/tm_crew.js
// CREW — DIREKTORI ORANG (route 'crew')
//
// [v12 Dec 2026] Menu Individuals: direktori SEMUA doctype Crew (orang —
// captain/guide/driver/staff). Carian server-side (nama/emel/jabatan),
// penapis status/grade/posisi, strip ringkasan; setiap baris dibawa
// bilangan slot seumur hidup + slot akan datang (Crew Allocation).
// PERANCANGAN slot/Gantt kekal di halaman /app/travel-resources — butang
// baris "Slots" menghala ke sana (dua permukaan berbeza).
//
// Di-include ke dalam scope IIFE page oleh render_include (concatenation)
// — kongsi closure dengan fail seksyen lain. Backend:
// resources_management.api.resources_api.get_crew_directory (gateway
// `res` kongsi tm_shared).
//
// Susun atur = SENARAI RUJUKAN (tm_addon_booking.js).

	/* ══════════════════════════════════════════════════════════════════════
	   SEKSYEN: CREW DIREKTORI (tm_crew.js)
	   ══════════════════════════════════════════════════════════════════════ */

	// ── Keadaan seksyen ──
	let crewRows = [], crewTotal = 0, crewByStatus = {};

	const CREW_STATUS_COLORS = {
		'Active': C.green, 'Inactive': C.gray, 'On Leave': C.orange,
	};
	const crewBadge = (label) => (label && CREW_STATUS_COLORS[label])
		? badge(label, CREW_STATUS_COLORS[label])
		: (label ? `<span class="text-muted">${esc(label)}</span>` : '<span class="text-muted">—</span>');

	const crewSyncCount = () => $body.find('#tm-crew-count')
		.text(countPillText(crewRows.length, crewTotal));

	const crewSummaryHtml = () => summaryStrip([
		{ label: 'Crew',
			value: crewTotal ? `${crewRows.length} / ${crewTotal}` : crewRows.length },
		...Object.entries(crewByStatus).filter(([, n]) => n)
			.map(([st, n]) => ({ label: st, value: n })),
		{ label: 'Slot akan datang (senarai)',
			value: fmtNum(crewRows.reduce((s, r) => s + (r.upcoming_slots || 0), 0)) },
	]);

	const crewRowHtml = (r) => `
		<tr class="tm-crew-row">
			<td>
				<div class="font-weight-bold">${esc(r.crew_name || r.name)}</div>
				<div class="text-muted text-small">${esc(r.email || '')}</div>
			</td>
			<td>${esc(r.grade || '—')}</td>
			<td>${esc(r.role_position || '—')}</td>
			<td>${esc(r.department || '—')}</td>
			<td>${r.user ? esc(r.user) : '<span class="text-muted">tiada akaun</span>'}</td>
			<td class="text-center">${r.slot_count || 0}</td>
			<td class="text-center">
				<strong class="${(r.upcoming_slots || 0) > 0 ? 'text-ink-green-7' : 'text-muted'}">
					${r.upcoming_slots || 0}</strong>
			</td>
			<td>${crewBadge(r.status)}</td>
		</tr>`;

	// Dipanggil shell handle_route() untuk kata kunci 'crew'.
	async function load_crew_directory() {
		$body.html(loading());
		await webFmtLoad();

		const data = await res('get_crew_directory', { limit: 500 });
		crewRows = (data?.rows || []).slice();
		crewTotal = data?.total || crewRows.length;
		crewByStatus = data?.by_status || {};
		crewSyncCount();

		$body.html(`<div id="tm-crew-dt"></div>`);

		tmDataTable('#tm-crew-dt', crewRows, {
			title: '👷 Crew',
			countId: 'tm-crew-count',
			summary: crewSummaryHtml,
			actions: `<button type="button" id="tm-crew-slots"
				class="btn btn-xs btn-default"
				title="Buka perancangan slot & Gantt crew (halaman sedia ada)">
				🗓️ Slot & Gantt (/app/travel-resources)</button>`,
			pageSize: 25,
			pageSizeOptions: [10, 25, 50, 100],
			headers: [
				'Crew', 'Grade', 'Posisi', 'Jabatan', 'Akaun User',
				{ text: 'Jumlah Slot', cls: 'text-center' },
				{ text: 'Akan Datang', cls: 'text-center' }, 'Status',
			],
			rowHtml: crewRowHtml,
			serverSearch: (q) => res('get_crew_directory', {
				search: (q || '').trim(), limit: 500,
			}).then((r2) => {
				crewRows = (r2?.rows || []).slice();
				crewTotal = r2?.total || crewRows.length;
				crewSyncCount();
				return crewRows;
			}),
			persistKey: 'tm-crew-cols',
			searchPlaceholder: 'Search crew / emel / jabatan…',
			emptyMsg: 'Tiada crew dijumpai.',
			filters: [
				{ key: 'status', label: 'All status', of: (r) => r.status || '' },
				{ key: 'grade', label: 'All grades', of: (r) => r.grade || '' },
				{ key: 'role', label: 'All positions', of: (r) => r.role_position || '' },
			],
			sortable: [
				{ key: 'crew', val: (r) => (r.crew_name || r.name || '').toLowerCase() },
				{ key: 'grade', val: (r) => r.grade || '' },
				{ key: 'role', val: (r) => r.role_position || '' },
				{ key: 'dept', val: (r) => r.department || '' },
				{ key: 'slots', val: (r) => r.slot_count || 0 },
				{ key: 'up', val: (r) => r.upcoming_slots || 0 },
				{ key: 'status', val: (r) => r.status || '' },
			],
		});
		$body.find('#tm-crew-slots').on('click', () => {
			frappe.set_route('travel-resources');
		});
		crewSyncCount();
	}
