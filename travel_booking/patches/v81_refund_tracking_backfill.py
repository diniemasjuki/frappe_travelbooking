# Copyright (c) 2026, WargaPrihatin and Contributors
# See license.txt

"""Backfill medan refund atas Booking Cancellation Request yang APPROVED.

Medan refund (refund_status / refundable_amount / refund_currency /
refund_amount) ditambah v81 — halaman Cancellation Request kini memantau
pembayaran refund manual selepas kelulusan. Semasa lama TIADA rekod:
  • refundable  = jumlah bayar SEMASA (sum advance_paid SO registry untuk
    Booking-type; advance_paid SO order untuk Addon-type) — anggaran
    terbaik, sasaran mungkin sudah berubah jika SO disentuh selepas itu.
  • refund_status = 'Pending' bila ada bayaran, 'Not Required' bila tiada.
  • Booking.payment_status 'Refunded' (direkod manual admin sebelum ini)
    → 'Refunded' + nota backfill; tiada entri direkonstruksi — admin boleh
    tambah baris Booking Refund Entry kemudian.
  • Booking.payment_status 'Pending Refund' → request 'Partially Refunded'
    tidak boleh ditentukan — kekal 'Pending' (baki penuh) supaya admin
    semak; lebih selamat daripada mengandaikan.
"""

import frappe
from frappe.utils import flt

_EPS = 0.01


def _booking_paid(booking_name: str) -> tuple:
	rows = frappe.get_all(
		"Booking Sales Order",
		filters={"parent": booking_name, "parenttype": "Booking"},
		pluck="sales_order",
	)
	total, currency = 0.0, None
	paid_cur = None
	for so in rows:
		adv, cur = frappe.db.get_value(
			"Sales Order", so, ["advance_paid", "currency"]) or (0, None)
		if frappe.db.get_value("Sales Order", so, "docstatus") == 2:
			continue
		total += flt(adv)
		if flt(adv) > _EPS and not paid_cur:
			paid_cur = cur
		if not currency:
			currency = cur
	return total, (paid_cur or currency)


def _addon_paid(addon_name: str) -> tuple:
	rows = frappe.get_all(
		"Sales Order",
		filters={"custom_booking_addon": addon_name, "docstatus": ("!=", 2)},
		fields=["advance_paid", "currency"],
	)
	total = sum(flt(r.advance_paid) for r in rows)
	currency = next(
		(r.currency for r in rows if flt(r.advance_paid) > _EPS),
		rows[0].currency if rows else None,
	)
	return total, currency


def execute():
	if not frappe.db.has_column("Booking Cancellation Request", "refund_status"):
		return

	requests = frappe.get_all(
		"Booking Cancellation Request",
		filters={"status": "Approved"},
		fields=["name", "request_type", "booking", "booking_addon",
		        "refund_status", "refundable_amount"],
	)
	for req in requests:
		if req.request_type == "Addon" and req.booking_addon:
			paid, currency = _addon_paid(req.booking_addon)
		elif req.booking and frappe.db.exists("Booking", req.booking):
			paid, currency = _booking_paid(req.booking)
		else:
			continue

		booking_ps = frappe.db.get_value(
			"Booking", req.booking, "payment_status") if req.booking else None
		if booking_ps == "Refunded":
			status = "Refunded"
			notes = ("Backfill v81: Booking.payment_status adalah 'Refunded' "
			         "sebelum medan refund wujud — silakan tambah entri "
			         "sebenar bila rujukan ada.")
		elif paid > _EPS:
			status = "Pending"
			notes = None
		else:
			status = "Not Required"
			notes = None

		frappe.db.set_value("Booking Cancellation Request", req.name, {
			"refund_status": status,
			"refundable_amount": paid,
			"refund_currency": currency,
			"refund_amount": 0,
			"refund_notes": notes,
		}, update_modified=False)
	frappe.db.commit()
