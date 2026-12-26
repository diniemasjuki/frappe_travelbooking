# Copyright (c) 2026, WargaPrihatin and Contributors
# See license.txt

"""Integration tests untuk API admin Voucher (voucher_admin.py).

Corak IntegrationTestCase (rollback automatik antara test):
- Bentuk respons direktori (rows/by_status) + kiraan penggunaan.
- Toggle status Active <-> Inactive.
- Gate: Guest ditolak; status luar (Expired) ditolak; toggle hanya Tour
  Manager / System Manager.
"""

import frappe
from frappe.tests import IntegrationTestCase

from travel_booking.api import voucher_admin


class VoucherAdminTestCase(IntegrationTestCase):
	def setUp(self):
		super().setUp()
		frappe.set_user("Administrator")
		# Kod unik per-run (autoname field:voucher_code — boleh bertembung
		# dengan rekod sedia ada di site dev).
		self.voucher_code = "TVCH" + frappe.utils.random_string(6).upper()
		voucher = frappe.get_doc({
			"doctype": "Voucher",
			"voucher_code": self.voucher_code,
			"discount_type": "Percentage",
			"discount_value": 5,
			"status": "Active",
			"valid_from": frappe.utils.add_days(None, -1),
			"valid_until": frappe.utils.add_days(None, 30),
		})
		voucher.insert(ignore_permissions=True)
		self.voucher_name = voucher.name

	def tearDown(self):
		frappe.set_user("Administrator")
		super().tearDown()

	def test_directory_shape(self):
		out = voucher_admin.get_vouchers()
		self.assertIn("rows", out)
		self.assertIn("by_status", out)
		for status in ("Active", "Inactive", "Expired"):
			self.assertIn(status, out["by_status"])
		row = next((r for r in out["rows"] if r["name"] == self.voucher_name),
		           None)
		self.assertIsNotNone(row)
		self.assertEqual(row["usage_count"], 0)

	def test_toggle_status(self):
		out = voucher_admin.set_voucher_status(
			voucher=self.voucher_name, new_status="Inactive")
		self.assertEqual(out["status"], "Inactive")
		out = voucher_admin.set_voucher_status(
			voucher=self.voucher_name, new_status="Active")
		self.assertEqual(out["status"], "Active")

	def test_invalid_status_rejected(self):
		with self.assertRaises(frappe.ValidationError):
			voucher_admin.set_voucher_status(
				voucher=self.voucher_name, new_status="Expired")

	def test_guest_rejected(self):
		frappe.set_user("Guest")
		with self.assertRaises(frappe.PermissionError):
			voucher_admin.get_vouchers()
		with self.assertRaises(frappe.PermissionError):
			voucher_admin.set_voucher_status(
				voucher=self.voucher_name, new_status="Inactive")
