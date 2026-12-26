# Copyright (c) 2026, WargaPrihatin and Contributors
# See license.txt

"""Backfill Booking Cancellation Request.request_type = 'Booking'.

Medan request_type (Booking/Addon) dan booking_addon ditambah pada v78
(menu Travel Manager "Cancellation Request: Booking | Addon"). Semua
baris sedia ada ialah permohonan aras-booking (portal request_cancellation
/ desk) — set yang tiada nilai kepada 'Booking' supaya penapis direktori
baru konsisten."""

import frappe


def execute():
	if not frappe.db.has_column("Booking Cancellation Request", "request_type"):
		return

	frappe.db.sql(
		"""
		UPDATE `tabBooking Cancellation Request`
		SET request_type = 'Booking'
		WHERE IFNULL(request_type, '') = ''
		"""
	)
	frappe.db.commit()
