# Copyright (c) 2026, WargaPrihatin and Contributors
# See license.txt

"""Ujian integrasi TULIS BALIK KOMISEN (v82) — projeksi lejar Sales
Commission ke atas dokumen jualan.

Yang disahkan: amaun base ditulis balik semasa submit SO (masa nyata),
draf tidak disentuh, estimasi ikut tier SEMASA prestasi group (kaskad
sibling — order lain dalam group/bulan sama turut dikemas kini), nilai
MUKTAMAD selepas tutup bulan (mod Akhir pada snapshot Booking), cermin
Sales Invoice, penyifar semasa pembatalan SO / clawback, dan suis
write-back pada Sales Team Settings.
"""

import frappe
from frappe.tests import IntegrationTestCase

from travel_booking.api.sales_team import (
	commission_sync,
	commission_writeback,
	period_close,
)
from travel_booking.api.sales_team._test_support import SalesTeamTestMixin
from travel_booking.api.sales_team.lookup import clear_lookup_cache


def _so_team(parent_name, parenttype="Sales Order"):
	"""Baris Sales Team satu dokumen {sales_person: row}."""
	rows = frappe.get_all(
		"Sales Team",
		filters={"parent": parent_name, "parenttype": parenttype},
		fields=["sales_person", "commission_rate", "incentives"],
	)
	return {r.sales_person: r for r in rows}


class SalesCommissionWritebackTestCase(SalesTeamTestMixin, IntegrationTestCase):
	# ── masa nyata: submit SO ──
	def test_submit_writes_back_base_amount(self):
		so = self._make_so([(self.p1, 60), (self.p2, 40)])
		by = _so_team(so.name)
		# 60% × 1,000 = 600 asas × 2% = 12; kadar berkesan = base sahaja.
		self.assertEqual(by[self.p1].incentives, 12)
		self.assertEqual(by[self.p1].commission_rate, 2)
		self.assertEqual(by[self.p2].incentives, 8)

	def test_draft_is_not_written(self):
		so = self._make_so([(self.p1, 100)], submit=False)
		self.assertFalse(_so_team(so.name)[self.p1].incentives)

	# ── masa nyata: estimasi ikut prestasi group semasa ──
	def test_sibling_estimate_follows_running_tier(self):
		# SO1 400k → tier 2% (prestasi group 400k). SO2 600k mengangkat
		# prestasi group kepada 1,000,000 → tier 4% → SO1 DITULIS BALIK
		# secara kaskad kepada kadar berkesan 4% tanpa disentuh.
		so1 = self._make_so([(self.p1, 100)], rate=400000)
		self.assertEqual(_so_team(so1.name)[self.p1].commission_rate, 2)
		self.assertEqual(_so_team(so1.name)[self.p1].incentives, 8000)

		so2 = self._make_so([(self.p2, 100)], rate=600000)
		by1 = _so_team(so1.name)
		self.assertEqual(by1[self.p1].commission_rate, 4)
		self.assertEqual(by1[self.p1].incentives, 16000)
		# SO2 sendiri dinilai pada tier semasa yang sama.
		self.assertEqual(_so_team(so2.name)[self.p2].incentives, 24000)

	# ── tutup bulan: kadar muktamad + snapshot Booking ──
	def test_close_locks_final_and_booking_snapshot(self):
		so = self._make_so([(self.p1, 100)], rate=600000)
		booking = self._make_booking(so)
		# Estimasi masa nyata sudah mencapai tier 3% (prestasi group 600k
		# ≥ 500,000.01) — nilai sama seperti kadar muktamad untuk order ini.
		self.assertEqual(_so_team(so.name)[self.p1].incentives, 18000)
		self.assertEqual(_so_team(so.name)[self.p1].commission_rate, 3)
		# Sebelum tutup bulan: mod masih Estimasi.
		self.assertEqual(
			frappe.db.get_value("Booking", booking.name, "commission_status"), "Estimasi"
		)

		self.period = self._past_period()
		self._approve_rows(so.name, self.period)
		res = period_close.close_month(self.period)
		self.assertGreaterEqual(res["orders_written_back"], 1)

		by = _so_team(so.name)
		# tier 3% − base 2% = bonus 1% → berkesan 3%: 12,000 + 6,000 = 18,000.
		self.assertEqual(by[self.p1].commission_rate, 3)
		self.assertEqual(by[self.p1].incentives, 18000)

		book = frappe.db.get_value(
			"Booking", booking.name,
			["commission_amount", "commission_rate", "commission_status",
				"commission_period"],
			as_dict=True,
		)
		self.assertEqual(book.commission_amount, 18000)
		self.assertEqual(book.commission_rate, 3)
		self.assertEqual(book.commission_status, "Akhir")
		self.assertEqual(book.commission_period, self.period)

	# ── cermin Sales Invoice ──
	def test_invoice_rows_are_mirrored(self):
		from erpnext.selling.doctype.sales_order.mapper import make_sales_invoice

		so = self._make_so([(self.p1, 100)], rate=1000)
		# Mapper ERPNext menyalin sales_team SO → SI.
		si = make_sales_invoice(so.name)
		si.insert(ignore_permissions=True)
		si.submit()

		commission_writeback.writeback_order_commission(so.name)
		by = _so_team(si.name, parenttype="Sales Invoice")
		self.assertEqual(by[self.p1].incentives, 20)
		self.assertEqual(by[self.p1].commission_rate, 2)

	# ── penyifar ──
	def test_cancel_zeroes_written_amount(self):
		so = self._make_so([(self.p1, 100)], rate=1000)
		self.assertEqual(_so_team(so.name)[self.p1].incentives, 20)
		so.cancel()
		self.assertEqual(_so_team(so.name)[self.p1].incentives, 0)

	def test_clawback_reduces_written_net(self):
		so = self._make_so([(self.p1, 100)], rate=1000)
		booking = self._make_booking(so)
		self.period = self._past_period()
		self._approve_rows(so.name, self.period)
		period_close.close_month(self.period)
		self.assertEqual(_so_team(so.name)[self.p1].incentives, 20)

		# Baris sudah dibayar → booking dibatalkan → clawback penuh −20.
		row = self._rows(so.name)[0]
		frappe.db.set_value("Sales Commission", row.name, "status", "Paid")
		frappe.db.set_value("Booking", booking.name, "status", "Cancelled")
		commission_sync.on_booking_update(frappe.get_doc("Booking", booking.name), None)

		by = _so_team(so.name)
		self.assertEqual(by[self.p1].incentives, 0)  # 20 base − 20 clawback
		self.assertEqual(
			frappe.db.get_value("Booking", booking.name, "commission_amount"), 0
		)

	# ── suis tetapan ──
	def test_toggle_off_disables_writeback(self):
		frappe.db.set_value(
			"Sales Team Settings", "Sales Team Settings", "writeback_sales_team", 0
		)
		clear_lookup_cache()
		so = self._make_so([(self.p1, 100)])
		self.assertFalse(_so_team(so.name)[self.p1].incentives)
