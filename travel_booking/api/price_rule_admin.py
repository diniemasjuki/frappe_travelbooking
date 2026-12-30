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
# [v15 Dec 2026] LENGKAPKAN AKSES (konsep direktori voucher): CIPTA
# price rule (dialog medan teras — skop trips/packages & amount rows
# kekal borang doctype standard), PADAM (disEKAT bila masih dirujuk
# snapshot Booking.applied_price_rules) dan SEJARAH PENGGUNAAN
# (get_price_rule_usage — Booking yang membawa rule dalam snapshot
# JSON promosi).
#
# DOKTRIN:
#   • Bacaan = 4 role desk (TRIP_COMMAND_CENTER_ROLES); MUTASI (cipta /
#     toggle / padam) = Tour Manager / System Manager sahaja (corak
#     _MANAGER_ONLY).
#   • Mutasi SENTIASA insert()/save()/delete_doc() penuh — validate +
#     hooks mesti fire.
#   • Enjin (price_rule.get_active_price_rules) membaca is_active terus —
#     toggle di sini BERKESAN serta-merta pada harga baharu.
#   • Rule Tambahan (is_stackable) ditanda di BORANG doctype (Edit),
#     bersama scope — guard validate doctype menuntut sekurang-kurangnya
#     satu scope dan menyekat dua rule Tambahan aktif ber scope identik.
#   • Sunting penuh peraturan (skop, amount per guest type) kekal di
#     borang doctype standard (deep-link dari halaman).
#   • Sejarah penggunaan = snapshot Booking.applied_price_rules (audit
#     promosi semasa booking) — rule dipadam TIDAK BOLEH bila masih
#     dirujuk snapshot itu; deactivate sebagai ganti.

import json

import frappe
from frappe import _
from typing import Optional
from frappe.utils import cint, flt

from travel_booking.api.trip_command_center import (
	TRIP_COMMAND_CENTER_ROLES,
	_check_command_center_roles,
)

_MANAGER_ONLY = {"System Manager", "Tour Manager"}


def _require_read():
	_check_command_center_roles(TRIP_COMMAND_CENTER_ROLES, "Price Rule Directory")


def _require_manager(action: str):
	"""Semua mutasi price rule (cipta / toggle / padam) — manager sahaja."""
	_check_command_center_roles(sorted(_MANAGER_ONLY), action)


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
			r.is_stackable,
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
	_require_manager("Price Rule status change")
	is_active = cint(is_active)
	if not frappe.db.exists("Travel Price Rule", rule):
		frappe.throw(_("Price Rule {0} not found.").format(rule))

	doc = frappe.get_doc("Travel Price Rule", rule)
	doc.is_active = 1 if is_active else 0
	doc.save()
	return {"name": doc.name, "is_active": doc.is_active}


# ══════════════════════════════════════════════
# CIPTA — price rule baharu (medan teras halaman)
# ══════════════════════════════════════════════

@frappe.whitelist(methods=["POST"])
def create_price_rule(
	rule_name: str,
	discount_type: str,
	valid_from: str,
	valid_until: str,
	promo_label: str = "",
	priority: int = 0,
	min_days_before_departure: int = 0,
	discount_percent: float = 0.0,
	is_active: int = 1,
) -> dict:
	"""Cipta price rule baharu daripada dialog halaman Price Rules —
	PERCENTAGE sahaja (medan teras: nama, percent, validiti, prioriti).
	doc.insert() penuh: autoname PR.YY.MM.##, validate doctype + hooks.

	Dialog ni TIADA medan scope, jadi rule yang dicipta sentiasa Rule
	Tunggal (is_stackable = 0 — guard doctype membenarkan rule tunggal
	tanpa scope). Untuk Rule Tambahan (stackable): cipta di sini dahulu,
	kemudian tick "Stackable" + set scope di borang doctype (Edit) —
	guard doctype menuntut sekurang-kurangnya satu scope.

	Fixed Amount TIDAK boleh dicipta di sini — validate doctype WAJIB
	sekurang-kurangnya satu row Discount Amount (currency + amount),
	diurus di borang doctype standard (deep-link "Edit" modal). Skop
	(trips/group dates/packages/room categories/guest types) juga kekal
	di borang doctype.
	"""
	_require_manager("Price Rule create")

	rule_name = (rule_name or "").strip()
	if not rule_name:
		frappe.throw(_("Rule Name is required."))
	discount_type = (discount_type or "").strip()
	if discount_type == "Fixed Amount":
		frappe.throw(_("Fixed Amount rules need Discount Amount rows "
			"(currency + amount) — create them in the standard doctype "
			"form, not this dialog."))
	if discount_type != "Percentage":
		frappe.throw(_("Discount Type must be Percentage."))
	if not (valid_from or "").strip() or not (valid_until or "").strip():
		frappe.throw(_("Valid From and Valid Until are required."))
	priority = cint(priority)
	min_days = cint(min_days_before_departure)
	percent = flt(discount_percent)
	if percent <= 0 or percent > 100:
		frappe.throw(_("Discount Percent must be between 0 and 100."))

	doc = frappe.new_doc("Travel Price Rule")
	doc.update({
		"rule_name": rule_name,
		"promo_label": (promo_label or "").strip(),
		"discount_type": "Percentage",
		"discount_percent": percent,
		"valid_from": (valid_from or "").strip(),
		"valid_until": (valid_until or "").strip(),
		"priority": priority,
		"min_days_before_departure": min_days,
		"is_active": 1 if cint(is_active) else 0,
	})
	doc.insert()
	return {"name": doc.name, "rule_name": doc.rule_name,
		"is_active": doc.is_active}


# ══════════════════════════════════════════════
# PADAM — dengan semakan dependensi
# ══════════════════════════════════════════════

def _price_rule_delete_block_reason(rule: str):
	"""Price rule TIDAK BOLEH dipadam bila masih dirujuk snapshot
	promosi Booking.applied_price_rules (audit "rule apa menang" semasa
	booking dicipta). Tiada Link FK — snapshot ialah JSON, jadi semakan
	LIKE nama rule diperlukan di sini."""
	bookings = frappe.db.count("Booking", {
		"applied_price_rules": ["like", '%"{0}"%'.format(rule)]})
	if bookings:
		return _("Cannot delete price rule {0} — still referenced by "
			"{1} booking(s) in their applied-rules snapshot. "
			"Deactivate it instead.").format(rule, bookings)
	return None


@frappe.whitelist(methods=["POST"])
def delete_price_rule(rule: str) -> dict:
	"""Padam price rule daripada halaman Price Rules SELEPAS semakan
	dependensi. frappe.delete_doc menguatkuasakan izin padam doctype
	(Tour Manager / System Manager)."""
	_require_manager("Price Rule delete")
	if not frappe.db.exists("Travel Price Rule", rule):
		frappe.throw(_("Price Rule {0} not found.").format(rule))

	reason = _price_rule_delete_block_reason(rule)
	if reason:
		frappe.throw(reason, title=_("Price Rule In Use"))

	frappe.delete_doc("Travel Price Rule", rule)
	return {"deleted": rule}


# ══════════════════════════════════════════════
# SEJARAH PENGGUNAAN — halaman price-rules/history
# ══════════════════════════════════════════════

def _snapshot_currency(raw):
	"""Mata wang top-level snapshot promosi (Booking.applied_price_rules
	JSON: {"currency": "MYR", "rules": [...]}) — None bila tiada."""
	try:
		snap = json.loads(raw) if isinstance(raw, str) else (raw or {})
	except (ValueError, TypeError):
		return None
	return snap.get("currency")


def _parse_rule_snapshot(raw, rule: str | None = None):
	"""Parse Booking.applied_price_rules (JSON snapshot) → senarai entri
	{rule, label, discount_type, value, applied_count}. Bila `rule`
	diberi, pulangkan entri rule itu sahaja; None → semua entri."""
	try:
		snap = json.loads(raw) if isinstance(raw, str) else (raw or {})
	except (ValueError, TypeError):
		return []
	entries = []
	for e in snap.get("rules") or []:
		if rule and e.get("rule") != rule:
			continue
		entries.append({
			"rule": e.get("rule"),
			"label": e.get("label"),
			"discount_type": e.get("discount_type"),
			"value": e.get("value"),
			"applied_count": len(e.get("applied_to") or []),
		})
	return entries


@frappe.whitelist()
def get_price_rule_usage(rule: str = "", search: str = "",
		limit: int = 500) -> dict:
	"""Sejarah penggunaan price rule — halaman Price Rule Usage History
	(price-rules/history). Sumber: snapshot promosi
	Booking.applied_price_rules (JSON). Param `rule` menapis SATU rule
	(pautan "Usage History" footer modal); carian server-side: booking,
	pelanggan. Ringkasan: bilangan booking + pelanggan berbeza.

	[v15] HANYA booking yang snapshot-nya merujuk rule MASIH WUJUD
	(linked by ID) — snapshot yatim (rule dipadam terus, cth bench/
	cleanup script) tidak disenarai: semakan EXISTS ke doctype rule,
	kemudian entri di-parsed semula dan ditapis ikut rule wujud."""
	_require_read()
	limit = max(1, min(cint(limit) or 500, 1000))

	conds = []
	params: dict = {"limit": limit}
	if (rule or "").strip():
		params["rule_like"] = '%"{0}"%'.format(rule.strip())
		conds.append("b.applied_price_rules LIKE %(rule_like)s")
		conds.append("""EXISTS (SELECT 1 FROM `tabTravel Price Rule` pr
			WHERE pr.name = %(rule_exact)s)""")
		params["rule_exact"] = rule.strip()
	else:
		# Pandangan semua: booking mesti membawa sekurang-kurangnya SATU
		# rule yang masih wujud dalam snapshot-nya.
		conds.append("""EXISTS (SELECT 1 FROM `tabTravel Price Rule` pr
			WHERE INSTR(b.applied_price_rules,
				CONCAT('"', pr.name, '"')) > 0)""")
	if (search or "").strip():
		params["search"] = "%{}%".format(search.strip())
		conds.append("""(b.name LIKE %(search)s
			OR IFNULL(b.booking_number, '') LIKE %(search)s
			OR IFNULL(b.customer, '') LIKE %(search)s
			OR IFNULL(c.customer_name, '') LIKE %(search)s
			OR b.applied_price_rules LIKE %(search)s)""")
	where = ("WHERE " + " AND ".join(conds)) if conds else ""

	rows = frappe.db.sql(
		"""
		SELECT
			b.name,
			b.creation,
			b.owner,
			b.booking_number,
			b.customer,
			c.customer_name AS customer_name,
			b.status,
			b.price_rule_discount,
			b.applied_price_rules
		FROM `tabBooking` b
		LEFT JOIN `tabCustomer` c ON c.name = b.customer
		{where}
		ORDER BY b.creation DESC
		LIMIT %(limit)s
		""".format(where=where),
		params,
		as_dict=True,
	)

	rule = (rule or "").strip()
	# Paparan: entri snapshot untuk rule MASIH WUJUD sahaja.
	existing_rules = set(frappe.get_all("Travel Price Rule", pluck="name"))
	for row in rows:
		raw = row.pop("applied_price_rules")
		row["rules_applied"] = [e for e in _parse_rule_snapshot(raw, rule or None)
			if e["rule"] in existing_rules]
		row["rules_count"] = len(row["rules_applied"])
		# Snapshot top-level currency (Booking tiada kolom currency —
		# snapshot promosi ialah sumber mata wang harga semasa booking).
		row["snapshot_currency"] = _snapshot_currency(raw)

	totals = frappe.db.sql(
		"""
		SELECT COUNT(*) AS bookings,
			COUNT(DISTINCT b.customer) AS customers
		FROM `tabBooking` b
		LEFT JOIN `tabCustomer` c ON c.name = b.customer
		{where}
		""".format(where=where),
		params,
		as_dict=True,
	)[0]

	return {
		"rows": rows,
		"total": totals.bookings,
		"truncated": totals.bookings > len(rows),
		"summary": {
			"customers": totals.customers,
		},
	}


# ══════════════════════════════════════════════
# DASHBOARD RINGKASAN — halaman Promotions Dashboard
# ══════════════════════════════════════════════

@frappe.whitelist()
def get_price_rule_dashboard() -> dict:
	"""Ringkasan price rule untuk Promotions Dashboard (Travel Manager >
	Sales) — KPI (jumlah/status/booking ber-snapshot/pelanggan), TOP rule
	ikut bilangan booking yang membawanya, rule aktif hampir tamat
	(30 hari) dan aktiviti terkini. Sumber penggunaan = snapshot
	Booking.applied_price_rules (di-parse di Python — JSON, tiada FK).
	Bacaan sahaja — gate sama dengan direktori."""
	_require_read()

	agg = frappe.db.sql(
		"SELECT is_active, COUNT(*) AS c FROM `tabTravel Price Rule` "
		"GROUP BY is_active",
		as_dict=True,
	)
	by_active = {1: 0, 0: 0}
	for r in agg:
		by_active[cint(r.is_active)] = r.c

	# Snapshot promosi booking terkini (had 2000) — kira penggunaan per
	# rule + pelanggan berbeza di Python. HANYA entri yang rule-nya masih
	# wujud (linked by ID) dikira; booking yang snapshot-nya semuanya
	# yatim diabaikan.
	existing_rules = set(frappe.get_all("Travel Price Rule", pluck="name"))
	snap_rows = frappe.db.sql(
		"""
		SELECT name, creation, customer, status, applied_price_rules
		FROM `tabBooking`
		WHERE applied_price_rules IS NOT NULL
			AND applied_price_rules != ''
		ORDER BY creation DESC
		LIMIT 2000
		""",
		as_dict=True,
	)
	per_rule: dict = {}
	customers: set = set()
	recent = []
	bookings_with_valid_rules = 0
	for row in snap_rows:
		entries = [e for e in _parse_rule_snapshot(row.applied_price_rules)
			if e["rule"] in existing_rules]
		if not entries:
			continue
		bookings_with_valid_rules += 1
		if row.customer:
			customers.add(row.customer)
		recent.append({
			"booking": row.name,
			"creation": row.creation,
			"customer": row.customer,
			"status": row.status,
			"rules": entries[:3],
			"rules_count": len(entries),
		})
		for e in entries:
			agg_rule = per_rule.setdefault(e["rule"], {
				"bookings": 0, "labels": set()})
			agg_rule["bookings"] += 1
			if e.get("label"):
				agg_rule["labels"].add(e["label"])

	# Lengkapkan TOP rule dengan maklumat doctype semasa (status dsb.).
	top = []
	rule_usage = sorted(per_rule.items(),
		key=lambda kv: kv[1]["bookings"], reverse=True)[:5]
	if rule_usage:
		names = [kv[0] for kv in rule_usage]
		docs = {d.name: d for d in frappe.db.get_all(
			"Travel Price Rule",
			filters={"name": ["in", names]},
			fields=["name", "rule_name", "is_active", "discount_type",
				"discount_percent", "valid_until"],
		)}
		for name, u in rule_usage:
			d = docs.get(name) or {}
			top.append({
				"name": name,
				"rule_name": d.get("rule_name"),
				"is_active": d.get("is_active"),
				"discount_type": d.get("discount_type"),
				"discount_percent": d.get("discount_percent"),
				"valid_until": d.get("valid_until"),
				"bookings": u["bookings"],
				"label": sorted(u["labels"])[0] if u["labels"] else None,
			})

	# Hampir tamat — Active & valid_until dalam 30 hari akan datang.
	expiring = frappe.db.get_all(
		"Travel Price Rule",
		filters={
			"is_active": 1,
			"valid_until": [">=", frappe.utils.nowdate()],
		},
		fields=["name", "rule_name", "discount_type", "discount_percent",
			"valid_until"],
		order_by="valid_until asc",
		limit=8,
	)
	expiring = [r for r in expiring if r.valid_until
		and frappe.utils.getdate(r.valid_until)
			<= frappe.utils.getdate(
				frappe.utils.add_days(frappe.utils.nowdate(), 30))]

	return {
		"total": by_active[1] + by_active[0],
		"by_active": {"active": by_active[1], "inactive": by_active[0]},
		"usage": {
			"bookings": bookings_with_valid_rules,
			"customers": len(customers),
		},
		"top_rules": top,
		"expiring": expiring,
		"recent_usage": recent[:8],
	}
