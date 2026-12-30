# travel_booking/api/sales_team_admin.py
#
# API DIREKTORI SALES TEAM (Travel Manager > Sales) — STAF SAHAJA.
#
# [v80 Dis 2026] Modul Sales Team: direktori + detail Sales Group (HoS,
# tier komisen, prestasi bulanan/tahunan), direktori + profil Sales Person
# (syarikat berdaftar / mata wang payout / keahlian group), dan ledger
# Sales Commission. Tetapan penuh (Sales Team Settings) kekal di borang
# doctype standard (deep-link dari halaman).
#
# DOKTRIN (selari b2b_admin.py / affiliate_admin.py):
#   • Bacaan = 4 role desk (TRIP_COMMAND_CENTER_ROLES); TULIS = Tour
#     Manager / System Manager sahaja.
#   • Mutasi SENTIASA doc.save() penuh — validate + hooks mesti fire.
#   • Amaun HQ ialah PENILAIAN (mata wang HQ); amaun asal (mata wang SO)
#     sentiasa dipulangkan bersama supaya frontend boleh memaparkan keduanya.
#   • Tiada N+1 untuk agregat — satu GROUP BY setiap direktori.

import frappe
from frappe import _
from frappe.model.rename_doc import rename_doc as _rename_doc
from frappe.utils import (
	add_days,
	add_months,
	cint,
	flt,
	get_first_day,
	get_last_day,
	getdate,
	nowdate,
)

from travel_booking.api.sales_team import commission_writeback, period_close, sales_payout
from travel_booking.api.sales_team.commission_sync import (
    BOOKING_VOID_STATUSES,
    _apply_status,
    resync_sales_order,
    STATUS_APPROVED,
    STATUS_PROVISIONAL,
    TYPE_BASE,
)
from travel_booking.api.sales_team.lookup import (
	base_rate_for,
	clear_lookup_cache,
	currency_symbols,
	get_settings,
	map_sales_groups,
	resolve_sales_group,
)
from travel_booking.api.sales_team.tiers import default_tiers, next_tier, resolve_tier_rate
from travel_booking.api.trip_command_center import (
	TRIP_COMMAND_CENTER_ROLES,
	_check_command_center_roles,
)

_MANAGER_ONLY = {"System Manager", "Tour Manager"}

# Jualan (sales_amount) dikira daripada baris Base sahaja — baris bonus /
# kos tidak menambah jualan. Clawback (is_reversal) menolak jualan asalnya
# melalui status Denied pada baris asal; baris asal yang KEKAL In Payout /
# Paid (sudah dibayar, kemudian void) dikecualikan melalui kewujudan baris
# clawback yang merujuknya (semua query pemakai memberi alias `c` kepada
# jadual utama).
_SALES_SQL = (
	"""c.commission_type = 'Base' AND c.is_reversal = 0 AND c.status != 'Denied' """
	"""AND NOT EXISTS (SELECT 1 FROM `tabSales Commission` k """
	"""WHERE k.reverses = c.name AND k.is_reversal = 1)"""
)
_OUTSTANDING_SQL = """c.status IN ('Provisional', 'Approved')"""


def _require_read() -> None:
	_check_command_center_roles(TRIP_COMMAND_CENTER_ROLES, "Sales Team directory")


def _require_write() -> None:
	_check_command_center_roles(sorted(_MANAGER_ONLY), "Sales Team change")


def _limit(limit) -> int:
	return max(1, min(cint(limit) or 500, 1000))


def _period_bounds() -> tuple[str, str, str, str]:
	"""(m_start, m_end, y_start, period YYYY-MM) bagi bulan semasa."""
	today = getdate()
	return (
		str(get_first_day(today)),
		str(get_last_day(today)),
		today.replace(month=1, day=1).isoformat(),
		today.strftime("%Y-%m"),
	)


# ══════════════════════════════════════════════
# TETAPAN
# ══════════════════════════════════════════════

@frappe.whitelist()
def get_sales_team_overview() -> dict:
	"""Ringkasan tetapan untuk kepala direktori Sales Team."""
	_require_read()
	settings = get_settings()
	return {
		"evaluation_currency": settings["evaluation_currency"],
		"default_base_rate": settings["default_base_rate"],
		"commission_on_addons": settings["commission_on_addons"],
		"approve_commission_on_si_status": settings["approve_commission_on_si_status"],
		"clawback_on_cancel": settings["clawback_on_cancel"],
		"writeback_sales_team": settings["writeback_sales_team"],
		"default_tiers": default_tiers(),
		"can_write": bool(_MANAGER_ONLY & set(frappe.get_roles())),
		"symbols": currency_symbols([settings["evaluation_currency"]]),
	}


@frappe.whitelist()
def get_sales_person_dashboard() -> dict:
	"""Dashboard Sales Person (Travel Manager > Sales > Sales Person) —
	PAGE UTAMA item sidebar Sales Person: KPI direktori (person/group,
	jualan & komisen), TOP 5 sales person (jualan YTD) + TOP 5 Sales Group
	(jualan bulan), pecahan status komisen, status tutup bulan dan komisen
	terkini. Satu panggilan — agregat GROUP BY, tiada N+1."""
	_require_read()
	m_start, m_end, y_start, period = _period_bounds()
	settings = get_settings()

	persons_total = frappe.db.count("Sales Person", {"is_group": 0})
	persons_active = frappe.db.count("Sales Person", {"is_group": 0, "enabled": 1})
	groups_total = frappe.db.count("Sales Group")
	groups_active = frappe.db.count("Sales Group", {"status": "Active"})

	totals = _totals("1=1", {})
	by_status = frappe.db.sql(
		"""SELECT c.status, COUNT(*) AS count,
		       COALESCE(SUM(c.commission_amount_hq), 0) AS amount_hq
		   FROM `tabSales Commission` c GROUP BY c.status""",
		as_dict=True,
	)

	# TOP 5 sales person — jualan YTD (baris Base, daripada SO).
	top_persons = frappe.db.sql(
		f"""
		SELECT c.sales_person AS name, sp.sales_person_name,
		       g.group_name,
		       COALESCE(SUM(CASE WHEN so.transaction_date BETWEEN %(m_start)s AND %(m_end)s
		                 THEN c.sales_amount_hq END), 0) AS sales_mtd_hq,
		       COALESCE(SUM(CASE WHEN so.transaction_date >= %(y_start)s
		                 THEN c.sales_amount_hq END), 0) AS sales_ytd_hq,
		       COALESCE(SUM(CASE WHEN {_OUTSTANDING_SQL}
		                 THEN c.commission_amount_hq END), 0) AS commission_outstanding_hq
		FROM `tabSales Commission` c
		LEFT JOIN `tabSales Order` so ON so.name = c.sales_order
		LEFT JOIN `tabSales Person` sp ON sp.name = c.sales_person
		LEFT JOIN `tabSales Group` g ON g.name = c.sales_group
		WHERE {_SALES_SQL} AND c.sales_person IS NOT NULL
		GROUP BY c.sales_person
		ORDER BY sales_ytd_hq DESC, sp.sales_person_name
		LIMIT 5
		""",
		{"m_start": m_start, "m_end": m_end, "y_start": y_start},
		as_dict=True,
	)

	# TOP 5 Sales Group — jualan bulan semasa + tier tercapai (approved
	# bulan semasa seluruh sistem — asas tier bulanan, sama seperti halaman
	# Sales Groups).
	g_rows = frappe.db.sql(
		f"""
		SELECT g.name, g.group_name, g.status,
		       h.sales_person_name AS head_name,
		       COALESCE(SUM(CASE WHEN so.transaction_date BETWEEN %(m_start)s AND %(m_end)s
		                 THEN c.sales_amount_hq END), 0) AS sales_mtd_hq,
		       COALESCE(SUM(CASE WHEN so.transaction_date >= %(y_start)s
		                 THEN c.sales_amount_hq END), 0) AS sales_ytd_hq,
		       COALESCE(SUM(CASE WHEN {_OUTSTANDING_SQL}
		                 THEN c.commission_amount_hq END), 0) AS commission_outstanding_hq
		FROM `tabSales Group` g
		LEFT JOIN `tabSales Person` h ON h.name = g.head_of_sales
		LEFT JOIN `tabSales Commission` c ON c.sales_group = g.name
		LEFT JOIN `tabSales Order` so ON so.name = c.sales_order
		WHERE {_SALES_SQL} OR c.name IS NULL
		GROUP BY g.name
		ORDER BY sales_mtd_hq DESC, g.group_name
		LIMIT 5
		""",
		{"m_start": m_start, "m_end": m_end, "y_start": y_start},
		as_dict=True,
	)
	approved_now = frappe.db.sql(
		"""
		SELECT COALESCE(SUM(c.sales_amount_hq), 0)
		FROM `tabSales Commission` c
		WHERE c.status IN ('Approved', 'In Payout', 'Paid') AND c.period = %(period)s
		""",
		{"period": period},
		as_list=True,
	)[0][0]
	for g in g_rows:
		g["tier_rate"] = _group_tier_info(g["name"], flt(approved_now)).get("tier_rate")

	# Status tutup bulan: period semasa telah ditutup? komisen Approved
	# menunggu tutup bulan? payout belum dibayar?
	period_closed = frappe.db.exists("Sales Period Close", period)
	pending_approved = frappe.db.count(
		"Sales Commission", {"status": "Approved", "period": ("is", "set")}
	)
	payouts_open = frappe.db.count(
		"Sales Commission Payout", {"docstatus": 1, "payment_entry": ("is", "not set")}
	)
	recent_closes = frappe.get_all(
		"Sales Period Close",
		fields=["period", "closed_on", "groups_closed", "tier_bonus_hq", "head_bonus_hq"],
		order_by="period desc",
		limit_page_length=3,
	)

	recent_commissions = frappe.db.sql(
		"""
		SELECT c.name, c.creation, c.sales_person, sp.sales_person_name,
		       g.group_name, c.sales_order, c.commission_type, c.status,
		       c.currency, c.commission_amount, c.commission_amount_hq
		FROM `tabSales Commission` c
		LEFT JOIN `tabSales Person` sp ON sp.name = c.sales_person
		LEFT JOIN `tabSales Group` g ON g.name = c.sales_group
		ORDER BY c.creation DESC
		LIMIT 10
		""",
		as_dict=True,
	)

	return {
		"period": period,
		"evaluation_currency": settings["evaluation_currency"],
		"symbols": currency_symbols([settings["evaluation_currency"]]),
		"can_write": bool(_MANAGER_ONLY & set(frappe.get_roles())),
		"persons_total": persons_total,
		"persons_active": persons_active,
		"groups_total": groups_total,
		"groups_active": groups_active,
		"sales_mtd_hq": flt(totals.get("sales_mtd_hq"), 2),
		"sales_ytd_hq": flt(totals.get("sales_ytd_hq"), 2),
		"approved_mtd_hq": flt(totals.get("approved_mtd_hq"), 2),
		"commission_outstanding_hq": flt(totals.get("commission_outstanding_hq"), 2),
		"commission_by_status": by_status,
		"top_persons": top_persons,
		"top_groups": g_rows,
		"period_closed": bool(period_closed),
		"pending_approved": cint(pending_approved),
		"payouts_open": cint(payouts_open),
		"recent_closes": recent_closes,
		"recent_commissions": recent_commissions,
	}


# ══════════════════════════════════════════════
# TETAPAN — Sales Team Settings (halaman khas Travel Manager)
# ══════════════════════════════════════════════

# Senarai putih medan yang boleh diedit dalam halaman Sales Setting
# (borang penuh kekal untuk System Manager — tetapan ini single).
SALES_TEAM_SETTINGS_FIELDS = (
	"evaluation_currency",
	"hq_company",
	"default_base_rate",
	"commission_on_addons",
	"approve_commission_on_si_status",
	"clawback_on_cancel",
	"fx_max_age_days",
	"writeback_sales_team",
)


@frappe.whitelist()
def get_sales_team_settings() -> dict:
	"""Sales Team Settings (single) untuk halaman Sales Setting Travel
	Manager: medan senarai putih + jadual anak BACA-SAHAJA (company
	accounts — urus borang standard). BACAAN = 4 role desk."""
	_require_read()
	doc = frappe.get_single("Sales Team Settings")
	return {
		**{f: doc.get(f) for f in SALES_TEAM_SETTINGS_FIELDS},
		"can_write": bool(_MANAGER_ONLY & set(frappe.get_roles())),
		"company_accounts": [
			{
				"company": r.company,
				"payable_account": r.payable_account,
				"commission_account": r.commission_account,
				"inter_company_account": r.inter_company_account,
			}
			for r in doc.get("company_accounts") or []
		],
		"currencies": frappe.get_all("Currency", pluck="name", order_by="name"),
		"companies": frappe.get_all(
			"Company", fields=["name", "default_currency"], order_by="name"
		),
		"si_statuses": [
			"Draft", "Submitted", "Unpaid", "Partly Paid", "Overdue",
			"Unpaid and Discounted", "Overdue and Discounted", "Paid",
		],
	}


@frappe.whitelist(methods=["POST"])
def save_sales_team_settings(values: dict) -> dict:
	"""Kemaskini Sales Team Settings (single) — medan senarai putih
	sahaja. Gate: Tour Manager / System Manager. doc.save() penuh supaya
	validate + hooks fire; lookup.py membaca live daripada DB (tiada
	cache khusus)."""
	_require_write()
	values = values or {}
	doc = frappe.get_single("Sales Team Settings")
	for f in SALES_TEAM_SETTINGS_FIELDS:
		if f in values:
			doc.set(f, values[f])
	# Doctype Settings ini System Manager sahaja pada aras permission —
	# save dengan ignore_permissions (gate role halaman di atas sudah
	# menguatkuasa Tour Manager / System Manager).
	doc.save(ignore_permissions=True)
	return {"saved": True}


def _totals(where_sql: str, args: dict) -> dict:
	"""Jumlah bulan semasa / tahun (mata wang HQ) bagi satu filter — dipakai
	halaman detail Sales Group dan Sales Person."""
	_bounds = _period_bounds()
	return frappe.db.sql(
		f"""
		SELECT
		  COALESCE(SUM(CASE WHEN so.transaction_date BETWEEN %(m_start)s AND %(m_end)s
		            THEN c.sales_amount_hq END), 0) AS sales_mtd_hq,
		  COALESCE(SUM(CASE WHEN so.transaction_date >= %(y_start)s
		            THEN c.sales_amount_hq END), 0) AS sales_ytd_hq,
		  COALESCE(SUM(CASE WHEN c.status IN ('Approved','In Payout','Paid') AND c.period = %(period)s
		            THEN c.sales_amount_hq END), 0) AS approved_mtd_hq,
		  COALESCE(SUM(CASE WHEN {_OUTSTANDING_SQL} THEN c.commission_amount_hq END), 0)
		      AS commission_outstanding_hq
		FROM `tabSales Commission` c
		LEFT JOIN `tabSales Order` so ON so.name = c.sales_order
		WHERE ({_SALES_SQL} OR {_OUTSTANDING_SQL}) AND {where_sql}
		""",
		{
			"m_start": _bounds[0],
			"m_end": _bounds[1],
			"y_start": _bounds[2],
			"period": _bounds[3],
			**args,
		},
		as_dict=True,
	)[0]


@frappe.whitelist()
def get_sales_team_options() -> dict:
	"""Pilihan untuk dialog Travel Manager: sales person aktif (individu),
	node group pokok, Sales Group, syarikat & mata wang."""
	_require_read()
	return {
		# [v82] lft/rgt disertakan supaya dialog Group boleh menapis pilihan
		# Head of Sales kepada AHLI group (subtree node terpilih) sahaja.
		"persons": frappe.get_all(
			"Sales Person",
			filters={"is_group": 0, "enabled": 1},
			fields=["name", "sales_person_name", "lft", "rgt"],
			order_by="sales_person_name",
			limit_page_length=0,
		),
		"group_nodes": frappe.get_all(
			"Sales Person",
			filters={"is_group": 1},
			fields=["name", "sales_person_name", "lft", "rgt"],
			order_by="sales_person_name",
			limit_page_length=0,
		),
		"groups": frappe.get_all(
			"Sales Group", fields=["name", "group_name", "sales_person_node"],
			order_by="group_name", limit_page_length=0,
		),
		"companies": frappe.get_all(
			"Company", fields=["name", "default_currency"], order_by="name",
			limit_page_length=0,
		),
		"currencies": frappe.get_all(
			"Currency", fields=["name"], order_by="name", limit_page_length=0
		),
		# Nilai lalai untuk dialog Group Baharu (tier & kadar base).
		"default_tiers": default_tiers(),
		"default_base_rate": get_settings()["default_base_rate"],
	}


# ══════════════════════════════════════════════
# SALES GROUP — direktori + detail + simpan
# ══════════════════════════════════════════════

def _tier_rows(group_name: str) -> list[dict]:
	return frappe.get_all(
		"Sales Group Tier",
		filters={"parent": group_name, "parenttype": "Sales Group"},
		fields=["min_amount", "rate_percent"],
		order_by="min_amount asc",
	)


def _group_tier_info(group_name: str, approved_sales_hq: float) -> dict:
	"""Tier tercapai & tier seterusnya bagi jualan diluluskan bulan semasa."""
	tiers = _tier_rows(group_name)
	current = resolve_tier_rate(tiers, approved_sales_hq)
	nxt = next_tier(tiers, approved_sales_hq)
	return {
		"tier_rate": current["rate_percent"] if current else None,
		"next_tier_min": nxt["min_amount"] if nxt else None,
		"next_tier_rate": nxt["rate_percent"] if nxt else None,
		"next_tier_gap": nxt["gap"] if nxt else None,
	}


@frappe.whitelist()
def get_sales_groups(search: str = "", status: str = "") -> dict:
	"""Direktori SEMUA Sales Group — prestasi bulan semasa / tahun,
	komisen tertunggak, bilangan ahli dan tier semasa. Carian/penapis
	dibuat selepas fetch (bilangan group kecil)."""
	_require_read()
	m_start, m_end, y_start, period = _period_bounds()

	rows = frappe.db.sql(
		f"""
		SELECT g.name, g.group_name, g.status, g.head_of_sales, g.sales_person_node,
		       g.base_rate_percent, g.head_bonus_percent, g.description,
		       h.sales_person_name AS head_name,
		       (SELECT COUNT(*) FROM `tabSales Person` sp
		         JOIN `tabSales Person` n ON n.name = g.sales_person_node
		        WHERE sp.is_group = 0 AND sp.enabled = 1
		          AND sp.lft BETWEEN n.lft AND n.rgt) AS member_count,
		       COALESCE(SUM(CASE WHEN so.transaction_date BETWEEN %(m_start)s AND %(m_end)s
		                 THEN c.sales_amount_hq END), 0) AS sales_mtd_hq,
		       COALESCE(SUM(CASE WHEN so.transaction_date >= %(y_start)s
		                 THEN c.sales_amount_hq END), 0) AS sales_ytd_hq,
		       COALESCE(SUM(CASE WHEN c.status IN ('Approved','In Payout','Paid')
		                             AND c.period = %(period)s
		                 THEN c.sales_amount_hq END), 0) AS approved_mtd_hq,
		       COALESCE(SUM(CASE WHEN {_SALES_SQL} THEN 1 END), 0) AS commission_count
		FROM `tabSales Group` g
		LEFT JOIN `tabSales Person` h ON h.name = g.head_of_sales
		LEFT JOIN `tabSales Commission` c
		       ON c.sales_group = g.name
		LEFT JOIN `tabSales Order` so ON so.name = c.sales_order
		WHERE {_SALES_SQL} OR c.name IS NULL
		GROUP BY g.name
		ORDER BY g.group_name
		""",
		{"m_start": m_start, "m_end": m_end, "y_start": y_start, "period": period},
		as_dict=True,
	)

	# Komisen tertunggak merangkumi semua jenis baris (bukan Base sahaja) —
	# agregat di atas ditapis _SALES_SQL untuk metrik jualan.
	outstanding = dict(
		frappe.db.sql(
			"""SELECT sales_group, COALESCE(SUM(commission_amount_hq), 0)
			   FROM `tabSales Commission`
			   WHERE status IN ('Provisional', 'Approved')
			   GROUP BY sales_group""",
			as_list=True,
		)
	)

	search = (search or "").strip().lower()
	status = (status or "").strip()
	result = []
	for r in rows:
		r = dict(r)
		r["commission_outstanding_hq"] = flt(outstanding.get(r["name"]), 2)
		r["base_rate_effective"] = base_rate_for(r["name"])
		r.update(_group_tier_info(r["name"], flt(r["approved_mtd_hq"])))
		if status and r["status"] != status:
			continue
		if search and search not in " ".join(
			[str(r.get("group_name") or ""), str(r.get("head_name") or ""), r["name"]]
		).lower():
			continue
		result.append(r)

	settings = get_settings()
	return {
		"rows": result,
		"total": len(result),
		"period": period,
		"evaluation_currency": settings["evaluation_currency"],
		"symbols": currency_symbols([settings["evaluation_currency"]]),
	}


@frappe.whitelist()
def get_sales_group(name: str) -> dict:
	"""Detail satu Sales Group: master + tier + ahli (dengan prestasi) +
	siri 12 bulan (jualan ditempah vs diluluskan) + komisen terkini."""
	_require_read()
	if not name or not frappe.db.exists("Sales Group", name):
		frappe.throw(_("Sales Group {0} not found.").format(name))

	group = frappe.db.get_value(
		"Sales Group",
		name,
		["name", "group_name", "status", "head_of_sales", "sales_person_node",
		 "base_rate_percent", "head_bonus_percent", "description", "evaluation_currency"],
		as_dict=True,
	)
	head = frappe.db.get_value(
		"Sales Person", group.head_of_sales, ["name", "sales_person_name", "enabled"], as_dict=True
	) if group.head_of_sales else None

	m_start, m_end, y_start, period = _period_bounds()
	totals = _totals("c.sales_group = %(name)s", {"name": name})
	members = []
	if group.sales_person_node:
		members = frappe.db.sql(
			f"""
			SELECT sp.name, sp.sales_person_name, sp.employee, sp.enabled,
			       sp.commission_rate, sp.lft, sp.rgt,
			       e.employee_name, e.company AS employee_company,
			       COALESCE(agg.sales_mtd_hq, 0) AS sales_mtd_hq,
			       COALESCE(agg.sales_ytd_hq, 0) AS sales_ytd_hq,
			       COALESCE(agg.commission_outstanding_hq, 0) AS commission_outstanding_hq
			FROM `tabSales Person` sp
			JOIN `tabSales Person` n ON n.name = %(node)s
			LEFT JOIN `tabEmployee` e ON e.name = sp.employee
			LEFT JOIN (
				SELECT c.sales_person,
				       SUM(CASE WHEN so.transaction_date BETWEEN %(m_start)s AND %(m_end)s
				                THEN c.sales_amount_hq END) AS sales_mtd_hq,
				       SUM(CASE WHEN so.transaction_date >= %(y_start)s
				                THEN c.sales_amount_hq END) AS sales_ytd_hq,
				       SUM(CASE WHEN {_OUTSTANDING_SQL} THEN c.commission_amount_hq END)
				           AS commission_outstanding_hq
				FROM `tabSales Commission` c
				LEFT JOIN `tabSales Order` so ON so.name = c.sales_order
				WHERE {_SALES_SQL} OR {_OUTSTANDING_SQL}
				GROUP BY c.sales_person
			) agg ON agg.sales_person = sp.name
			WHERE sp.is_group = 0 AND sp.lft BETWEEN n.lft AND n.rgt
			ORDER BY sp.enabled DESC, sales_ytd_hq DESC, sp.sales_person_name
			""",
			{"node": group.sales_person_node, "m_start": m_start, "m_end": m_end,
			 "y_start": y_start},
			as_dict=True,
		)
		for m in members:
			m["sales_mtd_hq"] = flt(m["sales_mtd_hq"], 2)
			m["sales_ytd_hq"] = flt(m["sales_ytd_hq"], 2)
			m["commission_outstanding_hq"] = flt(m["commission_outstanding_hq"], 2)
		paying = _paying_map([m["name"] for m in members])
		for m in members:
			m["paying_company"], m["payout_currency"] = paying.get(m["name"], (None, None))

	recent = frappe.db.sql(
		"""
		SELECT c.name, c.sales_person, sp.sales_person_name, c.commission_type,
		       c.status, c.period, c.sales_order, c.booking, c.currency,
		       c.sales_amount, c.rate_percent, c.commission_amount,
		       c.commission_amount_hq, c.payout, c.creation
		FROM `tabSales Commission` c
		LEFT JOIN `tabSales Person` sp ON sp.name = c.sales_person
		WHERE c.sales_group = %(name)s AND c.is_reversal = 0
		ORDER BY c.creation DESC
		LIMIT 20
		""",
		{"name": name},
		as_dict=True,
	)

	settings = get_settings()
	return {
		**group,
		"head": head,
		"tiers": _tier_rows(name),
		"base_rate_effective": base_rate_for(name),
		"members": members,
		"monthly": _monthly_series(sales_group=name),
		"recent_commissions": recent,
		**{k: flt(v, 2) for k, v in totals.items()},
		**_group_tier_info(name, flt(totals["approved_mtd_hq"])),
		"period": period,
		"evaluation_currency": settings["evaluation_currency"],
		"symbols": currency_symbols(
			[settings["evaluation_currency"]] + [m["payout_currency"] for m in members]
		),
		"can_write": bool(_MANAGER_ONLY & set(frappe.get_roles())),
	}


def _paying_map(persons: list[str]) -> dict[str, tuple[str | None, str | None]]:
	"""(syarikat pembayar, mata wang payout) bagi senarai sales person —
	3 query pukal (corak resolve_paying_company tanpa N+1)."""
	persons = [p for p in dict.fromkeys(persons or []) if p]
	if not persons:
		return {}
	meta = frappe.get_meta("Sales Person")
	fields = ["name", "employee"]
	if meta.has_field("custom_paying_company"):
		fields.append("custom_paying_company")
	if meta.has_field("custom_payout_currency"):
		fields.append("custom_payout_currency")
	rows = frappe.get_all("Sales Person", filters={"name": ("in", persons)}, fields=fields)

	employee_companies = {}
	employees = [r.employee for r in rows if r.employee]
	if employees:
		employee_companies = dict(
			frappe.get_all("Employee", filters={"name": ("in", employees)},
				fields=["name", "company"], as_list=True)
		)
	companies = {r.get("custom_paying_company") for r in rows if r.get("custom_paying_company")}
	companies |= {c for c in employee_companies.values() if c}
	company_currencies = {}
	if companies:
		company_currencies = dict(
			frappe.get_all("Company", filters={"name": ("in", list(companies))},
				fields=["name", "default_currency"], as_list=True)
		)

	out: dict[str, tuple[str | None, str | None]] = {}
	for r in rows:
		company = r.get("custom_paying_company") or employee_companies.get(r.employee) or None
		currency = r.get("custom_payout_currency") or company_currencies.get(company) or None
		out[r["name"]] = (company, currency)
	return out


def _activity_counts(names: list[str], y_start: str) -> dict[str, dict]:
	"""Kiraan aktiviti jualan per Sales Person — terus daripada SO.sales_team
	(ERPNext standard) + registri Booking, BUKAN ledger komisen, supaya order
	sebelum modul ini dipasang turut dikira. SO draf/batal dan Booking batal
	tidak dikira.

	  - sales_orders_* / bookings_* : kiraan DISTINCT sepanjang masa
	  - sales_orders_ytd / bookings_ytd : tahun semasa (tarikh transaksi SO)
	  - customers_owned : Customer dipegang sebagai PIC dalaman
	    (Customer.custom_sales_person)
	"""
	keys = ("sales_orders_total", "bookings_total", "sales_orders_ytd", "bookings_ytd")
	out = {n: {**dict.fromkeys(keys, 0), "customers_owned": 0} for n in names}
	names = [n for n in names if n]
	if not names:
		return out
	for r in frappe.db.sql(
		"""
		SELECT st.sales_person,
		       COUNT(DISTINCT so.name) AS sales_orders_total,
		       COUNT(DISTINCT b.name) AS bookings_total,
		       COUNT(DISTINCT CASE WHEN so.transaction_date >= %(y_start)s
		                           THEN so.name END) AS sales_orders_ytd,
		       COUNT(DISTINCT CASE WHEN so.transaction_date >= %(y_start)s
		                           THEN b.name END) AS bookings_ytd
		FROM `tabSales Team` st
		INNER JOIN `tabSales Order` so ON so.name = st.parent AND so.docstatus = 1
		LEFT JOIN `tabBooking Sales Order` bso
		       ON bso.sales_order = so.name AND bso.parenttype = 'Booking'
		LEFT JOIN `tabBooking` b
		       ON b.name = bso.parent AND COALESCE(b.status, '') NOT IN %(void)s
		WHERE st.parenttype = 'Sales Order' AND st.sales_person IN %(names)s
		GROUP BY st.sales_person
		""",
		{"y_start": y_start, "names": tuple(names), "void": tuple(sorted(BOOKING_VOID_STATUSES))},
		as_dict=True,
	):
		if r.sales_person in out:
			out[r.sales_person].update({k: cint(r[k]) for k in keys})
	if frappe.get_meta("Customer").has_field("custom_sales_person"):
		for r in frappe.db.sql(
			"""
			SELECT custom_sales_person AS pic, COUNT(*) AS cnt
			FROM `tabCustomer`
			WHERE custom_sales_person IN %(names)s
			GROUP BY custom_sales_person
			""",
			{"names": tuple(names)},
			as_dict=True,
		):
			if r.pic in out:
				out[r.pic]["customers_owned"] = cint(r.cnt)
	return out


def _monthly_series(sales_group: str | None = None, sales_person: str | None = None) -> list[dict]:
	"""12 bulan terakhir: jualan DITEMPAH (ikut bulan SO, termasuk
	Provisional) vs jualan & komisen DILULUSKAN (ikut period kelulusan)."""
	today = getdate()
	first = add_months(get_first_day(today), -11)
	months = []
	cursor = first
	while cursor <= today:
		months.append(cursor.strftime("%Y-%m"))
		cursor = add_months(cursor, 1)
	month_set = set(months)

	where = ["1=1"]
	args: dict = {"start": str(first), "start_ym": months[0]}
	if sales_group:
		where.append("c.sales_group = %(g)s")
		args["g"] = sales_group
	if sales_person:
		where.append("c.sales_person = %(sp)s")
		args["sp"] = sales_person
	where_sql = " AND ".join(where)

	booked = dict(
		frappe.db.sql(
			f"""
			SELECT LEFT(so.transaction_date, 7) AS ym,
			       COALESCE(SUM(c.sales_amount_hq), 0)
			FROM `tabSales Commission` c
			JOIN `tabSales Order` so ON so.name = c.sales_order
			WHERE {_SALES_SQL} AND {where_sql}
			  AND so.transaction_date >= %(start)s
			GROUP BY ym
			""",
			args,
			as_list=True,
		)
	)
	# Jualan diluluskan = baris Base sahaja (baris bonus membawa asas jualan
	# yang sama); komisen = semua jenis yang diluluskan; baris yang sudah
	# ditarik balik (clawback) dikecualikan. Tier = snapshot tutup bulan.
	approved = {
		r.ym: r
		for r in frappe.db.sql(
			f"""
			SELECT c.period AS ym,
			       COALESCE(SUM(CASE WHEN c.commission_type = 'Base'
			                         THEN c.sales_amount_hq ELSE 0 END), 0) AS sales,
			       COALESCE(SUM(c.commission_amount_hq), 0) AS commission,
			       MAX(spcg.tier_rate_percent) AS tier_rate
			FROM `tabSales Commission` c
			LEFT JOIN `tabSales Period Close Group` spcg
			       ON spcg.parent = c.period AND spcg.parenttype = 'Sales Period Close'
			      AND spcg.sales_group = c.sales_group
			WHERE c.is_reversal = 0 AND c.status IN ('Approved', 'In Payout', 'Paid')
			  AND NOT EXISTS (SELECT 1 FROM `tabSales Commission` k
			                  WHERE k.reverses = c.name AND k.is_reversal = 1)
			  AND {where_sql} AND c.period >= %(start_ym)s
			GROUP BY c.period
			""",
			args,
			as_dict=True,
		)
	}
	return [
		{
			"ym": ym,
			"booked_hq": flt(booked.get(ym), 2),
			"approved_hq": flt(approved[ym]["sales"], 2) if ym in approved else 0.0,
			"commission_hq": flt(approved[ym]["commission"], 2) if ym in approved else 0.0,
			"tier_rate": flt(approved[ym]["tier_rate"]) if ym in approved and approved[ym]["tier_rate"] is not None else None,
			"closed": bool(frappe.db.exists("Sales Period Close", ym)),
		}
		for ym in months
		if ym in month_set
	]


def _create_tree_node(group_name: str, parent: str | None) -> str:
	"""Cipta node GROUP dalam pokok Sales Person untuk keahlian group.
	Parent kosong → root pokok (dicipta sekiranya belum ada)."""
	if frappe.db.exists("Sales Person", {"sales_person_name": group_name}):
		frappe.throw(
			_("A Sales Person named {0} already exists. Choose a different Group Name or pick an existing tree node.").format(
				group_name
			)
		)
	if not parent:
		parent = frappe.db.get_value(
			"Sales Person", {"parent_sales_person": ("is", "not set")}, "name"
		)
		if not parent:
			root = frappe.get_doc(
				{
					"doctype": "Sales Person",
					"sales_person_name": "Sales Team",
					"is_group": 1,
					"enabled": 1,
				}
			).insert(ignore_permissions=True)
			parent = root.name
	node = frappe.get_doc(
		{
			"doctype": "Sales Person",
			"sales_person_name": group_name,
			"parent_sales_person": parent,
			"is_group": 1,
			"enabled": 1,
		}
	).insert(ignore_permissions=True)
	return node.name


@frappe.whitelist(methods=["POST"])
def save_sales_group(payload: dict) -> dict:
	"""Cipta / kemaskini Sales Group daripada dialog Travel Manager.
	`payload.sales_person_node` kosong + `payload.create_node` → cipta node
	pokok baharu dengan nama group. Gate: Tour Manager / System Manager."""
	_require_write()
	payload = payload or {}
	name = (payload.get("name") or "").strip()
	# NOTA: doc.is_new() TIDAK boleh dipakai di sini — dalam Frappe v17
	# __islocal hanya ditetap oleh insert(), jadi dokumen yang baru dibina
	# melalui get_doc({...}) melaporkan is_new() == False. "Belum wujud"
	# ditentukan dengan ketiadaan nama dokumen.
	doc = (
		frappe.get_doc("Sales Group", name)
		if name and frappe.db.exists("Sales Group", name)
		else frappe.get_doc({"doctype": "Sales Group"})
	)
	is_new_doc = not doc.name

	group_name = (payload.get("group_name") or "").strip()
	if not group_name:
		frappe.throw(_("Group Name is required."))
	# Nama dokumen = group_name (autoname field:) — Frappe menetapkan
	# semula medan autoname kepada nama lama semasa save, jadi perubahan
	# nama mesti melalui rename_doc (corak affiliate_profile._sync_to_
	# sales_partner) supaya nama dokumen, medan dan SEMUA pautan ikut.
	is_rename = (not is_new_doc) and group_name != (doc.group_name or doc.name)
	if is_rename:
		if group_name != doc.name and (
			frappe.db.exists("Sales Group", group_name)
			or frappe.db.exists("Sales Group", {"group_name": group_name})
		):
			frappe.throw(_("A Sales Group named {0} already exists.").format(group_name))
		# HANYA node yang dicipta automatik oleh group ini ditukar namanya
		# sekali. Perbandingan nama (node == group) TIDAK selamat: group
		# boleh ditunjukkan kepada node sedia ada yang kebetulan bernama
		# sama — menukar nama node itu akan mengubah pokok Sales Person
		# pengguna.
		rename_node_to = None
		if doc.node_auto_created and doc.sales_person_node != group_name:
			if frappe.db.exists("Sales Person", group_name):
				frappe.throw(
					_("A Sales Person named {0} already exists. Choose a different Group Name.").format(
						group_name
					)
				)
			rename_node_to = group_name
	elif is_new_doc and (
		frappe.db.exists("Sales Group", group_name)
		or frappe.db.exists("Sales Group", {"group_name": group_name})
	):
		frappe.throw(_("A Sales Group named {0} already exists.").format(group_name))

	if is_new_doc:
		doc.group_name = group_name
	doc.status = payload.get("status") or "Active"
	doc.head_of_sales = payload.get("head_of_sales") or None
	doc.base_rate_percent = (
		flt(payload.get("base_rate_percent")) if payload.get("base_rate_percent") not in (None, "") else None
	)
	doc.head_bonus_percent = flt(payload.get("head_bonus_percent", 4))
	doc.description = payload.get("description") or None

	node = payload.get("sales_person_node") or None
	node_auto_created = False
	if not node and payload.get("create_node"):
		node = _create_tree_node(group_name, payload.get("node_parent") or None)
		node_auto_created = True
	# Pengguna memilih node lain (sedia ada) → bukan lagi node milik group.
	if doc.sales_person_node and node != doc.sales_person_node:
		doc.node_auto_created = 0
	if node_auto_created:
		doc.node_auto_created = 1
	doc.sales_person_node = node

	doc.set(
		"tiers",
		[
			{"min_amount": flt(t.get("min_amount")), "rate_percent": flt(t.get("rate_percent"))}
			for t in (payload.get("tiers") or [])
			if t.get("min_amount") not in (None, "")
		],
	)
	doc.save(ignore_permissions=True)

	if is_rename:
		if rename_node_to:
			_rename_doc(
				"Sales Person", doc.sales_person_node, rename_node_to, ignore_permissions=True
			)
			frappe.db.set_value(
				"Sales Group", doc.name, "sales_person_node", rename_node_to, update_modified=False
			)
		_rename_doc("Sales Group", doc.name, group_name, ignore_permissions=True)
		doc = frappe.get_doc("Sales Group", group_name)

	clear_lookup_cache()
	return {
		"name": doc.name,
		"group_name": doc.group_name,
		"sales_person_node": doc.sales_person_node,
		"tiers": len(doc.tiers),
	}


# ══════════════════════════════════════════════
# SALES PERSON — direktori + profil + simpan
# ══════════════════════════════════════════════

def _person_tier_info(sales_group: str | None, approved_sales_hq: float) -> dict:
	if not sales_group:
		return {"tier_rate": base_rate_for(None)}
	tiers = _tier_rows(sales_group)
	current = resolve_tier_rate(tiers, approved_sales_hq)
	return {"tier_rate": current["rate_percent"] if current else base_rate_for(sales_group)}


@frappe.whitelist()
def get_sales_persons(search: str = "", sales_group: str = "", status: str = "",
                      limit: int = 500) -> dict:
	"""Direktori SEMUA Sales Person (bukan node group): group, HoS,
	syarikat pembayar, prestasi bulan/tahun (HQ), komisen tertunggak dan
	kiraan aktiviti jualan (tempahan / order / pelanggan PIC — lihat
	_activity_counts)."""
	_require_read()
	m_start, m_end, y_start, period = _period_bounds()

	persons = frappe.get_all(
		"Sales Person",
		filters={"is_group": 0},
		fields=["name", "sales_person_name", "enabled", "employee", "commission_rate",
			"parent_sales_person"],
		order_by="enabled desc, sales_person_name",
		limit_page_length=0,
	)
	if not persons:
		return {"rows": [], "total": 0, "period": period,
				"evaluation_currency": get_settings()["evaluation_currency"], "symbols": {}}

	names = [p["name"] for p in persons]
	agg = {
		r.sales_person: r
		for r in frappe.db.sql(
			f"""
			SELECT c.sales_person,
			       COALESCE(SUM(CASE WHEN so.transaction_date BETWEEN %(m_start)s AND %(m_end)s
			                 THEN c.sales_amount_hq END), 0) AS sales_mtd_hq,
			       COALESCE(SUM(CASE WHEN so.transaction_date >= %(y_start)s
			                 THEN c.sales_amount_hq END), 0) AS sales_ytd_hq,
			       COALESCE(SUM(CASE WHEN c.status IN ('Approved','In Payout','Paid')
			                             AND c.period = %(period)s
			                 THEN c.sales_amount_hq END), 0) AS approved_mtd_hq,
			       COALESCE(SUM(CASE WHEN {_OUTSTANDING_SQL}
			                 THEN c.commission_amount_hq END), 0) AS commission_outstanding_hq,
			       COALESCE(SUM(CASE WHEN {_SALES_SQL} THEN 1 END), 0) AS commission_count
			FROM `tabSales Commission` c
			LEFT JOIN `tabSales Order` so ON so.name = c.sales_order
			WHERE c.sales_person IN %(names)s
			GROUP BY c.sales_person
			""",
			{"m_start": m_start, "m_end": m_end, "y_start": y_start, "period": period,
			 "names": tuple(names)},
			as_dict=True,
		)
	}
	groups = map_sales_groups(names)
	group_names = {g for g in groups.values() if g}
	group_info = {
		g.name: g
		for g in frappe.get_all(
			"Sales Group",
			filters={"name": ("in", list(group_names))} if group_names else {},
			fields=["name", "group_name", "head_of_sales"],
		)
	} if group_names else {}
	# HoS bagi setiap group — untuk paparan "mengetuai group".
	head_rows = frappe.get_all(
		"Sales Group",
		filters={"head_of_sales": ("is", "set")},
		fields=["name", "group_name", "head_of_sales"],
	)
	heads_of: dict[str, list[str]] = {}
	for h in head_rows:
		heads_of.setdefault(h.head_of_sales, []).append(h.group_name)
	paying = _paying_map(names)
	activity = _activity_counts(names, y_start)
	employees = {
		e.name: e
		for e in frappe.get_all(
			"Employee",
			filters={"name": ("in", [p["employee"] for p in persons if p["employee"]])},
			fields=["name", "employee_name", "company", "user_id"],
		)
	} if any(p["employee"] for p in persons) else {}

	search = (search or "").strip().lower()
	sales_group = (sales_group or "").strip()
	status = (status or "").strip()
	result = []
	for p in persons:
		group = groups.get(p["name"])
		if sales_group and group != sales_group:
			continue
		if status and (("enabled" if p["enabled"] else "disabled") != status):
			continue
		if search and search not in " ".join(
			[p["sales_person_name"] or "", p["name"],
			 (employees.get(p["employee"]) or {}).get("employee_name") or "",
			 group_info.get(group, {}).get("group_name", "") if group else ""]
		).lower():
			continue
		a = agg.get(p["name"]) or {}
		company, currency = paying.get(p["name"], (None, None))
		result.append({
			**p,
			"paying_company": company,
			"payout_currency": currency,
			"employee_info": employees.get(p["employee"]),
			"sales_group": group,
			"sales_group_name": group_info.get(group, {}).get("group_name") if group else None,
			"heads_of": heads_of.get(p["name"], []),
			"sales_mtd_hq": flt(a.get("sales_mtd_hq"), 2),
			"sales_ytd_hq": flt(a.get("sales_ytd_hq"), 2),
			"approved_mtd_hq": flt(a.get("approved_mtd_hq"), 2),
			"commission_outstanding_hq": flt(a.get("commission_outstanding_hq"), 2),
			"commission_count": cint(a.get("commission_count")),
			**_person_tier_info(group, flt(a.get("approved_mtd_hq"))),
			**activity[p["name"]],
		})

	result.sort(key=lambda r: (-r["sales_ytd_hq"], r["sales_person_name"] or ""))
	total = len(result)
	result = result[: _limit(limit)]
	settings = get_settings()
	return {
		"rows": result,
		"total": total,
		"period": period,
		"evaluation_currency": settings["evaluation_currency"],
		"symbols": currency_symbols(
			[settings["evaluation_currency"]] + [r["payout_currency"] for r in result]
		),
	}


# ══════════════════════════════════════════════
# SALES PERSON — detail + simpan profil
# ══════════════════════════════════════════════

@frappe.whitelist()
def get_sales_person(name: str) -> dict:
	"""Profil satu Sales Person: group + HoS + syarikat pembayar + siri
	12 bulan + senarai komisen terkini + kiraan aktiviti jualan."""
	_require_read()
	if not name or not frappe.db.exists("Sales Person", name):
		frappe.throw(_("Sales Person {0} not found.").format(name))
	if frappe.db.get_value("Sales Person", name, "is_group"):
		frappe.throw(_("{0} is a group node, not a Sales Person.").format(name))

	fields = ["name", "sales_person_name", "enabled", "employee", "commission_rate",
			 "parent_sales_person"]
	paying_fields = _paying_map([name])
	person = dict(frappe.db.get_value("Sales Person", name, fields, as_dict=True) or {})
	person["paying_company"], person["payout_currency"] = paying_fields.get(name, (None, None))

	employee = (
		frappe.db.get_value(
			"Employee", person["employee"], ["name", "employee_name", "company", "user_id"],
			as_dict=True,
		)
		if person.get("employee")
		else None
	)
	group = resolve_sales_group(name)
	group_info = (
		frappe.db.get_value(
			"Sales Group", group,
			["name", "group_name", "status", "head_of_sales", "sales_person_node",
			 "base_rate_percent", "head_bonus_percent"],
			as_dict=True,
		)
		if group
		else None
	)
	head = (
		frappe.db.get_value(
			"Sales Person", group_info.head_of_sales, ["name", "sales_person_name"], as_dict=True
		)
		if group_info and group_info.get("head_of_sales")
		else None
	)
	heads_of = [
		g.group_name
		for g in frappe.get_all("Sales Group", filters={"head_of_sales": name},
			fields=["group_name"])
	]
	m_start, m_end, y_start, period = _period_bounds()
	totals = _totals("c.sales_person = %(name)s", {"name": name})
	commissions = frappe.db.sql(
		"""
		SELECT c.name, c.sales_group, c.commission_type, c.status, c.period,
		       c.sales_order, c.booking, c.currency, c.sales_amount, c.rate_percent,
		       c.commission_amount, c.commission_amount_hq, c.base_commission, c.payout,
		       c.creation
		FROM `tabSales Commission` c
		WHERE c.sales_person = %(name)s AND c.is_reversal = 0
		ORDER BY c.creation DESC
		LIMIT 50
		""",
		{"name": name},
		as_dict=True,
	)
	settings = get_settings()
	return {
		**person,
		"employee_info": employee,
		"sales_group": group,
		"group_info": group_info,
		"head": head,
		"heads_of": heads_of,
		"tiers": _tier_rows(group) if group else [],
		"monthly": _monthly_series(sales_person=name),
		"commissions": commissions,
		**{k: flt(v, 2) for k, v in totals.items()},
		**_activity_counts([name], y_start)[name],
		"period": period,
		"evaluation_currency": settings["evaluation_currency"],
		"base_rate_effective": base_rate_for(group),
		# Kadar ahli mengikut jualan diluluskan group bulan semasa (tier /
		# base) — dipaparkan sebagai "Kadar tier bulan ini" pada profil.
		**_person_tier_info(group, flt(totals["approved_mtd_hq"])),
		"can_write": bool(_MANAGER_ONLY & set(frappe.get_roles())),
		"symbols": currency_symbols(
			[settings["evaluation_currency"], person.get("payout_currency")]
		),
	}


@frappe.whitelist(methods=["POST"])
def save_sales_person_profile(payload: dict) -> dict:
	"""Kemaskini profil Sales Person daripada dialog Travel Manager: syarikat
	pembayar, mata wang payout, keahlian group (reparent node pokok),
	status aktif, Employee dan kadar standard. doc.save() penuh supaya
	validasi NestedSet / Employee ERPNext terpakai. Gate: Tour Manager /
	System Manager."""
	_require_write()
	payload = payload or {}
	name = (payload.get("name") or "").strip()
	if not name or not frappe.db.exists("Sales Person", name):
		frappe.throw(_("Sales Person {0} not found.").format(name))
	doc = frappe.get_doc("Sales Person", name)
	meta = frappe.get_meta("Sales Person")

	if "sales_group" in payload:
		group = payload.get("sales_group") or None
		if group and not frappe.db.exists("Sales Group", group):
			frappe.throw(_("Sales Group {0} not found.").format(group))
		node = (
			frappe.db.get_value("Sales Group", group, "sales_person_node") if group else None
		)
		if group and not node:
			frappe.throw(
				_("Sales Group {0} has no Sales Person Tree Node yet. Set it on the group first.").format(
					group
				)
			)
		parent = node or frappe.db.get_value(
			"Sales Person", {"parent_sales_person": ("is", "not set")}, "name"
		)
		doc.parent_sales_person = parent

	for fieldname in ("custom_paying_company", "custom_payout_currency"):
		if fieldname in payload and meta.has_field(fieldname):
			doc.set(fieldname, payload.get(fieldname) or None)
	if "enabled" in payload:
		doc.enabled = 1 if payload.get("enabled") else 0
	if "commission_rate" in payload and payload.get("commission_rate") not in (None, ""):
		doc.commission_rate = flt(payload.get("commission_rate"))
	if "employee" in payload:
		doc.set("employee", payload.get("employee") or None)

	doc.save(ignore_permissions=True)
	clear_lookup_cache()
	return get_sales_person(doc.name)


# ══════════════════════════════════════════════
# LEDGER SALES COMMISSION
# ══════════════════════════════════════════════

@frappe.whitelist()
def get_sales_commissions(search: str = "", status: str = "", commission_type: str = "",
                          sales_group: str = "", period: str = "", limit: int = 500) -> dict:
	"""Ledger Sales Commission — senarai (carian + penapis status/jenis/
	group/period), jumlah ikut status (mata wang HQ) dan baris invois
	(child table) bagi setiap baris. Sort/pagination client-side."""
	_require_read()
	conditions = ["1=1"]
	args: dict = {"limit": _limit(limit)}
	if status:
		conditions.append("c.status = %(status)s")
		args["status"] = status
	if commission_type:
		conditions.append("c.commission_type = %(ctype)s")
		args["ctype"] = commission_type
	if sales_group:
		conditions.append("c.sales_group = %(group)s")
		args["group"] = sales_group
	if period:
		conditions.append("c.period = %(period)s")
		args["period"] = period
	if (search or "").strip():
		args["q"] = f"%{(search or '').strip()}%"
		conditions.append(
			"(c.name LIKE %(q)s OR c.sales_order LIKE %(q)s OR c.booking LIKE %(q)s "
			"OR sp.sales_person_name LIKE %(q)s OR g.group_name LIKE %(q)s)"
		)
	where = " AND ".join(conditions)

	rows = frappe.db.sql(
		f"""
		SELECT c.name, c.sales_person, sp.sales_person_name, c.sales_group,
		       g.group_name, c.commission_type, c.status, c.period,
		       c.sales_order, c.booking, c.sales_invoice, c.company, c.currency,
		       c.paying_company, c.payout_currency, c.stacked_affiliate, c.notes,
		       c.sales_amount, c.rate_percent, c.commission_amount,
		       c.hq_currency, c.fx_rate_to_hq, c.sales_amount_hq, c.commission_amount_hq,
		       c.is_reversal, c.reverses, c.base_commission, c.payout,
		       c.clawback_ratio, c.creation
		FROM `tabSales Commission` c
		LEFT JOIN `tabSales Person` sp ON sp.name = c.sales_person
		LEFT JOIN `tabSales Group` g ON g.name = c.sales_group
		WHERE {where}
		ORDER BY c.creation DESC
		LIMIT %(limit)s
		""",
		args,
		as_dict=True,
	)
	by_status = frappe.db.sql(
		f"""
		SELECT c.status, COUNT(*) AS count, COALESCE(SUM(c.commission_amount_hq), 0) AS amount_hq
		FROM `tabSales Commission` c
		LEFT JOIN `tabSales Person` sp ON sp.name = c.sales_person
		LEFT JOIN `tabSales Group` g ON g.name = c.sales_group
		WHERE {where}
		GROUP BY c.status
		""",
		args,
		as_dict=True,
	)
	names = [r["name"] for r in rows]
	invoices = {}
	if names:
		for inv in frappe.get_all(
			"Sales Commission Invoice",
			filters={"parent": ("in", names), "parenttype": "Sales Commission"},
			fields=["parent", "sales_invoice", "currency", "invoice_amount", "invoice_status"],
			order_by="parent asc, idx asc",
		):
			invoices.setdefault(inv["parent"], []).append(dict(inv))
		for r in rows:
			r["invoices"] = invoices.get(r["name"], [])

	# [v82] Pecahan komisen PER ORDER bagi baris Base — kadar tier SEMASA
	# prestasi group bulan itu (mod Estimasi, berubah sehingga tutup payout)
	# atau kadar terkunci tutup bulan (mod Akhir), ditolak clawback → NET yang
	# sama dengan nilai yang ditulis balik ke SO / SI / Booking.
	nets = commission_writeback._net_rows(
		[r for r in rows if r["commission_type"] == TYPE_BASE and not r["is_reversal"]]
	)
	net_total_hq = 0.0
	for r in rows:
		net = nets.get(r["name"])
		if net:
			r["tier_rate"] = net["tier_rate"]
			r["running_total_hq"] = net["running_total_hq"]
			r["bonus_amount"] = net["bonus"]
			r["clawback_amount"] = net["clawback"]
			r["net_amount"] = net["net"]
			r["effective_rate"] = net["rate"]
			r["commission_mode"] = "Akhir" if net["locked"] else "Estimasi"
			net_total_hq += flt(r["net_amount"]) * flt(r["fx_rate_to_hq"])
		else:
			# Baris bonus / kos / clawback — bukan per-order.
			r["tier_rate"] = r["running_total_hq"] = None
			r["bonus_amount"] = r["clawback_amount"] = 0.0
			r["net_amount"] = r["effective_rate"] = None
			r["commission_mode"] = ""

	settings = get_settings()
	return {
		"rows": rows,
		"total": len(rows),
		"by_status": by_status,
		"net_total_hq": flt(net_total_hq, 2),
		"evaluation_currency": settings["evaluation_currency"],
		"symbols": currency_symbols(
			[settings["evaluation_currency"]]
			+ [r["currency"] for r in rows]
			+ [r["payout_currency"] for r in rows]
		),
	}


@frappe.whitelist(methods=["POST"])
def resync_sales_commission(name: str) -> dict:
	"""Tindakan admin "Semak semula" pada satu baris ledger: jalankan semula
	sinkronisasi SO/SI bagi baris itu (amaun, status, clawback). Gate: Tour
	Manager / System Manager."""
	_require_write()
	so_name = frappe.db.get_value("Sales Commission", name, "sales_order")
	if not so_name:
		frappe.throw(_("Commission {0} has no Sales Order to resync.").format(name))
	changes = resync_sales_order(so_name)
	return {"commission": name, "sales_order": so_name, "changes": changes}


# ══════════════════════════════════════════════════
# RELEASE EARLY — lepaskan komisen daripada tahanan (Dec 2026)
# ══════════════════════════════════════════════════
#
# Payout kekal hujung bulan, tetapi bila amaun diluluskan bulan semasa
# terlalu rendah (kelulusan menunggu SI dibayar penuh) sedangkan jualan
# sebenar sudah berlaku, admin boleh PILIH transaksi tertentu dan
# lepaskan komisennya awal: baris Provisional Base → Approved dengan
# bendera `released_early`. Baris dilepaskan membawa PERIOD BULAN
# SEMASA (bulan pelepasan) — masuk tutup bulan & payout hujung bulan
# biasa pada bahagian base sahaja; bonus tier/HoS tetap dikira ketika
# tutup bulan daripada jumlah sebenar bulan itu. Auto-sync tidak
# menurunkan baris berbendera ke Provisional semula (pengawal dalam
# commission_sync._sync_order_status); batal SO/SI/booking tetap Denied.

_RELEASE_LIMIT = 200


@frappe.whitelist()
def get_releasable_sales_commissions(search: str = "", sales_group: str = "",
                                     sales_person: str = "", limit: int = 500) -> dict:
	"""Baris komisen yang BOLEH dilepaskan awal: Base + Provisional +
	bukan reversal — komisen yang masih ditahan menunggu invois dibayar
	penuh. Kolum sokongan keputusan admin: status SO, ringkasan invois,
	tarikh order, booking, amaun (asal & HQ), sales person/group."""
	_require_read()
	conditions = [
		"c.status = %(provisional)s",
		"c.commission_type = %(base)s",
		"c.is_reversal = 0",
	]
	args: dict = {
		"provisional": STATUS_PROVISIONAL,
		"base": TYPE_BASE,
		"limit": _limit(limit),
	}
	if (search or "").strip():
		args["q"] = f"%{(search or '').strip()}%"
		conditions.append(
			"(c.name LIKE %(q)s OR c.sales_order LIKE %(q)s OR c.booking LIKE %(q)s "
			"OR sp.sales_person_name LIKE %(q)s OR g.group_name LIKE %(q)s "
			"OR so.customer LIKE %(q)s)")
	if (sales_group or "").strip():
		args["group"] = sales_group.strip()
		conditions.append("c.sales_group = %(group)s")
	if (sales_person or "").strip():
		args["person"] = sales_person.strip()
		conditions.append("c.sales_person = %(person)s")

	rows = frappe.db.sql(
		f"""
		SELECT c.name, c.creation, c.sales_person, sp.sales_person_name,
		       c.sales_group, g.group_name, c.sales_order, c.booking,
		       so.status AS so_status, so.transaction_date, so.customer,
		       c.company, c.currency, c.sales_amount, c.rate_percent,
		       c.commission_amount, c.commission_amount_hq, c.paying_company
		FROM `tabSales Commission` c
		LEFT JOIN `tabSales Person` sp ON sp.name = c.sales_person
		LEFT JOIN `tabSales Group` g ON g.name = c.sales_group
		LEFT JOIN `tabSales Order` so ON so.name = c.sales_order
		WHERE {" AND ".join(conditions)}
		ORDER BY c.creation DESC
		LIMIT %(limit)s
		""",
		args,
		as_dict=True,
	)

	# Ringkasan invois per baris (child sales_invoices) — sekali query.
	inv_by_parent: dict[str, list] = {}
	if rows:
		for inv in frappe.get_all(
			"Sales Commission Invoice",
			filters={"parent": ("in", [r["name"] for r in rows]),
				"parenttype": "Sales Commission"},
			fields=["parent", "invoice_status"],
		):
			inv_by_parent.setdefault(inv["parent"], []).append(inv["invoice_status"])
	for r in rows:
		statuses = inv_by_parent.get(r["name"], [])
		counts: dict[str, int] = {}
		for s in statuses:
			counts[s] = counts.get(s, 0) + 1
		r["si_summary"] = " · ".join(f"{n}× {s}" for s, n in sorted(counts.items())) or "—"
		r["released_early"] = 0

	return {
		"rows": rows,
		"total": len(rows),
		"period": nowdate()[:7],
		"release_limit": _RELEASE_LIMIT,
		"can_write": bool(_MANAGER_ONLY & set(frappe.get_roles())),
		"evaluation_currency": get_settings()["evaluation_currency"],
	}


@frappe.whitelist(methods=["POST"])
def release_sales_commissions(names: list, note: str = "") -> dict:
	"""Lepaskan awal baris komisen terpilih: Provisional Base → Approved
	dengan bendera released_early. Period = bulan pelepasan; fx HQ
	di-snapshot semasa pelepasan (parity dengan kelulusan auto melalui
	commission_sync._apply_status). Gate: Tour Manager / System Manager."""
	_require_write()
	names = [n for n in (names or []) if n]
	if not names:
		frappe.throw(_("Tiada baris dipilih."))
	if len(names) > _RELEASE_LIMIT:
		frappe.throw(_("Maksimum {0} baris setiap pelepasan.").format(_RELEASE_LIMIT))

	release_note = (note or "").strip() or _("Dilepaskan awal oleh {0}.").format(
		frappe.session.user)
	released, skipped = [], []
	for name in names:
		row = frappe.db.get_value(
			"Sales Commission", name,
			["name", "status", "notes", "period", "commission_type", "is_reversal",
			 "sales_order"],
			as_dict=True,
		)
		if not row:
			skipped.append({"commission": name, "reason": "not found"})
			continue
		if row.commission_type != TYPE_BASE or row.is_reversal:
			skipped.append({"commission": name, "reason": "bukan baris Base"})
			continue
		if row.status == STATUS_APPROVED:
			# Sudah diluluskan (auto) — cukup pasang bendera supaya kekal.
			frappe.db.set_value("Sales Commission", name, "released_early", 1,
				update_modified=False)
			released.append({"commission": name, "sales_order": row.sales_order,
				"from": STATUS_APPROVED, "to": STATUS_APPROVED})
			continue
		if row.status != STATUS_PROVISIONAL:
			skipped.append({"commission": name, "reason": f"status {row.status}"})
			continue
		frappe.db.set_value("Sales Commission", name, "released_early", 1)
		_apply_status(row, STATUS_APPROVED, release_note)
		released.append({"commission": name, "sales_order": row.sales_order,
			"from": STATUS_PROVISIONAL, "to": STATUS_APPROVED})

	return {
		"released": released,
		"skipped": skipped,
		"period": nowdate()[:7],
		"note": release_note,
	}


# ══════════════════════════════════════════════════
# TUTUP BULAN (v81)
# ══════════════════════════════════════════════════

_PAYOUT_ROLES = _MANAGER_ONLY | {"Accounts Manager"}
_PAYOUT_FIELDS = [
	"name", "docstatus", "period", "posting_date", "sales_person", "paying_company",
	"payout_currency", "evaluation_currency", "party_type", "party", "gross_amount",
	"deduction_amount", "net_amount", "net_amount_hq", "je_amount", "row_count",
	"journal_entry", "payment_entry", "paid_from", "mode_of_payment", "reference_no",
	"reference_date", "owner", "creation",
]
VOUCHER_PRINT_FORMAT = "Sales Commission Voucher"


def _require_payout() -> None:
	_check_command_center_roles(sorted(_PAYOUT_ROLES), "Commission payout change")


def _closable_period() -> str:
	"""Bulan terakhir yang sudah tamat (YYYY-MM)."""
	return add_days(get_first_day(getdate()), -1).strftime("%Y-%m")


def _period_result(result: dict) -> dict:
	settings = get_settings()
	period = result.get("period") or ""
	result["symbols"] = currency_symbols([settings["evaluation_currency"]])
	result["can_write"] = bool(_MANAGER_ONLY & set(frappe.get_roles()))
	result["period_ended"] = period <= _closable_period()
	result["closed"] = bool(frappe.db.exists("Sales Period Close", period))
	return result


@frappe.whitelist()
def get_sales_period_preview(period: str) -> dict:
	"""Pra-tonton tutup bulan (tanpa menulis): setiap group — jualan diluluskan,
	tier, bonus ahli, bonus HoS — bagi mana-mana period, termasuk bulan
	berjalan (progres)."""
	_require_read()
	return _period_result(period_close.close_month(period, dry_run=True))


@frappe.whitelist(methods=["POST"])
def close_sales_period(period: str) -> dict:
	"""Tutup bulan (boleh diulang). Gate: Tour Manager / System Manager."""
	_require_write()
	return _period_result(period_close.close_month(period))


@frappe.whitelist()
def get_sales_period_closes() -> dict:
	"""Senarai period yang telah ditutup + ringkasan payout setiap period."""
	_require_read()
	rows = frappe.get_all(
		"Sales Period Close",
		fields=["period", "closed_on", "closed_by", "groups_closed", "base_rows",
			"tier_bonus_hq", "head_bonus_hq", "adjustments_hq"],
		order_by="period desc",
		limit_page_length=0,
	)
	stats = frappe.db.sql(
		"""
		SELECT period,
		       COALESCE(SUM(CASE WHEN docstatus = 1 THEN 1 ELSE 0 END), 0) AS payouts_open,
		       COALESCE(SUM(CASE WHEN docstatus = 1 AND payment_entry IS NOT NULL
		                         AND payment_entry != '' THEN 1 ELSE 0 END), 0) AS payouts_paid,
		       COALESCE(SUM(CASE WHEN docstatus = 1 THEN net_amount_hq ELSE 0 END), 0) AS net_hq
		FROM `tabSales Commission Payout`
		WHERE docstatus < 2
		GROUP BY period
		""",
		as_dict=True,
	)
	by_period = {s.period: s for s in stats}
	for r in rows:
		s = by_period.get(r.period)
		r["closed_by_name"] = (
			frappe.db.get_value("User", r.closed_by, "full_name") if r.closed_by else None
		)
		r["payouts_open"] = s.payouts_open if s else 0
		r["payouts_paid"] = s.payouts_paid if s else 0
		r["payouts_net_hq"] = flt(s.net_hq, 2) if s else 0
	pending = dict(
		frappe.db.sql(
			"""SELECT period, COUNT(*) FROM `tabSales Commission`
			   WHERE status = 'Approved' AND period IS NOT NULL AND period != ''
			   GROUP BY period""",
			as_list=True,
		)
	)
	settings = get_settings()
	return {
		"rows": rows,
		"pending_approved": pending,
		"closable_period": _closable_period(),
		"current_period": nowdate()[:7],
		"can_write": bool(_MANAGER_ONLY & set(frappe.get_roles())),
		"evaluation_currency": settings["evaluation_currency"],
		"symbols": currency_symbols([settings["evaluation_currency"]]),
	}


@frappe.whitelist()
def get_sales_period_close(period: str) -> dict:
	"""Snapshot tutup bulan: group-group + payout bagi period itu + jadual
	cas semula antara syarikat."""
	_require_read()
	if not frappe.db.exists("Sales Period Close", period):
		frappe.throw(_("Bulan {0} belum ditutup.").format(period))
	doc = frappe.db.get_value(
		"Sales Period Close", period,
		["period", "closed_on", "closed_by", "groups_closed", "base_rows", "tier_bonus_hq",
		 "head_bonus_hq", "adjustments_hq", "evaluation_currency", "notes"],
		as_dict=True,
	)
	groups = frappe.get_all(
		"Sales Period Close Group",
		filters={"parent": period, "parenttype": "Sales Period Close"},
		fields=["sales_group", "group_name", "head_of_sales", "members", "base_rows",
			"approved_sales_hq", "base_rate_percent", "tier_rate_percent", "bonus_rate_percent",
			"tier_bonus_hq", "head_bonus_percent", "head_bonus_hq", "note"],
		order_by="idx asc",
	)
	for g in groups:
		g["head_name"] = (
			frappe.db.get_value("Sales Person", g.head_of_sales, "sales_person_name")
			if g.head_of_sales
			else None
		)
	payouts = [
		_payout_summary(r)
		for r in frappe.get_all(
			"Sales Commission Payout",
			filters={"period": period, "docstatus": ("!=", 2)},
			fields=_PAYOUT_FIELDS,
			order_by="creation desc",
		)
	]
	settings = get_settings()
	return {
		**dict(doc),
		"groups": groups,
		"payouts": payouts,
		"recharge": get_inter_company_recharge(period=period)["rows"],
		"can_write": bool(_MANAGER_ONLY & set(frappe.get_roles())),
		"symbols": currency_symbols(
			[settings["evaluation_currency"]] + [p["payout_currency"] for p in payouts]
		),
	}


# ══════════════════════════════════════════════════
# COMMISSION PAYOUT (v81)
# ══════════════════════════════════════════════════

def _payout_status(row) -> str:
	if row.get("docstatus") == 2:
		return "Cancelled"
	if row.get("payment_entry"):
		return "Paid"
	return "In Payout" if row.get("docstatus") == 1 else "Draft"


def _payout_summary(row) -> dict:
	out = dict(row)
	out["status"] = _payout_status(row)
	out["sales_person_name"] = frappe.db.get_value(
		"Sales Person", row["sales_person"], "sales_person_name"
	)
	name_field = "employee_name" if row.get("party_type") == "Employee" else "supplier_name"
	out["party_name"] = (
		frappe.db.get_value(row["party_type"], row["party"], name_field)
		if row.get("party_type") and row.get("party")
		else None
	)
	if row.get("name"):
		out["print_url"] = _voucher_url(row["name"])
	return out


def _voucher_url(name: str) -> str:
	"""Pautan PDF baucar bayaran (endpoint print standard Frappe)."""
	return (
		"/api/method/frappe.utils.print_format.download_pdf?doctype="
		+ frappe.utils.quote("Sales Commission Payout")
		+ "&name=" + frappe.utils.quote(name)
		+ "&format=" + frappe.utils.quote(VOUCHER_PRINT_FORMAT)
		+ "&no_letterhead=0"
	)


def _bank_accounts(company: str) -> list[dict]:
	return frappe.get_all(
		"Account",
		filters={
			"company": company, "is_group": 0, "disabled": 0,
			"account_type": ("in", list(sales_payout.BANK_ACCOUNT_TYPES)),
		},
		fields=["name", "account_currency", "account_type"],
		order_by="account_currency, name",
	)


def _payout_detail(doc, preview: bool = False) -> dict:
	"""Bentuk penuh satu payout (atau dokumen sementara preview)."""
	data = doc.as_dict() if hasattr(doc, "as_dict") else dict(doc)
	data["preview"] = preview
	data["status"] = "Preview" if preview else _payout_status(data)
	data["sales_person_name"] = frappe.db.get_value(
		"Sales Person", doc.sales_person, "sales_person_name"
	)
	name_field = "employee_name" if doc.party_type == "Employee" else "supplier_name"
	data["party_name"] = frappe.db.get_value(doc.party_type, doc.party, name_field)
	data["company_currency"] = frappe.db.get_value(
		"Company", doc.paying_company, "default_currency"
	)
	data["period_closed"] = bool(frappe.db.exists("Sales Period Close", doc.period))
	data["bank_accounts"] = _bank_accounts(doc.paying_company)
	data["modes_of_payment"] = frappe.get_all(
		"Mode of Payment", filters={"enabled": 1}, pluck="name", order_by="name"
	)
	data["print_format"] = VOUCHER_PRINT_FORMAT
	if not preview and doc.name:
		data["print_url"] = _voucher_url(doc.name)
	data["can_write"] = bool(_MANAGER_ONLY & set(frappe.get_roles()))
	data["can_pay"] = bool(_PAYOUT_ROLES & set(frappe.get_roles()))
	data["symbols"] = currency_symbols(
		[doc.payout_currency, doc.evaluation_currency]
		+ [i.get("currency") for i in (data.get("items") or [])]
	)
	return data


@frappe.whitelist()
def get_sales_payout_options(period: str) -> dict:
	"""Bagi satu period: penerima payout yang mempunyai baris Approved —
	dipecah ikut sales person × syarikat pembayar × mata wang — dengan
	jumlah (mata wang HQ) dan kebolehan payout (party Employee / Supplier)."""
	_require_read()
	period = (period or "").strip()
	if not frappe.db.exists("Sales Period Close", period):
		frappe.throw(_("Bulan {0} belum ditutup — tutup bulan dahulu.").format(period))
	recipients = frappe.db.sql(
		"""
		SELECT c.sales_person, sp.sales_person_name, c.paying_company,
		       COUNT(*) AS rows_pending,
		       COALESCE(SUM(c.commission_amount_hq), 0) AS net_hq,
		       COALESCE(SUM(CASE WHEN c.commission_type IN ('Clawback','Cost Charge',
		                              'Advance Recovery') OR c.commission_amount < 0
		                    THEN ABS(c.commission_amount_hq) ELSE 0 END), 0) AS deductions_hq
		FROM `tabSales Commission` c
		LEFT JOIN `tabSales Person` sp ON sp.name = c.sales_person
		WHERE c.status = 'Approved' AND c.period = %(period)s
		GROUP BY c.sales_person, c.paying_company
		ORDER BY sp.sales_person_name, c.paying_company
		""",
		{"period": period},
		as_dict=True,
	)
	# Mata wang payout = tetapan SEMASA sales person (snapshot baris hanya
	# maklumat) — payout menukar ke mata wang ini.
	paying = _paying_map([r["sales_person"] for r in recipients])
	for r in recipients:
		r["net_hq"] = flt(r["net_hq"], 2)
		r["deductions_hq"] = flt(r["deductions_hq"], 2)
		r["payout_currency"] = paying.get(r["sales_person"], (None, None))[1]
		sp = frappe.db.get_value(
			"Sales Person", r["sales_person"], ["employee", "custom_supplier"], as_dict=True
		)
		r["party_ready"] = bool(sp and (sp.employee or sp.custom_supplier))
	settings = get_settings()
	return {
		"period": period,
		"recipients": recipients,
		"bank_accounts": {
			r["paying_company"]: _bank_accounts(r["paying_company"])
			for r in recipients
			if r["paying_company"]
		},
		"modes_of_payment": frappe.get_all(
			"Mode of Payment", filters={"enabled": 1}, pluck="name", order_by="name"
		),
		"evaluation_currency": settings["evaluation_currency"],
		"symbols": currency_symbols(
			[settings["evaluation_currency"]] + [r["payout_currency"] for r in recipients]
		),
		"can_write": bool(_MANAGER_ONLY & set(frappe.get_roles())),
		"can_pay": bool(_PAYOUT_ROLES & set(frappe.get_roles())),
	}


@frappe.whitelist()
def get_sales_payout_preview(
	sales_person: str, period: str, paying_company: str | None = None,
	payout_currency: str | None = None,
) -> dict:
	"""Pra-tonton payout: baris + penukaran + jumlah + agihan syarikat, tanpa
	menulis apa-apa."""
	_require_read()
	doc = frappe.get_doc(
		{
			"doctype": "Sales Commission Payout",
			"sales_person": sales_person,
			"period": period,
			"paying_company": paying_company or None,
			"payout_currency": payout_currency or None,
		}
	)
	sales_payout.prepare(doc)
	return _payout_detail(doc, preview=True)


@frappe.whitelist(methods=["POST"])
def create_sales_payout(payload: dict) -> dict:
	"""Cipta + hantar payout (Journal Entry peruntukan; baris → In Payout).
	Gate: Tour Manager / System Manager. Period mesti sudah ditutup."""
	_require_write()
	payload = payload or {}
	doc = frappe.get_doc(
		{
			"doctype": "Sales Commission Payout",
			**{
				k: payload[k]
				for k in ("sales_person", "period", "paying_company", "payout_currency",
					"posting_date", "cost_center", "notes")
				if payload.get(k)
			},
		}
	)
	doc.insert()
	doc.submit()
	return _payout_detail(frappe.get_doc("Sales Commission Payout", doc.name))


@frappe.whitelist()
def get_sales_payouts(period: str = "", limit: int = 200) -> dict:
	"""Senarai payout (semua atau satu period), termasuk yang dibatalkan."""
	_require_read()
	rows = [
		_payout_summary(r)
		for r in frappe.get_all(
			"Sales Commission Payout",
			filters={"period": period} if period else {},
			fields=_PAYOUT_FIELDS,
			order_by="creation desc",
			limit_page_length=_limit(limit),
		)
	]
	settings = get_settings()
	return {
		"rows": rows,
		"evaluation_currency": settings["evaluation_currency"],
		"symbols": currency_symbols(
			[settings["evaluation_currency"]] + [r["payout_currency"] for r in rows]
		),
		"can_write": bool(_MANAGER_ONLY & set(frappe.get_roles())),
		"can_pay": bool(_PAYOUT_ROLES & set(frappe.get_roles())),
	}


@frappe.whitelist()
def get_sales_payout(name: str) -> dict:
	_require_read()
	if not frappe.db.exists("Sales Commission Payout", name):
		frappe.throw(_("Payout {0} tidak dijumpai.").format(name))
	return _payout_detail(frappe.get_doc("Sales Commission Payout", name))


@frappe.whitelist(methods=["POST"])
def record_sales_payout_payment(payload: dict) -> dict:
	"""Langkah 2 — rekod bayaran (Payment Entry dirujuk kepada JE; baris →
	Paid). Gate: Tour Manager / System Manager / Accounts Manager."""
	_require_payout()
	payload = payload or {}
	name = (payload.get("name") or "").strip()
	if not frappe.db.exists("Sales Commission Payout", name):
		frappe.throw(_("Payout {0} tidak dijumpai.").format(name))
	doc = frappe.get_doc("Sales Commission Payout", name)
	doc.record_payment(
		payload.get("paid_from"),
		payload.get("mode_of_payment"),
		payload.get("reference_no"),
		payload.get("reference_date"),
		payload.get("posting_date"),
	)
	return _payout_detail(doc)


@frappe.whitelist(methods=["POST"])
def cancel_sales_payout(name: str) -> dict:
	"""Batalkan payout: PE & JE dibatalkan, baris kembali Approved. Gate:
	Tour Manager / System Manager."""
	_require_write()
	doc = frappe.get_doc("Sales Commission Payout", name)
	if doc.docstatus != 1:
		frappe.throw(_("Payout {0} bukan dokumen yang telah dihantar.").format(name))
	doc.cancel()
	return _payout_summary(frappe.db.get_value(
		"Sales Commission Payout", name, _PAYOUT_FIELDS, as_dict=True
	))


@frappe.whitelist()
def get_inter_company_recharge(period: str = "") -> dict:
	"""Jadual cas semula antara syarikat daripada payout yang dihantar:
	syarikat pembayar → syarikat hasil (beban kos), ikut period."""
	_require_read()
	rows = frappe.db.sql(
		"""
		SELECT p.period, p.paying_company, s.company AS revenue_company, p.payout_currency,
		       COALESCE(SUM(s.amount_payout), 0) AS amount,
		       COALESCE(SUM(s.amount_hq), 0) AS amount_hq,
		       COUNT(DISTINCT p.name) AS payouts
		FROM `tabSales Commission Payout Company` s
		JOIN `tabSales Commission Payout` p ON p.name = s.parent
		WHERE s.inter_company = 1 AND p.docstatus = 1
		  AND (%(period)s = '' OR p.period = %(period)s)
		GROUP BY p.period, p.paying_company, s.company, p.payout_currency
		ORDER BY p.period DESC, p.paying_company, s.company
		""",
		{"period": (period or "").strip()},
		as_dict=True,
	)
	settings = get_settings()
	return {
		"rows": rows,
		"evaluation_currency": settings["evaluation_currency"],
		"symbols": currency_symbols(
			[settings["evaluation_currency"]] + [r["payout_currency"] for r in rows]
		),
	}
