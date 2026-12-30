// travel_booking/module_admin_portal/page/travel_manager/tm_traveller_dir.js
// TRAVELLER — DIREKTORI SEMUA PROFIL TRAVELLER (route 'traveller')
//
// [Nov 2026] Sub-menu Booking (selepas Booking Group & Addon
// Booking): direktori SEMUA profil doctype Traveller — profil dibina dari
// portal /traveller & booking desk. Konsep interface SAMA dengan direktori
// Customer (tm_customer.js): datatable tmDataTable kongsi — carian
// SERVER-SIDE (nama/IC/pasport/emel/telefon; jumlah profil auto-bertambah,
// cap 1000 + amaran pemotongan), penapis status/kewarganegaraan/kategori
// umur, sort & column-toggle (persistKey), strip ringkasan.
// Klik baris → MODAL KONGSI keluarga Booking (show_traveller_dialog) —
// footer [Delete][Edit] membawa ke page suntingan traveller/<name> (v10.1).
//
// [v10 Nov 2026] Susun atur SENARAI RUJUKAN (senarai booking): tajuk +
// pill kiraan → strip ringkasan (.tblk-summary) → toolbar → kad telefon
// (<992px, kad generik tmDataTable — kelas/data-* <tr> dibawa ke kad,
// handler delegated kekal berfungsi) / jadual desktop (≥992px) → pager.
// Tiada kad pembungkus; badge & teks berwarna guna komponen/utiliti stok
// Frappe (.es-badge, .text-ink-*) — tiada warna heks/style inline.
//
// Di-include ke dalam scope IIFE page oleh render_include (concatenation)
// — kongsi closure $body/breadcrumb/esc/badge/C/toneText/card/
// tmDataTable/summaryStrip/countPillText/webFmt* dengan fail seksyen lain.
// Backend: travel_booking.api.traveller_admin (helper `tva` kongsi tm_shared).

	/* ══════════════════════════════════════════════════════════════════════
	   SEKSYEN: TRAVELLER DIREKTORI (tm_traveller_dir.js)
	   ══════════════════════════════════════════════════════════════════════ */

	// ── Keadaan seksyen ──
	let tvdRows = [];        // baris direktori terkini
	let tvdDt = null;        // instance tmDataTable
	let tvdTotal = 0;        // jumlah rekod server (amaran cap & strip)

	// Tona badge status dokumen traveller (Select doctype Traveller.status).
	const TVD_STATUS_COLORS = {
		'Verified': C.green,
		'Pending Verification': C.orange,
		'Incomplete': C.gray,
		'Open for Update': C.blue,
		'Expired': C.red,
	};

	// Pasport luput — merah bila telah luput, oren bila ≤ 90 hari lagi.
	const tvdPassportCell = (t) => {
		if (!t.passport_expiry) return '<span class="text-muted">—</span>';
		const days = frappe.datetime.get_diff(t.passport_expiry,
			frappe.datetime.get_today());
		const tone = days < 0 ? C.red : (days <= 90 ? C.orange : '');
		const warn = days < 0 ? ' (expired)' : (days <= 90 ? ` (${days} days)` : '');
		return `<span class="text-nowrap${tone ? ' ' + toneText(tone) : ''}">${esc(webFmtDate(t.passport_expiry))}${warn ? esc(warn) : ''}</span>`;
	};

	// ── Strip ringkasan direktori (kotak .tblk-summary — summaryStrip kongsi).
	// Dipanggil semula pada setiap render senarai, jadi kiraan seiring hasil
	// carian server.
	const tvdSummaryHtml = () => {
		const shown = tvdRows.length;
		const truncated = tvdTotal > shown;
		const withPassport = tvdRows.filter((r) => r.passport_no).length;
		const expiring = tvdRows.filter((r) => r.passport_expiry
			&& frappe.datetime.get_diff(r.passport_expiry,
				frappe.datetime.get_today()) <= 90).length;
		const statusCount = (s) => tvdRows.filter((r) => (r.status || '') === s).length;
		return summaryStrip([
			{ label: 'Traveller', value: truncated ? `${shown} / ${tvdTotal}` : shown },
			{ label: 'With Passport', value: withPassport },
			{ label: 'Verified', value: statusCount('Verified'), tone: C.green },
			{ label: 'Awaiting Verification', value: statusCount('Pending Verification'), tone: C.orange },
			...(expiring ? [{ label: 'Passport ≤ 90 days', value: expiring, tone: C.orange }] : []),
			...(truncated ? [{ value: `⚠ Limited to ${shown} (cap 1000) — use search`,
				tone: C.orange }] : []),
		]);
	};

	// Kiraan tajuk — pill "25" atau "25 / 120" (paparan terhad cap server).
	const tvdSyncCount = () => $body.find('#tm-tvd-count')
		.text(countPillText(tvdRows.length, tvdTotal));

	// ── Baris jadual direktori ──
	// Kelas .pointer + data-name pada <tr> dibawa ke kad telefon (tmDataTable).
	const tvdRowHtml = (t) => `
		<tr class="tm-tvd-row pointer" data-name="${esc(t.name)}"
			title="Open traveller profile">
			<td>
				<div class="font-weight-bold">${esc(t.full_name || [t.first_name, t.last_name].filter(Boolean).join(' ') || t.name)}
					${badge(t.status, TVD_STATUS_COLORS[t.status])}</div>
				<div class="text-muted text-small">${esc(t.email || 'no email')}</div>
			</td>
			<td>
				<div class="text-nowrap">${esc(t.ic_number || '—')}</div>
				<div class="text-muted text-small text-nowrap">${esc(t.passport_no || 'no passport')}</div>
			</td>
			<td>${tvdPassportCell(t)}</td>
			<td>${esc(t.nationality || '—')}</td>
			<td>${esc(t.gender || '—')}</td>
			<td class="text-center">
				<div><strong>${t.age ?? '—'}</strong></div>
				<div class="text-muted text-small">${esc(t.age_category || '')}</div>
			</td>
			<td class="text-center"><strong>${t.bookings ?? 0}</strong></td>
			<td class="text-nowrap">${esc(t.last_booking ? webFmtDate(t.last_booking) : '—')}</td>
			<td class="text-nowrap">${esc(t.creation ? webFmtDate(t.creation) : '—')}</td>
		</tr>`;

	// ── MODAL PROFIL TRAVELLER (v10.1) — MODAL KONGSI keluarga Booking
	// (BookingManagement.show_traveller_dialog). [Dec 2026] ctx.profileOnly
	// — MOD PROFIL (arahan pemilik): direktori papar tab Traveller Info +
	// Trip Reservation SAHAJA (sejarah perjalanan traveller, lazy-load
	// tva get_traveller_trip_history); tab Booking/Addon/Rooming & Flight
	// digunakan SEMASA sahaja (halaman booking/booking-group & rooms).
	// Footer [🗑 Delete][✏️ Edit] membawa ke page suntingan
	// traveller/<name> (v10.1). ──
	function tvd_to_modal_t(r) {
		return {
			traveller: r.name,
			traveller_name: r.full_name || r.name,
			title: r.title || '',
			first_name: r.first_name || '',
			last_name: r.last_name || '',
			ic_number: r.ic_number || '',
			gender: r.gender || '',
			dob: r.date_of_birth || '',
			age: r.age,
			age_category: r.age_category || '',
			passport_no: r.passport_no || '',
			passport_expiry: r.passport_expiry || '',
			passport_image: r.passport_image || '',
			visa_photo: r.visa_photo || '',
			nationality: r.nationality || '',
			email: r.email || '',
			phone: r.phone || '',
			emergency_contact_name: r.emergency_contact_name || '',
			emergency_contact_phone: r.emergency_contact_phone || '',
			emergency_contact_relationship: r.emergency_contact_relationship || '',
			address_line1: r.address_line1 || '',
			city: r.city || '',
			postcode: r.postcode || '',
			state: r.state || '',
			country: r.country || '',
			wheelchair_assistant: r.wheelchair_assistant || '',
			dietary_requirements: r.dietary_requirements || '',
			medical_conditions: r.medical_conditions || '',
			medicine_treatment: r.medicine_treatment || '',
			traveller_status: r.status || '',
		};
	}

	function tvd_open_profile(t, index) {
		const list = tvdRows.map(tvd_to_modal_t);
		// profileOnly — direktori tiada konteks booking: tab Traveller Info
		// + Trip Reservation (sejarah perjalanan) sahaja — lihat modal kongsi.
		window.BookingManagement.show_traveller_dialog(list[index],
			{ list, index, profileOnly: true });

		// Footer msgprint — [🗑 Delete] + [✏️ Edit] (arahan pemilik):
		// Edit → page suntingan traveller/<name>; Delete → konfirmasi,
		// manager-gated di server. Butang ditambah pada footer msgprint
		// (modal msgprint berada di luar container page — ikat terus).
		const $dlg = frappe.msg_dialog?.$wrapper;
		if (!$dlg) return;
		const $footer = $dlg.find('.modal-footer');
		const $del = $(`<button type="button" class="btn btn-default">🗑 ${esc(__('Delete'))}</button>`);
		$del.on('click', () => {
			frappe.confirm(__('Permanently delete this traveller profile? Linked '
				+ 'bookings block deletion — reassign first.'), async () => {
				try {
					await tva('delete_traveller', { name: t.name });
					frappe.show_alert({ message: __('Traveller deleted'), indicator: 'green' });
					frappe.msg_dialog.hide();
					load_traveller_dir();
				} catch (e) { /* frappe already shows it */ }
			});
		});
		const $edit = $(`<button type="button" class="btn btn-primary">✏️ ${esc(__('Edit'))}</button>`);
		$edit.on('click', () => {
			frappe.msg_dialog.hide();
			frappe.set_route('travel-manager', 'traveller', t.name);
		});
		$footer.append($del, $edit);
	}

	// Handler baris — kini juga hantar POSISI baris (Prev/Next modal kongsi).
	$body.on('click', '.tm-tvd-row', function () {
		const $row = $(this);
		const t = tvdRows.find((r) => r.name === $row.data('name'));
		if (t) tvd_open_profile(t, tvdRows.indexOf(t));
	});

	// ── DIALOG CIPTA TRAVELLER (v10.1 — butang + New Traveller): medan
	// wajib First/Last Name + IC (ID traveller = IC, autoname doctype);
	// selepas cipta → terus ke page suntingan untuk melengkapkan profil. ──
	function tvd_create_dialog() {
		const d = new frappe.ui.Dialog({
			title: '＋ New Traveller',
			fields: [
				{ fieldname: 'first_name', fieldtype: 'Data', label: 'First Name', reqd: 1 },
				{ fieldname: 'last_name', fieldtype: 'Data', label: 'Last Name', reqd: 1 },
				{ fieldname: 'ic_number', fieldtype: 'Data', label: 'IC Number', reqd: 1,
					description: __('Becomes the Traveller ID — must be unique.') },
				{ fieldname: 'gender', fieldtype: 'Select', label: 'Gender',
					options: 'Male\nFemale' },
				{ fieldname: 'date_of_birth', fieldtype: 'Date', label: 'Date of Birth' },
				{ fieldname: 'cb1', fieldtype: 'Column Break' },
				{ fieldname: 'passport_no', fieldtype: 'Data', label: 'Passport No' },
				{ fieldname: 'passport_expiry', fieldtype: 'Date', label: 'Passport Expiry' },
				{ fieldname: 'nationality', fieldtype: 'Link', label: 'Nationality',
					options: 'Country' },
				{ fieldname: 'email', fieldtype: 'Data', label: 'Email',
					options: 'Email' },
				// DATA (bukan fieldtype Phone): race frappe v17 ControlPhone —
				// Dialog.make → refresh → set_default_country berjalan sebelum
				// country_code_picker siap bila cache localStorage warm →
				// TypeError, dialog gagal dibuka.
				{ fieldname: 'phone', fieldtype: 'Data', label: 'Phone',
					options: 'Phone' },
			],
			primary_action_label: '＋ Create Traveller',
			primary_action: (values) => {
				const $btn = d.get_primary_btn().prop('disabled', true);
				tva('create_traveller', { values })
					.then((out) => {
						d.hide();
						frappe.show_alert({
							message: __('Traveller created: {0}', [out?.full_name || out?.name]),
							indicator: 'green',
						});
						// Terus ke page suntingan — lengkapkan profil penuh.
						frappe.set_route('travel-manager', 'traveller', out?.name);
					})
					.catch(() => $btn.prop('disabled', false));
			},
		});
		d.show();
	}

	// (Handler baris .tm-tvd-row — lihat blok modal kongsi di atas;
	//   SATU handler sahaja, membawa posisi baris utk Prev/Next.)

	// Butang + New Traveller — delegasi pada $body (kekal hidup merentas
	// render senarai).
	$body.on('click', '.tm-tvd-new', () => tvd_create_dialog());

	// Dipanggil shell handle_route() untuk kata kunci 'traveller'.
	async function load_traveller_dir() {
		$body.html(loading());
		await webFmtLoad();

		const data = await tva('get_travellers_directory', { limit: 1000 });
		tvdRows = (data?.travellers || []).slice();
		tvdTotal = parseInt(data?.total, 10) || tvdRows.length;
		tvdDt = null;

		$body.html(`<div id="tm-tvd-dt"></div>`);

		// Jadual interaktif kongsi + EXT (corak direktori Customer):
		//   serverSearch — carian di server (nama/IC/pasport/emel/telefon);
		//   persistKey — column toggle (pilihan kolum di-persist localStorage).
		tvdDt = tmDataTable('#tm-tvd-dt', tvdRows, {
			title: '🧳 Traveller',
			countId: 'tm-tvd-count',
			// v10.1 (arahan pemilik): butang cipta traveller DALAM tajuk
			// seksyen (btn-default).
			actions: `<button type="button" class="btn btn-default btn-sm tm-tvd-new">+ New Traveller</button>`,
			summary: tvdSummaryHtml,
			pageSize: 25,
			pageSizeOptions: [10, 25, 50, 100],
			headers: [
				'Traveller', 'IC / Passport', { text: 'Passport Expiry' },
				'Nationality', 'Gender', { text: 'Age', cls: 'text-center' },
				{ text: 'Bookings', cls: 'text-center' }, 'Last Booking', 'Created',
			],
			rowHtml: tvdRowHtml,
			serverSearch: (q) => tva('get_travellers_directory',
				{ search: (q || '').trim(), limit: 1000 })
				.then((res) => {
					tvdRows = (res?.travellers || []).slice();
					tvdTotal = parseInt(res?.total, 10) || tvdRows.length;
					tvdSyncCount();
					return tvdRows;
				}),
			persistKey: 'tm-tvd-cols',
			searchPlaceholder: 'Search name / IC / passport / email / phone…',
			emptyMsg: 'No travellers found.',
			filters: [
				{ key: 'status', label: 'All status', of: (r) => r.status || '' },
				{ key: 'nationality', label: 'All nationalities', of: (r) => r.nationality || '' },
				{ key: 'agecat', label: 'All ages', of: (r) => r.age_category || '' },
			],
			sortable: [
				{ key: 'name', val: (r) => (r.full_name || r.name || '').toLowerCase() },
				null,
				{ key: 'pexp', val: (r) => r.passport_expiry || '' },
				{ key: 'nat', val: (r) => r.nationality || '' },
				{ key: 'gender', val: (r) => r.gender || '' },
				{ key: 'age', val: (r) => r.age ?? -1 },
				{ key: 'bookings', val: (r) => r.bookings || 0 },
				{ key: 'last', val: (r) => r.last_booking || '' },
				{ key: 'created', val: (r) => r.creation || '' },
			],
		});
		tvdSyncCount();
	}

// ══════════════ PAGE SUNTINGAN TRAVELLER (v10.1) ══════════════
// Route traveller/<NAME> — PAGE DIREKTORI BAHARU untuk menyunting
// maklumat penuh profil (arahan pemilik, dibuka dari footer modal
// profil): FieldGroup penuh medan dokumen + Save/Delete dalam tajuk
// seksyen. Mutasi melalui API role-gated (doc.save/delete penuh —
// validasi & hook doctype berjalan; status = pengurusan di server).
async function load_traveller_profile(name) {
	// v10.1 (arahan pemilik): breadcrumb TRAVEL MANAGER › TRAVELLER › <nama>
	// — bukan melalui Booking.
	breadcrumb([
		{ label: 'Travel Manager', route: ['travel-manager'] },
		{ label: 'Traveller', route: ['travel-manager', 'traveller'] },
		{ label: name },
	]);
	$body.html(loading());
	await webFmtLoad();

	const data = await tva('get_traveller', { name }).catch(() => null);
	const t = data?.traveller;
	const bookings = data?.bookings || [];
	const back = `<button type="button" class="btn btn-default btn-sm" id="tm-tvp-back">← All Travellers</button>`;
	if (!t) {
		$body.html(`${back}
			<div class="tblk-empty mt-2">${esc(__('Traveller not found — may have been deleted.'))}</div>`);
		$body.find('#tm-tvp-back').on('click',
			() => frappe.set_route('travel-manager', 'traveller'));
		return;
	}
	const dispName = t.full_name || t.name;
	breadcrumb([
		{ label: 'Travel Manager', route: ['travel-manager'] },
		{ label: 'Traveller', route: ['travel-manager', 'traveller'] },
		{ label: dispName },
	]);

	const canWrite = frappe.user.has_role('Tour Operator')
		|| frappe.user.has_role('Tour Manager') || frappe.user.has_role('System Manager');
	const canDelete = frappe.user.has_role('Tour Manager')
		|| frappe.user.has_role('System Manager');

	// Tajuk seksyen — Save & Delete DALAM tajuk (btn-default, v10.1).
	$body.html(`
		${back}
		<div class="tblk-section-title mt-3">🧳 ${esc(dispName)}
			<span class="tblk-count-pill">${esc(t.name)}</span>
			<span class="d-flex flex-wrap align-items-center gap-2 ml-auto">
				${canWrite ? `<button type="button" class="btn btn-default btn-sm" id="tm-tvp-save">💾 Save</button>` : ''}
				${canDelete ? `<button type="button" class="btn btn-default btn-sm" id="tm-tvp-del">🗑 Delete</button>` : ''}
			</span>
		</div>
		<div id="tm-tvp-form"></div>
	`);
	$body.find('#tm-tvp-back').on('click',
		() => frappe.set_route('travel-manager', 'traveller'));

	// F FieldGroup — medan dokumen; nilai semasa = default setiap medan.
	const F = (df) => Object.assign({}, df,
		t[df.fieldname] != null ? { default: t[df.fieldname] } : {});
	const fields = [
		{ fieldname: 'sb_id', fieldtype: 'Section Break', label: 'Identity & Passport' },
		F({ fieldname: 'title', fieldtype: 'Select', label: 'Title', options: 'Mr\nMrs' }),
		F({ fieldname: 'first_name', fieldtype: 'Data', label: 'First Name', reqd: 1 }),
		F({ fieldname: 'last_name', fieldtype: 'Data', label: 'Last Name', reqd: 1 }),
		F({ fieldname: 'gender', fieldtype: 'Select', label: 'Gender', options: 'Male\nFemale' }),
		F({ fieldname: 'date_of_birth', fieldtype: 'Date', label: 'Date of Birth' }),
		F({ fieldname: 'age_category', fieldtype: 'Select', label: 'Age Category',
			options: 'Adult\nChild\nInfant' }),
		{ fieldname: 'cb1', fieldtype: 'Column Break' },
		F({ fieldname: 'ic_number', fieldtype: 'Data', label: 'IC Number (ID Traveller)',
			read_only: 1,
			description: 'Traveller ID — cannot be changed after creation.' }),
		F({ fieldname: 'passport_no', fieldtype: 'Data', label: 'Passport No' }),
		F({ fieldname: 'passport_expiry', fieldtype: 'Date', label: 'Passport Expiry' }),
		F({ fieldname: 'nationality', fieldtype: 'Link', label: 'Nationality',
			options: 'Country' }),
		{ fieldname: 'sb_status', fieldtype: 'Section Break', label: 'Status' },
		F({ fieldname: 'status', fieldtype: 'Select', label: 'Status',
			options: 'Incomplete\nPending Verification\nVerified\nOpen for Update\nExpired',
			description: 'Status change = Tour Manager / System Manager (validated on server).' }),
		{ fieldname: 'sb_contact', fieldtype: 'Section Break', label: 'Contact' },
		F({ fieldname: 'email', fieldtype: 'Data', label: 'Email', options: 'Email' }),
		F({ fieldname: 'phone', fieldtype: 'Phone', label: 'Phone' }),
		{ fieldname: 'sb_emg', fieldtype: 'Section Break', label: 'Emergency Contact' },
		F({ fieldname: 'emergency_contact_name', fieldtype: 'Data', label: 'Name' }),
		F({ fieldname: 'emergency_contact_phone', fieldtype: 'Phone', label: 'Phone' }),
		F({ fieldname: 'emergency_contact_relationship', fieldtype: 'Data', label: 'Relationship' }),
		{ fieldname: 'sb_addr', fieldtype: 'Section Break', label: 'Address' },
		F({ fieldname: 'address_line1', fieldtype: 'Small Text', label: 'Street Address' }),
		F({ fieldname: 'city', fieldtype: 'Data', label: 'City' }),
		F({ fieldname: 'postcode', fieldtype: 'Data', label: 'Postcode' }),
		F({ fieldname: 'state', fieldtype: 'Data', label: 'State' }),
		F({ fieldname: 'country', fieldtype: 'Link', label: 'Country', options: 'Country' }),
		{ fieldname: 'sb_health', fieldtype: 'Section Break', label: 'Health & Special Needs' },
		F({ fieldname: 'dietary_requirements', fieldtype: 'Text', label: 'Dietary Requirements' }),
		F({ fieldname: 'medical_conditions', fieldtype: 'Text', label: 'Medical Conditions / Allergies' }),
		F({ fieldname: 'wheelchair_assistant', fieldtype: 'Select', label: 'Wheelchair Assistant',
			options: '\nNot Required\nLong Walk Only\nAll Time' }),
		{ fieldname: 'sb_doc', fieldtype: 'Section Break', label: 'Documents' },
		F({ fieldname: 'passport_image', fieldtype: 'Attach Image', label: 'Passport' }),
		F({ fieldname: 'visa_photo', fieldtype: 'Attach', label: 'Visa Photo' }),
	];
	const fg = new frappe.ui.FieldGroup({
		fields,
		body: document.getElementById('tm-tvp-form'),
	});
	fg.make();

	// Save — FieldGroup validasi reqd; doc.save() penuh di server
	// (durasi/status gate di server; papar ralat oleh frappe).
	$body.find('#tm-tvp-save').on('click', async () => {
		const values = fg.get_values();
		if (!values) return;
		const $btn = $body.find('#tm-tvp-save').prop('disabled', true);
		try {
			await tva('save_traveller', { name, values });
			frappe.show_alert({ message: __('Traveller profile saved'), indicator: 'green' });
			load_traveller_profile(name);
		} catch (e) {
			$btn.prop('disabled', false);
		}
	});

	// Delete — confirm dahulu; server menolak bila booking berpaut
	// (papar ralat oleh frappe).
	$body.find('#tm-tvp-del').on('click', () => {
		frappe.confirm(__('Permanently delete this traveller profile? Linked '
			+ 'bookings block deletion — reassign first.'), async () => {
			try {
				await tva('delete_traveller', { name });
				frappe.show_alert({ message: __('Traveller deleted'), indicator: 'green' });
				frappe.set_route('travel-manager', 'traveller');
			} catch (e) { /* frappe already shows it */ }
		});
	});

	// Klik baris booking berpaut → Booking Order (L3) dalam direktori
	// Booking Group (corak modal profil; markup segar setiap render).
	$body.off('click._tmvpbk', '.tm-tvp-bk')
		.on('click._tmvpbk', '.tm-tvp-bk', function () {
			const bk = $(this).data('bk');
			if (bk) frappe.set_route('travel-manager', 'booking-group', bk);
		});

	// Ringkasan booking berpaut (bacaan) di bawah borang.
	if (bookings.length) {
		$body.find('#tm-tvp-form').after(secTitle('Linked Bookings', String(bookings.length), 'mt-3')
			+ tmTable(['Booking', 'Trip', 'Departure', 'Status', 'Payment'],
				bookings.map((b) => `
				<tr class="tm-tvp-bk pointer" data-bk="${esc(b.name)}"
					title="Open this booking">
					<td><strong>${esc(b.booking_number || b.name)}</strong></td>
					<td>${esc(b.trip_title || '—')}</td>
					<td>${b.departure_date ? esc(webFmtDate(b.departure_date)) : '—'}</td>
					<td>${badge(b.status || '—', BKG_COLOR[b.status] || C.gray)}</td>
					<td>${badge(b.payment_status || '—', C.gray)}</td>
				</tr>`).join(''),
				'No linked bookings.'));
	}
}
