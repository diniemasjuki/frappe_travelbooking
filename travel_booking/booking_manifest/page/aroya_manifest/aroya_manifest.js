// travel_booking/booking_manifest/page/aroya_manifest/aroya_manifest.js
//
// MANIFEST AROYA — desk page urus manifest pelayaran Aroya ikut batch.
//
// Corak UI ikut manage_booking_app (make_app_page + controller IIFE):
//   /app/aroya-manifest                — senarai batch + Upload Baru
//   /app/aroya-manifest/batch/<name>   — butiran batch: group delegate,
//     assign/release bilik, auto-assign, update listing, export Excel,
//     Update Cabin List (proses 2 — preview → apply → laporan; konflik nama
//     boleh disahkan "orang yang sama" dalam preview), Export Group Manifest
//     (proses 3), Sync from Reservation (garap semula butiran traveller).
//
// Semua operasi melalui travel_booking.api.aroya_manifest (gate role
// Booking Hub). Susunan tetamu assignment ikut guest_sequence server-side.
// UI cabin list / group manifest hanya dipapar bila backend memulangkan
// `capabilities` (backend lama dalam worker yang belum reload → butang
// disembunyikan, tiada panggilan ke endpoint yang belum wujud).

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
		openCabinListDialog, openCabinPreview, exportGroupManifest, syncFromReservations,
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
		page.add_menu_item(__('Export Group Manifest'), () => exportGroupManifest());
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
			const caps = d.capabilities || {};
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
					${b.cabin_list ? cabinListLine(b.cabin_list) : ''}
				</div>
				<div class="amf-detail-progress">
					<div class="amf-progress"><div class="amf-progress-bar" style="width:${pct}%"></div></div>
					<div class="amf-progress-label text-muted">${b.assigned_rows}/${b.total_rows} (${pct}%)</div>
				</div>
			</div>
			<div class="amf-actions">
				${caps.cabin_list ? `
				<button class="btn btn-default btn-sm amf-cabin-list-btn" data-action="cabin-list">
					${__('Update Cabin List')}
				</button>
				<button class="btn btn-default btn-sm amf-sync-btn" data-action="sync"
					title="${__('Pull the latest traveller details from Booking Reservation')}">
					${__('Sync from Reservation')}
				</button>` : ''}
				<button class="btn btn-primary btn-sm amf-assign-eligible-btn" data-action="auto-assign">
					${__('Auto-Assign Matched')}
				</button>
				<button class="btn btn-default btn-sm" data-action="export">
					${__('Export Excel')}
				</button>
				${caps.group_manifest ? `
				<button class="btn btn-default btn-sm amf-group-export-btn" data-action="export-group">
					${__('Export Group Manifest')}
				</button>` : ''}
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
									: (r.not_in_reservation
										? `<span class="amf-chip amf-chip-danger">${__('Not in Booking Reservation')}</span>`
										: '<span class="text-muted">—</span>')}</td>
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

	function exportGroupManifest() {
		if (!S.batch) {
			frappe.msgprint(__('Open a batch first.'));
			return;
		}
		const caps = (S.detail && S.detail.capabilities) || {};
		if (!caps.group_manifest) {
			// backend dalam worker belum reload — jangan panggil endpoint yang belum wujud
			frappe.msgprint(__('Export Group Manifest is not available yet — the server backend needs to be reloaded first.'));
			return;
		}
		window.location.href =
			'/api/method/travel_booking.api.aroya_manifest.export_group_manifest?batch='
			+ encodeURIComponent(S.batch.name);
	}

	// ── UPDATE CABIN LIST (proses 2) ───────────────
	// Aliran: pilih fail Excel cabin list Aroya → preview padanan (tiada
	// tulisan) → Apply → laporan + alert baris yang tiada Booking Reservation.
	function openCabinListDialog() {
		if (!S.detail) {
			frappe.msgprint(__('Open a batch first.'));
			return;
		}
		const dlg = new frappe.ui.Dialog({
			title: __('Update Cabin List — {0}', [S.detail.batch.batch_title || S.detail.batch.name]),
			fields: [
				{ fieldname: 'intro_html', fieldtype: 'HTML', options: `
					<div class="amf-cabin-intro">
						<p>${__('Upload the Excel that Aroya returned with the Stateroom # and the new Delegate #.')}</p>
						<p class="text-muted">${__('Rows are matched to this manifest by First Name + Last Name + Birth Date + Stateroom Category. You will see a preview of every change before anything is written.')}</p>
						<p class="text-muted">${__('For matched rows, only the Delegate # and Stateroom # are written back to the Booking Reservation.')}</p>
						<p class="text-muted">${__('Nothing is written until you confirm the preview — you can cancel at any time.')}</p>
					</div>` },
				{ fieldname: 'file_html', fieldtype: 'HTML', options: `
					<div class="amf-cabin-pick">
						<label class="btn btn-default btn-sm amf-cabin-pick-btn">
							${__('Choose .xlsx file')}
							<input type="file" accept=".xlsx" class="amf-cabin-file" style="display:none;">
						</label>
						<span class="amf-cabin-fname text-muted"></span>
					</div>` },
			],
			secondary_action_label: __('Cancel'),
			// Batal — tiada fail dibaca, tiada apa ditulis
			secondary_action: () => dlg.hide(),
		});
		dlg.show();
		// Fail dipilih → tutup dialog dahulu, baru preview (supaya dialog tidak bertindih)
		dlg.$wrapper.find('.amf-cabin-file').on('change', function () {
			const file = this.files && this.files[0];
			if (!file) return;
			closeDialogWhenSettled(dlg, () =>
				readFileAsDataURL(file, (filedata) => openCabinPreview(filedata, file.name)));
		});
		return dlg;
	}

	// frappe.ui.Modal.hide() diabaikan SENYAP selagi dialog masih dalam transisi
	// kemasukan (flag `transitioning`, ~0.45s) — contoh fail dipilih serta-merta
	// selepas dialog dibuka → picker kekal terbuka di belakang preview. Tunggu
	// transisi selesai (after_transition ada pemasa fallback) baru tutup.
	function closeDialogWhenSettled(dlg, after) {
		const modal = dlg.modal;
		let tries = 0;
		(function close() {
			if (modal && modal.transitioning && modal.is_shown && tries < 100) {
				tries += 1;
				setTimeout(close, 50);
				return;
			}
			dlg.hide();
			if (after) after();
		})();
	}

	function readFileAsDataURL(file, cb) {
		const reader = new FileReader();
		reader.onload = () => cb(String(reader.result));
		reader.readAsDataURL(file);
	}

	function openCabinPreview(filedata, filename, forceMatch) {
		const force = forceMatch || {};
		return call('cabin_list_preview', {
			batch: S.detail.batch.name, filedata, filename,
			force_match: JSON.stringify(force),
		}, { freeze_message: __('Matching cabin list rows…') })
			.then((plan) => renderCabinPreview(plan, filedata, filename, force));
	}

	function rowsToUpdateOf(plan) {
		// baris yang akan ditulis: ada perubahan kolum Aroya / baris kosong diisi / baris baharu
		return (plan.rows || []).filter(
			(r) => r.cabin_changes.length || r.status === 'new_row' || r.status === 'filled_empty').length;
	}

	function renderCabinPreview(plan, filedata, filename, forceMatch) {
		const state = { force: forceMatch || {} };
		const dlg = new frappe.ui.Dialog({
			title: __('Cabin List Preview — {0}', [filename]),
			size: 'extra-large',
			fields: [
				{ fieldname: 'plan_html', fieldtype: 'HTML', options: '' },
				{ fieldname: 'apply_details', fieldtype: 'Check',
					label: __('Also apply guest-detail changes (email, city, phone, gender…) shown in grey') },
			],
			primary_action_label: __('Apply Update'),
			primary_action: () => {
				const applyDetails = dlg.get_value('apply_details') ? 1 : 0;
				dlg.hide();
				call('cabin_list_apply', {
					batch: S.detail.batch.name, filedata, filename, apply_details: applyDetails,
					force_match: JSON.stringify(state.force),
				}, { freeze_message: __('Updating manifest & reservations…') })
					.then((report) => showCabinReport(report));
			},
			secondary_action_label: __('Cancel'),
			// Batal — buang fail & preview. Tiada apa ditulis sebelum Apply.
			secondary_action: () => dlg.hide(),
		});

		// Lukis (semula) kandungan preview daripada plan terkini — dalam dialog
		// yang sama supaya tick "orang yang sama" tidak membuka dialog baharu.
		function paint(next) {
			state.plan = next;
			const s = next.summary;
			const nothing = !(rowsToUpdateOf(next) || s.reservations_to_update);
			dlg.fields_dict.plan_html.$wrapper.html(cabinPreviewHtml(next));
			const details = dlg.fields_dict.apply_details;
			if (details) {
				details.set_label(__('Also apply {0} guest-detail changes (email, city, phone, gender…) shown in grey',
					[s.detail_changes]));
				if (details.toggle_display) details.toggle_display(s.detail_changes > 0);
			}
			dlg.$wrapper.find('.modal-footer .btn-modal-primary')
				.html(nothing ? __('Nothing to update')
					: __('Apply Update ({0} rows · {1} reservations)', [rowsToUpdateOf(next), s.reservations_to_update]))
				.prop('disabled', nothing);
		}
		paint(plan);

		// Checkbox "orang yang sama" pada konflik nama → preview SEMULA dengan
		// force_match (read-only) dan lukis semula. Tiada tulisan.
		dlg.$wrapper.on('change', '.amf-force-match', function () {
			if (this.checked) {
				// satu baris manifest sahaja bagi setiap baris Excel
				const excelRow = $(this).attr('data-excel-row');
				dlg.$wrapper.find('.amf-force-match[data-excel-row="' + excelRow + '"]').not(this)
					.prop('checked', false);
			}
			const force = {};
			dlg.$wrapper.find('.amf-force-match:checked').each(function () {
				force[$(this).attr('data-excel-row')] = $(this).attr('data-row');
			});
			call('cabin_list_preview', {
				batch: S.detail.batch.name, filedata, filename, force_match: JSON.stringify(force),
			}, { freeze_message: __('Re-matching cabin list rows…') })
				.then((next) => { state.force = force; paint(next); });
		});
		dlg.show();
		return dlg;
	}

	function chip(cls, label, value) {
		return `<span class="amf-chip ${cls}">${esc(label)} <strong>${esc(value)}</strong></span>`;
	}

	function alertBlock(kind, title, items, extraHtml) {
		return `
			<div class="amf-alert amf-alert-${kind}">
				<div><strong>${title}</strong></div>
				${extraHtml || ''}
				${items && items.length ? `<ul>${items.map((m) => `<li>${esc(m)}</li>`).join('')}</ul>` : ''}
			</div>`;
	}

	function cabinPreviewHtml(plan) {
		const s = plan.summary;
		const conflicts = plan.conflicts || [];
		const warnings = plan.warnings || [];
		const missing = plan.missing_from_excel || [];
		let html = `
			<div class="amf-cabin-summary">
				${chip('amf-chip-open', __('Excel rows'), s.excel_rows)}
				${chip('amf-chip-done', __('Matched'), s.rows_matched)}
				${s.category_changed ? chip('amf-chip-progress', __('Category changed'), s.category_changed) : ''}
				${s.forced_matches ? chip('amf-chip-progress', __('Confirmed same person'), s.forced_matches) : ''}
				${s.rows_filled_empty ? chip('amf-chip-progress', __('Filled empty rows'), s.rows_filled_empty) : ''}
				${s.rows_added ? chip('amf-chip-danger', __('New rows'), s.rows_added) : ''}
				${chip('amf-chip-cat', __('Reservations to update'), s.reservations_to_update)}
				${s.reservations_skipped ? chip('amf-chip-progress', __('Reservations skipped'), s.reservations_skipped) : ''}
				${s.rows_not_in_reservation ? chip('amf-chip-danger', __('Not in Booking Reservation'), s.rows_not_in_reservation) : ''}
				${s.new_columns_count ? chip('amf-chip-open', __('New columns'), s.new_columns_count) : ''}
			</div>
			<p class="text-muted amf-cabin-note">${__('Nothing is written until you press Apply Update. Cancel discards this file and preview.')}</p>`;
		html += conflictsHtml(conflicts);
		if (warnings.length) {
			html += alertBlock('warn', __('Warnings'), warnings);
		}
		if (plan.new_columns && plan.new_columns.length) {
			html += `<p class="text-muted amf-cabin-note">${__('New columns added to this manifest')}: ${plan.new_columns.map(esc).join(', ')}</p>`;
		}
		if (missing.length) {
			html += alertBlock('warn', __('Manifest rows not found in the Excel file (left unchanged)'),
				missing.map((m) => `${__('Row')} ${m.row_index}: ${m.name} · ${__('Delegate')} #${m.delegate_no || '—'}`));
		}
		html += `
			<div class="amf-cabin-table-wrap">
				<table class="table table-bordered table-condensed amf-cabin-table">
					<thead><tr>
						<th>${__('Excel row')}</th><th>${__('Name')}</th><th>${__('Birth Date')}</th><th>${__('Cat.')}</th>
						<th>${__('Delegate #')}<br><span class="amf-th-sub">${__('old → new')}</span></th>
						<th>${__('Stateroom #')}<br><span class="amf-th-sub">${__('old → new')}</span></th>
						<th>${__('Booking Reservation')}</th><th>${__('Status')}</th><th>${__('Changes')}</th>
					</tr></thead>
					<tbody>
						${plan.rows.map(cabinRowHtml).join('')}
					</tbody>
				</table>
			</div>`;
		return html;
	}

	function cabinRowHtml(r) {
		const status = {
			matched: ['amf-chip-done', __('Matched')],
			category_changed: ['amf-chip-progress', __('Category changed')],
			filled_empty: ['amf-chip-progress', __('Filled empty row')],
			forced_match: ['amf-chip-progress', __('Matched — confirmed')],
			new_row: ['amf-chip-danger', __('New row')],
		}[r.status] || ['amf-chip-muted', r.status];
		const o = r.old || {};
		const arrow = (oldValue, newValue) => (oldValue && oldValue !== newValue)
			? `<span class="text-muted">${esc(oldValue)}</span> → <strong>${esc(newValue)}</strong>`
			: `<strong>${esc(newValue || oldValue || '—')}</strong>`;
		let resCell = '<span class="text-muted">—</span>';
		if (r.in_reservation && r.reservation_skipped) {
			resCell = `<span class="amf-chip amf-chip-progress">${esc(r.reservation_skipped)} — ${__('skipped')}</span>`;
		} else if (r.in_reservation) {
			resCell = esc(r.reservation_booking || r.reservation || '');
		} else {
			resCell = `<span class="amf-chip amf-chip-danger">${__('Not in Booking Reservation')}</span>`;
		}
		const total = r.cabin_changes.length + r.detail_changes.length;
		return `
			<tr class="amf-cabin-row-${esc(r.status)}">
				<td class="text-muted">${esc(r.excel_row)}</td>
				<td class="amf-cabin-name">${esc([r.first_name, r.last_name].filter(Boolean).join(' ') || '(no name)')}</td>
				<td>${r.birthdate ? frappe.datetime.str_to_user(r.birthdate) : ''}</td>
				<td>${esc(r.category || '—')}</td>
				<td>${arrow(o.delegate_no, r.delegate_no)}</td>
				<td>${arrow(o.stateroom_no, r.stateroom_no)}</td>
				<td class="amf-res">${resCell}</td>
				<td><span class="amf-chip ${status[0]}">${status[1]}</span></td>
				<td class="amf-cabin-changes">${total ? `
					<details><summary>${__('Changes')} (${total})</summary>
						<ul>
							${r.cabin_changes.map((c) => `<li>${cabinChangeHtml(c)}</li>`).join('')}
							${r.detail_changes.map((c) => `<li class="amf-cabin-detail">${cabinChangeHtml(c)}</li>`).join('')}
						</ul>
					</details>` : '<span class="text-muted">—</span>'}</td>
			</tr>`;
	}

	function conflictsHtml(conflicts) {
		if (!conflicts.length) return '';
		return `
			<div class="amf-alert amf-alert-danger amf-conflicts">
				<strong>${__('Same name, but another matching criterion differs — tick "same person" to match anyway')}</strong>
				<p class="amf-conflict-hint">${__('Unticked: treated as a different person and added as a NEW row without a reservation. Ticked: matched — only the Delegate # and Stateroom # go to the Booking Reservation; the traveller details stored here are kept.')}</p>
				${conflicts.map((c) => `
					<div class="amf-conflict ${c.forced ? 'amf-conflict-forced' : ''}">
						<label class="amf-force-label">
							<input type="checkbox" class="amf-force-match" data-excel-row="${esc(c.excel_row)}"
								data-row="${esc(c.row)}" ${c.forced ? 'checked' : ''}>
							<span>${c.forced
								? __('Confirmed — Excel row {0} will update manifest row {1} (un-tick to cancel)', [c.excel_row, c.row_index])
								: __('Same person — match Excel row {0} to manifest row {1}', [c.excel_row, c.row_index])}</span>
						</label>
						<div class="amf-conflict-diff">
							<strong>${esc(c.name)}</strong>
							${(c.differences || []).map((d) => `<span>${esc(d.header)} — ${__('Excel')}: <strong>${esc(d.excel || '—')}</strong> · ${__('manifest')}: <strong>${esc(d.manifest || '—')}</strong></span>`).join('')}
						</div>
					</div>`).join('')}
			</div>`;
	}

	// ── SYNC FROM RESERVATION ──────────────────────
	// Garap semula kolum bersumber reservation (nama, tarikh lahir, kontak…)
	// untuk semua baris yang terpaut — ikut nilai Booking Reservation terkini.
	function syncFromReservations() {
		if (!S.detail) {
			frappe.msgprint(__('Open a batch first.'));
			return;
		}
		const caps = S.detail.capabilities || {};
		if (!caps.reservation_sync) {
			frappe.msgprint(__('Sync from Reservation is not available yet — the server backend needs to be reloaded first.'));
			return;
		}
		frappe.confirm(
			__('Pull the latest traveller details from Booking Reservation for every assigned row of this batch? Names, birth date and contact details will be overwritten with the reservation\'s current values. Cabin and delegate numbers are not changed.'),
			() => call('refresh_from_reservations', { batch: S.detail.batch.name },
				{ freeze_message: __('Syncing from Booking Reservation…') })
				.then((res) => showSyncReport(res)));
	}

	function showSyncReport(res) {
		const html = `
			<div class="amf-cabin-summary">
				${chip('amf-chip-open', __('Rows linked to a reservation'), res.rows_linked)}
				${chip(res.rows_changed ? 'amf-chip-progress' : 'amf-chip-done', __('Rows changed'), res.rows_changed)}
				${res.rows_without_reservation ? chip('amf-chip-open', __('Rows without reservation'), res.rows_without_reservation) : ''}
			</div>
			${(res.warnings || []).length ? alertBlock('warn', __('Warnings'), res.warnings) : ''}
			${res.changed && res.changed.length ? `
				<table class="table table-bordered table-condensed amf-cabin-table">
					<thead><tr><th>${__('Manifest row')}</th><th>${__('Name')}</th><th>${__('Updated columns')}</th></tr></thead>
					<tbody>
						${res.changed.map((c) => `
							<tr>
								<td>${esc(c.row_index)}</td>
								<td class="amf-cabin-name">${esc(c.name)}</td>
								<td class="amf-cabin-changes">${esc(c.fields.join(', '))}</td>
							</tr>`).join('')}
					</tbody>
				</table>` : `<p>${__('Everything is already in sync — no manifest row needed an update.')}</p>`}`;
		const dlg = new frappe.ui.Dialog({
			title: __('Sync from Reservation'),
			size: 'extra-large',
			fields: [{ fieldname: 'report_html', fieldtype: 'HTML', options: html }],
			primary_action_label: __('Close'),
			primary_action: () => dlg.hide(),
		});
		dlg.show();
		frappe.show_alert({
			message: __('{0} manifest row(s) updated from Booking Reservation', [res.rows_changed]),
			indicator: res.rows_changed ? 'green' : 'blue',
		});
		refreshDetail();
		return dlg;
	}

	function cabinChangeHtml(c) {
		// "nilai lama →" dikekalkan sebaris; baris baharu boleh pindah baris
		return `<span class="amf-cabin-h">${esc(c.header)}</span>: <span class="amf-cabin-old">${esc(c.old || '—')} →</span> <strong>${esc(c.new)}</strong>`;
	}

	function cabinListLine(c) {
		const s = c.summary || {};
		return `
			<div class="amf-cabin-meta text-muted">
				${__('Cabin list')}: <strong>${esc(c.filename || '-')}</strong>
				· ${frappe.datetime.str_to_user(c.updated_on)}
				· ${__('{0} Booking Reservations updated', [s.reservations_updated || 0])}
				${s.rows_not_in_reservation
					? `· <span class="amf-cabin-missing-count">${__('{0} rows not in Booking Reservation', [s.rows_not_in_reservation])}</span>`
					: ''}
			</div>`;
	}

	const CABIN_REASONS = {
		empty_row_filled: __('Manifest row was empty — filled from the cabin list'),
		new_row: __('Not in the previous manifest — added as a new row'),
		unlinked: __('Manifest row has no linked Booking Reservation'),
	};

	function cabinReportHtml(report) {
		const s = report.summary;
		const notIn = report.not_in_reservation || [];
		const conflicts = report.conflicts || [];
		const skipped = report.skipped_reservations || [];
		let html = `
			<div class="amf-cabin-summary">
				${chip('amf-chip-done', __('Manifest rows updated'), s.rows_updated)}
				${chip('amf-chip-done', __('Booking Reservations updated'), s.reservations_updated)}
				${chip(s.verification_ok ? 'amf-chip-done' : 'amf-chip-danger', __('Re-check'),
					s.verification_ok ? __('passed') : __('FAILED'))}
				${s.reservations_skipped ? chip('amf-chip-progress', __('Reservations skipped'), s.reservations_skipped) : ''}
				${s.rows_not_in_reservation ? chip('amf-chip-danger', __('Not in Booking Reservation'), s.rows_not_in_reservation) : ''}
			</div>
			<p class="text-muted amf-cabin-note">
				${__('File')}: ${esc(report.filename)} · ${__('Sheet')}: ${esc(report.sheet)}
				· ${frappe.datetime.str_to_user(report.applied_on)} · ${esc(report.applied_by || '')}
			</p>`;
		if (notIn.length) {
			html += `
				<div class="amf-alert amf-alert-warn">
					<strong>${__('These manifest rows are NOT in Booking Reservation — no reservation was updated for them.')}</strong>
					<table class="table table-condensed amf-cabin-table amf-cabin-report-table">
						<thead><tr>
							<th>${__('Manifest row')}</th><th>${__('Name')}</th><th>${__('Delegate #')}</th>
							<th>${__('Stateroom #')}</th><th>${__('Note')}</th>
						</tr></thead>
						<tbody>
							${notIn.map((n) => `
								<tr>
									<td>${esc(n.row_index)}</td>
									<td>${esc(n.name)}</td>
									<td>${esc(n.delegate_no || '—')}</td>
									<td>${esc(n.stateroom_no || '—')}</td>
									<td class="text-muted">${esc(CABIN_REASONS[n.reason] || n.reason || '')}</td>
								</tr>`).join('')}
						</tbody>
					</table>
				</div>`;
		}
		if (conflicts.length) {
			const open = conflicts.filter((c) => !c.forced);
			html += alertBlock(open.length ? 'danger' : 'warn',
				open.length ? __('Name conflicts — not matched (added as new rows)') : __('Name conflicts — matched with admin confirmation'),
				conflicts.map((c) => (c.forced
					? __('Row {0}: {1} → matched to manifest row {2} with admin confirmation ({3})', [
						c.excel_row, c.name, c.row_index,
						(c.differences || []).map((d) => d.header + ': kept ' + (d.manifest || '—') + ' (Excel ' + (d.excel || '—') + ')').join(', '),
					])
					: c.message)));
		}
		if (skipped.length) {
			html += alertBlock('warn', __('Reservations skipped'),
				skipped.map((x) => `${x.name || x.reservation} (${x.status})`));
		}
		if ((report.warnings || []).length) {
			html += alertBlock('warn', __('Warnings'), report.warnings);
		}
		return html;
	}

	function showCabinReport(report) {
		const s = report.summary;
		const notIn = report.not_in_reservation || [];
		const dlg = new frappe.ui.Dialog({
			title: __('Cabin List Applied'),
			size: 'extra-large',
			fields: [{ fieldname: 'report_html', fieldtype: 'HTML', options: cabinReportHtml(report) }],
			primary_action_label: __('Close'),
			primary_action: () => dlg.hide(),
		});
		dlg.show();
		// Alert ringkas — baris yang tiada Booking Reservation
		frappe.show_alert({
			message: __('{0} manifest rows updated · {1} Booking Reservations updated · {2} row(s) not in Booking Reservation',
				[s.rows_updated, s.reservations_updated, s.rows_not_in_reservation]),
			indicator: notIn.length ? 'orange' : 'green',
		});
		refreshDetail();
		return dlg;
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
			if (action === 'export-group') exportGroupManifest();
			if (action === 'cabin-list') openCabinListDialog();
			if (action === 'sync') syncFromReservations();
			if (action === 'auto-assign') openAutoAssignDialog();
			if (action === 'remove') removeBatch();
		});

		$root.on('click', '.amf-cell', function () {
			openCellDialog($(this));
		});

		$root.on('change', '.amf-file-input', onFileSelected);
	}
})();
