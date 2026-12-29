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
		{ title: '💰 Deposit & Payment', fields: [
			{ f: 'default_deposit_percent', label: 'Default deposit (%)', t: 'number' },
			{ f: 'default_final_payment_days', label: 'Final payment (days before)', t: 'number' },
			{ f: 'online_payment_min_amount', label: 'Minimum online payment amount', t: 'number' },
			{ f: 'manual_transfer_cashback_enabled', label: 'Manual transfer cashback', t: 'check' },
			{ f: 'manual_transfer_cashback_percent', label: 'Cashback (%)', t: 'number' },
			{ f: 'payment_term_note', label: 'Payment terms note', t: 'textarea' },
		] },
		{ title: '🔐 OTP & Security', fields: [
			{ f: 'otp_expiry_minutes', label: 'OTP expiry (minutes)', t: 'number' },
			{ f: 'email_verified_session_minutes', label: 'Verified email session (minutes)', t: 'number' },
		] },
		{ title: '🤖 Booking Automation', fields: [
			{ f: 'pending_abandoned_days', label: 'Auto-abandoned after (days)', t: 'number' },
			{ f: 'max_cabins_per_booking', label: 'Max cabins per booking', t: 'number' },
			{ f: 'hold_expiry_hours', label: 'Hold expiry (hours)', t: 'number' },
			{ f: 'enable_payment_reminders', label: 'Payment reminders', t: 'check' },
			{ f: 'auto_generate_proforma_invoice', label: 'Auto proforma invoice', t: 'check' },
		] },
		{ title: '🤝 Referral & Currency', fields: [
			{ f: 'default_referral_discount_percent', label: 'Default referral discount (%)', t: 'number' },
			{ f: 'default_currency', label: 'Default currency', t: 'text' },
		] },
	];

	const SET_WEBSITE_GROUPS = [
		{ title: '🔗 Footer & Social', fields: [
			{ f: 'footer_tagline', label: 'Footer tagline', t: 'textarea' },
			{ f: 'support_email', label: 'Support email', t: 'text' },
			{ f: 'copyright_text', label: 'Copyright text', t: 'text' },
			{ f: 'social_facebook', label: 'Facebook URL', t: 'text' },
			{ f: 'social_instagram', label: 'Instagram URL', t: 'text' },
			{ f: 'social_whatsapp', label: 'WhatsApp (number/URL)', t: 'text' },
		] },
		{ title: '💬 Chat Widget', fields: [
			{ f: 'enable_chat_widget', label: 'Enable chat widget', t: 'check' },
			{ f: 'chat_widget_title', label: 'Title', t: 'text' },
			{ f: 'chat_widget_subtitle', label: 'Subtitle', t: 'textarea' },
			{ f: 'chat_widget_success_message', label: 'Message after submit', t: 'textarea' },
		] },
		{ title: '🌗 Display & Geo Currency', fields: [
			{ f: 'date_display_format', label: 'Website date format', t: 'select',
				options: ['dd MMM yyyy', 'dd/mm/yyyy', 'dd-mm-yyyy',
					'dd MMMM yyyy', 'yyyy-mm-dd'] },
			{ f: 'geo_currency_enabled', label: 'Geo currency (based on visitor country)', t: 'check' },
		] },
		{ title: '🚢 Cruise Quick Labels', fields: [
			{ f: 'default_cruise_category', label: 'Default cruise category', t: 'text' },
			{ f: 'cruise_nav_cta_label', label: 'Navigation CTA label', t: 'text' },
			{ f: 'cruise_nav_cta_url', label: 'Navigation CTA URL', t: 'text' },
			{ f: 'cruise_hero_tag', label: 'Hero tag', t: 'text' },
			{ f: 'cruise_hero_title', label: 'Hero title', t: 'textarea' },
			{ f: 'cruise_hero_intro', label: 'Hero intro', t: 'textarea' },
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
					Save Travel Setting</button>` : ''}
			</div>
			<div class="row no-gutters">
				${setGroupHtml(SET_APP_GROUPS)}
			</div>
			<div class="card my-2">
				<div class="card-header"><strong>🛳️ Trip Organizers</strong>
					<span class="text-muted text-small ml-2">default Trip organizer — quick in-page add/edit</span>
				</div>
				<div class="card-body">
					<div class="table-responsive">
						<table class="table table-sm mb-2">
							<thead><tr><th>Name</th><th>Series</th><th>Website</th>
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
											data-org="${esc(o.name)}">Edit</button>
									</td>
								</tr>`).join('')
								|| '<tr><td colspan="5" class="text-muted text-center">No organizers.</td></tr>'}
							</tbody>
						</table>
					</div>
					${writable ? `
					<button type="button" id="tm-org-new" class="btn btn-xs btn-default">
						+ Add Organizer</button>` : ''}
				</div>
			</div>
			<div class="card my-2">
				<div class="card-header"><strong>📖 Child Tables (read-only)</strong>
					<span class="text-muted text-small ml-2">on-behalf roles, manual payment methods, category labels, currency accounts — managed in the standard form</span>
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
							<strong class="text-small">Manual Payment Methods</strong>
							<table class="table table-sm table-bordered mb-2 mt-1">
								<thead><tr><th>Mode of Payment</th><th>Label</th><th>Active</th></tr></thead>
								<tbody>${tableRows(data.tables?.manual_payment_methods,
									['mode_of_payment', 'display_label', 'enabled'])
									|| '<tr><td colspan="3" class="text-muted">—</td></tr>'}</tbody>
							</table>
						</div>
						<div class="col-12 col-lg-6 my-1">
							<strong class="text-small">Price Category Labels</strong>
							<table class="table table-sm table-bordered mb-2 mt-1">
								<thead><tr><th>Price Key</th><th>Display Label</th></tr></thead>
								<tbody>${tableRows(data.tables?.price_category_labels,
									['price_key', 'display_label'])
									|| '<tr><td colspan="2" class="text-muted">—</td></tr>'}</tbody>
							</table>
						</div>
						<div class="col-12 col-lg-6 my-1">
							<strong class="text-small">Currency Accounts</strong>
							<table class="table table-sm table-bordered mb-2 mt-1">
								<thead><tr><th>Currency</th><th>Company</th><th>Selling Price List</th></tr></thead>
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
							message: 'Travel Setting saved.', indicator: 'green' });
					})
					.finally(() => $b.prop('disabled', false));
			});
			// Dialog organizer (tambah/edit) — master generik config_admin.
			const orgDialog = (existing) => {
				const d = new frappe.ui.Dialog({
					title: existing ? 'Edit Organizer' : 'Add Organizer',
					size: 'small',
				});
				// Frappe v17: isi terus d.$body (lihat komen di tm_sales_team.js).
				d.$body.html(`
					<div class="form-group">
						<label class="text-muted d-block">Organizer name *</label>
						<input id="tm-org-name" class="form-control"
							value="${esc(existing?.org_name || '')}">
					</div>
					<div class="form-group">
						<label class="text-muted d-block">Series / brand</label>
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
				d.set_primary_action(__('Save'), () => {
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
							message: 'Organizer saved.', indicator: 'green' });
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
				<span class="text-muted text-small">Travel Website — Common tab & quick labels;
					full per-trip CMS in Trip › Website</span>
				${writable ? `
				<button type="button" id="tm-wset-save" class="btn btn-sm btn-primary ml-auto">
					Save Travel Website</button>` : ''}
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
							message: 'Travel Website saved.', indicator: 'green' });
					})
					.finally(() => $b.prop('disabled', false));
			});
		}
	}
