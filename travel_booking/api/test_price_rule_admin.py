# Copyright (c) 2026, WargaPrihatin and Contributors
# See license.txt

"""Integration tests untuk API admin Price Rule (price_rule_admin.py).

Corak IntegrationTestCase (rollback automatik antara test):
- Bentuk respons direktori (rows/by_active).
- Cipta price rule (medan teras) + validasi percent.
- Toggle is_active.
- Padam rule — berjaya bila bersih; SEKAT bila masih dirujuk snapshot
  Booking.applied_price_rules.
- Sejarah penggunaan (get_price_rule_usage): bentuk, tapis rule,
  carian, ringkasan.
- Gate: Guest ditolak; mutasi (cipta / toggle / padam) hanya Tour
  Manager / System Manager.
"""

import json

import frappe
from frappe.tests import IntegrationTestCase

from travel_booking.api import price_rule_admin


class PriceRuleAdminTestCase(IntegrationTestCase):
	def setUp(self):
		super().setUp()
		frappe.set_user("Administrator")
		self.rule = frappe.get_doc({
			"doctype": "Travel Price Rule",
			"rule_name": "Test Rule " + frappe.utils.random_string(6),
			"promo_label": "TEST PROMO",
			"discount_type": "Percentage",
			"discount_percent": 5,
			"is_active": 1,
			"valid_from": frappe.utils.add_days(frappe.utils.nowdate(), -1),
			"valid_until": frappe.utils.add_days(frappe.utils.nowdate(), 30),
		})
		self.rule.insert(ignore_permissions=True)
		self.rule_name = self.rule.name

	def tearDown(self):
		frappe.set_user("Administrator")
		super().tearDown()

	def _make_booking_with_snapshot(self, rule_name: str, value: float = 10,
			discount_type: str = "Percentage") -> str:
		"""Booking minimum (booking_number sahaja wajib) + snapshot
		applied_price_rules JSON — sumber sejarah penggunaan rule."""
		booking = frappe.get_doc({
			"doctype": "Booking",
			"booking_number": "BKPRL" + frappe.utils.random_string(8).upper(),
			"status": "Confirmed",
		})
		booking.insert(ignore_permissions=True)
		snapshot = {
			"currency": "MYR",
			"rules": [{
				"rule": rule_name,
				"label": "TEST PROMO",
				"discount_type": discount_type,
				"value": value,
				"applied_to": ["Deluxe:adult"],
			}],
		}
		frappe.db.set_value("Booking", booking.name, "applied_price_rules",
			json.dumps(snapshot), update_modified=False)
		return booking.name

	def test_directory_shape(self):
		out = price_rule_admin.get_price_rules()
		self.assertIn("rows", out)
		self.assertIn("by_active", out)
		self.assertIn("active", out["by_active"])
		self.assertIn("inactive", out["by_active"])
		row = next((r for r in out["rows"] if r["name"] == self.rule_name), None)
		self.assertIsNotNone(row)
		self.assertEqual(row["discount_percent"], 5)
		# Rule lalai = Rule Tunggal (bukan stackable).
		self.assertIn("is_stackable", row)
		self.assertEqual(row["is_stackable"], 0)

	def test_create_price_rule(self):
		out = price_rule_admin.create_price_rule(
			rule_name="Created Rule",
			discount_type="Percentage",
			valid_from=frappe.utils.add_days(frappe.utils.nowdate(), -1),
			valid_until=frappe.utils.add_days(frappe.utils.nowdate(), 30),
			promo_label="SAVE 10",
			priority=3,
			discount_percent=10,
		)
		self.assertTrue(frappe.db.exists("Travel Price Rule", out["name"]))
		doc = frappe.get_doc("Travel Price Rule", out["name"])
		self.assertEqual(doc.rule_name, "Created Rule")
		self.assertEqual(doc.discount_percent, 10)
		self.assertEqual(doc.priority, 3)
		self.assertEqual(doc.is_active, 1)
		# Autoname ekspresi PR.YY.MM.## — nama bermula "PR" + YYMM.
		self.assertTrue(out["name"].startswith("PR"))
		# Dialog cipta TIADA scope → sentiasa Rule Tunggal (guard doctype
		# menuntut scope untuk rule Tambahan; ia ditanda di borang doctype).
		self.assertEqual(doc.is_stackable, 0)

	def test_create_fixed_amount_rejected(self):
		# Dialog halaman = PERCENTAGE sahaja: validate doctype WAJIB rows
		# Discount Amount untuk Fixed Amount → diarahkan ke borang doctype.
		with self.assertRaises(frappe.ValidationError):
			price_rule_admin.create_price_rule(
				rule_name="Fixed Rule",
				discount_type="Fixed Amount",
				valid_from=frappe.utils.add_days(frappe.utils.nowdate(), -1),
				valid_until=frappe.utils.add_days(frappe.utils.nowdate(), 30),
			)

	def test_create_invalid_percent_rejected(self):
		with self.assertRaises(frappe.ValidationError):
			price_rule_admin.create_price_rule(
				rule_name="Bad Percent",
				discount_type="Percentage",
				valid_from=frappe.utils.add_days(frappe.utils.nowdate(), -1),
				valid_until=frappe.utils.add_days(frappe.utils.nowdate(), 30),
				discount_percent=0,
			)

	def test_toggle_active(self):
		out = price_rule_admin.set_price_rule_active(
			rule=self.rule_name, is_active=0)
		self.assertEqual(out["is_active"], 0)
		out = price_rule_admin.set_price_rule_active(
			rule=self.rule_name, is_active=1)
		self.assertEqual(out["is_active"], 1)

	def test_delete_price_rule(self):
		out = price_rule_admin.create_price_rule(
			rule_name="Deletable Rule",
			discount_type="Percentage",
			valid_from=frappe.utils.add_days(frappe.utils.nowdate(), -1),
			valid_until=frappe.utils.add_days(frappe.utils.nowdate(), 30),
			discount_percent=5,
		)
		name = out["name"]
		out = price_rule_admin.delete_price_rule(rule=name)
		self.assertEqual(out["deleted"], name)
		self.assertFalse(frappe.db.exists("Travel Price Rule", name))

	def test_delete_blocked_when_used(self):
		# Snapshot Booking.applied_price_rules merujuk rule — pemadaman
		# SEKAT; cadangan: deactivate. Rollback membuang booking ini.
		booking = self._make_booking_with_snapshot(self.rule_name)
		with self.assertRaises(frappe.ValidationError):
			price_rule_admin.delete_price_rule(rule=self.rule_name)
		self.assertTrue(frappe.db.exists("Travel Price Rule", self.rule_name))
		# Laluan alternatif kekal berfungsi: deactivate, bukan padam.
		out = price_rule_admin.set_price_rule_active(
			rule=self.rule_name, is_active=0)
		self.assertEqual(out["is_active"], 0)

	def test_get_price_rule_usage(self):
		booking = self._make_booking_with_snapshot(
			self.rule_name, value=5, discount_type="Percentage")
		out = price_rule_admin.get_price_rule_usage(rule=self.rule_name)
		self.assertEqual(out["total"], 1)
		self.assertEqual(len(out["rows"]), 1)
		row = out["rows"][0]
		self.assertEqual(row["name"], booking)
		self.assertIn("customer_name", row)
		self.assertIn("creation", row)
		# Entri snapshot rule di-parse (label / value / applied_count).
		applied = row["rules_applied"]
		self.assertEqual(len(applied), 1)
		self.assertEqual(applied[0]["rule"], self.rule_name)
		self.assertEqual(applied[0]["value"], 5)
		self.assertEqual(applied[0]["applied_count"], 1)
		# Ringkasan — 1 booking, 0 pelanggan (booking tiada customer).
		self.assertEqual(out["summary"]["customers"], 0)
		# "applied_price_rules" mentah TIDAK dibawa keluar.
		self.assertNotIn("applied_price_rules", row)

	def test_get_price_rule_usage_search(self):
		self._make_booking_with_snapshot(self.rule_name)
		# Carian ikut nama rule dalam snapshot (LIKE %"RULE"%).
		out = price_rule_admin.get_price_rule_usage(search=self.rule_name)
		self.assertGreaterEqual(out["total"], 1)
		self.assertTrue(any(r["name"] for r in out["rows"]))

	def test_get_price_rule_usage_all_rules(self):
		self._make_booking_with_snapshot(self.rule_name)
		# Tanpa tapis rule — semua booking ber-snapshot dipulangkan.
		out = price_rule_admin.get_price_rule_usage()
		self.assertGreaterEqual(out["total"], 1)
		self.assertTrue(all("rules_applied" in r for r in out["rows"]))

	def test_price_rule_dashboard(self):
		# Dengan satu booking ber-snapshot — usage/top/recent membawanya.
		self._make_booking_with_snapshot(self.rule_name, value=5)
		out = price_rule_admin.get_price_rule_dashboard()
		self.assertIn("total", out)
		self.assertIn("by_active", out)
		self.assertGreaterEqual(out["total"], 1)
		self.assertGreaterEqual(out["usage"]["bookings"], 1)
		top = next((r for r in out["top_rules"]
			if r["name"] == self.rule_name), None)
		self.assertIsNotNone(top)
		self.assertGreaterEqual(top["bookings"], 1)
		self.assertEqual(top["discount_percent"], 5)
		self.assertTrue(any(
			self.rule_name in [e.get("rule") for e in (r.get("rules") or [])]
			for r in out["recent_usage"]))
		for row in out["expiring"]:
			self.assertIn("valid_until", row)

	def test_usage_orphan_snapshot_excluded(self):
		# [v15] Snapshot merujuk rule yang TIDAK WUJUD (yatim — rule
		# dipadam terus) tidak disenarai dalam sejarah/dashboard.
		booking = self._make_booking_with_snapshot("PR.GONE.99")
		self.assertEqual(
			price_rule_admin.get_price_rule_usage(
				rule="PR.GONE.99")["total"], 0)
		self.assertFalse(any(r["name"] == booking
			for r in price_rule_admin.get_price_rule_usage()["rows"]))
		dash = price_rule_admin.get_price_rule_dashboard()
		self.assertFalse(any(e.get("rule") == "PR.GONE.99"
			for r in dash["recent_usage"]
			for e in (r.get("rules") or [])))
		self.assertFalse(any(r["name"] == "PR.GONE.99"
			for r in dash["top_rules"]))
		# Snapshot VALID (rule wujud) kekal disenarai.
		booking2 = self._make_booking_with_snapshot(self.rule_name)
		self.assertTrue(any(r["name"] == booking2
			for r in price_rule_admin.get_price_rule_usage(
				rule=self.rule_name)["rows"]))

	def test_price_rule_dashboard_guest_rejected(self):
		frappe.set_user("Guest")
		with self.assertRaises(frappe.PermissionError):
			price_rule_admin.get_price_rule_dashboard()

	def test_manager_only_mutations(self):
		# Tour Operator boleh BACA tapi bukan mutasi (cipta/toggle/padam).
		if not frappe.db.exists("Role", "Tour Operator"):
			frappe.get_doc({"doctype": "Role",
				"role_name": "Tour Operator"}).insert()
		operator = "test-prl-operator@example.test"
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
			price_rule_admin.create_price_rule(
				rule_name="Operator Rule",
				discount_type="Percentage",
				valid_from=frappe.utils.add_days(frappe.utils.nowdate(), -1),
				valid_until=frappe.utils.add_days(frappe.utils.nowdate(), 30),
				discount_percent=5,
			)
		with self.assertRaises(frappe.PermissionError):
			price_rule_admin.set_price_rule_active(
				rule=self.rule_name, is_active=0)
		with self.assertRaises(frappe.PermissionError):
			price_rule_admin.delete_price_rule(rule=self.rule_name)
		# Bacaan kekal dibenarkan untuk role desk.
		out = price_rule_admin.get_price_rules()
		self.assertIn("rows", out)

	def test_guest_rejected(self):
		frappe.set_user("Guest")
		with self.assertRaises(frappe.PermissionError):
			price_rule_admin.get_price_rules()
		with self.assertRaises(frappe.PermissionError):
			price_rule_admin.get_price_rule_usage()
		with self.assertRaises(frappe.PermissionError):
			price_rule_admin.create_price_rule(
				rule_name="Guest Rule",
				discount_type="Percentage",
				valid_from=frappe.utils.add_days(frappe.utils.nowdate(), -1),
				valid_until=frappe.utils.add_days(frappe.utils.nowdate(), 30),
				discount_percent=5,
			)
		with self.assertRaises(frappe.PermissionError):
			price_rule_admin.set_price_rule_active(
				rule=self.rule_name, is_active=0)
		with self.assertRaises(frappe.PermissionError):
			price_rule_admin.delete_price_rule(rule=self.rule_name)
