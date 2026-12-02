	/* ════════════════════════════════════════════════════════════════════
	   SEKSYEN: SALES PERFORMANCE (tm_sales_performance.js)
	   ════════════════════════════════════════════════════════════════════
	   Prestasi per Sales Person — direktori laporan prestasi jualan:
	   bookings, sales orders & jumlah attributed (bahagian nisbah
	   allocated_percentage ERPNext) daripada SO.sales_team, serta
	   bilangan Customer yang di-pegang (Customer.custom_sales_person —
	   PIC dalaman yang di-stamp automatik daripada booking beratribusi).
	   Data: travel_booking.api.dashboard_reports.get_sales_person_performance.
	   Di-include ke dalam scope IIFE page oleh render_include
	   (concatenation server-side) — semua fungsi/const di sini HIDUP
	   dalam scope page travel_manager dan boleh merujuk closure shell
	   ($body, breadcrumb, loading, tmDataTable, summaryStrip, esc, money)
	   secara terus.
	   API AWAM: load_sales_performance(days) (router).
	   ════════════════════════════════════════════════════════════════════ */

		// ════════════ SALES PERFORMANCE (Nov 2026) ════════════
		// Wrapper API dashboard_reports (quiet — panel handle kosong sendiri).
		const dsales = (method, args = {}) =>
			frappe.call({ method: 'travel_booking.api.dashboard_reports.' + method,
				args, quiet: true })
				.then(r => r?.message ?? null);

		let _spDays = 90;  // tempoh laporan (hari) — kekal antara navigasi

		async function load_sales_performance(days) {
			if (days) _spDays = parseInt(days, 10) || 90;
			breadcrumb([
				{ label: 'Travel Manager', route: ['travel-manager'] },
				{ label: 'Sales Persons' },
			]);
			$body.html(loading());
			const to_date = frappe.datetime.get_today();
			const from_date = frappe.datetime.add_days(to_date, -_spDays);
			const rows = await dsales('get_sales_person_performance',
				{ from_date, to_date });
			const rowsData = rows || [];

			// Ringkasan tempoh — jumlah attributed + aktiviti + PIC.
			const totAttr = rowsData.reduce((s, r) =>
				s + (parseFloat(r.attributed_amount) || 0), 0);
			const totOrders = rowsData.reduce((s, r) =>
				s + (r.sales_orders || 0), 0);
			const withSales = rowsData.filter((r) => (r.sales_orders || 0) > 0).length;
			const totOwned = rowsData.reduce((s, r) =>
				s + (r.customers_owned || 0), 0);

			// Mount tunggal — tmDataTable bina sendiri tajuk/toolbar/jadual/
			// pager dalamnya (corak kad TRIP SALES).
			$body.html('<div id="tm-sp-dt"></div>');

			tmDataTable('#tm-sp-dt', rowsData, {
				title: '📈 Prestasi Sales Person',
				countId: 'tm-sp-count',
				// Pemilih tempoh di kanan baris tajuk — re-render penuh panel.
				actions: `
					<select id="tm-sp-days" class="form-control form-control-sm w-auto"
						aria-label="Tempoh laporan">
						<option value="30">30 hari</option>
						<option value="90">90 hari</option>
						<option value="365">12 bulan</option>
					</select>`,
				summary: () => summaryStrip([
					{ label: 'Tempoh', value: `${from_date} → ${to_date}` },
					{ label: 'Salesperson aktif',
						value: `${withSales} / ${rowsData.length}` },
					{ label: 'Sales Orders', value: String(totOrders) },
					{ label: 'Attributed', value: money(totAttr) },
					{ label: 'Customer di-pegang', value: String(totOwned) },
				]),
				footer: true,
				headers: ['Sales Person', 'Bookings', 'Sales Orders',
					'Attributed', 'PIC Customer'],
				rowHtml: (r) => `
					<tr>
						<td><strong>${esc(r.sales_person_name || r.sales_person)}</strong></td>
						<td class="text-center">${r.bookings || 0}</td>
						<td class="text-center">${r.sales_orders || 0}</td>
						<td class="text-right">${money(r.attributed_amount)}</td>
						<td class="text-center">${r.customers_owned || 0}</td>
					</tr>`,
				searchIn: (r) =>
					[r.sales_person, r.sales_person_name].join(' '),
				searchPlaceholder: 'Search salesperson…',
				emptyMsg: 'Tiada atribusi lagi — booking saluran Staff (auto '
					+ 'daripada User → Employee → Sales Person) atau pilihan '
					+ 'wizard akan muncul di sini.',
				sortable: [
					{ key: 'person', val: (r) =>
						(r.sales_person_name || r.sales_person || '').toLowerCase() },
					{ key: 'bookings', val: (r) => r.bookings || 0 },
					{ key: 'orders', val: (r) => r.sales_orders || 0 },
					{ key: 'attributed', val: (r) =>
						parseFloat(r.attributed_amount) || 0 },
					{ key: 'owned', val: (r) => r.customers_owned || 0 },
				],
				sortVal: (r) => -(parseFloat(r.attributed_amount) || 0),
			});
			$('#tm-sp-days').val(String(_spDays));
			$('#tm-sp-days').on('change', function () {
				load_sales_performance(this.value);
			});
			if (!rowsData.find((r) => (r.sales_orders || 0) > 0)) {
				// Nota panduan sekali sahaja bila panel masih kosong —
				// hilang sendiri selepas atribusi mula wujud.
				$('#tm-sp-dt').prepend(`
					<div class="alert alert-info small mb-0">
						Atribusi berjalan pada booking BAHARU sahaja: staf yang
						tempah bagi pihak customer (saluran Staff) di-attribute
						automatik ke Sales Person miliknya (pemetaan standard
						User → Employee → Sales Person); Sales Invoice mewarisi
						daripada Sales Order.
					</div>`);
			}
		}
