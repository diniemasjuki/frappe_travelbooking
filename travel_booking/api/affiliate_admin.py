# travel_booking/api/affiliate_admin.py
#
# API DIREKTORI AFFILIATE (Travel Manager > Sales > Affiliates) — STAF
# SAHAJA. BACAAN SAHAJA.
#
# [Dec 2026] Direktori SEMUA affiliate (Sales Partner + profil Affiliate
# Profile) untuk admin Travel Manager. Feature affiliate KEMAS KINI
# diuruskan oleh app 'affiliate' (doctypes Affiliate Profile / Commission
# / Payout / Settings) — app ini MEMBACA sahaja untuk paparan direktori;
# suntingan mengalir ke borang doctype standard (deep-link) sehingga
# migrasi pemilikan ke travel_booking diluluskan (lihat cadangan migrasi).
#
# DOKTRIN:
#   • Bacaan = 4 role desk (TRIP_COMMAND_CENTER_ROLES) — data jualan
#     (Sales Partner / komisen) dibaca Accounts User juga.
#   • Feature-detect app 'affiliate' (corak addon_manager membaca
#     Affiliate Settings): bila app tiada, direktori tetap berfungsi
#     atas Sales Partner sahaja (kolom profil kosong).
#   • Agregat komisen SEKALI panggilan (GROUP BY) — bukan N+1.
#   • TIADA tulis — integrasi penuh menyusul selepas migrasi.

import frappe
from frappe import _
from frappe.utils import cint

from travel_booking.api.trip_command_center import (
	TRIP_COMMAND_CENTER_ROLES,
	_check_command_center_roles,
)

COMMISSION_STATUSES = ("Pending", "Invoiced", "Approved", "Paid", "Denied")


def _require_read():
	_check_command_center_roles(TRIP_COMMAND_CENTER_ROLES, "Affiliate Directory")


def _affiliate_app_installed() -> bool:
	return "affiliate" in frappe.get_installed_apps()


# ══════════════════════════════════════════════
# DIREKTORI — Sales Partner × Affiliate Profile
# ══════════════════════════════════════════════

@frappe.whitelist()
def get_affiliates(search: str = "", status: str = "", limit: int = 500) -> dict:
	"""Direktori SEMUA affiliate — halaman Affiliates (Travel Manager,
	Dec 2026): datatable (carian SERVER-SIDE; sort/pagination client-side
	tmDataTable).

	Asas = Sales Partner (ERPNext — sumber attribution Booking.affiliate
	dan kod referral); profil Affiliate Profile disertakan bila wujud
	(app 'affiliate' terpasang). Agregat komisen per affiliate SEKALI
	panggilan (GROUP BY).
	"""
	_require_read()
	limit = max(1, min(cint(limit) or 500, 1000))

	conds = []
	params: dict = {"limit": limit}
	if (search or "").strip():
		params["search"] = "%{}%".format(search.strip())
		conds.append("""(sp.name LIKE %(search)s
			OR IFNULL(sp.partner_name, '') LIKE %(search)s
			OR IFNULL(sp.referral_code, '') LIKE %(search)s
			OR IFNULL(ap.email_id, '') LIKE %(search)s)""")
	if (status or "").strip():
		params["status"] = status.strip()
		conds.append("IFNULL(ap.status, '') = %(status)s")
	where = ("WHERE " + " AND ".join(conds)) if conds else ""

	has_app = _affiliate_app_installed()
	ap_select = ""
	ap_join = ""
	if has_app:
		ap_select = """
			ap.name AS profile,
			ap.status AS profile_status,
			ap.email_id,
			ap.phone,
			ap.user,
			ap.default_currency,
			ap.payout_mode,
			ap.total_sales,
			ap.total_commission,
			ap.available_balance,
		"""
		ap_join = """
		LEFT JOIN `tabAffiliate Profile` ap ON ap.sales_partner = sp.name
		"""
	else:
		ap_select = """
			NULL AS profile,
			NULL AS profile_status,
			NULL AS email_id,
			NULL AS phone,
			NULL AS user,
			NULL AS default_currency,
			NULL AS payout_mode,
			0 AS total_sales,
			0 AS total_commission,
			0 AS available_balance,
		"""

	rows = frappe.db.sql(
		"""
		SELECT
			sp.name,
			sp.partner_name,
			sp.referral_code,
			sp.commission_rate,
			sp.partner_type,
			sp.territory,
			{ap_select}
			sp.modified
		FROM `tabSales Partner` sp
		{ap_join}
		{where}
		ORDER BY sp.modified DESC
		LIMIT %(limit)s
		""".format(ap_select=ap_select, ap_join=ap_join, where=where),
		params,
		as_dict=True,
	)

	# Agregat komisen (app affiliate sahaja) SEKALI panggilan per
	# affiliate — pending/approved/paid + jumlah seumur hidup.
	comm_by_affiliate: dict = {}
	if has_app and rows:
		for r in frappe.db.sql(
			"""
			SELECT affiliate,
			       COUNT(*) AS total_count,
			       SUM(CASE WHEN status = 'Pending' THEN 1 ELSE 0 END) AS pending_count,
			       SUM(CASE WHEN status IN ('Approved','Invoiced') THEN 1 ELSE 0 END) AS approved_count,
			       SUM(CASE WHEN status = 'Paid' THEN 1 ELSE 0 END) AS paid_count,
			       SUM(CASE WHEN is_reversal = 1 THEN commission_amount ELSE 0 END) AS reversal_amount,
			       SUM(CASE WHEN is_reversal = 0 THEN commission_amount ELSE 0 END) AS lifetime_amount
			FROM `tabAffiliate Commission`
			WHERE affiliate IN %(affiliates)s
			GROUP BY affiliate
			""",
			{"affiliates": [r.name for r in rows]},
			as_dict=True,
		):
			comm_by_affiliate[r.affiliate] = r
	for row in rows:
		c = comm_by_affiliate.get(row.name)
		row["commission_total_count"] = c.total_count if c else 0
		row["commission_pending_count"] = c.pending_count if c else 0
		row["commission_approved_count"] = c.approved_count if c else 0
		row["commission_paid_count"] = c.paid_count if c else 0
		row["commission_lifetime_amount"] = c.lifetime_amount if c else 0
		row["commission_reversal_amount"] = c.reversal_amount if c else 0

	total = frappe.db.sql(
		"SELECT COUNT(*) AS c FROM `tabSales Partner` sp {where}".format(where=where),
		params,
		as_dict=True,
	)[0].c
	by_status: dict = {}
	if has_app:
		for r in frappe.db.sql(
			"SELECT status, COUNT(*) AS c FROM `tabAffiliate Profile` "
			"GROUP BY status",
			as_dict=True,
		):
			by_status[r.status or "No Profile"] = r.c

	return {
		"rows": rows,
		"total": total,
		"truncated": total > len(rows),
		"by_status": by_status,
		"affiliate_app": has_app,
	}


# ══════════════════════════════════════════════
# DETAIL — profil + komisen + payout terkini
# ══════════════════════════════════════════════

@frappe.whitelist()
def affiliate_info(partner: str) -> dict:
	"""Maklumat PENUH satu affiliate untuk dialog detail halaman
	Affiliates: profil, komisen terkini (10) + payout terkini (5).
	BACAAN sahaja."""
	_require_read()
	if not frappe.db.exists("Sales Partner", partner):
		frappe.throw(_("Sales Partner {0} not found.").format(partner))

	sp = frappe.db.get_value(
		"Sales Partner", partner,
		["name", "partner_name", "referral_code", "commission_rate",
		 "partner_type", "territory", "partner_website"],
		as_dict=True,
	)
	profile = None
	commissions = []
	payouts = []
	if _affiliate_app_installed():
		profile = frappe.db.get_value(
			"Affiliate Profile", {"sales_partner": partner},
			["name", "status", "user", "email_id", "phone", "full_name",
			 "referral_code", "commission_rate", "commission_base",
			 "default_currency", "payout_mode", "total_sales",
			 "total_commission", "available_balance"],
			as_dict=True,
		)
		if profile:
			commissions = frappe.get_all(
				"Affiliate Commission",
				filters={"affiliate": profile.name},
				fields=["name", "sales_order", "booking", "currency",
				        "commission_amount", "commission_rate", "status",
				        "is_reversal", "creation"],
				order_by="creation desc",
				limit_page_length=10,
			)
			payouts = frappe.get_all(
				"Affiliate Payout",
				filters={"affiliate": profile.name},
				fields=["name", "bill_no", "generated_date", "status",
				        "source", "currency", "amount"],
				order_by="generated_date desc",
				limit_page_length=5,
			)

	# Bookings ber-attribusi (Booking.affiliate = Sales Partner) —
	# 10 terkini untuk dialog detail (corak affiliate_breakdown
	# manage_trip_booking). `total_amount` Booking ialah @property (tiada
	# kolum DB) — guna snapshot stored `pre_discount_total` (alias
	# total_amount, kontrak tm_affiliate.js). `currency` tiada pada
	# tabBooking — ambil dari SO pertama registri booking.
	bookings = frappe.db.sql(
		"""
		SELECT b.name, b.booking_number, b.status, b.payment_status,
		       b.pre_discount_total AS total_amount,
		       (SELECT so.currency
		        FROM `tabBooking Sales Order` bso
		        JOIN `tabSales Order` so
		            ON so.name = bso.sales_order AND so.docstatus = 1
		        WHERE bso.parent = b.name AND bso.parenttype = 'Booking'
		        LIMIT 1) AS currency,
		       b.creation
		FROM `tabBooking` b
		WHERE b.affiliate = %(partner)s
		ORDER BY b.creation DESC
		LIMIT 10
		""",
		{"partner": partner},
		as_dict=True,
	)

	return {
		"partner": sp,
		"profile": profile,
		"commissions": commissions,
		"payouts": payouts,
		"bookings": bookings,
		"affiliate_app": _affiliate_app_installed(),
	}
