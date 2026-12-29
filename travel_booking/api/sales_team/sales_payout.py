# travel_booking/api/sales_team/sales_payout.py
#
# COMMISSION PAYOUT (v81) — dokumen perakaunan pembayaran komisen sales person.
#
# Kitar hidup dua langkah (Sales Commission Payout, submittable):
#   1. Hantar  → Journal Entry peruntukan pada SYARIKAT PEMBAYAR (Dr Belanja
#               Komisen / Dr Akaun Antara Syarikat · Cr Payable penerima),
#               baris komisen → "In Payout"; baucar bayaran boleh dicetak.
#   2. Rekod Bayaran → Payment Entry (Dr Payable · Cr Bank/Tunai) dirujuk
#               kepada JE tadi; baris komisen → "Paid".
#   Batal → PE & JE dibatalkan, baris kembali "Approved".
#
# Model multi-syarikat (keputusan pemilik D8): tunai dikeluarkan oleh syarikat
# berdaftar sales person; beban kos kekal pada syarikat HASIL setiap baris
# (Sales Commission.company). Bahagian yang kosnya ditanggung syarikat lain
# didebit ke akaun antara syarikat (tetapan Sales Team Settings) dan direkodkan
# pada child company_split — asas jadual cas semula bulanan.
#
# Mata wang: amaun baris ialah dalam mata wang asalnya; penukaran ke mata wang
# payout (a) tepat jika sama, (b) selain itu melalui nilai HQ baris ÷ kadar
# payout→HQ semasa payout dibuat (snapshot pada setiap item). JE & PE dalam
# mata wang syarikat pembayar.
#
# Baki hutang: payout bersih negatif (cth. hanya clawback) merekodkan hutang
# penerima pada akaun payable (JE terbalik); payout berikutnya menolak baki
# debit tersebut secara automatik (item "Carry Forward").

import frappe
from frappe import _
from frappe.utils import flt, nowdate

from travel_booking.api.sales_team.commission_sync import (
	STATUS_APPROVED,
	STATUS_IN_PAYOUT,
	STATUS_PAID,
)
from travel_booking.api.sales_team.lookup import get_rate_to_hq, get_settings, resolve_paying_company

EARNING_TYPES = {"Base", "Tier Bonus", "Head of Sales Bonus"}
DEDUCTION_TYPES = {"Clawback", "Cost Charge", "Advance Recovery"}
TYPE_CARRY = "Carry Forward"
BANK_ACCOUNT_TYPES = ("Bank", "Cash")


# ══════════════════════════════════════════════════
# RESOLUSI — party, akaun, kadar
# ══════════════════════════════════════════════════

def resolve_party(sales_person: str) -> tuple[str, str]:
	"""(party_type, party) penerima payout: Employee jika Sales Person
	mempunyai Employee (dibayar sebagai party Employee), selain itu Supplier
	daripada medan custom_supplier (sales person luar)."""
	meta = frappe.get_meta("Sales Person")
	fields = ["employee"] + (["custom_supplier"] if meta.has_field("custom_supplier") else [])
	row = frappe.db.get_value("Sales Person", sales_person, fields, as_dict=True) or {}
	if row.get("employee"):
		return "Employee", row.employee
	if row.get("custom_supplier"):
		return "Supplier", row.custom_supplier
	frappe.throw(
		_(
			"Sales Person {0} tiada Employee atau Supplier — pautkan pada profil "
			"sebelum payout dibuat."
		).format(sales_person)
	)


def company_accounts(company: str) -> dict:
	"""Akaun GL payout bagi satu syarikat pembayar — tetapan Sales Team
	Settings.company_accounts, dengan lalai automatik jika kosong."""
	configured = frappe._dict()
	for row in frappe.get_all(
		"Sales Team Company Account",
		filters={"parent": "Sales Team Settings", "parenttype": "Sales Team Settings"},
		fields=["company", "commission_account", "payable_account", "inter_company_account"],
	):
		if row.company == company:
			configured = row
			break

	def find(like: str) -> str | None:
		# Akaun antara syarikat mesti BUKAN akaun party / bank — akaun
		# Receivable / Payable memerlukan party pada setiap baris JE.
		return frappe.db.get_value(
			"Account",
			{
				"company": company,
				"is_group": 0,
				"disabled": 0,
				"name": ("like", like),
				"account_type": ("not in", ["Receivable", "Payable", "Bank", "Cash"]),
			},
			"name",
		)

	return {
		# Akaun "Commission on Sales" (COA standard) didahulukan daripada
		# Company.default_expense_account — pada site ini default expense
		# ialah COGS, yang bukan tempat belanja komisen jualan.
		"commission_account": (
			configured.get("commission_account")
			or find("%ommission%")
			or frappe.db.get_value("Company", company, "default_expense_account")
		),
		"payable_account": configured.get("payable_account") or None,
		"inter_company_account": (
			configured.get("inter_company_account") or find("%nter%ompan%") or find("%Due From%")
		),
	}


def party_payable_account(
	party_type: str, party: str, company: str, fallback: str | None = None
) -> str:
	"""Akaun payable penerima — tetapan syarikat, selain itu akaun party
	standard ERPNext (Creditors)."""
	if fallback:
		return fallback
	from erpnext.accounts.party import get_party_account

	account = get_party_account(party_type, party, company) or frappe.db.get_value(
		"Company", company, "default_payable_account"
	)
	if not account:
		frappe.throw(_("Tiada akaun payable bagi {0} pada syarikat {1}.").format(party, company))
	return account


def rate_between(from_currency: str, to_currency: str, as_of: str | None = None) -> float:
	"""1 unit from_currency = ? unit to_currency, melalui kadar HQ (1 jika
	sama). Gagal jelas jika tiada kadar — payout tidak boleh agak."""
	if from_currency == to_currency:
		return 1.0
	if not from_currency or not to_currency:
		frappe.throw(_("Mata wang tidak lengkap untuk penukaran payout."))
	rate_from, _date_a = get_rate_to_hq(from_currency, as_of)
	rate_to, _date_b = get_rate_to_hq(to_currency, as_of)
	if not rate_from or not rate_to:
		frappe.throw(
			_("Kadar pertukaran {0} → {1} tidak dijumpai pada rekod Currency Exchange.").format(
				from_currency, to_currency
			)
		)
	return flt(rate_from / rate_to, 9)


def _hq() -> str:
	return get_settings()["evaluation_currency"]


# ══════════════════════════════════════════════════
# BARIS LAYAK & ITEM
# ══════════════════════════════════════════════════

def eligible_rows(
	sales_person: str, period: str, paying_company: str | None = None,
) -> list[dict]:
	"""Baris Approved sales person bagi period (semua jenis). Baris yang
	dilanggan payout lain tidak termasuk (status bukan Approved). Baris yang
	syarikat pembayar snapshotnya berbeza dikecualikan (syarikat lain yang
	membayar); yang kosong turut layak. Mata wang payout baris TIDAK
	ditapis — ia hanya snapshot; payout menukar apa jua mata wang asal ke
	mata wang payout semasa sales person."""
	rows = frappe.get_all(
		"Sales Commission",
		filters={"sales_person": sales_person, "period": period, "status": STATUS_APPROVED},
		fields=[
			"name", "commission_type", "sales_group", "sales_order", "booking", "company",
			"currency", "paying_company", "payout_currency", "sales_amount", "rate_percent",
			"commission_amount", "fx_rate_to_hq", "commission_amount_hq", "notes", "period",
			"is_reversal", "reverses",
		],
		order_by="creation asc",
	)
	return [
		r for r in rows
		if not paying_company or r.paying_company in (None, "", paying_company)
	]


def _describe(row: dict) -> str:
	kind = row.commission_type
	base = ""
	if flt(row.rate_percent) and flt(row.sales_amount):
		base = f"{flt(row.rate_percent):g}% × {flt(row.sales_amount):,.2f} {row.currency or ''}"
	if kind == "Base":
		return f"Komisen asas {base}".strip()
	if kind == "Tier Bonus":
		return f"Bonus tier {base}".strip()
	if kind == "Head of Sales Bonus":
		group = (
			frappe.db.get_value("Sales Group", row.sales_group, "group_name")
			if row.sales_group
			else ""
		)
		return f"Bonus HoS {base} (jualan group {group})".strip()
	first = next((line for line in (row.notes or "").split("\n") if line.strip()), "")
	return first or kind


def build_items(rows: list[dict], payout_currency: str, as_of: str) -> list[dict]:
	"""Item payout: amaun asal, kadar ke mata wang payout, amaun payout &
	HQ. Penukaran melalui nilai HQ baris (snapshot kelulusan / tutup bulan)
	÷ kadar payout→HQ pada tarikh payout."""
	items = []
	for row in rows:
		amount = flt(row.commission_amount, 2)
		amount_hq = flt(row.commission_amount_hq, 2)
		if row.currency == payout_currency:
			fx = 1.0
			amount_payout = amount
		else:
			if not amount_hq and amount:
				rate, _date = get_rate_to_hq(row.currency, as_of)
				if not rate:
					frappe.throw(
						_("Kadar {0} → mata wang HQ tidak dijumpai bagi baris {1}.").format(
							row.currency, row.name
						)
					)
				amount_hq = flt(amount * rate, 2)
			payout_to_hq = get_rate_to_hq(payout_currency, as_of)[0]
			if not payout_to_hq:
				frappe.throw(
					_("Kadar {0} → mata wang HQ tidak dijumpai.").format(payout_currency)
				)
			amount_payout = flt(amount_hq / payout_to_hq, 2)
			fx = flt(amount_payout / amount, 9) if amount else 0.0
		items.append(
			{
				"commission": row.name,
				"commission_type": row.commission_type,
				"period": row.period,
				"sales_order": row.sales_order,
				"booking": row.booking,
				"revenue_company": row.company,
				"description": _describe(row),
				"currency": row.currency,
				"amount": amount,
				"fx_rate_to_payout": fx,
				"amount_payout": amount_payout,
				"amount_hq": amount_hq,
				"is_deduction": 1 if (row.commission_type in DEDUCTION_TYPES or amount < 0) else 0,
			}
		)
	return items


def carry_forward(company: str, party_type: str, party: str, payable_account: str) -> float:
	"""Baki DEBIT penerima pada akaun payable syarikat — hutang daripada
	payout terdahulu yang bersihnya negatif; ditolak pada payout semasa."""
	balance = frappe.db.sql(
		"""
		SELECT COALESCE(SUM(gl.debit) - SUM(gl.credit), 0)
		FROM `tabGL Entry` gl
		WHERE gl.company = %s AND gl.party_type = %s AND gl.party = %s
		  AND gl.account = %s AND gl.is_cancelled = 0
		""",
		(company, party_type, party, payable_account),
	)[0][0]
	return max(0.0, flt(balance, 2))


def carry_item(amount: float, payout_currency: str, company: str, as_of: str) -> dict:
	rate, _date = get_rate_to_hq(payout_currency, as_of)
	amount_hq = abs(flt(amount * rate, 2)) if rate else 0.0
	return {
		"commission": None,
		"commission_type": TYPE_CARRY,
		"period": None,
		"sales_order": None,
		"booking": None,
		"revenue_company": company,
		"description": "Baki hutang daripada payout terdahulu (ditolak daripada payout ini)",
		"currency": payout_currency,
		"amount": -flt(amount, 2),
		"fx_rate_to_payout": 1.0,
		"amount_payout": -flt(amount, 2),
		"amount_hq": -amount_hq,
		"is_deduction": 1,
	}


# ══════════════════════════════════════════════════
# PENYEDIAAN DOKUMEN (validate)
# ══════════════════════════════════════════════════

def prepare(doc) -> None:
	"""Isi semula payout daripada baris Approved terkini — dipanggil pada
	validate dokumen draf: party, akaun, item, jumlah & agihan syarikat."""
	if doc.docstatus >= 1:
		return
	if not doc.sales_person or not doc.period:
		return
	doc.posting_date = doc.posting_date or nowdate()

	company, currency = resolve_paying_company(doc.sales_person)
	doc.paying_company = doc.paying_company or company
	doc.payout_currency = doc.payout_currency or currency
	if not doc.paying_company:
		frappe.throw(_("Sales Person {0} tiada syarikat pembayar.").format(doc.sales_person))
	if not doc.payout_currency:
		frappe.throw(_("Sales Person {0} tiada mata wang payout.").format(doc.sales_person))

	doc.party_type, doc.party = resolve_party(doc.sales_person)
	accounts = company_accounts(doc.paying_company)
	doc.commission_account = doc.commission_account or accounts["commission_account"]
	if not doc.commission_account:
		frappe.throw(
			_(
				"Tiada akaun belanja komisen bagi syarikat {0} — tetapkan pada Sales Team "
				"Settings > Payout Accounts by Company."
			).format(doc.paying_company)
		)
	doc.payable_account = party_payable_account(
		doc.party_type, doc.party, doc.paying_company, accounts["payable_account"]
	)
	doc.cost_center = doc.cost_center or frappe.db.get_value(
		"Company", doc.paying_company, "cost_center"
	)
	doc.evaluation_currency = _hq()

	rows = eligible_rows(doc.sales_person, doc.period, doc.paying_company)
	items = build_items(rows, doc.payout_currency, doc.posting_date)
	carry = carry_forward(doc.paying_company, doc.party_type, doc.party, doc.payable_account)
	if carry >= 0.005:
		items.append(
			carry_item(carry, doc.payout_currency, doc.paying_company, doc.posting_date)
		)
	doc.set("items", items)

	company_currency = frappe.db.get_value("Company", doc.paying_company, "default_currency")
	rate_to_company = rate_between(doc.payout_currency, company_currency, doc.posting_date)

	gross = deduction = gross_hq = deduction_hq = accrued = 0.0
	shares: dict[str, dict] = {}
	for item in items:
		amount = flt(item["amount_payout"], 2)
		amount_hq = flt(item["amount_hq"], 2)
		if item["is_deduction"]:
			deduction += abs(amount)
			deduction_hq += abs(amount_hq)
		else:
			gross += amount
			gross_hq += amount_hq
		if item["commission_type"] == TYPE_CARRY:
			continue
		accrued += amount
		share = shares.setdefault(
			item["revenue_company"] or doc.paying_company,
			{"amount_payout": 0.0, "amount_hq": 0.0},
		)
		share["amount_payout"] = flt(share["amount_payout"] + amount, 2)
		share["amount_hq"] = flt(share["amount_hq"] + amount_hq, 2)

	doc.row_count = len([i for i in items if i["commission"]])
	doc.gross_amount = flt(gross, 2)
	doc.deduction_amount = flt(deduction, 2)
	doc.net_amount = flt(gross - deduction, 2)
	doc.gross_amount_hq = flt(gross_hq, 2)
	doc.deduction_amount_hq = flt(deduction_hq, 2)
	doc.net_amount_hq = flt(gross_hq - deduction_hq, 2)
	doc.je_amount = flt(accrued * rate_to_company, 2)
	doc.net_amount_company = flt(doc.net_amount * rate_to_company, 2)

	split_rows = []
	for revenue_company, share in sorted(shares.items()):
		inter_company = revenue_company != doc.paying_company
		split_rows.append(
			{
				"company": revenue_company,
				"inter_company": 1 if inter_company else 0,
				"account": accounts["inter_company_account"]
				if inter_company
				else doc.commission_account,
				"amount_payout": share["amount_payout"],
				"amount_hq": share["amount_hq"],
				"note": "Beban kos syarikat hasil — cas semula antara syarikat"
				if inter_company
				else "",
			}
		)
	doc.set("company_split", split_rows)


# ══════════════════════════════════════════════════
# JOURNAL ENTRY & PAYMENT ENTRY
# ══════════════════════════════════════════════════

def _require_accounts_ok(doc) -> None:
	"""Akaun pada payout mesti milik syarikat pembayar dan bukan kumpulan."""
	accounts = [doc.commission_account, doc.payable_account] + [
		split.account for split in doc.company_split if split.inter_company
	]
	if any(split.inter_company and not split.account for split in doc.company_split):
		frappe.throw(
			_(
				"Akaun antara syarikat diperlukan bagi {0} — payout ini merangkumi komisen yang "
				"kosnya ditanggung syarikat hasil lain. Tetapkan Inter-company Receivable "
				"Account pada Sales Team Settings > Payout Accounts by Company."
			).format(doc.paying_company)
		)
	for fieldname, account in zip(("commission_account", "payable_account"), accounts[:2]):
		if not account:
			frappe.throw(_("Akaun {0} belum ditetapkan.").format(fieldname))
	for account in accounts:
		row = frappe.db.get_value(
			"Account", account, ["company", "is_group", "account_type"], as_dict=True
		)
		if not row or row.company != doc.paying_company or row.is_group:
			frappe.throw(
				_("Akaun {0} bukan akaun milik syarikat {1}.").format(account, doc.paying_company)
			)
	# Akaun antara syarikat mesti akaun BUKAN party — akaun Receivable /
	# Payable memerlukan party pada setiap baris Journal Entry (ERPNext).
	for split in doc.company_split:
		if split.inter_company and frappe.db.get_value("Account", split.account, "account_type") in (
			"Receivable", "Payable"
		):
			frappe.throw(
				_(
					"Akaun antara syarikat {0} berjenis Receivable / Payable — gunakan akaun "
					"biasa (cth. Due From Related Company) pada Sales Team Settings."
				).format(split.account)
			)


def _split_amounts_company(doc, rate_to_company: float, total: float) -> list[tuple[object, float]]:
	"""(baris company_split, amaun dalam mata wang syarikat) — baki
	pembundaran pada bahagian terbesar supaya jumlah tepat sama `total`."""
	splits = [
		(split, flt(flt(split.amount_payout, 2) * rate_to_company, 2))
		for split in doc.company_split
		if abs(flt(split.amount_payout, 2)) >= 0.005
	]
	if not splits:
		return []
	splits.sort(key=lambda pair: -abs(pair[1]))
	head = splits[0]
	splits[0] = (head[0], flt(head[1] + total - sum(a for _s, a in splits), 2))
	return splits


def make_journal_entry(doc) -> "frappe.Document":
	"""Journal Entry peruntukan pada syarikat pembayar — belum disimpan.
	Jika peruntukan negatif (hanya tolakan), entri terbalik: Dr Payable
	(hutang penerima) · Cr Belanja / Antara Syarikat."""
	je = frappe.get_doc(
		{
			"doctype": "Journal Entry",
			"voucher_type": "Journal Entry",
			"company": doc.paying_company,
			"posting_date": doc.posting_date,
			"user_remark": (
				f"Peruntukan komisen jualan {doc.sales_person} — bulan {doc.period} "
				f"({doc.name or 'payout baharu'})"
			),
		}
	)
	total = flt(doc.je_amount, 2)
	if abs(total) < 0.005:
		frappe.throw(
			_(
				"Amaun peruntukan sifar — tiada Journal Entry untuk payout ini (tiada baris "
				"komisen bagi period tersebut)."
			)
		)
	positive = total > 0
	company_currency = frappe.db.get_value("Company", doc.paying_company, "default_currency")
	rate = rate_between(doc.payout_currency, company_currency, doc.posting_date)
	for split, amount_company in _split_amounts_company(doc, rate, abs(total)):
		if abs(amount_company) < 0.005:
			continue
		je.append(
			"accounts",
			{
				"account": split.account,
				"debit_in_account_currency": amount_company if positive else 0,
				"credit_in_account_currency": 0 if positive else amount_company,
				"cost_center": doc.cost_center,
				"user_remark": split.company
				+ (" (antara syarikat)" if split.inter_company else ""),
			},
		)
	je.append(
		"accounts",
		{
			"account": doc.payable_account,
			"party_type": doc.party_type,
			"party": doc.party,
			"debit_in_account_currency": 0 if positive else abs(total),
			"credit_in_account_currency": abs(total) if positive else 0,
			"cost_center": doc.cost_center,
		},
	)
	return je


def make_payment_entry(
	doc, paid_from: str, mode_of_payment: str | None = None, reference_no: str | None = None,
	reference_date: str | None = None, posting_date: str | None = None,
) -> "frappe.Document":
	"""Payment Entry (Pay) bagi payout — belum disimpan. Dirujuk kepada JE
	peruntukan (peruntukan penuh period ini); baki hutang terdahulu sudah
	berada sebagai debit pada akaun payable penerima."""
	net = flt(doc.net_amount, 2)
	if net <= 0:
		frappe.throw(
			_(
				"Amaun bersih payout tidak positif — tiada bayaran tunai; hutang direkodkan "
				"melalui Journal Entry dan ditolak pada payout berikutnya."
			)
		)
	acc = frappe.db.get_value(
		"Account",
		paid_from,
		["company", "is_group", "account_type", "account_currency"],
		as_dict=True,
	)
	if not acc or acc.company != doc.paying_company or acc.is_group:
		frappe.throw(
			_("Akaun {0} bukan akaun bank/tunai milik syarikat {1}.").format(
				paid_from, doc.paying_company
			)
		)
	if acc.account_type not in BANK_ACCOUNT_TYPES:
		frappe.throw(_("Akaun {0} bukan akaun jenis Bank / Cash.").format(paid_from))
	if acc.account_currency != doc.payout_currency:
		frappe.throw(
			_("Mata wang akaun {0} ialah {1} — payout ini dalam {2}. Pilih akaun bank yang "
				"sepadan.").format(paid_from, acc.account_currency, doc.payout_currency)
		)
	if mode_of_payment and not frappe.db.exists("Mode of Payment", mode_of_payment):
		frappe.throw(_("Mode of Payment {0} tidak wujud.").format(mode_of_payment))

	posting = posting_date or nowdate()
	company_currency = frappe.db.get_value("Company", doc.paying_company, "default_currency")
	pe = frappe.get_doc(
		{
			"doctype": "Payment Entry",
			"payment_type": "Pay",
			"company": doc.paying_company,
			"posting_date": posting,
			"party_type": doc.party_type,
			"party": doc.party,
			"paid_from": paid_from,
			"paid_to": doc.payable_account,
			"party_account": doc.payable_account,
			"paid_amount": net,
			"received_amount": flt(doc.net_amount_company, 2),
			"cost_center": doc.cost_center,
			"mode_of_payment": mode_of_payment or None,
			"reference_no": reference_no or doc.name,
			"reference_date": reference_date or posting,
			"remarks": (
				f"Bayaran komisen jualan {doc.sales_person} — bulan {doc.period} ({doc.name})"
			),
		}
	)
	if doc.payout_currency != company_currency:
		pe.source_exchange_rate = rate_between(doc.payout_currency, company_currency, posting)
	pe.append(
		"references",
		{
			"reference_doctype": "Journal Entry",
			"reference_name": doc.journal_entry,
			"allocated_amount": flt(doc.net_amount_company, 2),
		},
	)
	return pe


# ══════════════════════════════════════════════════
# KITAR HIDUP — dipanggil controller
# ══════════════════════════════════════════════════

def submit_payout(doc) -> None:
	"""Hantar: kunci baris (In Payout) + Journal Entry peruntukan."""
	if not doc.items:
		frappe.throw(_("Tiada baris komisen Approved bagi payout ini."))
	if not frappe.db.exists("Sales Period Close", doc.period) and not doc.flags.allow_open_period:
		frappe.throw(
			_(
				"Bulan {0} belum ditutup — jalankan Tutup Bulan dahulu (tier & bonus HoS "
				"mesti dimuktamadkan sebelum payout)."
			).format(doc.period)
		)
	_require_accounts_ok(doc)
	for item in doc.items:
		if not item.commission:
			continue
		row = frappe.db.get_value(
			"Sales Commission", item.commission, ["status", "payout"], as_dict=True
		)
		if not row or row.status != STATUS_APPROVED or row.payout:
			frappe.throw(
				_(
					"Baris {0} tidak lagi Approved (sudah dilanggan payout lain). Muat semula "
					"dokumen sebelum hantar."
				).format(item.commission)
			)

	je = make_journal_entry(doc)
	je.insert(ignore_permissions=True)
	je.submit()
	frappe.db.set_value(
		"Sales Commission Payout", doc.name, "journal_entry", je.name, update_modified=False
	)
	doc.journal_entry = je.name
	for item in doc.items:
		if item.commission:
			frappe.db.set_value(
				"Sales Commission",
				item.commission,
				{"status": STATUS_IN_PAYOUT, "payout": doc.name},
			)
	doc.add_comment("Comment", f"Journal Entry {je.name} dicipta (peruntukan komisen).")


def record_payment(
	doc, paid_from: str, mode_of_payment: str | None = None, reference_no: str | None = None,
	reference_date: str | None = None, posting_date: str | None = None,
) -> str:
	"""Langkah 2: Payment Entry dirujuk kepada JE; baris → Paid."""
	if doc.docstatus != 1:
		frappe.throw(_("Hantar payout dahulu sebelum rekod bayaran."))
	if doc.payment_entry:
		frappe.throw(_("Bayaran sudah direkodkan ({0}).").format(doc.payment_entry))
	pe = make_payment_entry(
		doc, paid_from, mode_of_payment, reference_no, reference_date, posting_date
	)
	pe.insert(ignore_permissions=True)
	pe.submit()
	frappe.db.set_value(
		"Sales Commission Payout",
		doc.name,
		{
			"payment_entry": pe.name,
			"paid_from": paid_from,
			"mode_of_payment": mode_of_payment or None,
			"reference_no": reference_no or None,
			"reference_date": reference_date or pe.posting_date,
		},
		update_modified=False,
	)
	frappe.db.set_value(
		"Sales Commission", {"payout": doc.name}, "status", STATUS_PAID, update_modified=False
	)
	return pe.name


def cancel_payout(doc) -> None:
	"""Batal: batalkan PE (jika disubmit) dan JE; baris kembali Approved."""
	if doc.payment_entry and frappe.db.get_value(
		"Payment Entry", doc.payment_entry, "docstatus"
	) == 1:
		frappe.get_doc("Payment Entry", doc.payment_entry).cancel()
	if doc.journal_entry and frappe.db.get_value(
		"Journal Entry", doc.journal_entry, "docstatus"
	) == 1:
		frappe.get_doc("Journal Entry", doc.journal_entry).cancel()
	frappe.db.set_value(
		"Sales Commission",
		{"payout": doc.name},
		{"status": STATUS_APPROVED, "payout": None},
		update_modified=False,
	)
