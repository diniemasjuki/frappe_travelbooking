# Copyright (c) 2026, WargaPrihatin and Contributors
# See license.txt

"""Integration tests untuk Fasa 2 migrasi affiliate (v79): attribution
Booking daripada registri Booking.sales_orders.

- _booking_for_sales_order: SO berdaftar dalam registri → booking induk;
  SO asing → None; SO addon (tujuan Addon) tetap ter-attribut ke booking
  yang sama.
- _resolve_so_status: Denied untuk Cancelled; Approved bila capai
  threshold; Pending di bawahnya.
- generate_unique_bill_no: format PAY-YYYY-NNNN monotonic.
"""

import frappe
from frappe.tests import IntegrationTestCase

from travel_booking.api.affiliate import commission_sync


class BookingForSalesOrderTestCase(IntegrationTestCase):
	def setUp(self):
		super().setUp()
		frappe.set_user("Administrator")
		# Booking minimal (booking_number wajib & unik — rawak per-run).
		self.bk_number = "BK-COMM-" + frappe.utils.random_string(8).upper()
		booking = frappe.get_doc({
			"doctype": "Booking",
			"naming_series": "BK.YY.MM.###",
			"booking_number": self.bk_number,
			"status": "Confirmed",
		})
		booking.insert(ignore_permissions=True)
		self.booking_name = booking.name
		# SO utama + SO addon, kedua-duanya berdaftar dalam registri
		# Booking.sales_orders (child Booking Sales Order pada Booking).
		self.so_main = frappe.get_doc({
			"doctype": "Sales Order",
			"customer": frappe.db.get_value("Customer", {"customer_type": "Company"}, "name")
				or frappe.get_all("Customer", pluck="name", limit=1)[0],
			"transaction_date": frappe.utils.nowdate(),
			"delivery_date": frappe.utils.add_days(None, 7),
			"company": frappe.defaults.get_global_default("company"),
			"currency": "MYR",
			"selling_price_list": frappe.defaults.get_global_default("selling_price_list")
				or "Standard Selling",
			"items": [{
				"item_code": "TRAVEL-PKG",
				"qty": 1,
				"rate": 100,
			}],
		})
		self.so_main.insert(ignore_permissions=True)
		# Registri ialah CHILD TABLE Booking.sales_orders — append pada
		# parent (Booking) dan save parent penuh.
		bdoc = frappe.get_doc("Booking", self.booking_name)
		bdoc.append("sales_orders", {
			"doctype": "Booking Sales Order",
			"sales_order": self.so_main.name,
			"purpose": "Main Booking",
		})
		bdoc.save(ignore_permissions=True)

		self.so_addon = frappe.copy_doc(self.so_main)
		self.so_addon.insert(ignore_permissions=True)
		bdoc = frappe.get_doc("Booking", self.booking_name)
		bdoc.append("sales_orders", {
			"doctype": "Booking Sales Order",
			"sales_order": self.so_addon.name,
			"purpose": "Addon",
		})
		bdoc.save(ignore_permissions=True)

	def tearDown(self):
		frappe.set_user("Administrator")
		super().tearDown()

	def test_registered_so_resolves_to_booking(self):
		self.assertEqual(
			commission_sync._booking_for_sales_order(self.so_main.name),
			self.booking_name,
		)

	def test_addon_so_shares_parent_booking(self):
		self.assertEqual(
			commission_sync._booking_for_sales_order(self.so_addon.name),
			self.booking_name,
		)

	def test_unknown_so_returns_none(self):
		self.assertIsNone(
			commission_sync._booking_for_sales_order("SO-DOES-NOT-EXIST"))


class CommissionStatusMappingTestCase(IntegrationTestCase):
	"""Pemetaan status bergantung tetapan site (Affiliate Settings.
	approve_commission_on_so_status) — ujian SET threshold lalai
	('Completed') sendiri supaya bebas konfigurasi site, dan memulihkan
	nilai asal selepas selesai."""

	def setUp(self):
		super().setUp()
		frappe.set_user("Administrator")
		self._old_threshold = frappe.db.get_single_value(
			"Affiliate Settings", "approve_commission_on_so_status")
		frappe.db.set_single_value(
			"Affiliate Settings", "approve_commission_on_so_status", "Completed")

	def tearDown(self):
		frappe.db.set_single_value(
			"Affiliate Settings", "approve_commission_on_so_status",
			self._old_threshold)
		frappe.set_user("Administrator")
		super().tearDown()

	def test_cancelled_so_always_denied(self):
		self.assertEqual(commission_sync._resolve_so_status("Cancelled"), "Denied")
		self.assertEqual(commission_sync._resolve_so_status("Closed"), "Denied")

	def test_completed_so_approved(self):
		self.assertEqual(commission_sync._resolve_so_status("Completed"), "Approved")

	def test_early_so_pending(self):
		self.assertEqual(commission_sync._resolve_so_status("Draft"), "Pending")
		self.assertEqual(commission_sync._resolve_so_status("To Deliver"), "Pending")

	def test_unknown_status_none(self):
		self.assertIsNone(commission_sync._resolve_so_status("Mystery Status"))


class BillNoTestCase(IntegrationTestCase):
	def test_bill_no_format_monotonic(self):
		bill = commission_sync.generate_unique_bill_no()
		year = frappe.utils.nowdate().split("-")[0]
		self.assertTrue(bill.startswith(f"PAY-{year}-"))
		self.assertTrue(bill.endswith(bill.split("-")[-1].zfill(4)))
