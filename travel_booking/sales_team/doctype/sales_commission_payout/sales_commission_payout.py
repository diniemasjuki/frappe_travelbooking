# Copyright (c) 2026, WargaPrihatin and Contributors
# See license.txt

"""Commission Payout — pembayaran komisen sales person (submittable).

Logik perakaunan (Journal Entry peruntukan, Payment Entry, penguncian baris
Sales Commission) terdapat pada travel_booking.api.sales_team.sales_payout;
controller ini hanya penyambung kitar hidup. Payout dibuat & dikendalikan
daripada Travel Manager > Sales > Tutup Bulan & Payout (sales_team_admin)."""

import frappe
from frappe import _
from frappe.model.document import Document


class SalesCommissionPayout(Document):
	def validate(self):
		from travel_booking.api.sales_team import sales_payout

		sales_payout.prepare(self)

	def on_submit(self):
		from travel_booking.api.sales_team import sales_payout

		sales_payout.submit_payout(self)

	def on_cancel(self):
		from travel_booking.api.sales_team import sales_payout

		sales_payout.cancel_payout(self)

	def record_payment(
		self,
		paid_from: str,
		mode_of_payment: str | None = None,
		reference_no: str | None = None,
		reference_date: str | None = None,
		posting_date: str | None = None,
	) -> str:
		"""Langkah 2 payout — dipanggil melalui API admin (gerbang peranan
		di sana), bukan didedahkan sebagai endpoint dokumen."""
		if self.docstatus != 1:
			frappe.throw(_("Hantar payout dahulu sebelum rekod bayaran."))
		from travel_booking.api.sales_team import sales_payout

		payment_entry = sales_payout.record_payment(
			self, paid_from, mode_of_payment, reference_no, reference_date, posting_date
		)
		self.reload()
		return payment_entry
