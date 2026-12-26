# Copyright (c) 2026, WargaPrihatin and Contributors
# See license.txt

"""Integration tests untuk API Cancellation Request (cancellation_admin.py).

Corak IntegrationTestCase (rollback automatik antara test):
- Bentuk respons direktori (rows/by_status/by_type).
- Keputusan ADDON: Approved → order Booking Addon + barisnya Cancelled;
  Reject → permohonan ditutup, order kekal.
- Keputusan BOOKING pada permohonan Addon TIDAK memanggil cascade booking
  (order sahaja).
- Gate: Guest ditolak; keputusan luar nilai sah ditolak.
- Direktori: penapis request_type memisahkan Booking/Addon.
"""

import frappe
from frappe.tests import IntegrationTestCase

from travel_booking.api import cancellation_admin


class CancellationAdminGateTestCase(IntegrationTestCase):
	def tearDown(self):
		frappe.set_user("Administrator")
		super().tearDown()

	def test_guest_rejected(self):
		frappe.set_user("Guest")
		with self.assertRaises(frappe.PermissionError):
			cancellation_admin.get_cancellation_requests()
		with self.assertRaises(frappe.PermissionError):
			cancellation_admin.decide_request(
				request="BCR-XX-000", decision="Approved")

	def test_invalid_decision_rejected(self):
		with self.assertRaises(frappe.ValidationError):
			cancellation_admin.decide_request(
				request="BCR-XX-000", decision="Maybe")


class CancellationAdminAddonTestCase(IntegrationTestCase):
	"""Keputusan permohonan ADDON — order Booking Addon di-cancel."""

	def setUp(self):
		super().setUp()
		frappe.set_user("Administrator")
		# Booking minimal (booking_number WAJIB & UNIK — rawak per-run;
		# nama daripada naming series).
		self.bk_number = "BK-CXT-" + frappe.utils.random_string(8).upper()
		booking = frappe.get_doc({
			"doctype": "Booking",
			"naming_series": "BK.YY.MM.###",
			"booking_number": self.bk_number,
			"status": "Confirmed",
		})
		booking.insert(ignore_permissions=True)
		self.booking_name = booking.name
		# Trip Addon → Trip Addon Package (wajib untuk baris item).
		addon = frappe.get_doc({
			"doctype": "Trip Addon",
			"naming_series": "TADD.YY.MM.##",
			# addon_title UNIK (indeks unik) — rawak per-run.
			"addon_title": "Test Addon CXT "
				+ frappe.utils.random_string(8).upper(),
		})
		addon.insert(ignore_permissions=True)
		self.addon_name = addon.name
		package = frappe.get_doc({
			"doctype": "Trip Addon Package",
			"naming_series": "AP.YY.MM.###",
			"addon": self.addon_name,
			"status": "Active",
			"applicable_to": "All Trips",
			"scope": "Per Booking",
		})
		package.insert(ignore_permissions=True)
		self.package_name = package.name
		# Order Booking Addon + satu baris item.
		order = frappe.get_doc({
			"doctype": "Booking Addon",
			"naming_series": "BA.YY.MM.###",
			"booking": self.booking_name,
			"status": "Confirmed",
			"payment_status": "Pending",
			"total_amount": 100,
		})
		order.insert(ignore_permissions=True)
		self.order_name = order.name
		frappe.get_doc({
			"doctype": "Booking Addon Item",
			"naming_series": "BAI.YY.MM.###",
			"addon_order": self.order_name,
			"booking": self.booking_name,
			"addon_package": self.package_name,
			"status": "Confirmed",
			"qty": 1,
			"amount": 100,
		}).insert(ignore_permissions=True)
		req = frappe.get_doc({
			"doctype": "Booking Cancellation Request",
			"naming_series": "BCR.YY.MM.###",
			"request_type": "Addon",
			"booking_addon": self.order_name,
			"reason": "Test addon cancellation",
			"status": "Requested",
		})
		req.insert(ignore_permissions=True)
		self.req_name = req.name
		# Controller derive booking induk daripada order.
		self.assertEqual(req.booking, self.booking_name)

	def tearDown(self):
		frappe.set_user("Administrator")
		super().tearDown()

	def test_decide_addon_approved_cancels_order(self):
		out = cancellation_admin.decide_request(
			request=self.req_name, decision="Approved",
			decision_reason="OK")
		self.assertEqual(out["status"], "Approved")
		# Order + baris di-cancel.
		self.assertEqual(
			frappe.db.get_value("Booking Addon", self.order_name, "status"),
			"Cancelled")
		item_status = frappe.db.get_value(
			"Booking Addon Item", {"addon_order": self.order_name}, "status")
		self.assertEqual(item_status, "Cancelled")
		# Booking induk TIDAK di-cancel (skop addon sahaja).
		self.assertEqual(
			frappe.db.get_value("Booking", self.booking_name, "status"),
			"Confirmed")
		# Permohonan direkod keputusan.
		self.assertEqual(
			frappe.db.get_value("Booking Cancellation Request",
				self.req_name, "status"),
			"Approved")

	def test_decide_addon_rejected_keeps_order(self):
		out = cancellation_admin.decide_request(
			request=self.req_name, decision="Rejected",
			decision_reason="No")
		self.assertEqual(out["status"], "Rejected")
		self.assertEqual(
			frappe.db.get_value("Booking Addon", self.order_name, "status"),
			"Confirmed")

	def test_directory_separates_types(self):
		out = cancellation_admin.get_cancellation_requests()
		self.assertIn("by_type", out)
		self.assertGreaterEqual(out["by_type"].get("Addon", 0), 1)
		filtered = cancellation_admin.get_cancellation_requests(
			request_type="Addon")
		for row in filtered["rows"]:
			self.assertEqual(row["request_type"], "Addon")
