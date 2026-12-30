// travel_booking/module_admin_portal/page/travel_manager/tm_sales_settings.js
// SALES SETTING + AFFILIATE SETTING (routes 'sales-settings',
// 'affiliate-settings') — HALAMAN KHAS Travel Manager
//
// [Dec 2026 — arahan pemilik] User TIDAK membuka borang doctype secara
// terus: tetapan Sales Team Settings & Affiliate Settings (single) diedit
// DALAM halaman ini (corak editor berkelompok medan tm_settings.js —
// kongsi setInputHtml / setGroupHtml / setFillInputs / setCollect).
//
//   • sales-settings     — Sales Team Settings: mata wang penilaian (HQ),
//     syarikat HQ, kadar base lalai, komisen addon, kelulusan komisen
//     ikut status SI, clawback batal, umur kadar fx. Jadual anak
//     Payout Accounts by Company BACA-SAHAJA (urus borang standard).
//   • affiliate-settings — Affiliate Settings: kod referral, komisen
//     lalai, cashout minimum, jadual payout, asas komisen, clawback,
//     peraturan kelulusan SO/SI + integrasi AI (OCR & verification).
//     Kunci AI ialah Password — TIDAK dipaparkan; medan menerima nilai
//     baharu sahaja (kosong = kekal kunci sedia ada).
//
// Tulis = Tour Manager / System Manager (gate backend sama; non-writer
// nampak paparan BACA-SAHAJA — input dilumpuhkan setFillInputs).
// Di-include ke dalam scope IIFE page oleh render_include (concatenation)
// — kongsi closure dengan fail seksyen lain. Backend: sales_team_admin
// (gateway `stm`) & affiliate_admin (gateway `aff` kongsi tm_shared).
// Semua simbol awalan `stset`/`afset` — elak langgar skop page kongsi.

	/* ══════════════════════════════════════════════════════════════════════
	   SEKSYEN: SALES SETTING + AFFILIATE SETTING (tm_sales_settings.js)
	   ══════════════════════════════════════════════════════════════════════ */

	// ── Definisi kelompok medan SALES SETTING (Sales Team Settings) ──
	// Fungsi data → kelompok (pilihan Link/Select diresolvi daripada API).
	const SET_ST_GROUPS = (data) => [
		{ title: '💱 Evaluation Currency (HQ)', fields: [
			{ f: 'evaluation_currency', label: 'Evaluation Currency', t: 'select',
				options: data.currencies || [] },
			{ f: 'hq_company', label: 'HQ Company', t: 'select',
				options: (data.companies || []).map((c) => c.name) },
			{ f: 'default_base_rate', label: 'Default Base Rate (%)', t: 'number' },
		] },
		{ title: '🧮 Commission Calculation', fields: [
			{ f: 'commission_on_addons', label: 'Commission on Addons', t: 'check' },
			{ f: 'approve_commission_on_si_status', label: 'Approve commission when Sales Invoice status is',
				t: 'select', options: data.si_statuses || [] },
			{ f: 'clawback_on_cancel', label: 'Auto Deny / Clawback on Booking Cancel', t: 'check' },
			// [v82] projeksi lejar → SO.sales_team / SI.sales_team + Booking.
			{ f: 'writeback_sales_team', label: 'Write-back commission to SO / SI / Booking (real-time + month close)', t: 'check' },
		] },
		{ title: '💱 Exchange Rate', fields: [
			{ f: 'fx_max_age_days', label: 'Max exchange rate age (days)', t: 'number' },
		] },
	];

	// ── Definisi kelompok medan AFFILIATE SETTING (Affiliate Settings) ──
	const SET_AFF_GROUPS = (data) => [
		{ title: '🏷️ Referral & Commission', fields: [
			{ f: 'referral_code_name_length', label: 'Referral code name length (0 = full 8)', t: 'number' },
			{ f: 'default_commission_percent', label: 'Default commission (%)', t: 'number' },
			{ f: 'minimum_cashout', label: 'Minimum cashout (per payout currency)', t: 'number' },
			{ f: 'commission_base', label: 'Commission base', t: 'select',
				options: ['Gross', 'Nett'] },
			{ f: 'commission_on_addons', label: 'Commission on Addons', t: 'check' },
			{ f: 'clawback_on_refund', label: 'Auto clawback on refund / cancel', t: 'check' },
		] },
		{ title: '💸 Payout Schedule', fields: [
			{ f: 'default_payout_mode', label: 'Default payout mode (new affiliates)', t: 'select',
				options: ['Manual Claim', 'Monthly'] },
			{ f: 'monthly_payout_day', label: 'Monthly payout day (1–28, 0 = off)', t: 'number' },
		] },
		{ title: '✅ Commission Approval Rules', fields: [
			{ f: 'approve_commission_on_so_status', label: 'Approve commission when Sales Order status is',
				t: 'select', options: data.so_statuses || [] },
			{ f: 'approve_commission_on_si_status', label: 'Approve commission when Sales Invoice status is',
				t: 'select', options: data.si_statuses || [] },
		] },
	];

	// Kunci AI (Password) — write-only: papar bendera "terset/tidak",
	// nilai lama TIDAK pernah dihantar balik ke browser. Kosong = kekal
	// nilai sedia ada; butang Clear menghantar sentinel '__CLEAR__'.
	const afsetKeyHtml = (keySet, canWrite) => `
		<div class="form-group my-1">
			<label class="text-muted d-block" for="set-ai_api_key">AI API Key</label>
			<div class="d-flex align-items-start gap-1">
				<input type="password" class="form-control set-input"
					id="set-ai_api_key" data-f="ai_api_key" autocomplete="new-password"
					placeholder="${keySet ? '•••••••• (set — leave blank to keep)' : 'not set'}">
				${keySet && canWrite ? `
				<button type="button" class="btn btn-xs btn-default text-nowrap"
					id="tm-afset-clear-key" title="Remove the stored key">✕ Clear</button>` : ''}
			</div>
			<div class="text-muted text-small">
				${keySet ? 'A key is stored (never displayed). Type a new value to replace it.'
					: 'No key stored yet — required only while an AI feature is enabled.'}
			</div>
		</div>`;

	// Baris baca-sahaja (nilai auto-tracked scheduler — bukan input).
	const afsetInfoRow = (label, value) => `
		<div class="form-group my-1">
			<label class="text-muted d-block">${esc(label)}</label>
			<div class="font-weight-bold">${esc(value ?? '—')}</div>
		</div>`;

	// ── Handler delegated — SEKALI sahaja. ──
	$body.on('click', '#tm-stset-save', function () {
		const $b = $(this).prop('disabled', true);
		const values = setCollect();
		if (!values.ai_api_key) delete values.ai_api_key;
		stm('save_sales_team_settings', { values })
			.then(() => frappe.show_alert({
				message: 'Sales Team Settings saved.', indicator: 'green' }))
			.finally(() => $b.prop('disabled', false));
	});
	$body.on('click', '#tm-afset-save', function () {
		const $b = $(this).prop('disabled', true);
		const values = setCollect();
		if (!values.ai_api_key) delete values.ai_api_key;
		aff('save_affiliate_settings', { values })
			.then(() => frappe.show_alert({
				message: 'Affiliate Settings saved.', indicator: 'green' }))
			.finally(() => $b.prop('disabled', false));
	});
	// Clear kunci AI tersimpan — sentinel '__CLEAR__' (backend buang
	// nilai Password; nilai lama tidak pernah dihantar ke browser).
	$body.on('click', '#tm-afset-clear-key', function () {
		frappe.confirm('Remove the stored AI API key?', async () => {
			await aff('save_affiliate_settings',
				{ values: { ai_api_key: '__CLEAR__' } });
			frappe.show_alert({ message: 'AI API key cleared.', indicator: 'green' });
			load_affiliate_settings();
		});
	});

	// ══════════════ SALES SETTING (route 'sales-settings') ══════════════
	// Dipanggil shell handle_route() — kata kunci LEAF 'sales-settings';
	// PAGE KHAS tetapan Sales Team (ganti deep-link borang doctype).
	async function load_sales_team_settings() {
		state.view = 'sales-settings';
		render_nav();
		breadcrumb([
			{ label: 'Travel Manager', route: ['travel-manager'] },
			{ label: 'Sales' },
			{ label: 'Sales Person', route: ['travel-manager', 'sales-persons'] },
			{ label: 'Sales Setting' },
		]);
		$body.html(loading());
		const data = await stm('get_sales_team_settings') || {};

		// Jadual anak BACA-SAHAJA — Payout Accounts by Company.
		const accRows = (data.company_accounts || []).map((r) => `
			<tr>
				<td class="font-weight-bold">${esc(r.company || '—')}</td>
				<td>${esc(r.payable_account || '—')}</td>
				<td>${esc(r.commission_account || '—')}</td>
				<td>${esc(r.inter_company_account || '—')}</td>
			</tr>`).join('');

		$body.html(`
			<div class="d-flex flex-wrap align-items-center gap-2 my-2">
				<h3 class="mb-0">⚙️ Sales Setting</h3>
				<span class="text-muted text-small">Sales Team Settings — evaluation currency,
					commission approval, clawback</span>
				${data.can_write ? `
				<button type="button" id="tm-stset-save" class="btn btn-sm btn-primary ml-auto">
					Save Sales Setting</button>` : ''}
			</div>
			${!data.can_write ? '<div class="alert alert-secondary py-2 my-2">Read-only — '
				+ 'changes require Tour Manager / System Manager.</div>' : ''}
			<div class="row no-gutters">
				${setGroupHtml(SET_ST_GROUPS(data))}
			</div>
			<div class="card my-2">
				<div class="card-header"><strong>🏢 Payout Accounts by Company</strong>
					<span class="text-muted text-small ml-2">read-only — managed in the standard
						Sales Team Settings form (System Manager)</span>
				</div>
				<div class="card-body">
					<div class="table-responsive">
						<table class="table table-sm table-bordered mb-0">
							<thead><tr><th>Company</th><th>Payable Account</th>
								<th>Commission Account</th><th>Inter-Company Account</th></tr></thead>
							<tbody>${accRows
								|| '<tr><td colspan="4" class="text-muted text-center">No rows — automatic defaults apply.</td></tr>'}</tbody>
						</table>
					</div>
				</div>
			</div>
		`);
		setFillInputs(data);
	}

	// ══════════════ AFFILIATE SETTING (route 'affiliate-settings') ══════
	// Dipanggil shell handle_route() — kata kunci LEAF 'affiliate-settings';
	// PAGE KHAS tetapan Affiliate (ganti deep-link borang doctype).
	async function load_affiliate_settings() {
		state.view = 'affiliates-settings';
		render_nav();
		breadcrumb([
			{ label: 'Travel Manager', route: ['travel-manager'] },
			{ label: 'Sales' },
			{ label: 'Affiliate', route: ['travel-manager', 'affiliates', 'dashboard'] },
			{ label: 'Affiliate Setting' },
		]);
		$body.html(loading());
		const data = await aff('get_affiliate_settings') || {};

		// AI Integration — kelompok medan sendiri (kunci Password diberi
		// khas; baki medan ikut editor berkumpulan).
		const aiGroup = (g) => `
			<div class="col-12 col-md-6 my-2">
				<div class="card h-100">
					<div class="card-header"><strong>${esc(g.title)}</strong></div>
					<div class="card-body">
						${g.fields.map((f) => setInputHtml(f)).join('')}
					</div>
				</div>
			</div>`;
		const aiFields = [
			{ f: 'enable_ai_integration', label: 'Enable AI Integration (master switch)', t: 'check' },
			{ f: 'ai_provider', label: 'AI Provider', t: 'select', options: ['OpenAI', 'GLM'] },
			{ f: 'ai_base_url', label: 'AI Base URL (blank = provider default)', t: 'text' },
			{ f: 'ai_model', label: 'AI Model (blank = provider default)', t: 'text' },
			{ f: 'enable_id_extraction', label: 'Extract ID data with AI (OCR)', t: 'check' },
			{ f: 'enable_ai_verification', label: 'Verify filled details with AI', t: 'check' },
		];

		$body.html(`
			<div class="d-flex flex-wrap align-items-center gap-2 my-2">
				<h3 class="mb-0">🤝 Affiliate Setting</h3>
				<span class="text-muted text-small">Affiliate Settings — referral, commission,
					payout schedule, approval rules, AI</span>
				${data.can_write ? `
				<button type="button" id="tm-afset-save" class="btn btn-sm btn-primary ml-auto">
					Save Affiliate Setting</button>` : ''}
			</div>
			${!data.can_write ? '<div class="alert alert-secondary py-2 my-2">Read-only — '
				+ 'changes require Tour Manager / System Manager.</div>' : ''}
			<div class="row no-gutters">
				${setGroupHtml(SET_AFF_GROUPS(data))}
			</div>
			<div class="row no-gutters">
				<div class="col-12 col-md-6 my-2">
					<div class="card h-100">
						<div class="card-header"><strong>🤖 AI Integration (ID OCR &amp; Verification)</strong></div>
						<div class="card-body">
							${aiFields.map((f) => setInputHtml(f)).join('')}
							${afsetKeyHtml(!!data.ai_api_key_set, !!data.can_write)}
							${afsetInfoRow('Last Monthly Batch Run (auto-tracked)',
								data.last_monthly_batch_run
									? frappe.datetime.str_to_user(data.last_monthly_batch_run)
									: '—')}
						</div>
					</div>
				</div>
			</div>
		`);
		setFillInputs(data);
	}
