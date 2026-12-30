# travel_booking/api/voucher_admin.py
#
# API ADMIN VOUCHER (Travel Manager > Sales > Voucher) — STAF SAHAJA.
#
# [Dec 2026] Direktori SEMUA Voucher promo untuk admin: senarai datatable
# (carian server-side + penapis status), strip ringkasan agregat, jumlah
# penggunaan sebenar (Voucher Usage) dan toggle Active/Inactive.
#
# [v13 Dec 2026] LENGKAPKAN AKSES: CIPTA voucher baharu (dialog medan
# teras halaman — skop trips/packages kekal borang doctype standard) dan
# PADAM voucher (disEKAT bila masih ada Voucher Usage / Booking /
# Booking Reservation merujuknya — sejarah penggunaan mesti diawet).
#
# DOKTRIN:
#   • Bacaan = 4 role desk (TRIP_COMMAND_CENTER_ROLES); MUTASI (cipta /
#     tukar status / padam) = Tour Manager / System Manager sahaja
#     (corak _MANAGER_ONLY customer_admin — voucher ialah struktur harga).
#   • Mutasi SENTIASA insert()/save()/delete_doc() penuh — validate +
#     hooks mesti fire (corak customer_admin / trip_manager).
#   • Penggunaan ikut sumber authoritative: jadual Voucher Usage
#     (GROUP BY voucher, satu panggilan).
#   • Sunting penuh voucher (skop trips/packages, had) kekal di borang
#     doctype standard (deep-link dari halaman).

import frappe
from frappe import _
from typing import Optional
from frappe.utils import cint, flt

from travel_booking.api.currency_axis import get_declared_currencies
from travel_booking.api.trip_command_center import (
	TRIP_COMMAND_CENTER_ROLES,
	_check_command_center_roles,
)

VOUCHER_STATUSES = ("Active", "Inactive", "Expired")
_MANAGER_ONLY = {"System Manager", "Tour Manager"}


def _require_read():
	_check_command_center_roles(TRIP_COMMAND_CENTER_ROLES, "Voucher Directory")


def _require_manager(action: str):
	"""Semua mutasi voucher (cipta / status / padam) — manager sahaja."""
	_check_command_center_roles(sorted(_MANAGER_ONLY), action)


# ══════════════════════════════════════════════
# DIREKTORI — senarai semua voucher + penggunaan
# ══════════════════════════════════════════════

@frappe.whitelist()
def get_vouchers(search: str = "", status: str = "", limit: int = 500) -> dict:
	"""Direktori SEMUA Voucher — halaman Voucher (Travel Manager,
	Dec 2026): datatable (carian SERVER-SIDE + penapis status;
	sort/pagination client-side tmDataTable).

	Carian: kod voucher, jenis diskaun, mata wang. Setiap baris dibawa
	jumlah penggunaan sebenar (Voucher Usage) + ringkasan skop
	(bilangan trips/packages/room categories yang berkenaan).
	"""
	_require_read()
	limit = max(1, min(cint(limit) or 500, 1000))

	conds = []
	params: dict = {"limit": limit}
	if (search or "").strip():
		params["search"] = "%{}%".format(search.strip())
		conds.append("""(v.name LIKE %(search)s
			OR IFNULL(v.discount_type, '') LIKE %(search)s
			OR IFNULL(v.currency, '') LIKE %(search)s)""")
	if (status or "").strip():
		params["status"] = status.strip()
		conds.append("v.status = %(status)s")
	where = ("WHERE " + " AND ".join(conds)) if conds else ""

	rows = frappe.db.sql(
		"""
		SELECT
			v.name,
			v.voucher_code,
			v.discount_type,
			v.discount_value,
			v.currency,
			v.status,
			v.valid_from,
			v.valid_until,
			v.max_usage,
			v.max_usage_per_customer,
			(SELECT COUNT(*) FROM `tabVoucher Applicable Trip` t
			 WHERE t.parent = v.name) AS trip_count,
			(SELECT COUNT(*) FROM `tabVoucher Applicable Package` p
			 WHERE p.parent = v.name) AS package_count,
			(SELECT COUNT(*) FROM `tabVoucher Applicable Room Category` rc
			 WHERE rc.parent = v.name) AS room_category_count,
			v.modified
		FROM `tabVoucher` v
		{where}
		ORDER BY v.modified DESC
		LIMIT %(limit)s
		""".format(where=where),
		params,
		as_dict=True,
	)

	# Jumlah penggunaan sebenar SEKALI panggilan (GROUP BY voucher) —
	# sumber authoritative ialah jadual Voucher Usage, bukan pengiraan.
	usage = {
		r.voucher: {"uses": r.uses, "customers": r.customers}
		for r in frappe.db.sql(
			"""
			SELECT voucher, COUNT(*) AS uses,
			       COUNT(DISTINCT customer) AS customers
			FROM `tabVoucher Usage`
			GROUP BY voucher
			""",
			as_dict=True,
		)
	}
	for row in rows:
		u = usage.get(row.name) or {}
		row["usage_count"] = u.get("uses", 0)
		row["usage_customers"] = u.get("customers", 0)

	total = frappe.db.sql(
		"SELECT COUNT(*) AS c FROM `tabVoucher` v {where}".format(where=where),
		params,
		as_dict=True,
	)[0].c
	by_status = {
		r.status: r.c
		for r in frappe.db.sql(
			"SELECT status, COUNT(*) AS c FROM `tabVoucher` GROUP BY status",
			as_dict=True,
		)
	}

	return {
		"rows": rows,
		"total": total,
		"truncated": total > len(rows),
		"by_status": {s: by_status.get(s, 0) for s in VOUCHER_STATUSES},
		"currencies": sorted(get_declared_currencies()),
	}


# ══════════════════════════════════════════════
# SEJARAH PENGGUNAAN — halaman vouchers/history
# ══════════════════════════════════════════════

@frappe.whitelist()
def get_voucher_usage(voucher: str = "", search: str = "",
		limit: int = 500) -> dict:
	"""Sejarah penggunaan voucher (jadual Voucher Usage) — halaman
	Voucher Usage History (vouchers/history). Carian SERVER-SIDE: nama
	usage, kod voucher, pelanggan (id/nama), booking. Param `voucher`
	menapis SATU voucher (pautan "Usage History" footer modal detail
	halaman senarai). Ringkasan agregat: jumlah diskaun + pelanggan.
	"""
	_require_read()
	limit = max(1, min(cint(limit) or 500, 1000))

	conds = []
	params: dict = {"limit": limit}
	if (voucher or "").strip():
		params["voucher"] = voucher.strip()
		conds.append("u.voucher = %(voucher)s")
	if (search or "").strip():
		params["search"] = "%{}%".format(search.strip())
		conds.append("""(u.name LIKE %(search)s
			OR u.voucher LIKE %(search)s
			OR IFNULL(u.customer, '') LIKE %(search)s
			OR IFNULL(c.customer_name, '') LIKE %(search)s
			OR IFNULL(u.booking, '') LIKE %(search)s)""")
	where = ("WHERE " + " AND ".join(conds)) if conds else ""

	# [v15] HANYA baris yang voucher-nya MASIH WUJUD (linked by ID) —
	# baris yatim (voucher dipadam terus, cth force/bench) tidak disenarai.
	rows = frappe.db.sql(
		"""
		SELECT
			u.name,
			u.creation,
			u.owner,
			u.voucher,
			u.customer,
			c.customer_name AS customer_name,
			u.booking,
			u.discount_amount
		FROM `tabVoucher Usage` u
		INNER JOIN `tabVoucher` v ON v.name = u.voucher
		LEFT JOIN `tabCustomer` c ON c.name = u.customer
		{where}
		ORDER BY u.creation DESC
		LIMIT %(limit)s
		""".format(where=where),
		params,
		as_dict=True,
	)

	totals = frappe.db.sql(
		"""
		SELECT COUNT(*) AS uses,
			COALESCE(SUM(u.discount_amount), 0) AS total_discount,
			COUNT(DISTINCT u.customer) AS customers
		FROM `tabVoucher Usage` u
		INNER JOIN `tabVoucher` v ON v.name = u.voucher
		LEFT JOIN `tabCustomer` c ON c.name = u.customer
		{where}
		""".format(where=where),
		params,
		as_dict=True,
	)[0]

	return {
		"rows": rows,
		"total": totals.uses,
		"truncated": totals.uses > len(rows),
		"summary": {
			"total_discount": flt(totals.total_discount),
			"customers": totals.customers,
		},
	}


# ══════════════════════════════════════════════
# DASHBOARD RINGKASAN — halaman Promotions Dashboard
# ══════════════════════════════════════════════

@frappe.whitelist()
def get_voucher_dashboard() -> dict:
	"""Ringkasan voucher untuk Promotions Dashboard (Travel Manager >
	Sales) — KPI (jumlah/status/penggunaan), TOP voucher ikut penggunaan
	sebenar, voucher aktif hampir tamat (30 hari) dan aktiviti terkini.
	Bacaan sahaja — gate sama dengan direktori."""
	_require_read()

	by_status = {
		r.status: r.c
		for r in frappe.db.sql(
			"SELECT status, COUNT(*) AS c FROM `tabVoucher` GROUP BY status",
			as_dict=True,
		)
	}
	# Penggunaan = baris Voucher Usage yang voucher-nya masih wujud sahaja
	# (baris yatim diabaikan — sama semantik dgn halaman sejarah).
	usage_agg = frappe.db.sql(
		"""
		SELECT COUNT(*) AS uses,
			COALESCE(SUM(u.discount_amount), 0) AS total_discount,
			COUNT(DISTINCT u.customer) AS customers
		FROM `tabVoucher Usage` u
		INNER JOIN `tabVoucher` v ON v.name = u.voucher
		""",
		as_dict=True,
	)[0]

	# TOP voucher — penggunaan sebenar tertinggi (Voucher Usage).
	top = frappe.db.sql(
		"""
		SELECT v.name, v.voucher_code, v.status, v.discount_type,
			v.discount_value, v.currency, v.valid_until,
			COUNT(u.name) AS uses
		FROM `tabVoucher` v
		LEFT JOIN `tabVoucher Usage` u ON u.voucher = v.name
		GROUP BY v.name
		ORDER BY uses DESC, v.modified DESC
		LIMIT 5
		""",
		as_dict=True,
	)

	# Hampir tamat — Active & valid_until dalam 30 hari akan datang.
	expiring = frappe.db.sql(
		"""
		SELECT name, voucher_code, discount_type, discount_value, currency,
			valid_until
		FROM `tabVoucher`
		WHERE status = 'Active'
			AND valid_until >= %(today)s
			AND valid_until <= %(until)s
		ORDER BY valid_until ASC
		LIMIT 8
		""",
		{"today": frappe.utils.nowdate(),
			"until": frappe.utils.add_days(frappe.utils.nowdate(), 30)},
		as_dict=True,
	)

	recent = frappe.db.sql(
		"""
		SELECT u.name, u.creation, u.voucher, u.customer, u.booking,
			u.discount_amount, c.customer_name AS customer_name
		FROM `tabVoucher Usage` u
		INNER JOIN `tabVoucher` v ON v.name = u.voucher
		LEFT JOIN `tabCustomer` c ON c.name = u.customer
		ORDER BY u.creation DESC
		LIMIT 8
		""",
		as_dict=True,
	)

	return {
		"total": sum(by_status.values()),
		"by_status": {s: by_status.get(s, 0) for s in VOUCHER_STATUSES},
		"usage": {
			"uses": usage_agg.uses,
			"customers": usage_agg.customers,
			"total_discount": flt(usage_agg.total_discount),
		},
		"top_vouchers": top,
		"expiring": expiring,
		"recent_usage": recent,
	}


# ══════════════════════════════════════════════
# TOGGLE STATUS
# ══════════════════════════════════════════════

@frappe.whitelist(methods=["POST"])
def set_voucher_status(voucher: str, new_status: str) -> dict:
	"""Tukar status voucher (Active <-> Inactive) daripada halaman
	Voucher. doc.save() penuh — validate voucher (tamat tempoh dsb.)
	dijalankan; Expired dikekalkan oleh validate, bukan toggle."""
	_require_manager("Voucher status change")
	new_status = (new_status or "").strip()
	if new_status not in ("Active", "Inactive"):
		frappe.throw(_("Status must be Active or Inactive."))
	if not frappe.db.exists("Voucher", voucher):
		frappe.throw(_("Voucher {0} not found.").format(voucher))

	doc = frappe.get_doc("Voucher", voucher)
	doc.status = new_status
	doc.save()
	return {"name": doc.name, "status": doc.status}


# ══════════════════════════════════════════════
# CIPTA — voucher baharu (medan teras halaman)
# ══════════════════════════════════════════════

@frappe.whitelist(methods=["POST"])
def create_voucher(
	voucher_code: str,
	discount_type: str,
	discount_value: float,
	valid_from: str,
	valid_until: str,
	currency: str = "",
	status: str = "Active",
	max_usage: Optional[int] = None,
	max_usage_per_customer: Optional[int] = None,
) -> dict:
	"""Cipta voucher baharu daripada dialog halaman Voucher — medan teras
	sahaja (kod, diskaun, validiti, had). doc.insert() penuh: autoname
	field:voucher_code, validate doctype (Fixed Amount wajib currency
	yang diisytiharkan dalam paksi axis) + hooks semuanya dijalankan.

	Skop trips/packages/room categories (Table MultiSelect) kekal di
	borang doctype standard — deep-link "Edit" baris selepas cipta.
	"""
	_require_manager("Voucher create")

	code = (voucher_code or "").strip()
	if not code:
		frappe.throw(_("Voucher Code is required."))
	discount_type = (discount_type or "").strip()
	if discount_type not in ("Percentage", "Fixed Amount"):
		frappe.throw(_("Discount Type must be Percentage or Fixed Amount."))
	if flt(discount_value) <= 0:
		frappe.throw(_("Discount Value must be greater than 0."))
	if not (valid_from or "").strip() or not (valid_until or "").strip():
		frappe.throw(_("Valid From and Valid Until are required."))
	status = (status or "Active").strip()
	if status not in ("Active", "Inactive"):
		frappe.throw(_("Status must be Active or Inactive."))

	# validate() menaikkan kod ke HURUF BESAR — semak duplikasi dgn bentuk
	# akhir supaya mesej lebih mesra daripada DuplicateEntryError autoname.
	code = code.upper()
	if frappe.db.exists("Voucher", code):
		frappe.throw(
			_("Voucher code {0} already exists.").format(code),
			title=_("Duplicate Voucher Code"),
		)

	doc = frappe.new_doc("Voucher")
	doc.update({
		"voucher_code": code,
		"discount_type": discount_type,
		"discount_value": flt(discount_value),
		"currency": (currency or "").strip(),
		"status": status,
		"valid_from": (valid_from or "").strip(),
		"valid_until": (valid_until or "").strip(),
		"max_usage": cint(max_usage),
		"max_usage_per_customer": cint(max_usage_per_customer),
	})
	doc.insert()
	return {"name": doc.name, "code": doc.voucher_code, "status": doc.status}


# ══════════════════════════════════════════════
# PADAM — dengan semakan dependensi
# ══════════════════════════════════════════════

def _voucher_delete_block_reason(voucher: str):
	"""Voucher TIDAK BOLEH dipadam bila masih dirujuk (corak
	cruise_schedule_admin). Voucher Usage ialah sejarah penggunaan —
	mesti diawet untuk audit; Booking / Booking Reservation membawa
	snapshot diskaun pada pesanan."""
	blocked = []
	usage = frappe.db.count("Voucher Usage", {"voucher": voucher})
	if usage:
		blocked.append(_("{0} Voucher Usage row(s) — usage history "
			"must be preserved").format(usage))
	bookings = frappe.db.count("Booking", {"voucher": voucher})
	if bookings:
		blocked.append(_("{0} Booking(s)").format(bookings))
	reservations = frappe.db.count("Booking Reservation", {"voucher": voucher})
	if reservations:
		blocked.append(_("{0} Booking Reservation(s)").format(reservations))
	if blocked:
		return _("Cannot delete voucher {0} — still referenced by: {1}. "
			"Set it to Inactive instead.").format(
			voucher, "; ".join(blocked))
	return None


@frappe.whitelist(methods=["POST"])
def delete_voucher(voucher: str) -> dict:
	"""Padam voucher daripada halaman Voucher SELEPAS semakan dependensi.
	frappe.delete_doc menguatkuasakan izin padam doctype (Tour Manager /
	System Manager). DisEKAT bila voucher masih dirujuk — mesej
	menyenaraikan kiraan rujukan."""
	_require_manager("Voucher delete")
	if not frappe.db.exists("Voucher", voucher):
		frappe.throw(_("Voucher {0} not found.").format(voucher))

	reason = _voucher_delete_block_reason(voucher)
	if reason:
		frappe.throw(reason, title=_("Voucher In Use"))

	frappe.delete_doc("Voucher", voucher)
	return {"deleted": voucher}
