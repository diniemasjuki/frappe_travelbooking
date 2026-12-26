// travel_booking/booking_manifest/page/aroya_manifest/aroya_manifest.js
//
// MANIFEST AROYA — desk page urus manifest pelayaran Aroya ikut batch.
//
// Corak UI ikut manage_booking_app (make_app_page + controller IIFE):
//   /app/aroya-manifest                — senarai batch + Upload Baru
//   /app/aroya-manifest/batch/<name>   — butiran batch: group delegate,
//     assign/release bilik, auto-assign, update listing, export Excel.
//
// Semua operasi melalui travel_booking.api.aroya_manifest (gate role
// Booking Hub). Susunan tetamu assignment ikut guest_sequence server-side.

frappe.pages['aroya-manifest'].on_page_load = function (wrapper) {
	const page = frappe.ui.make_app_page({
		parent: wrapper,
		title: __('Manifest Aroya'),
		single_column: true,
	});
	window.AroyaManifest.init(page, wrapper);
};

frappe.pages['aroya-manifest'].on_page_show = function () {
	window.AroyaManifest.on_show();
};

(function () {
	const esc = frappe.utils.escape_html;

	const S = {
		batches: [],
		batch: null,   // meta batch semasa
		detail: null,  // payload get_batch semasa
		searchTimer: null,
	};

	// ── API helper ────────────────────────────────
	function call(method, args, opts) {
		return new Promise((resolve, reject) => {
			frappe.call({
				method: 'travel_booking.api.aroya_manifest.' + method,
				args: args || {},
				freeze: (opts && opts.freeze) !== false,
				freeze_message: (opts && opts.freeze_message) || __('Working…'),
				callback: (r) => resolve(r.message || {}),
				error: (r) => reject(r),
			});
		});
	}

// ── Boot ──────────────────────────────────────
window.AroyaManifest = {
	init, on_show, openUploadDialog, openAutoAssignDialog, exportExcel, removeBatch,
};

	function init(page) {
		S.page = page;
		page.main.html(`
			<div class="amf-root">
				<div class="amf-view amf-view-list"></div>
				<div class="amf-view amf-view-detail" style="display:none;"></div>
				<input type="file" class="amf-file-input" accept=".xlsx" style="display:none;">
			</div>`);

		addToolbarButtons(page);
		bindEvents(page);
		route();
	}

	function on_show() {
		route();
	}

	function addToolbarButtons(page) {
		page.set_primary_action(__('Upload New Batch'), () => openUploadDialog());
		page.add_menu_item(__('Export Excel'), () => exportExcel());
		page.add_menu_item(__('Auto-Assign Preview'), () => openAutoAssignDialog());
		page.add_menu_item(__('Remove Batch'), () => removeBatch());
	}

	// ── Router ────────────────────────────────────
	function route() {
		const r = frappe.get_route() || [];
		if (r[0] !== 'aroya-manifest') return;
		if (r[1] === 'batch' && r[2]) {
			openDetail(r[2]);
		} else {
			openList();
		}
	}

	// ── SENARAI BATCH ─────────────────────────────
	function openList() {
		S.batch = null;
		S.detail = null;
		$('.amf-view-list').show();
		$('.amf-view-detail').hide();
		const $view = $('.amf-view-list');
		$view.html(`<div class="amf-loading text-muted">${__('Loading batches…')}</div>`);
		call('get_batches', {}, { freeze: false }).then(({ batches }) => {
			S.batches = batches || [];
			if (!S.batches.length) {
				$view.html(`
					<div class="amf-empty">
						<p class="text-muted">${__('No manifest batch yet. Upload the Aroya Excel manifest to start.')}</p>
					</div>`);
				return;
			}
			$view.html(S.batches.map(batchCard).join(''));
		});
	}

	function batchCard(b) {
		const pct = b.total_rows ? Math.round((b.assigned_rows / b.total_rows) * 100) : 0;
		const statusClass = {
			'In Progress': 'amf-chip-progress',
			'Completed': 'amf-chip-done',
			'Archived': 'amf-chip-muted',
		}[b.status] || 'amf-chip-muted';
		return `
			<div class="amf-batch-card" data-batch="${esc(b.name)}">
				<div class="amf-batch-head">
					<div>
						<div class="amf-batch-title">${esc(b.batch_title || b.name)}</div>
						<div class="text-muted amf-batch-sub">
							${esc(b.schedule_label || b.cruise_schedule || '-')}
							· ${frappe.datetime.str_to_user(b.sail_date_from)} → ${frappe.datetime.str_to_user(b.sail_date_to)}
							${b.aroya_group_no ? ' · ' + __('Group') + ' ' + esc(b.aroya_group_no) : ''}
						</div>
					</div>
					<span class="amf-chip ${statusClass}">${esc(b.status)}</span>
				</div>
				<div class="amf-progress">
					<div class="amf-progress-bar" style="width:${pct}%"></div>
				</div>
				<div class="amf-progress-label text-muted">
					${b.assigned_rows}/${b.total_rows} ${__('guests assigned')} (${pct}%)
				</div>
			</div>`;
	}

	// ── BUTIRAN BATCH ─────────────────────────────
	function openDetail(batch) {
		const $view = $('.amf-view-detail');
		$('.amf-view-list').hide();
		$view.show().html(`<div class="amf-loading text-muted">${__('Loading manifest…')}</div>`);
		Promise.all([
			call('get_batch', { batch }, { freeze: false }),
			call('get_batches', {}, { freeze: false }).catch(() => ({})),
		]).then(([detail, all]) => {
			S.batch = (all.batches || []).find((b) => b.name === batch) || null;
			S.detail = detail;
			renderDetail();
		});
	}

	function renderDetail() {
		const d = S.detail;
		const b = d.batch;
		const pct = b.total_rows ? Math.round((b.assigned_rows / b.total_rows) * 100) : 0;
		const $view = $('.amf-view-detail');
		$view.html(`
			<div class="amf-back" data-action="back"><svg class="icon icon-md"><use href="#icon-chevron-left"></use></svg> ${__('All Batches')}</div>
			<div class="amf-detail-head">
				<div>
					<h4 class="amf-batch-title">${esc(b.batch_title || b.name)}</h4>
					<div class="text-muted">
						${esc(b.cruise_schedule || '-')}
						· ${frappe.datetime.str_to_user(b.sail_date_from)} → ${frappe.datetime.str_to_user(b.sail_date_to)}
						· ${__('Voyage')} ${esc(b.voyage_no || '1')}
						${b.aroya_group_no ? ' · ' + __('Group') + ' ' + esc(b.aroya_group_no) : ''}
					</div>
				</div>
				<div class="amf-detail-progress">
					<div class="amf-progress"><div class="amf-progress-bar" style="width:${pct}%"></div></div>
					<div class="amf-progress-label text-muted">${b.assigned_rows}/${b.total_rows} (${pct}%)</div>
				</div>
			</div>
			<div class="amf-actions">
				<button class="btn btn-primary btn-sm amf-assign-eligible-btn" data-action="auto-assign">
					${__('Auto-Assign Matched')}
				</button>
				<button class="btn btn-default btn-sm" data-action="export">
					${__('Export Excel')}
				</button>
				<button class="btn btn-danger btn-sm" data-action="remove">
					${__('Remove Batch')}
				</button>
			</div>
			<div class="amf-delegates"></div>`);

		const $del = $view.find('.amf-delegates');
		if (!d.delegates.length) {
			$del.html(`<div class="amf-empty text-muted">${__('No delegate rows in this batch.')}</div>`);
			return;
		}
		$del.html(d.delegates.map(delegateCard).join(''));
	}

	function delegateCard(g) {
		const allAssigned = g.assigned_count === g.row_count;
		const chipClass = allAssigned ? 'amf-chip-done'
			: (g.assigned_count > 0 ? 'amf-chip-progress' : 'amf-chip-open');
		return `
			<div class="amf-delegate" data-delegate="${esc(g.delegate_no)}" data-category="${esc(g.category)}">
				<div class="amf-delegate-head">
					<div>
						<span class="amf-delegate-no">${__('Delegate')} #${esc(g.delegate_no)}</span>
						<span class="amf-chip amf-chip-cat">${esc(g.category || '?')}</span>
						<span class="amf-chip ${chipClass}">${g.assigned_count}/${g.row_count}</span>
						<span class="text-muted amf-stateroom">${__('Stateroom')}: ${esc(g.stateroom_no || 'GTY')}</span>
					</div>
					<div class="amf-delegate-actions">
						${allAssigned
							? `<button class="btn btn-default btn-xs" data-action="release">${__('Release')}</button>`
							: `<button class="btn btn-primary btn-xs" data-action="assign">${__('Assign Booking…')}</button>`}
					</div>
				</div>
				<table class="table table-condensed amf-rows-table">
					<thead><tr>
						<th>${__('Guest #')}</th><th>${__('First Name')}</th><th>${__('Last Name')}</th>
						<th>${__('Gender')}</th><th>${__('Birth Date')}</th><th>${__('Assigned Reservation')}</th>
					</tr></thead>
					<tbody>
						${g.rows.map((r) => `
							<tr class="${r.assigned ? 'amf-row-assigned' : 'amf-row-open'}" data-row="${esc(r.name)}">
								<td class="amf-cell" data-field="guest_no">${esc(r.guest_no)}</td>
								<td class="amf-cell" data-field="first_name">${esc(r.first_name)}</td>
								<td class="amf-cell" data-field="last_name">${esc(r.last_name)}</td>
								<td class="amf-cell" data-field="gender">${esc(r.gender)}</td>
								<td>${r.birthdate ? frappe.datetime.str_to_user(r.birthdate) : ''}</td>
								<td class="amf-res">${r.traveller_link
									? esc((S.detail.traveller_names || {})[r.traveller_link] || r.traveller_link)
									: '<span class="text-muted">—</span>'}</td>
							</tr>`).join('')}
					</tbody>
				</table>
			</div>`;
	}

	// ── UPLOAD ────────────────────────────────────
	function openUploadDialog() {
		const dlg = new frappe.ui.Dialog({
			title: __('Upload Aroya Manifest'),
			fields: [
				{ fieldname: 'cruise_schedule', label: __('Cruise Schedule'), fieldtype: 'Link',
					options: 'Trip Cruise Schedule', reqd: 1 },
				{ fieldname: 'batch_title', label: __('Batch Title'), fieldtype: 'Data' },
				{ fieldname: 'file_hint', fieldtype: 'HTML',
					options: `<div class="text-muted">${__('A file picker opens after you confirm — choose the .xlsx manifest from Aroya.')}</div>` },
			],
			primary_action_label: __('Continue'),
			primary_action: () => {
				const values = dlg.get_values();
				if (!values) return;
				S.uploadCtx = values;
				dlg.hide();
				$('.amf-file-input').val('').trigger('click');
			},
		});
		dlg.show();
	}

	function onFileSelected(ev) {
		const file = ev.target.files && ev.target.files[0];
		if (!file) return;
		const reader = new FileReader();
		reader.onload = () => doUpload(String(reader.result), file.name);
		reader.readAsDataURL(file);
	}

	function doUpload(filedata, filename) {
		const ctx = S.uploadCtx || {};
		// Tiada lagi langkah "Default Values for Empty Columns" — semua kolum
		// bersumber reservation / default tetap / nilai upload asal.
		call('upload_manifest', {
			filedata, filename,
			cruise_schedule: ctx.cruise_schedule,
			batch_title: ctx.batch_title || '',
		}, { freeze_message: __('Parsing manifest…') }).then((res) => {
			if (res.unknown_headers && res.unknown_headers.length) {
				frappe.msgprint({
					title: __('Unknown Columns Preserved'),
					indicator: 'orange',
					message: __('These columns were not recognised but are preserved for export: {0}')
						.format(res.unknown_headers.map(esc).join(', ')),
				});
			}
			frappe.show_alert({ message: __('Batch {0} created — {1} rows', [res.batch, res.total_rows]), indicator: 'green' });
			frappe.set_route('aroya-manifest', 'batch', res.batch);
		});
	}

	// ── ASSIGN ────────────────────────────────────
	function openAssignDialog($card) {
		const delegateNo = $card.attr('data-delegate');
		const group = (S.detail.delegates || []).find(
			(g) => String(g.delegate_no) === String(delegateNo));
		if (!group) return;

		const dlg = new frappe.ui.Dialog({
			title: __('Assign Booking — Delegate #{0}', [delegateNo]),
			size: 'large',
			fields: [
				{ fieldname: 'search_html', fieldtype: 'HTML', options:
					`<div class="amf-search-wrap"><input type="text" class="form-control amf-search-input"
						placeholder="${__('Search name / IC / passport…')}"></div>
					<div class="amf-search-results"></div>` },
			],
		});
		dlg.show();

		const $input = dlg.$wrapper.find('.amf-search-input');
		const $results = dlg.$wrapper.find('.amf-search-results');

		const doSearch = (term) => {
			$results.html(`<div class="text-muted amf-loading">${__('Searching…')}</div>`);
			call('search_reservations', { batch: S.detail.batch.name, delegate_no: delegateNo, term },
				{ freeze: false })
				.then((res) => renderSearchResults($results, res, delegateNo, dlg))
				.catch(() => $results.html(''));
		};

		$input.on('input', () => {
			clearTimeout(S.searchTimer);
			S.searchTimer = setTimeout(() => doSearch($input.val()), 300);
		});
		doSearch('');
	}

	function renderSearchResults($results, res, delegateNo, dlg) {
		if (!res.rooms || !res.rooms.length) {
			$results.html(`<div class="amf-empty text-muted">
				${__('No unassigned room matched category {0} on this sailing. Adjust the search term or the room category.', [esc(res.required_category || '-')])}
			</div>`);
			return;
		}
		$results.html(res.rooms.map((room) => `
			<div class="amf-room" data-reservation="${esc(room.guests[0].reservation)}">
				<div class="amf-room-head">
					<div>
						<strong>${esc(room.booking_number)}</strong>
						<span class="amf-chip amf-chip-cat">${esc(room.category)}</span>
						${room.category_exact
							? '<span class="amf-chip amf-chip-done">✓ ' + __('category match') + '</span>'
							: '<span class="amf-chip amf-chip-progress">≈ ' + __('nearest category') + '</span>'}
					</div>
					<button class="btn btn-primary btn-xs" data-action="pick">${__('Assign to Delegate #{0}', [delegateNo])}</button>
				</div>
				<ul class="amf-guests">
					${room.guests.map((g) => `
						<li>
							<span class="amf-guest-seq">#${esc(g.guest_sequence)}</span>
							${esc(g.name || g.reservation)}
							${g.gender ? '· ' + esc(g.gender) : ''}
							${g.ic ? '· IC ' + esc(g.ic) : ''}
							${g.passport ? '· ' + __('Passport') + ' ' + esc(g.passport) : ''}
						</li>`).join('')}
				</ul>
			</div>`).join(''));

		$results.find('[data-action="pick"]').on('click', function () {
			const reservation = $(this).closest('.amf-room').data('reservation');
			dlg.hide();
			confirmAssign(delegateNo, reservation);
		});
	}

	function confirmAssign(delegateNo, reservation) {
		const roomRes = call('search_reservations', {
			batch: S.detail.batch.name, delegate_no: delegateNo, term: reservation,
		}, { freeze: false }).then((res) => {
			const room = (res.rooms || []).find((r) =>
				r.guests.some((g) => g.reservation === reservation)) || {};
			const guests = room.guests || [];
			const group = (S.detail.delegates || []).find(
				(g) => String(g.delegate_no) === String(delegateNo)) || {};
			const dlg = new frappe.ui.Dialog({
				title: __('Confirm Assignment — Delegate #{0}', [delegateNo]),
				fields: [{ fieldname: 'map_html', fieldtype: 'HTML', options: `
					<table class="table table-bordered amf-confirm-table">
						<thead><tr><th>${__('Manifest Rows (upload order)')}</th><th>${__('Room Guests (guest sequence)')}</th></tr></thead>
						<tbody>
							${group.rows.map((r, i) => `
								<tr>
									<td>${__('Guest')} #${esc(r.guest_no)} — ${esc([r.first_name, r.last_name].filter(Boolean).join(' ') || '(empty)')}</td>
									<td>${guests[i]
										? '#' + esc(guests[i].guest_sequence) + ' — ' + esc(guests[i].name || guests[i].reservation)
										: '<span class="text-danger">—</span>'}</td>
								</tr>`).join('')}
						</tbody>
					</table>
					<p class="text-muted">${__('Roommate order follows guest sequence. Delegate number is written back to each reservation. Stateroom number stays until Aroya confirms it.')}</p>` }],
				primary_action_label: __('Assign'),
				primary_action: () => {
					dlg.hide();
					call('assign_room', { batch: S.detail.batch.name, delegate_no: delegateNo, reservation })
						.then(() => {
							frappe.show_alert({ message: __('Delegate #{0} assigned.', [delegateNo]), indicator: 'green' });
							refreshDetail();
						});
				},
			});
			dlg.show();
		});
		return roomRes;
	}

	// ── RELEASE ───────────────────────────────────
	function confirmRelease($card) {
		const delegateNo = $card.attr('data-delegate');
		const group = (S.detail.delegates || []).find(
			(g) => String(g.delegate_no) === String(delegateNo));
		const names = (group ? group.rows : [])
			.filter((r) => r.traveller_link)
			.map((r) => (S.detail.traveller_names || {})[r.traveller_link] || r.traveller_link);
		frappe.confirm(
			__('Release delegate #{0}? Reservations {1} will be unassigned and manifest values restored to the uploaded state.',
				[delegateNo, names.map(esc).join(', ') || '—']),
			() => {
				call('release_room', { batch: S.detail.batch.name, delegate_no: delegateNo })
					.then(() => {
						frappe.show_alert({ message: __('Delegate #{0} released.', [delegateNo]), indicator: 'orange' });
						refreshDetail();
					});
			});
	}

	// ── AUTO-ASSIGN ───────────────────────────────
	function openAutoAssignDialog() {
		if (!S.detail) {
			frappe.msgprint(__('Open a batch first.'));
			return;
		}
		call('auto_assign_preview', { batch: S.detail.batch.name },
			{ freeze_message: __('Matching delegates to rooms…') })
			.then((plan) => {
				const dlg = new frappe.ui.Dialog({
					title: __('Auto-Assign Preview'),
					size: 'large',
					fields: [{ fieldname: 'plan_html', fieldtype: 'HTML', options: autoAssignHtml(plan) }],
					primary_action_label: plan.eligible
						? __('Confirm Auto-Assign ({0})', [plan.summary.pairs_proposed])
						: __('Confirm Auto-Assign'),
					primary_action: plan.eligible ? () => {
						dlg.hide();
						call('auto_assign', { batch: S.detail.batch.name },
							{ freeze_message: __('Assigning…') })
							.then((res) => {
								frappe.show_alert({
									message: __('{0} delegates / {1} rows assigned; {2} skipped.', [res.assigned_delegates, res.assigned_rows, res.skipped_delegates]),
									indicator: 'green',
								});
								refreshDetail();
							});
					} : null,
				});
				if (!plan.eligible) {
					dlg.$wrapper.find('.modal-footer .btn-modal-primary').prop('disabled', true);
				}
				dlg.show();
			});
	}

	function autoAssignHtml(plan) {
		let html = `
			<div class="amf-plan-summary">
				${__('Unassigned delegates')}: <strong>${plan.summary.delegates_unassigned}</strong>
				· ${__('Unassigned rooms')}: <strong>${plan.summary.rooms_unassigned}</strong>
				· ${__('Proposed pairs')}: <strong>${plan.summary.pairs_proposed}</strong>
				· ${__('Categories matched')}: <strong>${plan.summary.categories_matched}/${plan.summary.categories_total}</strong>
			</div>`;

		// LANGKAH 1–3: hasil gumpungan per kod kategori + semakan kiraan
		if (plan.categories && plan.categories.length) {
			html += `
				<table class="table table-bordered amf-plan-table">
					<thead><tr>
						<th>${__('Category Code')}</th><th>${__('Trip Price Category')}</th>
						<th>${__('Delegate Rooms')}</th><th>${__('Rooms')}</th>
						<th>${__('Count Match')}</th><th>${__('By Size (rows: delegates↔rooms → pairs)')}</th>
					</tr></thead>
					<tbody>
						${plan.categories.map((c) => `
							<tr>
								<td><strong>${esc(c.manifest_code)}</strong></td>
								<td>${esc(c.category || '—')}</td>
								<td>${c.delegates_total}</td>
								<td>${c.rooms_total}</td>
								<td>${c.count_match
									? '<span class="amf-chip amf-chip-done">✓ ' + __('match') + '</span>'
									: '<span class="amf-chip amf-chip-progress">✗ ' + __('no') + '</span>'}</td>
								<td>${c.by_size.map((b) =>
									`<div>${b.size}: ${b.delegates}↔${b.rooms} → ${b.pairs} ${b.match ? '✓' : '✗'}</div>`).join('')}</td>
							</tr>`).join('')}
					</tbody>
				</table>`;
		}

		if (plan.pairs.length) {
			html += `
				<table class="table table-bordered amf-plan-table">
					<thead><tr>
						<th>${__('Delegate #')}</th><th>${__('Category')}</th>
						<th>${__('Rows')}</th><th>${__('Room (booking / guests)')}</th>
					</tr></thead>
					<tbody>
						${plan.pairs.map((p) => `
							<tr>
								<td>#${esc(p.delegate_no)}</td>
								<td>${esc(p.category)}</td>
								<td>${p.rows}</td>
								<td>${esc(p.room.booking_number)} — ${p.room.guests.map((g) => esc(g.name || g.reservation)).join(', ')}</td>
							</tr>`).join('')}
					</tbody>
				</table>`;
		}
		if (plan.issues && plan.issues.length) {
			html += `<div class="amf-issues">${plan.issues.map((i) =>
				`<div class="amf-issue">${esc(i.message)}</div>`).join('')}</div>`;
		}
		if (plan.summary.pairs_proposed > 0 && plan.summary.delegates_skipped > 0) {
			html += `<p class="text-warning">${__('{0} delegate(s) could not be matched and will be skipped — only the matched pairs above will be assigned.', [plan.summary.delegates_skipped])}</p>`;
		}
		if (!plan.eligible) {
			html += `<p class="text-danger">${__('No delegate/room pair could be matched. Assign manually or adjust, then preview again.')}</p>`;
		}
		return html;
	}

	// ── EXPORT / REMOVE ───────────────────────────
	function exportExcel() {
		if (!S.batch) {
			frappe.msgprint(__('Open a batch first.'));
			return;
		}
		window.location.href =
			'/api/method/travel_booking.api.aroya_manifest.export_manifest?batch='
			+ encodeURIComponent(S.batch.name);
	}

	function removeBatch() {
		if (!S.batch) {
			frappe.msgprint(__('Open a batch first.'));
			return;
		}
		const doRemove = (force) => {
			call('remove_batch', { batch: S.batch.name, force })
				.then((res) => {
					if (res.needs_confirm) {
						frappe.confirm(
							__('Batch has {0} assigned row(s). Remove it and release those reservations?', [res.assigned_rows]),
							() => doRemove(1));
						return;
					}
					frappe.show_alert({ message: __('Batch removed.'), indicator: 'orange' });
					frappe.set_route('aroya-manifest');
				});
		};
		frappe.confirm(__('Remove batch {0} and all its manifest rows?', [S.batch.name]),
			() => doRemove(0));
	}

	// ── UPDATE LISTING (edit cell) ────────────────
	const EDITABLE_FIELDS = [
		'first_name', 'last_name', 'gender', 'email', 'telephone', 'residency',
		'city', 'state', 'language', 'country_of_birth', 'int_code',
		'intcode_country', 'localized_first_name', 'localized_last_name',
	];

	function openCellDialog($cell) {
		const $row = $cell.closest('tr');
		const delegateNo = $row.closest('.amf-delegate').attr('data-delegate');
		const group = (S.detail.delegates || []).find(
			(g) => String(g.delegate_no) === String(delegateNo));
		const row = group && group.rows.find((r) => r.name === $row.data('row'));
		const fieldname = $cell.data('field');
		if (!row || !EDITABLE_FIELDS.includes(fieldname)) return;

		const dlg = new frappe.ui.Dialog({
			title: __('Update Listing'),
			fields: [{ fieldname: 'value', fieldtype: 'Data', label: fieldname.replaceAll('_', ' '), default: row[fieldname] || '' }],
			primary_action_label: __('Save'),
			primary_action: () => {
				const value = dlg.get_value('value') || '';
				dlg.hide();
				call('update_row_value', {
					batch: S.detail.batch.name, row: row.name, fieldname, value,
				}, { freeze: false }).then(() => refreshDetail());
			},
		});
		dlg.show();
	}

	// ── Helpers ───────────────────────────────────
	function refreshDetail() {
		if (S.detail) openDetail(S.detail.batch.name);
	}

	// ── Events ────────────────────────────────────
	function bindEvents(page) {
		const $root = $(page.wrapper);

		$root.on('click', '.amf-batch-card', function (e) {
			if ($(e.target).closest('button,a').length) return;
			frappe.set_route('aroya-manifest', 'batch', $(this).data('batch'));
		});

		$root.on('click', '.amf-back', () => frappe.set_route('aroya-manifest'));

		$root.on('click', '.amf-delegate [data-action="assign"]', function () {
			openAssignDialog($(this).closest('.amf-delegate'));
		});
		$root.on('click', '.amf-delegate [data-action="release"]', function () {
			confirmRelease($(this).closest('.amf-delegate'));
		});

		$root.on('click', '.amf-detail-head + .amf-actions [data-action]', function () {
			const action = $(this).data('action');
			if (action === 'export') exportExcel();
			if (action === 'auto-assign') openAutoAssignDialog();
			if (action === 'remove') removeBatch();
		});

		$root.on('click', '.amf-cell', function () {
			openCellDialog($(this));
		});

		$root.on('change', '.amf-file-input', onFileSelected);
	}
})();
