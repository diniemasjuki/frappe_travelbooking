# Copyright (c) 2026, WargaPrihatin and Contributors
# See license.txt

"""Integration tests untuk API Konfigurasi (config_admin.py).

Corak IntegrationTestCase (rollback automatik antara test):
- Definitions generik: list_master / save_master (cipta + kemaskini) /
  padam untuk Flight Airline (senarai putih).
- Senarai putih ketat: master luar MASTERS ditolak (PermissionError).
- link_options: doctype luar senarai putih ditolak; Country sah pulangan.
- App/Website settings: get pulangan medan senarai putih; save mengubah
  nilai Travel Settings.
- Gate: Guest ditolak untuk bacaan & tulis.
"""

import frappe
from frappe.tests import IntegrationTestCase

from travel_booking.api import config_admin


class ConfigAdminGateTestCase(IntegrationTestCase):
	def tearDown(self):
		frappe.set_user("Administrator")
		super().tearDown()

	def test_guest_rejected(self):
		frappe.set_user("Guest")
		with self.assertRaises(frappe.PermissionError):
			config_admin.list_master(master="Flight Airline")
		with self.assertRaises(frappe.PermissionError):
			config_admin.get_app_settings()
		with self.assertRaises(frappe.PermissionError):
			config_admin.save_master(
				master="Flight Airline", name="", values={})

	def test_unknown_master_rejected(self):
		with self.assertRaises(frappe.PermissionError):
			config_admin.list_master(master="Booking")

	def test_link_options_allowlist(self):
		with self.assertRaises(frappe.PermissionError):
			config_admin.link_options(doctype="Booking")
		out = config_admin.link_options(doctype="Country")
		self.assertIsInstance(out, list)


class ConfigAdminMasterTestCase(IntegrationTestCase):
	def setUp(self):
		super().setUp()
		frappe.set_user("Administrator")

	def tearDown(self):
		frappe.set_user("Administrator")
		super().tearDown()

	def test_create_update_delete_master(self):
		# Cipta (name kosong — autoname field:airline_code).
		out = config_admin.save_master(
			master="Flight Airline", name="",
			values={"airline_code": "TA", "airline_name": "Test Air CXT",
			        "enabled": 1})
		name = out["name"]
		self.assertEqual(name, "TA")
		self.assertTrue(frappe.db.exists("Flight Airline", name))

		# Kemaskini medan senarai putih.
		config_admin.save_master(
			master="Flight Airline", name=name,
			values={"airline_name": "Test Air B", "enabled": 0})
		self.assertEqual(
			frappe.db.get_value("Flight Airline", name, "airline_name"),
			"Test Air B")

		# Senarai merangkumi rekod baharu.
		rows = config_admin.list_master(
			master="Flight Airline", search="Test Air B")
		self.assertTrue(any(r["name"] == name for r in rows["rows"]))

		# Padam.
		config_admin.delete_master(master="Flight Airline", name=name)
		self.assertFalse(frappe.db.exists("Flight Airline", name))

	def test_save_master_ignores_out_of_allowlist_fields(self):
		out = config_admin.save_master(
			master="Flight Airline", name="",
			values={"airline_code": "TB", "airline_name": "Test Air 2",
			        "owner": "hacker@example.test"})
		name = out["name"]
		# Medan luar senarai putih TIADA kesan (owner kekal Administrator).
		self.assertEqual(
			frappe.db.get_value("Flight Airline", name, "owner"),
			"Administrator")
		config_admin.delete_master(master="Flight Airline", name=name)


class ConfigAdminSettingsTestCase(IntegrationTestCase):
	def setUp(self):
		super().setUp()
		frappe.set_user("Administrator")

	def tearDown(self):
		frappe.set_user("Administrator")
		super().tearDown()

	def test_app_settings_roundtrip(self):
		out = config_admin.get_app_settings()
		self.assertIn("default_deposit_percent", out)
		self.assertIn("tables", out)
		self.assertIn("organizers", out)

		old = frappe.db.get_single_value(
			"Travel Settings", "default_deposit_percent")
		config_admin.save_app_settings(
			values={"default_deposit_percent": 30})
		self.assertEqual(
			frappe.db.get_single_value(
				"Travel Settings", "default_deposit_percent"),
			30)
		# Pulihkan (rollback IntegrationTestCase sudah; ini untuk jaminan
		# bila dijalankan tanpa rollback).
		config_admin.save_app_settings(values={"default_deposit_percent": old})

	def test_website_settings_get(self):
		out = config_admin.get_website_settings()
		self.assertIn("date_display_format", out)
		self.assertIn("geo_currency_enabled", out)
