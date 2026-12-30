# Copyright (c) 2026, WargaPrihatin and Contributors
# See license.txt

"""Ujian INTEGRASI — pengurusan Sales Person (Consultant) pada page
Booking Info (Travel Manager), rail "Sales & Channel":

- manage_trip_booking.set_booking_sales_person — tukar/buang consultant:
  gate TM/SM, Booking.sales_person berubah, baris Sales Team SEMUA SO
  submitted dalam registri ditulis semula (100%), clear mengosongkan,
  dan Sales Person tidak sah / disabled / group node ditolak.
- manage_trip_booking.get_booking_profile — payload membawa sales_person +
  sales_person_name + senarai pilihan sales_persons.

Fixture pakej/harga/paksi currency diimport daripada test_booking_amendments
(satu sumber). Semua mutasi berlaku dalam transaksi kelas IntegrationTestCase
dan di-rollback — tiada data kekal. Kesan sampingan (Telegram/SMS) di-mock
supaya ujian tidak menghantar apa-apa keluar; db.commit() di-no-op-kan.
"""

from importlib import import_module
from unittest.mock import patch

import frappe
from frappe.tests import IntegrationTestCase

from travel_booking.api import manage_trip_booking as mtb
from travel_booking.api.constants import TRAVEL_ITEM_CODE
from travel_booking.api.so_helpers import _item_spec
from travel_booking.api.test_booking_amendments import (
	_axis_default,
	_make_booking,
	_make_primary_so,
	_price_fixture,
)

_TG = "erpnext_telegram_integration.erpnext_telegram_integration.doctype."
_TELEGRAM = _TG + "telegram_notification.telegram_notification"
_SMS = _TG + "sms_notification.sms_notification"
OPERATOR = "test-sp-operator@example.test"


class BookingSalesPersonTestCase(IntegrationTestCase):
	@classmethod
	def setUpClass(cls):
		super().setUpClass()
		cls.fx = _price_fixture()
		cls.axis = _axis_default()
		cls.tgd = frappe.db.get_value("Travel Date", {"is_a_cruise_trip": 1}, "name") \
			or frappe.db.get_value("Travel Date", {}, "name")
		cls.customers = frappe.get_all("Customer", limit=1, pluck="name")

	def _fixture_ok(self):
		return bool(self.fx and self.axis and self.tgd and self.customers)

	def _mock(self, target, attr, **kwargs):
		patcher = patch.object(target, attr, **kwargs)
		patcher.start()
		self.addCleanup(patcher.stop)

	def setUp(self):
		super().setUp()
		frappe.set_user("Administrator")
		# Tanpa commit & tanpa kesan keluar (Telegram / SMS).
		self._mock(frappe.db, "commit", new=lambda *a, **kw: None)
		self._mock(import_module(_TELEGRAM), "run_telegram_notifications")
		self._mock(import_module(_SMS), "run_sms_notifications")

	def tearDown(self):
		frappe.set_user("Administrator")
		super().tearDown()

	# ── Fixture ───────────────────────────────────────────────

	def _sales_person(self, suffix, is_group=0, enabled=1):
		"""Sales Person ujian — anak pohon bila root sedia ada (Nested Set
		nekut satu root sahaja), root bila pokok masih kosong."""
		name = ("SP Group " if is_group else "SP Test ") + suffix
		if frappe.db.exists("Sales Person", name):
			return name
		root = frappe.get_all("Sales Person", filters={"is_group": 1},
			pluck="name", order_by="lft", limit=1)
		doc = frappe.get_doc({
			"doctype": "Sales Person",
			"sales_person_name": name,
			"is_group": is_group,
			"enabled": enabled,
			**( {"parent_sales_person": root[0]} if root else {}),
		})
		doc.insert(ignore_permissions=True)
		return name

	def _make_case(self):
		"""Booking 1 pax dengan SO utama submitted — cermin _make_case
		test_booking_payments."""
		if not self._fixture_ok():
			self.skipTest("fixture site ujian tidak lengkap")
		fx, axis = self.fx, self.axis
		customer = self.customers[0]
		lines = [{
			"item_code": TRAVEL_ITEM_CODE,
			"item_name": "{0} (Cabin 1) — Main Guest".format(fx.cat_low),
			"qty": 1,
			"rate": float(fx.adult_low),
			"uom": "Nos",
			"description": ("Test Trip | Test Group | {0} | Cabin 1 | "
							"Main Guest").format(fx.cat_low),
		}]
		so = _make_primary_so(customer, axis.get("currency"),
		                      axis.get("company"), axis.get("selling_price_list"), lines)
		b = _make_booking("RTESTSP" + frappe.utils.random_string(4).upper(),
		                  customer, self.tgd, so,
		                  [_item_spec(fx.cat_low, 1, "Main Guest", fx.adult_low)])
		return b, so

	def _operator(self):
		"""Tour Operator: akses page ada (MANAGE_TRIP_ROLES) TAPI bukan TM/SM."""
		if not frappe.db.exists("Role", "Tour Operator"):
			frappe.get_doc({"doctype": "Role", "role_name": "Tour Operator"}).insert()
		if not frappe.db.exists("User", OPERATOR):
			frappe.get_doc({
				"doctype": "User", "email": OPERATOR, "first_name": "SP Operator",
				"roles": [{"role": "Tour Operator"}],
			}).insert(ignore_permissions=True)
		return OPERATOR

	@staticmethod
	def _so_team(so_name):
		return frappe.get_all("Sales Team",
			filters={"parenttype": "Sales Order", "parent": so_name},
			fields=["sales_person", "allocated_percentage"],
			order_by="idx asc")

	# ══════════════════════════════════════════════
	# TUKAR CONSULTANT — set_booking_sales_person
	# ══════════════════════════════════════════════

	def test_set_updates_booking_and_so_team(self):
		b, so = self._make_case()
		sp1 = self._sales_person("Awal")
		sp2 = self._sales_person("Baharu")

		out = mtb.set_booking_sales_person(booking=b.name, sales_person=sp1)
		self.assertEqual(out["sales_person"], sp1)
		self.assertTrue(out["updated_sos"])
		self.assertEqual(frappe.db.get_value("Booking", b.name, "sales_person"), sp1)
		team = self._so_team(so.name)
		self.assertEqual([r.sales_person for r in team], [sp1])
		self.assertAlmostEqual(float(team[0].allocated_percentage), 100.0)

		# Tukar — consultant kedua MENGGANTIKAN yang pertama (SO ditulis semula).
		out2 = mtb.set_booking_sales_person(booking=b.name, sales_person=sp2)
		self.assertEqual(out2["sales_person"], sp2)
		self.assertEqual(frappe.db.get_value("Booking", b.name, "sales_person"), sp2)
		self.assertEqual([r.sales_person for r in self._so_team(so.name)], [sp2])

		# Nilai sama → tiada perubahan (changed=False, tiada SO disentuh).
		out3 = mtb.set_booking_sales_person(booking=b.name, sales_person=sp2)
		self.assertEqual(out3["sales_person"], sp2)
		self.assertEqual(out3["updated_sos"], [])

	def test_clear_removes_consultant_and_so_rows(self):
		b, so = self._make_case()
		sp = self._sales_person("Buang")
		mtb.set_booking_sales_person(booking=b.name, sales_person=sp)
		self.assertEqual(frappe.db.get_value("Booking", b.name, "sales_person"), sp)

		out = mtb.set_booking_sales_person(booking=b.name, sales_person="")
		self.assertEqual(out["sales_person"], "")
		self.assertIsNone(frappe.db.get_value("Booking", b.name, "sales_person"))
		self.assertEqual(self._so_team(so.name), [])

	def test_rejects_invalid_disabled_and_group(self):
		b, so = self._make_case()
		sp = self._sales_person("Sah")
		out = mtb.set_booking_sales_person(booking=b.name, sales_person=sp)
		self.assertEqual(out["sales_person"], sp)

		# Tiada dalam master → ditolak, nilai lama kekal.
		with self.assertRaises(frappe.ValidationError):
			mtb.set_booking_sales_person(booking=b.name, sales_person="No Such Person")
		self.assertEqual(frappe.db.get_value("Booking", b.name, "sales_person"), sp)

		# Disabled → ditolak.
		disabled = self._sales_person("Lumpuh", enabled=1)
		frappe.db.set_value("Sales Person", disabled, "enabled", 0)
		with self.assertRaises(frappe.ValidationError):
			mtb.set_booking_sales_person(booking=b.name, sales_person=disabled)

		# Node group (jabatan) → ditolak — atribusi mesti individu.
		group = self._sales_person("Kumpulan", is_group=1)
		with self.assertRaises(frappe.ValidationError):
			mtb.set_booking_sales_person(booking=b.name, sales_person=group)

		self.assertEqual(frappe.db.get_value("Booking", b.name, "sales_person"), sp)
		self.assertEqual([r.sales_person for r in self._so_team(so.name)], [sp])

	def test_requires_manager_role(self):
		# Tour Operator: akses page ada TAPI tukar consultant = TM/SM sahaja.
		user = self._operator()
		b, _so = self._make_case()
		sp = self._sales_person("Gate")
		frappe.set_user(user)
		with self.assertRaises(frappe.PermissionError):
			mtb.set_booking_sales_person(booking=b.name, sales_person=sp)
		frappe.set_user("Administrator")
		self.assertEqual(frappe.db.get_value("Booking", b.name, "sales_person") or "", "")

	def test_profile_carries_sales_person(self):
		b, _so = self._make_case()
		sp = self._sales_person("Profil")
		mtb.set_booking_sales_person(booking=b.name, sales_person=sp)
		out = mtb.get_booking_profile(booking=b.name)
		p = out["profile"]
		self.assertEqual(p["sales_person"], sp)
		self.assertEqual(p["sales_person_name"], sp)
		self.assertIn(sp, [x["name"] for x in p["sales_persons"]])
