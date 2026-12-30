# Copyright (c) 2026, WargaPrihatin and Contributors
# See license.txt

import frappe
from frappe.model.document import Document


class BookingRefundEntry(Document):
	"""Satu rekod pembayaran refund manual atas Booking Cancellation Request.

	Refund BOLEH SEPARA — admin merekod setiap pembayaran (bank transfer /
	tunai / Stripe Dashboard / credit note) sebagai SATU baris di sini.
	Status induk (refund_status) dikira semula oleh
	cancellation_admin.record_refund selepas setiap baris ditambah; jangan
	ubah refund_status induk terus dari grid."""
	pass
