# Copyright (c) 2026, WargaPrihatin and Contributors
# See license.txt

"""Pembantu bersama ujian modul Sales Team (bukan modul ujian — namanya
sengaja TIDAK bermula dengan 'test_' supaya tidak dikutip oleh runner).

SalesTeamTestMixin menyediakan transaksi ujian (di-rollback oleh runner):
node group + 2 Sales Person dalam pokok, Sales Group dengan tier lalai
(HoS = p1), Sales Order TRAVEL-PKG dengan sales_team, dan pembantu
kelulusan / penutup bulan untuk ujian Fasa 2.
"""

from unittest.mock import patch

import frappe
from frappe.utils import add_days, flt, nowdate

from travel_booking.api.sales_team import commission_sync, lookup
from travel_booking.api.sales_team.tiers import default_tiers
from travel_booking.api.so_helpers import _link_booking_sales_order


class SalesTeamTestMixin:
	def setUp(self):
		super().setUp()
		frappe.set_user("Administrator")
		lookup.clear_lookup_cache()
		tag = frappe.utils.random_string(6).upper()

		root = frappe.db.get_value(
			"Sales Person", {"parent_sales_person": ("is", "not set")}, "name"
		)
		if not root:
			root = self._make_person("Sales Team", is_group=1)
		self.node = self._make_person(f"ST Test Group {tag}", is_group=1, parent=root)
		self.p1 = self._make_person(f"ST Test Ali {tag}", parent=self.node)
		self.p2 = self._make_person(f"ST Test Abu {tag}", parent=self.node)
		self.group = frappe.get_doc(
			{
				"doctype": "Sales Group",
				"group_name": f"ST Test Group {tag}",
				"sales_person_node": self.node,
				"head_of_sales": self.p1,
				"tiers": default_tiers(),
			}
		).insert(ignore_permissions=True)
		self.group_name = self.group.name

		self.customer = (
			frappe.db.get_value("Customer", {"customer_type": "Individual"}, "name")
			or frappe.get_all("Customer", pluck="name", limit=1)[0]
		)
		# Item travel mesti "Grant Commission" supaya amount_eligible_for_
		# commission > 0 (dalam transaksi ujian — di-rollback).
		frappe.db.set_value("Item", "TRAVEL-PKG", "grant_commission", 1)

	def tearDown(self):
		frappe.set_user("Administrator")
		lookup.clear_lookup_cache()
		super().tearDown()

	# ── pembantu ──
	def _make_person(self, name, is_group=0, parent=None):
		doc = frappe.get_doc(
			{
				"doctype": "Sales Person",
				"sales_person_name": name,
				"is_group": is_group,
				"enabled": 1,
			}
		)
		if parent:
			doc.parent_sales_person = parent
		doc.insert(ignore_permissions=True)
		return doc.name

	def _make_so(self, team, rate=1000, submit=True):
		doc = frappe.get_doc(
			{
				"doctype": "Sales Order",
				"customer": self.customer,
				"transaction_date": nowdate(),
				"delivery_date": add_days(nowdate(), 7),
				"company": frappe.defaults.get_global_default("company"),
				"currency": "MYR",
				"items": [{"item_code": "TRAVEL-PKG", "qty": 1, "rate": rate}],
				"sales_team": [
					{"sales_person": person, "allocated_percentage": pct}
					for person, pct in team
				],
			}
		)
		doc.insert(ignore_permissions=True)
		if submit:
			doc.submit()
		return doc

	def _rows(self, so_name):
		return frappe.get_all(
			"Sales Commission",
			filters={"sales_order": so_name, "commission_type": "Base", "is_reversal": 0},
			fields=["name", "sales_person", "status", "sales_amount", "rate_percent",
				"commission_amount", "sales_group", "paying_company", "payout_currency",
				"currency", "company", "fx_rate_to_hq", "commission_amount_hq", "period",
				"notes", "booking"],
			order_by="creation asc",
		)

	def _make_empty_booking(self):
		return frappe.get_doc(
			{
				"doctype": "Booking",
				"naming_series": "BK.YY.MM.###",
				"booking_number": "BK-ST-" + frappe.utils.random_string(8).upper(),
				"status": "Confirmed",
			}
		).insert(ignore_permissions=True)

	def _make_booking(self, so, purpose="Main Booking"):
		booking = frappe.get_doc(
			{
				"doctype": "Booking",
				"naming_series": "BK.YY.MM.###",
				"booking_number": "BK-ST-" + frappe.utils.random_string(8).upper(),
				"status": "Confirmed",
			}
		).insert(ignore_permissions=True)
		booking.append(
			"sales_orders",
			{"doctype": "Booking Sales Order", "sales_order": so.name, "purpose": purpose},
		)
		booking.save(ignore_permissions=True)
		return booking


	def _invoice(self, name, status, amount, is_return=0):
		return frappe._dict(
			{"name": name, "status": status, "grand_total": amount, "currency": "MYR",
			 "is_return": is_return}
		)

	# ── pembantu Fasa 2 (tutup bulan & payout) ──
	def _approve_rows(self, so_name, period):
		"""Luluskan semua baris Base satu SO (invois bayar penuh) dan tetapkan
		period kelulusan."""
		total = flt(frappe.db.get_value("Sales Order", so_name, "grand_total"))
		with patch.object(
			commission_sync, "_order_invoices",
			return_value=[self._invoice("SI-ST-PAID", "Paid", total)],
		):
			commission_sync._sync_order_status(so_name)
		for row in self._rows(so_name):
			frappe.db.set_value(
				"Sales Commission", row.name, "period", period, update_modified=False
			)

	def _past_period(self, months_back=1):
		"""Period YYYY-MM yang sudah tamat (lalai: bulan lepas)."""
		first = frappe.utils.get_first_day(frappe.utils.add_months(nowdate(), -months_back))
		return first.strftime("%Y-%m")

	def _commission(self, **kwargs):
		"""Cipta satu baris Sales Commission terus (uji payout tanpa SO)."""
		fields = {
			"doctype": "Sales Commission",
			"sales_person": self.p2,
			"sales_group": self.group_name,
			"commission_type": "Base",
			"status": "Approved",
			"period": self._past_period(),
			"company": frappe.defaults.get_global_default("company"),
			"currency": "MYR",
			"paying_company": frappe.defaults.get_global_default("company"),
			"payout_currency": "MYR",
			"sales_amount": 1000,
			"rate_percent": 2,
			"commission_amount": 20,
			"fx_rate_to_hq": 1,
			"hq_currency": "MYR",
			"sales_amount_hq": 1000,
			"commission_amount_hq": 20,
		}
		fields.update(kwargs)
		return frappe.get_doc(fields).insert(ignore_permissions=True)
