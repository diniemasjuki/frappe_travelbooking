// Copyright (c) 2026, WargaPrihatin and Contributors
// See license.txt

frappe.ui.form.on('Sales Commission Payout', {
	setup(frm) {
		// Akaun bank / tunai syarikat pembayar sahaja (Rekod Bayaran).
		frm.set_query('paid_from', () => ({
			filters: {
				is_group: 0,
				account_type: ['in', ['Bank', 'Cash']],
			},
		}));
		frm.set_query('commission_account', () => ({
			filters: { is_group: 0, company: frm.doc.paying_company, report_type: 'Profit and Loss' },
		}));
		frm.set_query('payable_account', () => ({
			filters: { is_group: 0, company: frm.doc.paying_company, account_type: 'Payable' },
		}));
		frm.set_query('cost_center', () => ({
			filters: { company: frm.doc.paying_company, is_group: 0 },
		}));
	},
	refresh(frm) {
		// Rekod Bayaran & cetak baucar — tindakan borang (selari Travel Manager).
		if (frm.doc.docstatus === 1 && !frm.doc.payment_entry && frm.doc.net_amount > 0) {
			frm.add_custom_button(__('Rekod Bayaran'), () =>
				frappe.set_route('travel-manager', 'sales-payouts', frm.doc.name));
		}
		if (frm.doc.docstatus <= 1) {
			frm.add_custom_button(__('Baucar Bayaran'), () =>
				frappe.utils.print(frm.doc.doctype, frm.doc.name, 'Sales Commission Voucher'));
			frm.page.set_inner_branch_message(__('Payout dikendalikan penuh melalui Travel Manager > Sales > Tutup Bulan & Payout.'));
		}
	},
});
