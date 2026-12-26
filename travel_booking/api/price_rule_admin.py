# travel_booking/api/price_rule_admin.py
#
# API ADMIN PRICE RULE (Travel Manager > Sales > Price Rules) — STAF
# SAHAJA.
#
# [Dec 2026] Direktori SEMUA Travel Price Rule (enjin diskaun harga —
# api/price_rule.py ialah ENGINE dalaman tanpa endpoint) untuk admin:
# senarai datatable (carian server-side + penapis aktif), strip ringkasan
# agregat, dan toggle is_active.
#
# DOKTRIN:
#   • Bacaan = 4 role desk (TRIP_COMMAND_CENTER_ROLES); TUKAR is_active =
#     Tour Manager / System Manager sahaja (corak _MANAGER_ONLY).
#   • Mutasi SENTIASA doc.save() penuh — validate + hooks mesti fire.
#   • Enjin (price_rule.get_active_price_rules) membaca is_active terus —
#     toggle di sini BERKESAN serta-merta pada harga baharu.
#   • Sunting penuh peraturan (skop, amount per guest type) kekal di
#     borang doctype standard (deep-link dari halaman).

import frappe
from frappe import _
from frappe.utils import cint

from travel_booking.api.trip_command_center import (
	TRIP_COMMAND_CENTER_ROLES,
	_check_command_center_roles,
)

_MANAGER_ONLY = {"System Manager", "Tour Manager"}


def _require_read():
	_check_command_center_roles(TRIP_COMMAND_CENTER_ROLES, "Price Rule Directory")


def _require_status_change():
	_check_command_center_roles(
		sorted(_MANAGER_ONLY), "Price Rule status change")


# ══════════════════════════════════════════════
# DIREKTORI — senarai semua price rule + skop
# ══════════════════════════════════════════════

@frappe.whitelist()
def get_price_rules(search: str = "", is_active: str = "",
                    limit: int = 500) -> dict:
	"""Direktori SEMUA Travel Price Rule — halaman Price Rules (Travel
	Manager, Dec 2026): datatable (carian SERVER-SIDE; sort/pagination
	client-side tmDataTable).

	Carian: nama peraturan, label promo. Penapis is_active.
	Setiap baris dibawa ringkasan skop (bilangan trips/group dates/
	packages/guest types) + ringkasan diskaun (percent / bilangan amount
	rows) — skop penuh diurus di borang standard.
	"""
	_require_read()
	limit = max(1, min(cint(limit) or 500, 1000))

	conds = []
	params: dict = {"limit": limit}
	if (search or "").strip():
		params["search"] = "%{}%".format(search.strip())
		conds.append("""(r.rule_name LIKE %(search)s
			OR IFNULL(r.promo_label, '') LIKE %(search)s)""")
	if (is_active or "").strip() in ("1", "0"):
		params["is_active"] = cint(is_active)
		conds.append("r.is_active = %(is_active)s")
	where = ("WHERE " + " AND ".join(conds)) if conds else ""

	rows = frappe.db.sql(
		"""
		SELECT
			r.name,
			r.rule_name,
			r.promo_label,
			r.is_active,
			r.priority,
			r.valid_from,
			r.valid_until,
			r.min_days_before_departure,
			r.discount_type,
			r.discount_percent,
			(SELECT COUNT(*) FROM `tabTravel Price Rule Trip` t
			 WHERE t.parent = r.name) AS trip_count,
			(SELECT COUNT(*) FROM `tabTravel Price Rule Group Date` d
			 WHERE d.parent = r.name) AS group_date_count,
			(SELECT COUNT(*) FROM `tabTravel Price Rule Package` p
			 WHERE p.parent = r.name) AS package_count,
			(SELECT COUNT(*) FROM `tabTravel Price Rule Guest Type` g
			 WHERE g.parent = r.name) AS guest_type_count,
			(SELECT COUNT(*) FROM `tabTravel Price Rule Amount` a
			 WHERE a.parent = r.name) AS amount_count,
			r.modified
		FROM `tabTravel Price Rule` r
		{where}
		ORDER BY r.priority DESC, r.modified DESC
		LIMIT %(limit)s
		""".format(where=where),
		params,
		as_dict=True,
	)

	total = frappe.db.sql(
		"SELECT COUNT(*) AS c FROM `tabTravel Price Rule` r {where}".format(where=where),
		params,
		as_dict=True,
	)[0].c
	agg = frappe.db.sql(
		"SELECT is_active, COUNT(*) AS c FROM `tabTravel Price Rule` "
		"GROUP BY is_active",
		as_dict=True,
	)
	by_active = {1: 0, 0: 0}
	for r in agg:
		by_active[cint(r.is_active)] = r.c

	return {
		"rows": rows,
		"total": total,
		"truncated": total > len(rows),
		"by_active": {"active": by_active[1], "inactive": by_active[0]},
	}


# ══════════════════════════════════════════════
# TOGGLE AKTIF
# ══════════════════════════════════════════════

@frappe.whitelist(methods=["POST"])
def set_price_rule_active(rule: str, is_active: int) -> dict:
	"""Aktifkan/nyah-aktifkan price rule daripada halaman Price Rules.
	doc.save() penuh — validate + hooks dijalankan; enjin harga membaca
	is_active terus jadi berkesan serta-merta untuk tempahan baharu."""
	_require_status_change()
	is_active = cint(is_active)
	if not frappe.db.exists("Travel Price Rule", rule):
		frappe.throw(_("Price Rule {0} not found.").format(rule))

	doc = frappe.get_doc("Travel Price Rule", rule)
	doc.is_active = 1 if is_active else 0
	doc.save()
	return {"name": doc.name, "is_active": doc.is_active}
