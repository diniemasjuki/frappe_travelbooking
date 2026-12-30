# Copyright (c) 2026, WargaPrihatin and Contributors
# See license.txt

"""Pencarian bersama modul Sales Team — tetapan, group, syarikat pembayar dan
kadar tukaran ke mata wang HQ. Bacaan sahaja; tiada kesan sampingan.

Cache per-request (frappe.local) supaya hook yang berjalan beberapa kali
dalam satu transaksi (SO → SI → PE) tidak mengulang query yang sama. Ujian
yang mengubah tetapan / master memanggil clear_lookup_cache().
"""

import frappe
from frappe.utils import cint, flt, getdate, today

_SETTINGS = "tb_st_settings"
_FX = "tb_st_fx"
_GROUP = "tb_st_group"
_GROUPS = "tb_st_groups"


def clear_lookup_cache() -> None:
	for attr in (_SETTINGS, _FX, _GROUP, _GROUPS):
		if hasattr(frappe.local, attr):
			delattr(frappe.local, attr)
	frappe.clear_document_cache("Sales Team Settings", "Sales Team Settings")


def get_settings() -> dict:
	"""Sales Team Settings sebagai dict (cache per-request)."""
	cached = getattr(frappe.local, _SETTINGS, None)
	if cached is not None:
		return cached

	doc = frappe.get_cached_doc("Sales Team Settings")
	# [v82] write-back dibaca MENTAH daripada tabSingles — frappe.get_doc
	# mempra-isi medan Single yang tiada baris dengan nilai lalai doctype
	# (bukan None), jadi `doc.get()` tidak boleh membezakan "belum pernah
	# disimpan". Tiada baris = default AKTIF (default 1); baris "0" = OFF.
	_writeback = frappe.db.get_singles_dict("Sales Team Settings").get(
		"writeback_sales_team"
	)
	cached = {
		"evaluation_currency": doc.evaluation_currency or "MYR",
		"hq_company": doc.hq_company or None,
		"default_base_rate": flt(doc.default_base_rate),
		"commission_on_addons": bool(doc.commission_on_addons),
		"approve_commission_on_si_status": doc.approve_commission_on_si_status or "Paid",
		"clawback_on_cancel": bool(doc.clawback_on_cancel),
		"fx_max_age_days": cint(doc.fx_max_age_days),
		"writeback_sales_team": True if _writeback is None else bool(cint(_writeback)),
	}
	setattr(frappe.local, _SETTINGS, cached)
	return cached


def _active_groups() -> list[dict]:
	"""Sales Group aktif yang mempunyai node pokok, dengan sempadan lft/rgt
	node — satu query untuk semua node."""
	cached = getattr(frappe.local, _GROUPS, None)
	if cached is not None:
		return cached

	rows = frappe.get_all(
		"Sales Group",
		filters={"status": "Active", "sales_person_node": ("is", "set")},
		fields=["name", "sales_person_node", "base_rate_percent"],
	)
	bounds = {
		b.name: b
		for b in frappe.get_all(
			"Sales Person",
			filters={"name": ["in", [r.sales_person_node for r in rows]]},
			fields=["name", "lft", "rgt"],
		)
	} if rows else {}
	cached = [
		{
			"name": r.name,
			"node": r.sales_person_node,
			"lft": bounds[r.sales_person_node].lft,
			"rgt": bounds[r.sales_person_node].rgt,
			"base_rate_percent": flt(r.base_rate_percent),
		}
		for r in rows
		if r.sales_person_node in bounds and bounds[r.sales_person_node].lft is not None
	]
	setattr(frappe.local, _GROUPS, cached)
	return cached


def _deepest(groups: list[dict], lft: float, rgt: float) -> str | None:
	"""Group yang mengandungi (lft, rgt) — node paling dalam menang jika
	group bersarang."""
	matches = [g for g in groups if g["lft"] <= lft and rgt <= g["rgt"]]
	if not matches:
		return None
	return max(matches, key=lambda g: g["lft"])["name"]


def resolve_sales_group(sales_person: str | None) -> str | None:
	"""Sales Group aktif yang mengandungi sales person ini — ikut pokok
	Sales Person (Sales Group.sales_person_node ialah ancestor). None jika
	tiada group (komisen kadar base sahaja, tiada tier)."""
	if not sales_person:
		return None
	cache = getattr(frappe.local, _GROUP, None)
	if cache is None:
		cache = {}
		setattr(frappe.local, _GROUP, cache)
	if sales_person in cache:
		return cache[sales_person]

	bounds = frappe.db.get_value("Sales Person", sales_person, ["lft", "rgt"], as_dict=True)
	resolved = None
	if bounds and bounds.lft is not None:
		resolved = _deepest(_active_groups(), bounds.lft, bounds.rgt)
	cache[sales_person] = resolved
	return resolved


def map_sales_groups(sales_persons: list[str]) -> dict[str, str | None]:
	"""resolve_sales_group secara pukal — dua query sahaja walau berapa
	ratus sales person (kegunaan direktori Travel Manager)."""
	names = [n for n in dict.fromkeys(sales_persons or []) if n]
	if not names:
		return {}
	groups = _active_groups()
	if not groups:
		return dict.fromkeys(names)
	out: dict[str, str | None] = {}
	for row in frappe.get_all(
		"Sales Person", filters={"name": ["in", names]}, fields=["name", "lft", "rgt"]
	):
		out[row.name] = _deepest(groups, row.lft, row.rgt)
	return out


def base_rate_for(sales_group: str | None) -> float:
	"""Kadar base ahli — tetapan group, jika kosong lalai Sales Team Settings."""
	if sales_group:
		rate = flt(frappe.db.get_value("Sales Group", sales_group, "base_rate_percent"))
		if rate > 0:
			return rate
	return flt(get_settings()["default_base_rate"])


def resolve_paying_company(sales_person: str | None) -> tuple[str | None, str | None]:
	"""(syarikat pembayar, mata wang payout) bagi seorang sales person.

	Syarikat pembayar = syarikat BERDAFTAR (custom_paying_company), lalai
	syarikat Employee. Mata wang payout = custom_payout_currency, lalai mata
	wang syarikat pembayar. Feature-detect medan custom supaya selamat sebelum
	migrate.
	"""
	if not sales_person:
		return None, None
	meta = frappe.get_meta("Sales Person")
	fields = ["employee"]
	if meta.has_field("custom_paying_company"):
		fields.append("custom_paying_company")
	if meta.has_field("custom_payout_currency"):
		fields.append("custom_payout_currency")
	row = frappe.db.get_value("Sales Person", sales_person, fields, as_dict=True) or {}

	company = row.get("custom_paying_company")
	if not company and row.get("employee"):
		company = frappe.db.get_value("Employee", row.employee, "company")

	currency = row.get("custom_payout_currency")
	if not currency and company:
		currency = frappe.db.get_value("Company", company, "default_currency")
	return company or None, currency or None


def get_rate_to_hq(
	currency: str | None, as_of: str | None = None
) -> tuple[float | None, str | None]:
	"""Kadar `currency` → mata wang HQ daripada rekod Currency Exchange
	bertarikh `as_of` (lalai hari ini) atau lebih awal: pasangan terus
	dahulu, kemudian songsang (1/rate). Tiada HTTP call — kadar dijaga oleh
	rekod manual / auto-fetch ERPNext. None jika tiada kadar.

	Tutup bulan memanggil dengan as_of = tarikh akhir bulan supaya snapshot
	kadar period tertutup tidak bergantung pada kadar semasa.

	Dipulangkan: (rate | None, tarikh_kadar | None).
	"""
	target = get_settings()["evaluation_currency"]
	if not currency:
		return None, None
	if currency == target:
		return 1.0, None

	as_of_date = getdate(as_of) if as_of else today()
	cache = getattr(frappe.local, _FX, None)
	if cache is None:
		cache = {}
		setattr(frappe.local, _FX, cache)
	key = (currency, str(as_of_date))
	if key in cache:
		return cache[key]

	rows = frappe.get_all(
		"Currency Exchange",
		filters={
			"from_currency": ("in", [currency, target]),
			"to_currency": ("in", [currency, target]),
			"date": ("<=", as_of_date),
		},
		fields=["from_currency", "to_currency", "exchange_rate", "date"],
		order_by="date desc, creation desc",
		limit_page_length=0,
	)
	result: tuple[float | None, str | None] = (None, None)
	for r in rows:
		if r.from_currency == currency and r.to_currency == target and flt(r.exchange_rate) > 0:
			result = (flt(r.exchange_rate, 9), str(r.date))
			break
	if result[0] is None:
		for r in rows:
			if r.from_currency == target and r.to_currency == currency and flt(r.exchange_rate) > 0:
				result = (flt(1.0 / flt(r.exchange_rate), 9), str(r.date))
				break
	cache[key] = result
	return result


def currency_symbols(codes: list[str | None]) -> dict[str, str]:
	"""Simbol paparan bagi senarai kod mata wang (kod itu sendiri sebagai
	kefallback) — dipakai oleh frontend untuk format wang tahu mata wang."""
	out: dict[str, str] = {}
	for code in dict.fromkeys(c for c in (codes or []) if c):
		out[code] = frappe.db.get_value("Currency", code, "symbol") or code
	return out
