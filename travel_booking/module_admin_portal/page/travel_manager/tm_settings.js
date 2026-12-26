// travel_booking/module_admin_portal/page/travel_manager/tm_settings.js
// APP SETTING + WEBSITE SETTING (routes 'app-settings', 'website-settings')
//
// [v12 Dec 2026] Menu Configuration:
//   • app-settings — App Setting (= Travel Setting + Trip Organizers):
//     penyunting Travel Settings (single) BERKELOMPOK medan senarai
//     putih (deposit/pembayaran, OTP, automasi booking, referral, mata
//     wang lalai) + jadual anak BACA-SAHAJA (on_behalf_roles, manual
//     payment methods, price category labels, currency accounts) +
//     senarai Trip Organizer (tambah/edit ringkas melalui master generik
//     config_admin — Trip Organizer dalam senarai putih MASTERS).
//   • website-settings — Website Setting (= Travel Website): medan
//     senarai putih tab Common (footer, sosial, chat widget, paparan
//     tarikh, geo currency) + label ringkas. CMS penuh kandungan trip
//     kekal di seksyen Trip › Website sedia ada.
//
// Tulis = Tour Manager / System Manager (server menguatkuasa).
// Di-include ke dalam scope IIFE page oleh render_include (concatenation)
// — kongsi closure dengan fail seksyen lain. Backend: config_admin
// (gateway `cfg` kongsi tm_shared).

	/* ══════════════════════════════════════════════════════════════════════
	   SEKSYEN: APP & WEBSITE SETTINGS (tm_settings.js)
	   ══════════════════════════════════════════════════════════════════════ */

	const setCanWrite = () =>
		frappe.user.has_role('Tour Manager')
		|| frappe.user.has_role('System Manager');

	// Definisi kelompok medan App Setting (fieldname → {label, type}).
	const SET_APP_GROUPS = [
		{ title: '💰 Deposit & Pembayaran', fields: [
			{ f: 'default_deposit_percent', label: 'Deposit lalai (%)', t: 'number' },
			{ f: 'default_final_payment_days', label: 'Bayaran akhir (hari sebelum)', t: 'number' },
			{ f: 'online_payment_min_amount', label: 'Min amaun bayaran dalam talian', t: 'number' },
			{ f: 'manual_transfer_cashback_enabled', label: 'Cashback pemindahan manual', t: 'check' },
			{ f: 'manual_transfer_cashback_percent', label: 'Cashback (%)', t: 'number' },
			{ f: 'payment_term_note', label: 'Nota terma bayaran', t: 'textarea' },
		] },
		{ title: '🔐 OTP & Keselamatan', fields: [
			{ f: 'otp_expiry_minutes', label: 'Luput OTP (minit)', t: 'number' },
			{ f: 'email_verified_session_minutes', label: 'Sesi emel disahkan (minit)', t: 'number' },
		] },
		{ title: '🤖 Automasi Booking', fields: [
			{ f: 'pending_abandoned_days', label: 'Auto-abandoned selepas (hari)', t: 'number' },
			{ f: 'max_cabins_per_booking', label: 'Max kabin per booking', t: 'number' },
			{ f: 'hold_expiry_hours', label: 'Luput hold (jam)', t: 'number' },
			{ f: 'enable_payment_reminders', label: 'Peringkat bayaran', t: 'check' },
			{ f: 'auto_generate_proforma_invoice', label: 'Proforma invois auto', t: 'check' },
		] },
		{ title: '🤝 Referral & Mata Wang', fields: [
			{ f: 'default_referral_discount_percent', label: 'Diskaun referral lalai (%)', t: 'number' },
			{ f: 'default_currency', label: 'Mata wang lalai', t: 'text' },
		] },
	];

	const SET_WEBSITE_GROUPS = [
		{ title: '🔗 Footer & Sosial', fields: [
			{ f: 'footer_tagline', label: 'Tagline footer', t: 'textarea' },
			{ f: 'support_email', label: 'Emel sokongan', t: 'text' },
			{ f: 'copyright_text', label: 'Teks hak cipta', t: 'text' },
			{ f: 'social_facebook', label: 'Facebook URL', t: 'text' },
			{ f: 'social_instagram', label: 'Instagram URL', t: 'text' },
			{ f: 'social_whatsapp', label: 'WhatsApp (nombor/URL)', t: 'text' },
		] },
		{ title: '💬 Chat Widget', fields: [
			{ f: 'enable_chat_widget', label: 'Aktifkan chat widget', t: 'check' },
			{ f: 'chat_widget_title', label: 'Tajuk', t: 'text' },
			{ f: 'chat_widget_subtitle', label: 'Subtajuk', t: 'textarea' },
			{ f: 'chat_widget_success_message', label: 'Mesej selepas hantar', t: 'textarea' },
		] },
		{ title: '🌗 Paparan & Mata Wang Geo', fields: [
			{ f: 'date_display_format', label: 'Format tarikh laman', t: 'select',
				options: ['dd MMM yyyy', 'dd/mm/yyyy', 'dd-mm-yyyy',
					'dd MMMM yyyy', 'yyyy-mm-dd'] },
			{ f: 'geo_currency_enabled', label: 'Mata wang geo (ikut negara pengunjung)', t: 'check' },
		] },
		{ title: '🚢 Label Cruise Ringkas', fields: [
			{ f: 'default_cruise_category', label: 'Kategori cruise lalai', t: 'text' },
			{ f: 'cruise_nav_cta_label', label: 'Label CTA navigasi', t: 'text' },
			{ f: 'cruise_nav_cta_url', label: 'URL CTA navigasi', t: 'text' },
			{ f: 'cruise_hero_tag', label: 'Tag hero', t: 'text' },
			{ f: 'cruise_hero_title', label: 'Tajuk hero', t: 'textarea' },
			{ f: 'cruise_hero_intro', label: 'Intro hero', t: 'textarea' },
		] },
	];

	// Input HTML per medan — nilai diset kemudian oleh setSetInput().
	const setInputHtml = (f) => {
		if (f.t === 'check') {
			return `<div class="form-check my-1">
				<input type="checkbox" class="form-check-input set-input"
					id="set-${esc(f.f)}" data-f="${esc(f.f)}">
				<label class="form-check-label" for="set-${esc(f.f)}">${esc(f.label)}</label>
			</div>`;
		}
		if (f.t === 'textarea') {
			return `<div class="form-group my-1">
				<label class="text-muted d-block" for="set-${esc(f.f)}">${esc(f.label)}</label>
				<textarea class="form-control set-input" rows="2"
					id="set-${esc(f.f)}" data-f="${esc(f.f)}"></textarea>
			</div>`;
		}
		if (f.t === 'select') {
			return `<div class="form-group my-1">
				<label class="text-muted d-block" for="set-${esc(f.f)}">${esc(f.label)}</label>
				<select class="form-control set-input" id="set-${esc(f.f)}"
					data-f="${esc(f.f)}">
					${f.options.map((op) => `<option value="${esc(op)}">${esc(op)}</option>`).join('')}
				</select>
			</div>`;
		}
		const type = f.t === 'number' ? 'number' : 'text';
		return `<div class="form-group my-1">
			<label class="text-muted d-block" for="set-${esc(f.f)}">${esc(f.label)}</label>
			<input type="${type}" class="form-control set-input"
				id="set-${esc(f.f)}" data-f="${esc(f.f)}">
		</div>`;
	};

	const setGroupHtml = (groups) => groups.map((g) => `
		<div class="col-12 col-md-6 my-2">
			<div class="card h-100">
				<div class="card-header"><strong>${esc(g.title)}</strong></div>
				<div class="card-body">
					${g.fields.map((f) => setInputHtml(f)).join('')}
				</div>
			</div>
		</div>`).join('');

	// Nilai → kawalan input (check = boolean, nombor = teks kosong bila 0/null).
	const setFillInputs = (values) => {
		$body.find('.set-input').each(function () {
			const $el = $(this);
			const f = $el.data('f');
			const v = values[f];
			if ($el.is(':checkbox')) {
				$el.prop('checked', !!v);
			} else if (v === null || v === undefined) {
				$el.val('');
			} else {
				$el.val(String(v));
			}
			if (!setCanWrite()) $el.prop('disabled', true);
		});
	};

	// Kumpul nilai daripada semua input.
	const setCollect = () => {
		const values = {};
		$body.find('.set-input').each(function () {
			const $el = $(this);
			const f = $el.data('f');
			if ($el.is(':checkbox')) values[f] = $el.is(':checked') ? 1 : 0;
			else if ($el.is('[type="number"]')) {
				values[f] = $el.val() === '' ? null : parseFloat($el.val());
			} else values[f] = $el.val();
		});
		return values;
	};

	// ── APP SETTING (route 'app-settings') ──
	async function load_app_settings() {
		$body.html(loading());
		const data = await cfg('get_app_settings') || {};
		const writable = setCanWrite();

		// Jadual anak BACA-SAHAJA (ringkasan; urus borang standard).
		const tableRows = (rows, cols) => (rows || []).map((r) => `
			<tr>${cols.map((c) => `<td>${esc(r[c] ?? '—')}</td>`).join('')}</tr>`).join('');

		$body.html(`
			<div class="d-flex flex-wrap align-items-center gap-2 my-2">
				<h3 class="mb-0">⚙️ App Setting</h3>
				<span class="text-muted text-small">Travel Setting + Trip Organizers</span>
				${writable ? `
				<button type="button" id="tm-set-save" class="btn btn-sm btn-primary ml-auto">
					Simpan Travel Setting</button>` : ''}
			</div>
			<div class="row no-gutters">
				${setGroupHtml(SET_APP_GROUPS)}
			</div>
			<div class="card my-2">
				<div class="card-header"><strong>🛳️ Trip Organizers</strong>
					<span class="text-muted text-small ml-2">organizer lalai Trip — tambah/edit ringkas in-page</span>
				</div>
				<div class="card-body">
					<div class="table-responsive">
						<table class="table table-sm mb-2">
							<thead><tr><th>Nama</th><th>Siri</th><th>Website</th>
								<th class="text-center">Cruise Line</th><th></th></tr></thead>
							<tbody id="tm-org-tbody">
								${(data.organizers || []).map((o) => `
								<tr data-org="${esc(o.name)}">
									<td class="font-weight-bold">${esc(o.org_name || o.name)}</td>
									<td>${esc(o.org_series || '—')}</td>
									<td>${esc(o.website || '—')}</td>
									<td class="text-center">${o.is_a_cruise_line ? '✔' : '—'}</td>
									<td class="text-nowrap">
										<button type="button" class="btn btn-xs btn-default tm-org-edit"
											data-org="${esc(o.name)}">Sunting</button>
									</td>
								</tr>`).join('')
								|| '<tr><td colspan="5" class="text-muted text-center">Tiada organizer.</td></tr>'}
							</tbody>
						</table>
					</div>
					${writable ? `
					<button type="button" id="tm-org-new" class="btn btn-xs btn-default">
						+ Tambah Organizer</button>` : ''}
				</div>
			</div>
			<div class="card my-2">
				<div class="card-header"><strong>📖 Jadual Anak (baca sahaja)</strong>
					<span class="text-muted text-small ml-2">on-behalf roles, kaedah bayaran manual, label kategori, akaun mata wang — diurus borang standard</span>
				</div>
				<div class="card-body">
					<div class="row">
						<div class="col-12 col-lg-6 my-1">
							<strong class="text-small">On-Behalf Roles</strong>
							<table class="table table-sm table-bordered mb-2 mt-1">
								<thead><tr><th>Role</th><th>Channel</th><th>Scope</th></tr></thead>
								<tbody>${tableRows(data.tables?.on_behalf_roles,
									['role', 'booking_channel', 'access_scope'])
									|| '<tr><td colspan="3" class="text-muted">—</td></tr>'}</tbody>
							</table>
						</div>
						<div class="col-12 col-lg-6 my-1">
							<strong class="text-small">Kaedah Bayaran Manual</strong>
							<table class="table table-sm table-bordered mb-2 mt-1">
								<thead><tr><th>Mode of Payment</th><th>Label</th><th>Aktif</th></tr></thead>
								<tbody>${tableRows(data.tables?.manual_payment_methods,
									['mode_of_payment', 'display_label', 'enabled'])
									|| '<tr><td colspan="3" class="text-muted">—</td></tr>'}</tbody>
							</table>
						</div>
						<div class="col-12 col-lg-6 my-1">
							<strong class="text-small">Label Kategori Harga</strong>
							<table class="table table-sm table-bordered mb-2 mt-1">
								<thead><tr><th>Kunci Harga</th><th>Label Paparan</th></tr></thead>
								<tbody>${tableRows(data.tables?.price_category_labels,
									['price_key', 'display_label'])
									|| '<tr><td colspan="2" class="text-muted">—</td></tr>'}</tbody>
							</table>
						</div>
						<div class="col-12 col-lg-6 my-1">
							<strong class="text-small">Akaun Mata Wang</strong>
							<table class="table table-sm table-bordered mb-2 mt-1">
								<thead><tr><th>Mata Wang</th><th>Company</th><th>Selling Price List</th></tr></thead>
								<tbody>${tableRows(data.tables?.currency_accounts,
									['currency', 'company', 'selling_price_list'])
									|| '<tr><td colspan="3" class="text-muted">—</td></tr>'}</tbody>
							</table>
						</div>
					</div>
				</div>
			</div>
		`);
		setFillInputs(data);

		if (writable) {
			$body.find('#tm-set-save').on('click', function () {
				const $b = $(this).prop('disabled', true);
				cfg('save_app_settings', { values: setCollect() })
					.then(() => {
						frappe.show_alert({
							message: 'Travel Setting disimpan.', indicator: 'green' });
					})
					.finally(() => $b.prop('disabled', false));
			});
			// Dialog organizer (tambah/edit) — master generik config_admin.
			const orgDialog = (existing) => {
				const d = new frappe.ui.Dialog({
					title: existing ? 'Sunting Organizer' : 'Tambah Organizer',
					size: 'small',
				});
				d.$body.find('.modal-body').html(`
					<div class="form-group">
						<label class="text-muted d-block">Nama organizer *</label>
						<input id="tm-org-name" class="form-control"
							value="${esc(existing?.org_name || '')}">
					</div>
					<div class="form-group">
						<label class="text-muted d-block">Siri / jenama</label>
						<input id="tm-org-series" class="form-control"
							value="${esc(existing?.org_series || '')}">
					</div>
					<div class="form-group">
						<label class="text-muted d-block">Website</label>
						<input id="tm-org-web" class="form-control"
							value="${esc(existing?.website || '')}">
					</div>
					<div class="form-check">
						<input type="checkbox" class="form-check-input" id="tm-org-cruise"
							${existing?.is_a_cruise_line ? 'checked' : ''}>
						<label class="form-check-label" for="tm-org-cruise">Cruise line</label>
					</div>
				`);
				d.set_primary_action(__('Simpan'), () => {
					cfg('save_master', {
						master: 'Trip Organizer',
						name: existing ? existing.name : '',
						values: {
							org_name: d.$body.find('#tm-org-name').val(),
							org_series: d.$body.find('#tm-org-series').val(),
							website: d.$body.find('#tm-org-web').val(),
							is_a_cruise_line: d.$body.find('#tm-org-cruise').is(':checked') ? 1 : 0,
						},
					}).then(() => {
						d.hide();
						frappe.show_alert({
							message: 'Organizer disimpan.', indicator: 'green' });
						load_app_settings();
					});
				});
				d.show();
			};
			$body.find('#tm-org-new').on('click', () => orgDialog(null));
			$body.on('click', '#tm-org-tbody .tm-org-edit', function () {
				const name = $(this).data('org');
				const row = (data.organizers || []).find((o) => o.name === name);
				if (row) orgDialog(row);
			});
		}
	}

	// ── WEBSITE SETTING (route 'website-settings') ──
	async function load_website_settings() {
		$body.html(loading());
		const data = await cfg('get_website_settings') || {};
		const writable = setCanWrite();

		$body.html(`
			<div class="d-flex flex-wrap align-items-center gap-2 my-2">
				<h3 class="mb-0">🌐 Website Setting</h3>
				<span class="text-muted text-small">Travel Website — tab Common & label ringkas;
					CMS penuh per-trip di Trip › Website</span>
				${writable ? `
				<button type="button" id="tm-wset-save" class="btn btn-sm btn-primary ml-auto">
					Simpan Travel Website</button>` : ''}
			</div>
			<div class="row no-gutters">
				${setGroupHtml(SET_WEBSITE_GROUPS)}
			</div>
		`);
		setFillInputs(data);

		if (writable) {
			$body.find('#tm-wset-save').on('click', function () {
				const $b = $(this).prop('disabled', true);
				cfg('save_website_settings', { values: setCollect() })
					.then(() => {
						frappe.show_alert({
							message: 'Travel Website disimpan.', indicator: 'green' });
					})
					.finally(() => $b.prop('disabled', false));
			});
		}
	}
