# Copyright (c) 2026, WargaPrihatin and Contributors
# See license.txt

"""Ujian integrasi COMMISSION PAYOUT (v81) — Journal Entry peruntukan,
Payment Entry, kuncian baris komisen, pembatalan, hutang (baki negatif) &
tolakan automatik, agihan antara syarikat dan mata wang payout berbeza.

Dokumen GL (JE / PE) diwujudkan dalam transaksi ujian dan di-rollback oleh
runner — tiada kesan pada data sebenar site."""

import frappe
from frappe.tests import IntegrationTestCase
from frappe.utils import flt

from travel_booking.api import sales_team_admin
from travel_booking.api.sales_team import lookup, period_close, sales_payout
from travel_booking.api.sales_team._test_support import SalesTeamTestMixin


class SalesPayoutTestCase(SalesTeamTestMixin, IntegrationTestCase):
	def setUp(self):
		super().setUp()
		self.period = self._past_period()
		self.company = frappe.defaults.get_global_default("company")
		self.company_currency = frappe.db.get_value("Company", self.company, "default_currency")
		self.supplier = frappe.get_all("Supplier", pluck="name", order_by="name", limit=1)[0]
		# p2 = sales person luar (Supplier) berdaftar pada syarikat default.
		frappe.db.set_value("Sales Person", self.p2, {
			"custom_supplier": self.supplier, "custom_paying_company": self.company,
			"custom_payout_currency": None,
		}, update_modified=False)
		lookup.clear_lookup_cache()
		# Bonus HoS dimatikan supaya angka payout bersih (hanya baris yang diuji).
		frappe.db.set_value("Sales Group", self.group_name, "head_bonus_percent", 0)
		self.bank = frappe.db.get_value(
			"Account",
			{"company": self.company, "is_group": 0, "account_type": "Bank",
			 "account_currency": self.company_currency},
			"name",
		)
		self.row = self._commission()
		period_close.close_month(self.period)

	def _account(self, **filters):
		filters.setdefault("company", self.company)
		filters.setdefault("is_group", 0)
		return frappe.db.get_value("Account", filters, "name")

	def _payout(self, sales_person=None, period=None, submit=True):
		doc = frappe.get_doc({
			"doctype": "Sales Commission Payout",
			"sales_person": sales_person or self.p2,
			"period": period or self.period,
		}).insert()
		if submit:
			doc.submit()
		return frappe.get_doc("Sales Commission Payout", doc.name)

	def _je_lines(self, payout):
		return frappe.get_all(
			"Journal Entry Account", filters={"parent": payout.journal_entry},
			fields=["account", "debit", "credit", "party_type", "party"], order_by="idx",
		)

	def _gl_lines(self, voucher_type, voucher_no):
		return frappe.get_all(
			"GL Entry", filters={"voucher_type": voucher_type, "voucher_no": voucher_no,
				"is_cancelled": 0},
			fields=["account", "debit", "credit"], order_by="account",
		)

	# ── langkah 1: hantar ──
	def test_submit_creates_accrual_je_and_locks_rows(self):
		payout = self._payout()
		self.assertEqual(payout.docstatus, 1)
		# baris komisen dikunci
		row = frappe.db.get_value("Sales Commission", self.row.name, ["status", "payout"], as_dict=True)
		self.assertEqual((row.status, row.payout), ("In Payout", payout.name))
		# JE peruntukan pada syarikat pembayar: Dr Belanja Komisen · Cr Payable (party)
		je = frappe.db.get_value("Journal Entry", payout.journal_entry,
			["docstatus", "company", "total_debit"], as_dict=True)
		self.assertEqual((je.docstatus, je.company, je.total_debit), (1, self.company, 20))
		expense = self._account(name=("like", "%ommission%"))
		payable = frappe.db.get_value("Account", payout.payable_account, "account_type")
		self.assertEqual(payable, "Payable")
		lines = {(l.account, l.debit, l.credit, l.party): l for l in self._je_lines(payout)}
		self.assertEqual(lines[(expense, 20, 0, None)].party, None)
		self.assertEqual(lines[(payout.payable_account, 0, 20, self.supplier)].party_type, "Supplier")
		# GL & jumlah dokumen
		self.assertEqual(payout.party_type, "Supplier")
		self.assertEqual((payout.gross_amount, payout.deduction_amount, payout.net_amount), (20, 0, 20))
		self.assertEqual((payout.je_amount, payout.net_amount_company), (20, 20))
		self.assertEqual(payout.company_split[0].inter_company, 0)
		self.assertEqual(len(self._gl_lines("Journal Entry", payout.journal_entry)), 2)

	def test_payout_requires_closed_period(self):
		other = self._past_period(months_back=4)
		frappe.db.set_value("Sales Commission", self.row.name, "period", other)
		je_before = frappe.db.count("Journal Entry")
		self.assertRaises(frappe.ValidationError, self._payout, period=other)
		# tiada JE terperangkap daripada percubaan yang gagal
		self.assertEqual(frappe.db.count("Journal Entry"), je_before)

	def test_payout_requires_party(self):
		# p1 tiada Employee / Supplier
		self.assertRaises(frappe.ValidationError, self._payout, sales_person=self.p1)

	def test_row_already_in_payout_cannot_be_reused(self):
		self._payout()
		self.assertRaises(frappe.ValidationError, self._payout)

	# ── langkah 2: rekod bayaran ──
	def test_record_payment_creates_pe_and_marks_paid(self):
		payout = self._payout()
		payout.record_payment(self.bank, reference_no="TT-9001", posting_date=frappe.utils.nowdate())
		payout = frappe.get_doc("Sales Commission Payout", payout.name)
		pe = frappe.get_doc("Payment Entry", payout.payment_entry)
		self.assertEqual(pe.docstatus, 1)
		self.assertEqual((pe.payment_type, pe.party_type, pe.party), ("Pay", "Supplier", self.supplier))
		self.assertEqual((pe.paid_from, pe.paid_to), (self.bank, payout.payable_account))
		self.assertEqual((flt(pe.paid_amount), flt(pe.received_amount)), (20, 20))
		self.assertEqual(pe.references[0].reference_name, payout.journal_entry)
		self.assertEqual(pe.reference_no, "TT-9001")
		self.assertEqual(frappe.db.get_value("Sales Commission", self.row.name, "status"), "Paid")
		# baki party pada akaun payable = sifar selepas bayaran
		self.assertEqual(sales_payout.carry_forward(
			self.company, "Supplier", self.supplier, payout.payable_account), 0)
		self.assertEqual(payout.reference_no, "TT-9001")
		# bayaran kedua ditolak
		self.assertRaises(frappe.ValidationError, payout.record_payment, self.bank)

	def test_record_payment_rejects_mismatched_bank_currency(self):
		payout = self._payout()
		other = frappe.db.get_value(
			"Account",
			{"company": self.company, "is_group": 0, "account_type": ("in", ["Bank", "Cash"]),
			 "account_currency": ("!=", self.company_currency)},
			"name",
		)
		if not other:
			self.skipTest("tiada akaun bank/tunai mata wang lain pada site ujian")
		self.assertRaises(frappe.ValidationError, payout.record_payment, other)

	# ── pembatalan ──
	def test_cancel_restores_rows_and_cancels_gl(self):
		payout = self._payout()
		payout.record_payment(self.bank)
		payout = frappe.get_doc("Sales Commission Payout", payout.name)
		je, pe = payout.journal_entry, payout.payment_entry
		payout.cancel()
		self.assertEqual(frappe.db.get_value("Journal Entry", je, "docstatus"), 2)
		self.assertEqual(frappe.db.get_value("Payment Entry", pe, "docstatus"), 2)
		row = frappe.db.get_value("Sales Commission", self.row.name, ["status", "payout"], as_dict=True)
		self.assertEqual((row.status, row.payout), ("Approved", None))
		# baris boleh dibayar semula melalui payout baharu
		again = self._payout()
		self.assertEqual(frappe.db.get_value("Sales Commission", self.row.name, "payout"), again.name)

	# ── hutang: bersih negatif → JE terbalik, ditolak pada payout berikutnya ──
	def test_negative_net_records_debt_then_carries_forward(self):
		self._commission(commission_type="Clawback", is_reversal=1, sales_amount=0, rate_percent=0,
			commission_amount=-50, sales_amount_hq=0, commission_amount_hq=-50)
		payout = self._payout()
		self.assertEqual((payout.gross_amount, payout.deduction_amount, payout.net_amount), (20, 50, -30))
		self.assertEqual(payout.je_amount, -30)
		lines = {(l.account, l.debit, l.credit): l for l in self._je_lines(payout)}
		self.assertIn((payout.payable_account, 30, 0), lines)   # Dr payable = hutang penerima
		expense = self._account(name=("like", "%ommission%"))
		self.assertIn((expense, 0, 30), lines)
		self.assertRaises(frappe.ValidationError, payout.record_payment, self.bank)
		self.assertEqual(sales_payout.carry_forward(
			self.company, "Supplier", self.supplier, payout.payable_account), 30)

		# Period berikutnya: earning 40 − hutang 30 = bayaran tunai 10
		period2 = self._past_period(months_back=2)
		self._commission(period=period2, sales_amount=2000, sales_amount_hq=2000,
			commission_amount=40, commission_amount_hq=40)
		period_close.close_month(period2)
		payout2 = self._payout(period=period2)
		carries = [i for i in payout2.items if i.commission_type == "Carry Forward"]
		self.assertEqual(len(carries), 1)
		self.assertEqual(carries[0].amount_payout, -30)
		self.assertEqual((payout2.gross_amount, payout2.deduction_amount, payout2.net_amount), (40, 30, 10))
		self.assertEqual(payout2.je_amount, 40)      # peruntukan penuh period (JE Cr 40)
		payout2.record_payment(self.bank)
		payout2 = frappe.get_doc("Sales Commission Payout", payout2.name)
		pe = frappe.get_doc("Payment Entry", payout2.payment_entry)
		self.assertEqual((flt(pe.paid_amount), flt(pe.references[0].allocated_amount)), (10, 10))
		# Dr 30 (hutang) + Dr 10 (PE) − Cr 40 (JE) = 0
		self.assertEqual(sales_payout.carry_forward(
			self.company, "Supplier", self.supplier, payout2.payable_account), 0)

	# ── antara syarikat ──
	def test_inter_company_split_debits_inter_company_account(self):
		sg = frappe.get_all("Company", filters={"default_currency": "SGD"}, pluck="name")[0]
		self._commission(company=sg, currency="SGD", fx_rate_to_hq=3.2, sales_amount=1000,
			sales_amount_hq=3200, commission_amount=20, commission_amount_hq=64)
		# Akaun antara syarikat mesti akaun BUKAN party (Receivable/Payable
		# memerlukan party pada baris JE) — gunakan akaun biasa milik syarikat.
		inter_account = frappe.db.sql(
			"""SELECT name FROM `tabAccount` WHERE company = %s AND is_group = 0
			   AND (account_type IS NULL OR account_type = '') ORDER BY name LIMIT 1""",
			(self.company,),
		)[0][0]
		settings = frappe.get_single("Sales Team Settings")
		settings.append("company_accounts", {
			"company": self.company, "inter_company_account": inter_account,
		})
		settings.save(ignore_permissions=True)

		payout = self._payout()
		# 20 MYR + 20 SGD (nilai HQ 64) → 84 MYR; semua dibayar syarikat MYR
		self.assertEqual(payout.net_amount, 84)
		splits = {s.company: s for s in payout.company_split}
		self.assertEqual(splits[self.company].inter_company, 0)
		self.assertEqual((splits[sg].inter_company, splits[sg].amount_payout, splits[sg].account),
			(1, 64, inter_account))
		lines = {(l.account, l.debit): l for l in self._je_lines(payout)}
		expense = self._account(name=("like", "%ommission%"))
		self.assertIn((expense, 20), lines)
		self.assertIn((inter_account, 64), lines)
		self.assertEqual(self._je_lines(payout)[-1].credit, 84)
		# jadual cas semula: syarikat pembayar → syarikat hasil
		recharge = sales_team_admin.get_inter_company_recharge(period=self.period)["rows"]
		self.assertEqual([(r["paying_company"], r["revenue_company"], r["amount"]) for r in recharge],
			[(self.company, sg, 64)])

	def test_inter_company_requires_account_setup(self):
		sg = frappe.get_all("Company", filters={"default_currency": "SGD"}, pluck="name")[0]
		self._commission(company=sg, currency="SGD", fx_rate_to_hq=3.2, sales_amount=1000,
			sales_amount_hq=3200, commission_amount=20, commission_amount_hq=64)
		configured = frappe.get_all("Sales Team Company Account",
			filters={"parent": "Sales Team Settings"}, pluck="name")
		if configured or frappe.db.get_value(
			"Account", {"company": self.company, "is_group": 0, "name": ("like", "%nter%ompan%")}, "name"
		):
			self.skipTest("site ujian sudah mempunyai tetapan akaun antara syarikat")
		self.assertRaises(frappe.ValidationError, self._payout)

	# ── mata wang payout berbeza daripada syarikat ──
	def test_payout_in_override_currency_converts(self):
		rate = frappe.get_all("Currency Exchange", filters={"from_currency": "SGD", "to_currency": "MYR"},
			fields=["exchange_rate"], order_by="date desc", limit=1)
		cash_sgd = self._account(account_type=("in", ("Bank", "Cash")), account_currency="SGD")
		if not rate or not cash_sgd:
			self.skipTest("tiada kadar SGD→MYR / akaun SGD pada site ujian")
		fx = flt(rate[0].exchange_rate)
		frappe.db.set_value("Sales Person", self.p2, "custom_payout_currency", "SGD", update_modified=False)
		lookup.clear_lookup_cache()

		payout = self._payout()
		self.assertEqual(payout.payout_currency, "SGD")
		item = payout.items[0]
		self.assertEqual(flt(item.amount_payout), flt(20 / fx, 2))
		self.assertEqual(flt(payout.net_amount), flt(20 / fx, 2))
		# JE & PE kekal dalam mata wang syarikat (MYR)
		self.assertEqual(flt(payout.je_amount), 20)
		self.assertEqual(flt(payout.net_amount_company), 20)
		self.assertEqual(frappe.db.get_value("Journal Entry", payout.journal_entry, "total_debit"), 20)
		payout.record_payment(cash_sgd)
		pe = frappe.get_doc("Payment Entry", frappe.db.get_value(
			"Sales Commission Payout", payout.name, "payment_entry"))
		self.assertEqual((flt(pe.paid_amount), flt(pe.received_amount)), (flt(20 / fx, 2), 20))
		self.assertEqual(flt(pe.source_exchange_rate), fx)
		self.assertEqual(frappe.db.get_value("Sales Commission", self.row.name, "status"), "Paid")

	def test_employee_party_payout(self):
		"""Sales person yang mempunyai Employee dibayar sebagai party Employee
		(akaun payable party standard) — laluan berbeza daripada Supplier."""
		employees = frappe.get_all("Employee", filters={"status": "Active"}, pluck="name", limit=1)
		if not employees:
			self.skipTest("tiada Employee pada site ujian")
		employee = employees[0]
		# ERPNext: seorang Employee hanya boleh dipautkan kepada SATU Sales Person —
		# buang pautan sedia ada dalam transaksi ujian (di-rollback oleh runner).
		frappe.db.set_value("Sales Person", {"employee": employee}, "employee", None, update_modified=False)
		frappe.db.set_value("Sales Person", self.p2,
			{"employee": employee, "custom_supplier": None}, update_modified=False)
		payout = self._payout()
		self.assertEqual((payout.party_type, payout.party), ("Employee", employee))
		self.assertEqual(frappe.db.get_value("Account", payout.payable_account, "account_type"), "Payable")
		payout.record_payment(self.bank, reference_no="EMP-1")
		payout = frappe.get_doc("Sales Commission Payout", payout.name)
		pe = frappe.get_doc("Payment Entry", payout.payment_entry)
		self.assertEqual((pe.party_type, pe.party), ("Employee", employee))
		self.assertEqual(frappe.db.get_value("Sales Commission", self.row.name, "status"), "Paid")

	# ── baucar bayaran (Print Format Jinja) ──
	def test_voucher_renders_for_paid_payout(self):
		# payout pertama dikunci baris → tambah clawback → batalkan → payout semula
		self._payout().cancel()
		self._commission(commission_type="Clawback", is_reversal=1, sales_amount=0, rate_percent=0,
			commission_amount=-5, sales_amount_hq=0, commission_amount_hq=-5)
		payout = self._payout()
		payout.record_payment(self.bank, reference_no="VOU-1")
		payout = frappe.get_doc("Sales Commission Payout", payout.name)
		self.assertEqual(flt(payout.net_amount), 15)
		months = ["January", "February", "March", "April", "May", "June", "July", "August",
			"September", "October", "November", "December"]
		period_label = f"{months[int(self.period[5:7]) - 1]} {self.period[:4]}"

		html = frappe.render_template(
			frappe.db.get_value("Print Format", "Sales Commission Voucher", "html"),
			{"doc": payout},
		)
		for expected in (
			"COMMISSION PAYMENT VOUCHER", payout.name, "MA Inc.", "Paid", "Deductions",
			"15.00", "VOU-1", period_label,
		):
			self.assertIn(expected, html)
		# tiada baris antara syarikat pada payout ini
		self.assertNotIn("Cost borne by revenue company", html)

	# ── API admin ──
	def test_admin_api_preview_options_and_create(self):
		options = sales_team_admin.get_sales_payout_options(period=self.period)
		recipient = next(r for r in options["recipients"] if r["sales_person"] == self.p2)
		self.assertTrue(recipient["party_ready"])
		self.assertEqual(recipient["payout_currency"], "MYR")
		preview = sales_team_admin.get_sales_payout_preview(self.p2, self.period)
		self.assertTrue(preview["preview"])
		self.assertEqual((preview["net_amount"], preview["status"]), (20, "Preview"))
		self.assertIn(self.bank, [a["name"] for a in preview["bank_accounts"]])
		created = sales_team_admin.create_sales_payout({"sales_person": self.p2, "period": self.period})
		self.assertEqual((created["docstatus"], created["status"], created["net_amount"]), (1, "In Payout", 20))
		self.assertIn("download_pdf", created["print_url"])
		self.assertIn(created["name"], [r["name"] for r in
			sales_team_admin.get_sales_payouts(period=self.period)["rows"]])
		self.assertIn(created["name"], [p["name"] for p in
			sales_team_admin.get_sales_period_close(self.period)["payouts"]])
		paid = sales_team_admin.record_sales_payout_payment({
			"name": created["name"], "paid_from": self.bank, "reference_no": "API-1",
		})
		self.assertEqual(paid["status"], "Paid")
		cancelled = sales_team_admin.cancel_sales_payout(created["name"])
		self.assertEqual(cancelled["status"], "Cancelled")
		self.assertEqual(frappe.db.get_value("Sales Commission", self.row.name, "status"), "Approved")
		self.assertRaises(frappe.ValidationError, sales_team_admin.get_sales_payout_options,
			period=self._past_period(months_back=5))
