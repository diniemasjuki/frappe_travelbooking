# Copyright (c) 2026, WargaPrihatin and Contributors
# See license.txt

"""Kemas kini Print Format 'Rarecation Proforma Invoice' dengan blok T&C +
Payment Schedule serta pastikan Travel Settings.auto_generate_proforma_invoice
dan Selling Settings.default_proforma_print_format ditetapkan."""

import frappe


def execute():
	from travel_booking.api.constants import PRINT_FORMAT_PROFORMA
	from travel_booking.install import _PF_PROFORMA_HTML

	if frappe.db.exists("Print Format", PRINT_FORMAT_PROFORMA):
		frappe.db.set_value(
			"Print Format",
			PRINT_FORMAT_PROFORMA,
			{"html": _PF_PROFORMA_HTML, "custom_format": 1, "disabled": 0},
		)
	else:
		frappe.get_doc({
			"doctype": "Print Format",
			"name": PRINT_FORMAT_PROFORMA,
			"doc_type": "Sales Order",
			"print_format_type": "Jinja",
			"custom_format": 1,
			"html": _PF_PROFORMA_HTML,
		}).insert(ignore_permissions=True)

	# Tetapkan default proforma print format jika Selling Settings masih guna lalai kosong/standard
	if frappe.db.exists("DocType", "Selling Settings"):
		cur_pf = frappe.db.get_single_value("Selling Settings", "default_proforma_print_format")
		if not cur_pf or cur_pf == "Proforma Invoice":
			frappe.db.set_single_value(
				"Selling Settings", "default_proforma_print_format", PRINT_FORMAT_PROFORMA
			)

	# Aktifkan Travel Settings.auto_generate_proforma_invoice untuk rollout awal
	frappe.db.set_single_value("Travel Settings", "auto_generate_proforma_invoice", 1)

	frappe.db.commit()
