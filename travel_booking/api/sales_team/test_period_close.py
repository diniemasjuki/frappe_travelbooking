# Copyright (c) 2026, WargaPrihatin and Contributors
# See license.txt

"""Ujian integrasi TUTUP BULAN (v81) — Tier Bonus, Bonus Head of Sales,
snapshot Sales Period Close, idempoten, kaskad penolakan bonus dan
pelarasan bonus yang sudah dibayar."""

import frappe
from frappe.tests import IntegrationTestCase
from frappe.utils import nowdate

from travel_booking.api.sales_team import commission_sync, period_close
from travel_booking.api.sales_team._test_support import SalesTeamTestMixin


class SalesPeriodCloseTestCase(SalesTeamTestMixin, IntegrationTestCase):
	def _type(self, commission_type, period=None, **extra):
		filters = {
			"period": period or self.period,
			"commission_type": commission_type,
			"is_reversal": 0,
			# diasingkan kepada group ujian — site boleh mempunyai data sebenar
			# bagi period yang sama
			"sales_group": self.group_name,
		}
		filters.update(extra)
		return frappe.get_all("Sales Commission", filters=filters, fields=["*"],
			order_by="creation asc")

	def _plan(self, res):
		"""Pelan group ujian daripada keputusan tutup bulan (keputusan
		merangkumi semua group pada site)."""
		return next(g for g in res["groups"] if g["sales_group"] == self.group_name)

	def _close(self, rate=1000, months_back=1):
		"""SO p1 (100%) diluluskan bagi period lepas + tutup bulan."""
		self.period = self._past_period(months_back)
		so = self._make_so([(self.p1, 100)], rate=rate)
		self._approve_rows(so.name, self.period)
		return so, period_close.close_month(self.period)

	# ── penciptaan bonus ──
	def test_close_creates_tier_bonus_and_head_bonus(self):
		so, res = self._close(rate=600000)
		base = self._rows(so.name)[0]
		tier = self._type("Tier Bonus")
		self.assertEqual(len(tier), 1)
		tier = tier[0]
		self.assertEqual((tier.sales_person, tier.base_commission, tier.status), (self.p1, base.name, "Approved"))
		# tier 3% − base 2% = 1% × 600,000 (mata wang order, tiada FX pada payout ahli)
		self.assertEqual((tier.sales_amount, tier.rate_percent, tier.commission_amount), (600000, 1, 6000))
		self.assertEqual((tier.currency, tier.company, tier.period), ("MYR", so.company, self.period))

		head = self._type("Head of Sales Bonus")
		self.assertEqual(len(head), 1)
		head = head[0]
		self.assertEqual((head.sales_person, head.rate_percent, head.commission_amount), (self.p1, 4, 24000))
		# bonus HoS dalam mata wang HQ; beban kos pada syarikat hasil
		self.assertEqual((head.currency, head.company, head.sales_amount), ("MYR", so.company, 600000))
		self.assertIsNone(head.base_commission)

		snap = frappe.get_doc("Sales Period Close", self.period)
		self.assertEqual(snap.name, self.period)
		g = next(g for g in snap.groups if g.sales_group == self.group_name)
		self.assertEqual((g.sales_group, g.approved_sales_hq, g.tier_rate_percent, g.bonus_rate_percent),
			(self.group_name, 600000, 3, 1))
		self.assertEqual((g.head_bonus_percent, g.head_bonus_hq, g.tier_bonus_hq), (4, 24000, 6000))
		plan = self._plan(res)
		self.assertEqual((plan["tier_bonus_hq"], plan["head_bonus_hq"], plan["adjustment_hq"]), (6000, 24000, 0))
		self.assertEqual(res["warnings"], [])
		# [v82] tutup bulan juga menulis balik komisen muktamad ke dokumen —
		# order ujian ini (SO p1) sekurang-kurangnya terjejas.
		self.assertGreaterEqual(res["orders_written_back"], 1)

	def test_close_below_threshold_has_no_tier_bonus(self):
		so, res = self._close(rate=400000)
		self.assertEqual(self._type("Tier Bonus"), [])
		head = self._type("Head of Sales Bonus")
		self.assertEqual((len(head), head[0].commission_amount), (1, 16000))
		g = next(g for g in frappe.get_doc("Sales Period Close", self.period).groups
			if g.sales_group == self.group_name)
		self.assertEqual((g.tier_rate_percent, g.bonus_rate_percent), (2, 0))
		self.assertEqual(self._plan(res)["tier_bonus_hq"], 0)

	def test_head_bonus_split_by_revenue_company(self):
		"""Group dengan jualan daripada dua syarikat hasil → bonus HoS dipecah
		ikut bahagian syarikat (asas cas semula antara syarikat)."""
		self.period = self._past_period()
		company = frappe.defaults.get_global_default("company")
		other = frappe.get_all("Company", filters={"name": ("!=", company)}, pluck="name")[0]
		self._commission(sales_amount=750, sales_amount_hq=750, commission_amount=15, commission_amount_hq=15)
		self._commission(company=other, sales_amount=250, sales_amount_hq=250, commission_amount=5,
			commission_amount_hq=5)
		period_close.close_month(self.period)
		rows = {r.company: r for r in self._type("Head of Sales Bonus")}
		self.assertEqual(sorted(rows), sorted([company, other]))
		# 4% × 1000 = 40 → 30 / 10 ikut nisbah 750 : 250
		self.assertEqual(rows[company].commission_amount, 30)
		self.assertEqual(rows[other].commission_amount, 10)

	def test_dry_run_writes_nothing(self):
		self._close(rate=1000)
		for r in self._type("Head of Sales Bonus") + self._type("Tier Bonus"):
			frappe.delete_doc("Sales Commission", r.name, force=True)
		res = period_close.close_month(self.period, dry_run=True)
		self.assertTrue(res["dry_run"])
		self.assertEqual(self._plan(res)["head_bonus_hq"], 40)
		self.assertEqual(self._type("Head of Sales Bonus"), [])

	def test_close_is_idempotent(self):
		self._close(rate=600000)
		period_close.close_month(self.period)
		self.assertEqual(len(self._type("Tier Bonus")), 1)
		self.assertEqual(len(self._type("Head of Sales Bonus")), 1)
		self.assertEqual(frappe.db.count("Sales Period Close", {"period": self.period}), 1)
		self.assertIn(self.group_name, [g.sales_group for g in frappe.get_doc(
			"Sales Period Close", self.period).groups])

	# ── validation ──
	def test_close_rejects_unfinished_month(self):
		current = nowdate()[:7]
		self.assertRaises(frappe.ValidationError, period_close.close_month, current)
		self.assertRaises(frappe.ValidationError, period_close.close_month, "2026-13")
		# pra-tonton bulan berjalan dibenarkan
		self.assertEqual(period_close.close_month(current, dry_run=True)["period"], current)

	# ── pembatalan selepas tutup bulan ──
	def test_denied_base_after_close_denies_tier_bonus(self):
		so, _res = self._close(rate=600000)
		so.cancel()
		self.assertEqual(self._rows(so.name)[0].status, "Denied")
		self.assertEqual(self._type("Tier Bonus")[0].status, "Denied")
		# Bonus HoS belum diselesaikan → ditulis semula pada penutupan semula
		# (jualan diluluskan kini 0 → tiada bonus).
		period_close.close_month(self.period)
		self.assertEqual(self._type("Head of Sales Bonus", status="Approved"), [])
		g = next(g for g in frappe.get_doc("Sales Period Close", self.period).groups
			if g.sales_group == self.group_name)
		self.assertEqual((g.approved_sales_hq, g.head_bonus_hq), (0, 0))

	def test_denied_base_after_payout_claws_back_bonus(self):
		so, _res = self._close(rate=600000)
		base = frappe.db.get_value(
			"Sales Commission", self._rows(so.name)[0].name,
			["name", "status", "notes", "currency", "sales_amount", "commission_amount", "period"],
			as_dict=True,
		)
		tier = self._type("Tier Bonus")[0]
		frappe.db.set_value("Sales Commission", base.name, "status", "Paid")
		frappe.db.set_value("Sales Commission", tier.name, "status", "Paid")
		base.status = "Paid"
		commission_sync._apply_status(base, commission_sync.STATUS_DENIED, "test")
		claws = {
			r.reverses: r.commission_amount
			for r in frappe.get_all(
				"Sales Commission", filters={"is_reversal": 1}, fields=["reverses", "commission_amount"])
		}
		# clawback komisen asal DAN bonus tier yang sudah dibayar
		self.assertEqual(claws.get(base.name), -12000)
		self.assertEqual(claws.get(tier.name), -6000)
		self.assertEqual(frappe.db.get_value("Sales Commission", tier.name, "status"), "Paid")

	def test_reclose_creates_adjustment_for_paid_head_bonus(self):
		so, _res = self._close(rate=600000)
		head = self._type("Head of Sales Bonus")[0]
		frappe.db.set_value("Sales Commission", head.name, "status", "Paid")
		# semua jualan group dibatalkan selepas bonus HoS dibayar
		base = frappe.db.get_value(
			"Sales Commission", self._rows(so.name)[0].name,
			["name", "status", "notes", "currency", "sales_amount", "commission_amount", "period"],
			as_dict=True,
		)
		frappe.db.set_value("Sales Commission", base.name, "status", "Paid")
		base.status = "Paid"
		commission_sync._apply_status(base, commission_sync.STATUS_DENIED, "test")
		res = period_close.close_month(self.period)
		adj = self._type("Adjustment")
		self.assertEqual(len(adj), 1)
		self.assertEqual((adj[0].sales_person, adj[0].commission_amount, adj[0].status),
			(self.p1, -24000, "Approved"))
		self.assertEqual(self._plan(res)["adjustment_hq"], -24000)
		# penutupan semula KEDUA tidak menggandakan pelarasan
		period_close.close_month(self.period)
		self.assertEqual(len(self._type("Adjustment")), 1)

	def test_fx_snapshot_uses_period_end_rate(self):
		rate = frappe.get_all("Currency Exchange", filters={"from_currency": "SGD", "to_currency": "MYR"},
			fields=["exchange_rate", "date"], order_by="date desc", limit=1)
		if not rate:
			self.skipTest("tiada rekod Currency Exchange SGD→MYR pada site ujian")
		self.period = self._past_period()
		# baris Approved tanpa snapshot FX → tutup bulan mengisinya (kadar setakat akhir bulan)
		self._commission(currency="SGD", fx_rate_to_hq=None, sales_amount_hq=None, commission_amount_hq=None)
		period_close.close_month(self.period)
		row = self._type("Base")[0]
		expected = frappe.utils.flt(20 * frappe.utils.flt(rate[0].exchange_rate), 2)
		self.assertEqual(row.commission_amount_hq, expected)
		self.assertEqual(row.fx_rate_to_hq, frappe.utils.flt(rate[0].exchange_rate, 9))
