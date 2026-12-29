# Copyright (c) 2026, Warga Prihatin and contributors
# For license information, please see license.txt

import frappe
from frappe.model.document import Document

# Jenis baris ledger — Fasa 1 hanya Base & Clawback dicipta automatik;
# jenis lain ditambah oleh tutup bulan / payout (Fasa 2).
COMMISSION_TYPES = (
	"Base",
	"Tier Bonus",
	"Head of Sales Bonus",
	"Clawback",
	"Cost Charge",
	"Advance Recovery",
	"Adjustment",
)
COMMISSION_STATUSES = ("Provisional", "Approved", "In Payout", "Paid", "Denied")


class SalesCommission(Document):
	_DOCTYPE_NAME = "Sales Commission"

	def validate(self):
		if self.commission_type not in COMMISSION_TYPES:
			frappe.throw(f"Unknown commission type: {self.commission_type}")
		if self.status not in COMMISSION_STATUSES:
			frappe.throw(f"Unknown commission status: {self.status}")
