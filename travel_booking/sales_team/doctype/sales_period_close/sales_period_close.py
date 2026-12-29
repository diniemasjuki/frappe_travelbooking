# Copyright (c) 2026, WargaPrihatin and Contributors
# See license.txt

import frappe
from frappe import _
from frappe.model.document import Document


class SalesPeriodClose(Document):
	"""Snapshot tutup bulan — satu dokumen bagi setiap period (nama =
	period). Ditulis / ditulis semula oleh travel_booking.api.sales_team.
	period_close.close_month(); boleh dibaca terus tetapi tidak boleh
	disimpan secara manual supaya angka pada snapshot sentiasa datang
	daripada enjin."""

	def validate(self):
		if self.flags.in_period_close:
			return
		frappe.throw(
			_("Penutupan bulan dibuat melalui Travel Manager > Sales > Tutup Bulan & Payout.")
		)

	def on_trash(self):
		if self.flags.in_period_close:
			return
		frappe.throw(
			_("Snapshot tutup bulan tidak boleh dipadam secara manual. Jalankan semula tutup bulan.")
		)
