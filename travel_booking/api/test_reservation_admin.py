# Copyright (c) 2026, WargaPrihatin and Contributors
# See license.txt

"""Integration tests untuk API direktori Reservation (reservation_admin.py).

Corak IntegrationTestCase (rollback automatik antara test):
- Bentuk respons get_reservations (rows/by_status) + penapis flight.
- Bentuk respons get_addon_reservations (baris Booking Addon Item dengan
  status order/payment dari Booking Addon induk).
- Gate bacaan: Guest ditolak (PermissionError) — PII traveller.
"""

import frappe
from frappe.tests import IntegrationTestCase

from travel_booking.api import reservation_admin


class ReservationAdminGateTestCase(IntegrationTestCase):
	"""Gate bacaan — endpoint memaparkan PII traveller."""

	def tearDown(self):
		frappe.set_user("Administrator")
		super().tearDown()

	def test_guest_rejected(self):
		frappe.set_user("Guest")
		with self.assertRaises(frappe.PermissionError):
			reservation_admin.get_reservations()
		with self.assertRaises(frappe.PermissionError):
			reservation_admin.get_addon_reservations()


class ReservationAdminShapeTestCase(IntegrationTestCase):
	"""Bentuk respons direktori (tiada data diperlukan — senarai kosong
	sah dilaksanakan dengan agregat by_status lengkap)."""

	def setUp(self):
		super().setUp()
		frappe.set_user("Administrator")

	def tearDown(self):
		frappe.set_user("Administrator")
		super().tearDown()

	def test_reservations_shape(self):
		out = reservation_admin.get_reservations()
		self.assertIn("rows", out)
		self.assertIn("total", out)
		self.assertIn("truncated", out)
		self.assertIn("by_status", out)
		# Semua status doctype Booking Reservation hadir sebagai kunci.
		for status in ("Waiting Document", "Document Completed",
		               "Trip On Progress", "Completed", "Cancelled"):
			self.assertIn(status, out["by_status"])

	def test_addon_reservations_shape(self):
		out = reservation_admin.get_addon_reservations()
		self.assertIn("rows", out)
		self.assertIn("by_status", out)
		for status in ("Pending", "Confirmed", "Cancelled"):
			self.assertIn(status, out["by_status"])

	def test_flight_filter_accepted(self):
		# Penapis flight pada nama yang tidak wujud — senarai kosong sah
		# (tiada SQL error; kondisi WHERE betul).
		out = reservation_admin.get_reservations(flight="NOPE-FLIGHT")
		self.assertEqual(out["rows"], [])
