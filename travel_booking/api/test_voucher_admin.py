# Copyright (c) 2026, WargaPrihatin and Contributors
# See license.txt

"""Integration tests untuk API admin Voucher (voucher_admin.py).

Corak IntegrationTestCase (rollback automatik antara test):
- Bentuk respons direktori (rows/by_status) + kiraan penggunaan.
- Toggle status Active <-> Inactive.
- Cipta voucher (medan teras) + duplikasi kod ditolak.
- Padam voucher — berjaya bila bersih; SEKAT bila ada Voucher Usage.
- Sejarah penggunaan (get_voucher_usage): bentuk, tapis voucher,
  carian, ringkasan agregat.
- Gate: Guest ditolak; status luar (Expired) ditolak; mutasi (cipta /
  tukar status / padam) hanya Tour Manager / System Manager.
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
			"valid_from": frappe.utils.add_days(frappe.utils.nowdate(), -1),
			"valid_until": frappe.utils.add_days(frappe.utils.nowdate(), 30),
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

	def test_create_voucher(self):
		code = "TVCHNEW" + frappe.utils.random_string(6).upper()
		out = voucher_admin.create_voucher(
			voucher_code=code.lower(),  # validate menaikkan ke HURUF BESAR
			discount_type="Percentage",
			discount_value="10",
			valid_from=frappe.utils.add_days(frappe.utils.nowdate(), -1),
			valid_until=frappe.utils.add_days(frappe.utils.nowdate(), 30),
			status="Active",
			max_usage="100",
		)
		self.assertEqual(out["name"], code)
		self.assertTrue(frappe.db.exists("Voucher", out["name"]))
		doc = frappe.get_doc("Voucher", out["name"])
		self.assertEqual(doc.voucher_code, code)
		self.assertEqual(doc.discount_type, "Percentage")
		self.assertEqual(doc.discount_value, 10)
		self.assertEqual(doc.max_usage, 100)

	def test_create_duplicate_rejected(self):
		with self.assertRaises(frappe.ValidationError):
			voucher_admin.create_voucher(
				voucher_code=self.voucher_code,
				discount_type="Percentage",
				discount_value=5,
				valid_from=frappe.utils.add_days(frappe.utils.nowdate(), -1),
				valid_until=frappe.utils.add_days(frappe.utils.nowdate(), 30),
			)

	def test_create_fixed_amount_requires_currency(self):
		# validate doctype: Fixed Amount WAJIB currency paksi axis.
		with self.assertRaises(frappe.ValidationError):
			voucher_admin.create_voucher(
				voucher_code="TVCHFIX" + frappe.utils.random_string(6).upper(),
				discount_type="Fixed Amount",
				discount_value=50,
				valid_from=frappe.utils.add_days(frappe.utils.nowdate(), -1),
				valid_until=frappe.utils.add_days(frappe.utils.nowdate(), 30),
			)

	def test_delete_voucher(self):
		code = "TVCHDEL" + frappe.utils.random_string(6).upper()
		out = voucher_admin.create_voucher(
			voucher_code=code,
			discount_type="Percentage",
			discount_value=5,
			valid_from=frappe.utils.add_days(frappe.utils.nowdate(), -1),
			valid_until=frappe.utils.add_days(frappe.utils.nowdate(), 30),
		)
		name = out["name"]
		out = voucher_admin.delete_voucher(voucher=name)
		self.assertEqual(out["deleted"], name)
		self.assertFalse(frappe.db.exists("Voucher", name))

	def test_delete_blocked_when_used(self):
		# Voucher Usage = sejarah penggunaan — pemadaman SEKAT; cadangan:
		# deactivate. Rollback IntegrationTestCase membuang usage ini.
		frappe.get_doc({
			"doctype": "Voucher Usage",
			"voucher": self.voucher_name,
			"discount_amount": 10,
		}).insert(ignore_permissions=True)
		with self.assertRaises(frappe.ValidationError):
			voucher_admin.delete_voucher(voucher=self.voucher_name)
		self.assertTrue(frappe.db.exists("Voucher", self.voucher_name))
		# Laluan alternatif kekal berfungsi: deactivate, bukan padam.
		out = voucher_admin.set_voucher_status(
			voucher=self.voucher_name, new_status="Inactive")
		self.assertEqual(out["status"], "Inactive")

	def test_get_voucher_usage(self):
		# Site dev boleh ada usage sedia ada — ujian sentiasa tapis SATU
		# voucher (corak halaman vouchers/history/<VOUCHER>).
		frappe.get_doc({
			"doctype": "Voucher Usage",
			"voucher": self.voucher_name,
			"discount_amount": 12.5,
		}).insert(ignore_permissions=True)
		out = voucher_admin.get_voucher_usage(voucher=self.voucher_name)
		self.assertEqual(out["total"], 1)
		self.assertEqual(len(out["rows"]), 1)
		row = out["rows"][0]
		self.assertEqual(row["voucher"], self.voucher_name)
		self.assertIn("customer_name", row)
		self.assertIn("booking", row)
		self.assertIn("creation", row)
		# Ringkasan agregat — jumlah diskaun + kiraan pelanggan.
		self.assertEqual(out["summary"]["total_discount"], 12.5)
		self.assertEqual(out["summary"]["customers"], 0)

	def test_get_voucher_usage_search(self):
		frappe.get_doc({
			"doctype": "Voucher Usage",
			"voucher": self.voucher_name,
			"discount_amount": 5,
		}).insert(ignore_permissions=True)
		# Carian kod voucher / nama usage menemui baris usage.
		for term in (self.voucher_code, self.voucher_name):
			out = voucher_admin.get_voucher_usage(search=term)
			self.assertTrue(any(r["voucher"] == self.voucher_name
				for r in out["rows"]), f"search '{term}' missed the row")
			self.assertGreaterEqual(out["total"], 1)

	def test_voucher_dashboard(self):
		# Dengan satu baris penggunaan — KPI/TOP/recent membawanya.
		frappe.get_doc({
			"doctype": "Voucher Usage",
			"voucher": self.voucher_name,
			"customer": None,
			"discount_amount": 8,
		}).insert(ignore_permissions=True)
		out = voucher_admin.get_voucher_dashboard()
		self.assertIn("total", out)
		self.assertIn("by_status", out)
		self.assertGreaterEqual(out["total"], 1)
		self.assertGreaterEqual(out["usage"]["uses"], 1)
		self.assertGreaterEqual(out["usage"]["total_discount"], 8)
		top = next((r for r in out["top_vouchers"]
			if r["name"] == self.voucher_name), None)
		self.assertIsNotNone(top)
		self.assertGreaterEqual(top["uses"], 1)
		self.assertTrue(any(r["voucher"] == self.voucher_name
			for r in out["recent_usage"]))
		# Struktur expiring — medan lengkap walaupun kosong/berisi.
		for row in out["expiring"]:
			self.assertIn("voucher_code", row)
			self.assertIn("valid_until", row)

	def test_usage_orphan_excluded(self):
		# [v15] Baris usage untuk voucher yang SUDAH DIPADAM (force —
		# yatim) TIDAK disenarai: hanya baris berpaut ID voucher wujud.
		frappe.get_doc({
			"doctype": "Voucher Usage",
			"voucher": self.voucher_name,
			"discount_amount": 5,
		}).insert(ignore_permissions=True)
		frappe.delete_doc("Voucher", self.voucher_name, force=1,
			ignore_permissions=True)
		self.assertEqual(
			voucher_admin.get_voucher_usage(
				voucher=self.voucher_name)["total"], 0)
		self.assertFalse(any(r["voucher"] == self.voucher_name
			for r in voucher_admin.get_voucher_usage()["rows"]))
		dash = voucher_admin.get_voucher_dashboard()
		self.assertFalse(any(r["voucher"] == self.voucher_name
			for r in dash["recent_usage"]))

	def test_voucher_dashboard_guest_rejected(self):
		frappe.set_user("Guest")
		with self.assertRaises(frappe.PermissionError):
			voucher_admin.get_voucher_dashboard()

	def test_manager_only_mutations(self):
		# Tour Operator boleh BACA tapi bukan mutasi (cipta/status/padam) —
		# corak gate medan struktur test_customer_admin.
		if not frappe.db.exists("Role", "Tour Operator"):
			frappe.get_doc({"doctype": "Role",
				"role_name": "Tour Operator"}).insert()
		operator = "test-vch-operator@example.test"
		if not frappe.db.exists("User", operator):
			frappe.get_doc({
				"doctype": "User",
				"email": operator,
				"first_name": "Test",
				"last_name": "Operator",
				"send_welcome_email": 0,
				"roles": [{"role": "Tour Operator"}],
			}).insert(ignore_permissions=True)
		frappe.set_user(operator)
		with self.assertRaises(frappe.PermissionError):
			voucher_admin.create_voucher(
				voucher_code="TVCHOP" + frappe.utils.random_string(6).upper(),
				discount_type="Percentage",
				discount_value=5,
				valid_from=frappe.utils.add_days(frappe.utils.nowdate(), -1),
				valid_until=frappe.utils.add_days(frappe.utils.nowdate(), 30),
			)
		with self.assertRaises(frappe.PermissionError):
			voucher_admin.set_voucher_status(
				voucher=self.voucher_name, new_status="Inactive")
		with self.assertRaises(frappe.PermissionError):
			voucher_admin.delete_voucher(voucher=self.voucher_name)
		# Bacaan kekal dibenarkan untuk role desk.
		out = voucher_admin.get_vouchers()
		self.assertIn("rows", out)

	def test_guest_rejected(self):
		frappe.set_user("Guest")
		with self.assertRaises(frappe.PermissionError):
			voucher_admin.get_vouchers()
		with self.assertRaises(frappe.PermissionError):
			voucher_admin.get_voucher_usage()
		with self.assertRaises(frappe.PermissionError):
			voucher_admin.set_voucher_status(
				voucher=self.voucher_name, new_status="Inactive")
		with self.assertRaises(frappe.PermissionError):
			voucher_admin.create_voucher(
				voucher_code="TVCHG" + frappe.utils.random_string(6).upper(),
				discount_type="Percentage",
				discount_value=5,
				valid_from=frappe.utils.add_days(frappe.utils.nowdate(), -1),
				valid_until=frappe.utils.add_days(frappe.utils.nowdate(), 30),
			)
		with self.assertRaises(frappe.PermissionError):
			voucher_admin.delete_voucher(voucher=self.voucher_name)
