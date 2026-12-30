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
// [v18 Dec 2026] CRUD PENUH (arahan pemilik): + New Crew, klik baris →
// dialog suntingan in-page (nama/status/grade/posisi/jabatan/kontak/
// nota — medan `user` Link kekal di borang doctype) dan 🗑 Delete
// (manager sahaja; slot berpaut menyekat di server). Backend:
// resources_management.api.resources_api create_crew / save_crew /
// delete_crew (gateway `res` kongsi tm_shared).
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

	// Kebenaran (selari gate server resources_api.py) — tulis master
	// crew = Manager/Operator (DocPerm Crew: Operator ada create);
	// padam = Manager sahaja (DocPerm: Operator tiada delete).
	let crewCanWrite = () => frappe.user.has_role('Tour Manager')
		|| frappe.user.has_role('System Manager')
		|| frappe.user.has_role('Tour Operator');
	let crewCanDelete = () => frappe.user.has_role('Tour Manager')
		|| frappe.user.has_role('System Manager');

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
		{ label: 'Upcoming Slots (list)',
			value: fmtNum(crewRows.reduce((s, r) => s + (r.upcoming_slots || 0), 0)) },
	]);

	const crewRowHtml = (r) => `
		<tr class="tm-crew-row pointer" data-name="${esc(r.name)}"
			title="Click → crew detail dialog">
			<td>
				<div class="font-weight-bold">${esc(r.crew_name || r.name)}</div>
				<div class="text-muted text-small">${esc(r.email || '')}</div>
			</td>
			<td>${esc(r.grade || '—')}</td>
			<td>${esc(r.role_position || '—')}</td>
			<td>${esc(r.department || '—')}</td>
			<td>${r.user ? esc(r.user) : '<span class="text-muted">no account</span>'}</td>
			<td class="text-center">${r.slot_count || 0}</td>
			<td class="text-center">
				<strong class="${(r.upcoming_slots || 0) > 0 ? 'text-ink-green-7' : 'text-muted'}">
					${r.upcoming_slots || 0}</strong>
			</td>
			<td>${crewBadge(r.status)}</td>
		</tr>`;

	// ── MEDAN DIALOG KONGSI (create + edit) — pilihan Select = opsyen
	// doctype Crew (validasi sama di server). Akaun User (Link) diurus
	// borang doctype standard — Link field mencetus 403 DocPerm utk role
	// custom (corak komen customer_groups tm_customer.js).
	const CREW_SELECTS = {
		status: ['Active', 'Inactive', 'On Leave'],
		grade: ['Captain', 'Co-Captain'],
		role_position: ['Tour Leader', 'Chief Journey', 'Driver', 'Guide',
			'Staff', 'Other'],
		department: ['Operations', 'Transport', 'Hospitality'],
	};

	const crew_dialog_fields = (r) => {
		r = r || {};
		const val = (k) => r[k] != null ? r[k] : '';
		// Select berpilihan KOSONG diawali '' — jika tidak, fallback
		// <select> browser memaparkan/menghantar opsyen pertama (cth.
		// 'Captain') tanpa disengajakan pengguna.
		const opt = (key) => [''].concat(CREW_SELECTS[key]).join('\n');
		return [
			{ fieldname: 'crew_name', fieldtype: 'Data', label: 'Full Name',
				reqd: 1, default: val('crew_name') },
			{ fieldname: 'cb0', fieldtype: 'Column Break' },
			{ fieldname: 'status', fieldtype: 'Select', label: 'Status',
				options: CREW_SELECTS.status.join('\n'), default: val('status') || 'Active' },
			{ fieldname: 'sec1', fieldtype: 'Section Break', label: 'Work Information' },
			{ fieldname: 'grade', fieldtype: 'Select', label: 'Grade',
				options: opt('grade'), default: val('grade') },
			{ fieldname: 'role_position', fieldtype: 'Select', label: 'Role / Position',
				options: opt('role_position'), default: val('role_position') },
			{ fieldname: 'department', fieldtype: 'Select', label: 'Department',
				options: opt('department'), default: val('department') },
			{ fieldname: 'cb1', fieldtype: 'Column Break' },
			{ fieldname: 'email', fieldtype: 'Data', label: 'Email',
				options: 'Email', default: val('email') },
			// DATA (bukan fieldtype Phone): race frappe v17 ControlPhone —
			// Dialog.make → refresh → set_default_country berjalan sebelum
			// country_code_picker siap bila cache localStorage warm →
			// TypeError, dialog gagal dibuka.
			{ fieldname: 'phone', fieldtype: 'Data', label: 'Phone',
				options: 'Phone', default: val('phone') },
			{ fieldname: 'sec2', fieldtype: 'Section Break', label: 'Additional Notes' },
			{ fieldname: 'notes', fieldtype: 'Small Text', label: 'Notes',
				default: val('notes') },
		];
	};

	// ── DIALOG CIPTA CREW — doc.insert penuh di server; selepas cipta →
	// senarai di-reload (baris baharu muncul mengikut susunan nama).
	function crew_create_dialog() {
		const d = new frappe.ui.Dialog({
			title: '＋ New Crew',
			fields: crew_dialog_fields(null),
			primary_action_label: '＋ Create Crew',
			primary_action: (values) => {
				const $btn = d.get_primary_btn().prop('disabled', true);
				res('create_crew', { values })
					.then(() => {
						d.hide();
						frappe.show_alert({
							message: `Crew created: ${values.crew_name}`,
							indicator: 'green' });
						load_crew_directory();
					})
					.catch(() => $btn.prop('disabled', false));
			},
		});
		d.show();
	}

	// ── DIALOG DETAIL + SUNTINGAN CREW (corak b2bDetailDialog):
	// ringkasan slot + medan suntingan; butang 🗑 Delete dilampir pada
	// footer dialog (manager sahaja — gate sebenar di server; slot
	// berpaut MENYEKAT padaman dan kekal di /app/travel-resources).
	const crew_edit_dialog = (name) => {
		const r = crewRows.find((x) => x.name === name);
		if (!r) return;
		const editable = crewCanWrite();
		const d = new frappe.ui.Dialog({
			title: '👷 ' + (r.crew_name || name),
			size: 'small',
			fields: crew_dialog_fields(r),
			primary_action_label: editable ? '💾 Save' : null,
			primary_action: editable ? (values) => {
				const $btn = d.get_primary_btn().prop('disabled', true);
				res('save_crew', { name, values })
					.then(() => {
						d.hide();
						frappe.show_alert({ message: 'Crew updated.',
							indicator: 'green' });
						load_crew_directory();
					})
					.catch(() => $btn.prop('disabled', false));
			} : null,
		});
		// Frappe v17: isi terus d.$body — banner slot di atas medan.
		d.$body.prepend(`
			${infoGrid('tm-crew-info', `
				${field('Lifetime Slots', fmtNum(r.slot_count || 0), 'col-6')}
				${field('Upcoming Slots', fmtNum(r.upcoming_slots || 0), 'col-6')}
			`)}
			${r.user ? `<div class="text-muted text-small mb-2">Account:
				<span class="text-monospace">${esc(r.user)}</span> — managed in
				the standard doctype form.</div>` : ''}
			${editable ? '' : '<div class="text-muted text-small mb-2">'
				+ 'Read-only — Tour Manager / Operator can edit.</div>'}
		`);
		if (editable && crewCanDelete()) {
			d.show();
			// Slot planning kekal di halaman /app/travel-resources (dua
			// permukaan berbeza) — deep-link dari dialog.
			const $footer = d.$wrapper.find('.modal-footer');
			const $slots = $(`<button type="button" class="btn btn-default"
				title="Open crew slot & Gantt planning">🗓️ Slots</button>`);
			$slots.on('click', () => {
				d.hide();
				frappe.set_route('travel-resources');
			});
			const $del = $(`<button type="button" class="btn btn-default">🗑
				${esc(__('Delete'))}</button>`);
			$del.on('click', () => {
				frappe.confirm(__('Permanently delete this crew member? '
					+ 'Linked crew slot allocations block deletion — remove '
					+ 'them first (/app/travel-resources).'), async () => {
					try {
						await res('delete_crew', { name });
						frappe.show_alert({ message: 'Crew deleted.',
							indicator: 'green' });
						d.hide();
						load_crew_directory();
					} catch (e) { /* frappe already shows it */ }
				});
			});
			$footer.prepend($slots, $del);
		} else {
			d.show();
		}
	};

	// Handler delegated — SEKALI sahaja (baris dirender semula oleh
	// pagination/sort/search/column-toggle tmDataTable).
	$body.on('click', '.tm-crew-row', function () {
		crew_edit_dialog($(this).data('name'));
	});
	// Butang + New Crew — delegasi pada $body (kekal hidup merentas
	// render senarai).
	$body.on('click', '#tm-crew-new', () => crew_create_dialog());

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
			actions: `${crewCanWrite() ? `<button type="button"
					id="tm-crew-new" class="btn btn-default btn-sm">+ New Crew</button> ` : ''}
				<button type="button" id="tm-crew-slots"
					class="btn btn-xs btn-default"
					title="Open crew slot & Gantt planning (existing page)">
					🗓️ Slot & Gantt (/app/travel-resources)</button>`,
			pageSize: 25,
			pageSizeOptions: [10, 25, 50, 100],
			headers: [
				'Crew', 'Grade', 'Position', 'Department', 'User Account',
				{ text: 'Total Slots', cls: 'text-center' },
				{ text: 'Upcoming', cls: 'text-center' }, 'Status',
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
			searchPlaceholder: 'Search crew / email / department…',
			emptyMsg: 'No crew found.',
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
