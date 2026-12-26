# travel_booking/api/voucher_admin.py
#
# API ADMIN VOUCHER (Travel Manager > Sales > Voucher) — STAF SAHAJA.
#
# [Dec 2026] Direktori SEMUA Voucher promo untuk admin: senarai datatable
# (carian server-side + penapis status), strip ringkasan agregat, jumlah
# penggunaan sebenar (Voucher Usage) dan toggle Active/Inactive.
#
# DOKTRIN:
#   • Bacaan = 4 role desk (TRIP_COMMAND_CENTER_ROLES); TUKAR status =
#     Tour Manager / System Manager sahaja (corak _MANAGER_ONLY
#     customer_admin — voucher ialah struktur harga).
#   • Mutasi SENTIASA doc.save() penuh — validate + hooks mesti fire
#     (corak customer_admin / trip_manager.save_room_category).
#   • Penggunaan ikut sumber authoritative: jadual Voucher Usage
#     (GROUP BY voucher, satu panggilan).
#   • Sunting penuh voucher (skop trips/packages, had) kekal di borang
#     doctype standard (deep-link dari halaman) — API ini senarai + toggle.

import frappe
from frappe import _
from frappe.utils import cint

from travel_booking.api.trip_command_center import (
	TRIP_COMMAND_CENTER_ROLES,
	_check_command_center_roles,
)

VOUCHER_STATUSES = ("Active", "Inactive", "Expired")
_MANAGER_ONLY = {"System Manager", "Tour Manager"}


def _require_read():
	_check_command_center_roles(TRIP_COMMAND_CENTER_ROLES, "Voucher Directory")


def _require_status_change():
	_check_command_center_roles(
		sorted(_MANAGER_ONLY), "Voucher status change")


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
	}


# ══════════════════════════════════════════════
# TOGGLE STATUS
# ══════════════════════════════════════════════

@frappe.whitelist(methods=["POST"])
def set_voucher_status(voucher: str, new_status: str) -> dict:
	"""Tukar status voucher (Active <-> Inactive) daripada halaman
	Voucher. doc.save() penuh — validate voucher (tamat tempoh dsb.)
	dijalankan; Expired dikekalkan oleh validate, bukan toggle."""
	_require_status_change()
	new_status = (new_status or "").strip()
	if new_status not in ("Active", "Inactive"):
		frappe.throw(_("Status must be Active or Inactive."))
	if not frappe.db.exists("Voucher", voucher):
		frappe.throw(_("Voucher {0} not found.").format(voucher))

	doc = frappe.get_doc("Voucher", voucher)
	doc.status = new_status
	doc.save()
	return {"name": doc.name, "status": doc.status}
