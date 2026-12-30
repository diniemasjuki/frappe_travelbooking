# travel_booking/api/affiliate_admin.py
#
# API DIREKTORI + URUS AFFILIATE (Travel Manager > Sales > Affiliates)
# — STAF SAHAJA.
#
# [Dec 2026] Direktori SEMUA affiliate (Sales Partner + profil Affiliate
# Profile) untuk admin Travel Manager. Doctype feature affiliate
# (Affiliate Profile / Commission / Payout / Settings) KINI dimiliki
# modul 'Affiliate' dalam app ini (migrasi v79) — paparan direktori
# kekal feature-detect app lama 'affiliate' untuk tapak legacy.
#
# DOKTRIN:
#   • Bacaan = 4 role desk (TRIP_COMMAND_CENTER_ROLES) — data jualan
#     (Sales Partner / komisen) dibaca Accounts User juga.
#   • Tulis = TRIP_COMMAND_CENTER_WRITE_ROLES (System Manager / Tour
#     Manager) — cipta affiliate & tanda payout paid dalam halaman;
#     status komisen kekal auto-sync doc_events SO/SI/PE (tiada suntingan
#     manual dari halaman).
#   • Feature-detect doctype ( Affiliate Profile wujud?) — app lama
#     'affiliate' telah dibuang (persaraan Dis 2026) selepas pemilikan
#     modul alih ke app ini pada v79; direktori tetap berfungsi penuh.
#   • Agregat komisen SEKALI panggilan (GROUP BY) — bukan N+1.

import frappe
from frappe import _
from frappe.utils import cint, flt, validate_email_address

from travel_booking.api.trip_command_center import (
	TRIP_COMMAND_CENTER_ROLES,
	TRIP_COMMAND_CENTER_WRITE_ROLES,
	_check_command_center_roles,
)

COMMISSION_STATUSES = ("Pending", "Invoiced", "Approved", "Paid", "Denied")
PAYOUT_STATUSES = ("Pending", "Processing", "Paid")


def _require_read():
	_check_command_center_roles(TRIP_COMMAND_CENTER_ROLES, "Affiliate Directory")


def _require_write():
	_check_command_center_roles(TRIP_COMMAND_CENTER_WRITE_ROLES, "Affiliate change")


def _affiliate_app_installed() -> bool:
	"""Feature-detect kehadiran doctype feature affiliate — BUKAN kehadiran
	app lama 'affiliate'. Doctype telah dimiliki modul 'Affiliate' app ini
	sejak v79; app lama telah dibuang (persaraan Dis 2026), jadi
	get_installed_apps() tidak lagi petunjuk yang sah. Kehadiran doctype
	juga kekal betul walau pemilikan modul berubah pada masa hadapan."""
	return bool(frappe.db.exists("DocType", "Affiliate Profile"))


# ══════════════════════════════════════════════
# DIREKTORI — Sales Partner × Affiliate Profile
# ══════════════════════════════════════════════

@frappe.whitelist()
def get_affiliates(search: str = "", status: str = "", limit: int = 500) -> dict:
	"""Direktori SEMUA affiliate — halaman Affiliates (Travel Manager,
	Dec 2026): datatable (carian SERVER-SIDE; sort/pagination client-side
	tmDataTable).

	Asas = Sales Partner (ERPNext — sumber attribution Booking.affiliate
	dan kod referral); profil Affiliate Profile disertakan bila doctype
	wujud. Agregat komisen per affiliate SEKALI panggilan (GROUP BY).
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
	for row in rows:
		row["is_profile_only"] = 0

	# Profil Affiliate TANPA Sales Partner (Pending Verification — ciptaan
	# admin belum diverifikasi / belum tamat wizard) — mesti tetap muncul
	# dalam direktori supaya admin boleh verify dari halaman ini. Kolum
	# Sales Partner = NULL; `name` membawa NAMA PROFIL (AFF-…) — dialog
	# detail menerima sama ada nama SP atau nama profil.
	orphan_total = 0
	if has_app:
		o_conds = ["ap.sales_partner IS NULL"]
		o_params: dict = {}
		if (search or "").strip():
			o_params["search"] = "%{}%".format(search.strip())
			o_conds.append("""(ap.name LIKE %(search)s
				OR IFNULL(ap.full_name, '') LIKE %(search)s
				OR IFNULL(ap.email_id, '') LIKE %(search)s
				OR IFNULL(ap.referral_code, '') LIKE %(search)s)""")
		if (status or "").strip():
			o_params["status"] = status.strip()
			o_conds.append("ap.status = %(status)s")
		o_where = "WHERE " + " AND ".join(o_conds)
		rows.extend(frappe.db.sql(
			"""
			SELECT
				ap.name,
				NULL AS partner_name,
				ap.referral_code,
				ap.commission_rate,
				NULL AS partner_type,
				NULL AS territory,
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
				ap.modified,
				1 AS is_profile_only
			FROM `tabAffiliate Profile` ap
			{o_where}
			ORDER BY ap.modified DESC
			""".format(o_where=o_where),
			o_params,
			as_dict=True,
		))
		orphan_total = frappe.db.sql(
			"SELECT COUNT(*) AS c FROM `tabAffiliate Profile` ap {o_where}".format(o_where=o_where),
			o_params,
			as_dict=True,
		)[0].c

	# Agregat komisen (app affiliate sahaja) SEKALI panggilan per
	# AFFILIATE PROFILE — pending/approved/paid + jumlah seumur hidup.
	# Commission.affiliate → nama profil (AFF-…), jadi petakan setiap
	# baris ke nama profil (row.profile; SP baris menyambung via
	# ap.sales_partner, baris profil sahaja membawa nama sendiri).
	comm_by_affiliate: dict = {}
	if has_app and rows:
		profile_names = [r.profile for r in rows if r.profile]
		if profile_names:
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
				{"affiliates": profile_names},
				as_dict=True,
			):
				comm_by_affiliate[r.affiliate] = r
	for row in rows:
		c = comm_by_affiliate.get(row.profile) if row.profile else None
		row["commission_total_count"] = c.total_count if c else 0
		row["commission_pending_count"] = c.pending_count if c else 0
		row["commission_approved_count"] = c.approved_count if c else 0
		row["commission_paid_count"] = c.paid_count if c else 0
		row["commission_lifetime_amount"] = c.lifetime_amount if c else 0
		row["commission_reversal_amount"] = c.reversal_amount if c else 0

	total = (
		# COUNT mesti sertai join profil juga — kondisi carian merujuk
		# kolum ap (email) walaupun pada asas Sales Partner.
		frappe.db.sql(
			"SELECT COUNT(*) AS c FROM `tabSales Partner` sp {ap_join} {where}".format(
				ap_join=ap_join, where=where),
			params,
			as_dict=True,
		)[0].c
		+ orphan_total
	)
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
# DASHBOARD — PAGE UTAMA sidebar Affiliate
# ══════════════════════════════════════════════

@frappe.whitelist()
def get_affiliate_dashboard() -> dict:
	"""Dashboard Affiliate (Travel Manager > Sales > Affiliate) — PAGE
	UTAMA item sidebar Affiliate: KPI (Sales Partner / profil mengikut
	status, komisen & payout mengikut status + amaun), TOP 5 affiliate
	ikut komisen seumur hidup, komisen & payout terkini. Satu panggilan —
	agregat GROUP BY, tiada N+1. Feature-detect doctype Affiliate Profile
	(sama seperti get_affiliates)."""
	_require_read()
	has_app = _affiliate_app_installed()
	if not has_app:
		return {"affiliate_app": False}

	partners_total = frappe.db.count("Sales Partner")
	profiles_by_status = {
		r.status or "No Profile": r.c
		for r in frappe.db.sql(
			"SELECT status, COUNT(*) AS c FROM `tabAffiliate Profile` GROUP BY status",
			as_dict=True,
		)
	}

	commission_by_status = frappe.db.sql(
		"""
		SELECT status, COUNT(*) AS count,
		       COALESCE(SUM(CASE WHEN is_reversal = 0 THEN commission_amount ELSE 0 END), 0) AS amount
		FROM `tabAffiliate Commission`
		GROUP BY status
		""",
		as_dict=True,
	)
	lifetime = frappe.db.sql(
		"""
		SELECT COALESCE(SUM(CASE WHEN is_reversal = 0 THEN commission_amount ELSE 0 END), 0),
		       COALESCE(SUM(CASE WHEN status IN ('Pending', 'Invoiced', 'Approved') AND is_reversal = 0
		                 THEN commission_amount ELSE 0 END), 0)
		FROM `tabAffiliate Commission`
	""",
		as_list=True,
	)[0]

	payout_by_status = frappe.db.sql(
		"""
		SELECT status, COUNT(*) AS count, COALESCE(SUM(amount), 0) AS amount
		FROM `tabAffiliate Payout`
		GROUP BY status
		""",
		as_dict=True,
	)

	# TOP 5 affiliate — komisen seumur hidup (baris bukan-reversal),
	# join profil + Sales Partner untuk nama paparan.
	top_affiliates = frappe.db.sql(
		"""
		SELECT c.affiliate AS name,
		       ap.full_name AS affiliate_name,
		       sp.name AS sales_partner,
		       sp.partner_name,
		       ap.status AS profile_status,
		       COUNT(*) AS commission_count,
		       COALESCE(SUM(CASE WHEN c.is_reversal = 0 THEN c.commission_amount ELSE 0 END), 0)
		           AS lifetime_amount
		FROM `tabAffiliate Commission` c
		LEFT JOIN `tabAffiliate Profile` ap ON ap.name = c.affiliate
		LEFT JOIN `tabSales Partner` sp ON sp.name = ap.sales_partner
		GROUP BY c.affiliate
		ORDER BY lifetime_amount DESC
		LIMIT 5
		""",
		as_dict=True,
	)

	recent_commissions = frappe.db.sql(
		"""
		SELECT c.name, c.creation, c.affiliate, ap.full_name AS affiliate_name,
		       sp.partner_name, c.sales_order, c.booking, c.currency,
		       c.commission_amount, c.status, c.is_reversal
		FROM `tabAffiliate Commission` c
		LEFT JOIN `tabAffiliate Profile` ap ON ap.name = c.affiliate
		LEFT JOIN `tabSales Partner` sp ON sp.name = ap.sales_partner
		ORDER BY c.creation DESC
		LIMIT 10
		""",
		as_dict=True,
	)
	recent_payouts = frappe.db.sql(
		"""
		SELECT p.name, p.generated_date, p.affiliate, ap.full_name AS affiliate_name,
		       sp.partner_name, p.status, p.currency, p.amount,
		       (SELECT COUNT(*) FROM `tabAffiliate Payout Commission` pc
		        WHERE pc.parent = p.name AND pc.parenttype = 'Affiliate Payout'
		          AND pc.parentfield = 'commissions') AS commission_count
		FROM `tabAffiliate Payout` p
		LEFT JOIN `tabAffiliate Profile` ap ON ap.name = p.affiliate
		LEFT JOIN `tabSales Partner` sp ON sp.name = ap.sales_partner
		WHERE p.docstatus < 2
		ORDER BY p.generated_date DESC, p.creation DESC
		LIMIT 5
		""",
		as_dict=True,
	)

	return {
		"affiliate_app": True,
		"partners_total": cint(partners_total),
		"by_status": profiles_by_status,
		"commission_by_status": commission_by_status,
		"commission_lifetime_amount": flt(lifetime[0], 2),
		"commission_pending_amount": flt(lifetime[1], 2),
		"payout_by_status": payout_by_status,
		"top_affiliates": top_affiliates,
		"recent_commissions": recent_commissions,
		"recent_payouts": recent_payouts,
	}


# ══════════════════════════════════════════════
# TETAPAN — Affiliate Settings (halaman khas Travel Manager)
# ══════════════════════════════════════════════

# Senarai putih medan halaman Affiliate Setting. `ai_api_key` ialah
# Password — TIDAK PERNAH dipulangkan kepada browser; get memulangkan
# bendera `ai_api_key_set`, save menerima nilai baharu SAHAJA apabila
# pengguna menaip satu (medan kosong = kekal nilai sedia ada).
AFFILIATE_SETTINGS_FIELDS = (
	"referral_code_name_length",
	"default_commission_percent",
	"minimum_cashout",
	"default_payout_mode",
	"monthly_payout_day",
	"commission_base",
	"commission_on_addons",
	"clawback_on_refund",
	"approve_commission_on_so_status",
	"approve_commission_on_si_status",
	"enable_ai_integration",
	"ai_provider",
	"ai_base_url",
	"ai_model",
	"enable_id_extraction",
	"enable_ai_verification",
)

SO_STATUSES = ("Draft", "On Hold", "To Deliver and Bill", "To Bill",
	"To Deliver", "Completed")
SI_STATUSES = ("Draft", "Submitted", "Unpaid", "Partly Paid", "Overdue",
	"Unpaid and Discounted", "Overdue and Discounted", "Paid")


@frappe.whitelist()
def get_affiliate_settings() -> dict:
	"""Affiliate Settings (single) untuk halaman Affiliate Setting Travel
	Manager: medan senarai putih. BACAAN = 4 role desk; kunci AI
	Password dipulangkan sebagai bendera boolean sahaja."""
	_require_read()
	doc = frappe.get_single("Affiliate Settings")
	api_key = doc.get("ai_api_key")
	return {
		**{f: doc.get(f) for f in AFFILIATE_SETTINGS_FIELDS},
		# Auto-tracked scheduler (read_only) — dipaparkan sahaja, di luar
		# senarai putih save.
		"last_monthly_batch_run": doc.get("last_monthly_batch_run"),
		"ai_api_key_set": bool(api_key),
		"can_write": bool(set(TRIP_COMMAND_CENTER_WRITE_ROLES) & set(frappe.get_roles())),
		"so_statuses": list(SO_STATUSES),
		"si_statuses": list(SI_STATUSES),
	}


@frappe.whitelist(methods=["POST"])
def save_affiliate_settings(values: dict) -> dict:
	"""Kemaskini Affiliate Settings (single) — medan senarai putih
	sahaja. Gate: System Manager / Tour Manager (TRIP_COMMAND_CENTER_
	WRITE_ROLES). `ai_api_key` diset HANYA bila nilai bukan kosong
	dihantar (medan kata laluan tiada paparan nilai lama). doc.save()
	penuh supaya validate + hooks fire."""
	_require_write()
	values = values or {}
	doc = frappe.get_single("Affiliate Settings")
	for f in AFFILIATE_SETTINGS_FIELDS:
		if f in values:
			doc.set(f, values[f])
	new_key = str(values.get("ai_api_key") or "").strip()
	if new_key == "__CLEAR__":
		# Sentinel halaman (butang "Clear") — buang kunci tersimpan.
		doc.set("ai_api_key", None)
	elif new_key:
		doc.set("ai_api_key", new_key)
	# Doctype Settings ini System Manager sahaja pada aras permission —
	# save dengan ignore_permissions (gate role di atas sudah menguatkuasa).
	doc.save(ignore_permissions=True)
	return {"saved": True}


# ══════════════════════════════════════════════
# RELEASE EARLY — lepaskan komisen affiliate daripada tahanan (Dec 2026)
# ══════════════════════════════════════════════
#
# Affiliate tidak ada konsep tutup bulan — kelulusan adalah ambang
# status SO/SI. Bila baki diluluskan terlalu rendah, admin boleh pilih
# baris Pending/Invoiced dan lepaskan awal: status → Approved dengan
# bendera `released_early`. Baris dilepaskan automatik layak di-sweep
# payout seterusnya (batch bulanan / claim portal / Regenerate).
# Auto-sync tidak menurunkan baris berbendera ke Pending/Invoiced
# (pengawal dalam affiliate commission_sync._update_commission_status);
# batal SO/SI tetap Denied.

_RELEASE_LIMIT = 200


@frappe.whitelist()
def get_releasable_affiliate_commissions(search: str = "", limit: int = 500) -> dict:
	"""Baris komisen affiliate yang BOLEH dilepaskan awal: Pending atau
	Invoiced (belum mencapai ambang kelulusan), bukan reversal. Kolum
	sokongan: status SO, status SI utama, tarikh order, amaun & currency."""
	_require_read()
	conds = [
		"c.status IN ('Pending', 'Invoiced')",
		"c.is_reversal = 0",
	]
	params: dict = {"limit": max(1, min(cint(limit) or 500, 1000))}
	if (search or "").strip():
		params["search"] = "%{}%".format(search.strip())
		conds.append("""(c.name LIKE %(search)s
			OR IFNULL(ap.full_name, '') LIKE %(search)s
			OR IFNULL(sp.partner_name, '') LIKE %(search)s
			OR IFNULL(c.booking, '') LIKE %(search)s
			OR IFNULL(c.sales_order, '') LIKE %(search)s)""")

	rows = frappe.db.sql(
		"""
		SELECT c.name, c.creation, c.affiliate, ap.full_name AS affiliate_name,
		       sp.partner_name, c.sales_order, c.booking,
		       so.status AS so_status, so.transaction_date,
		       si.status AS si_status,
		       c.currency, c.commission_amount, c.commission_rate,
		       c.commission_base, c.status
		FROM `tabAffiliate Commission` c
		LEFT JOIN `tabAffiliate Profile` ap ON ap.name = c.affiliate
		LEFT JOIN `tabSales Partner` sp ON sp.name = ap.sales_partner
		LEFT JOIN `tabSales Order` so ON so.name = c.sales_order
		LEFT JOIN `tabSales Invoice` si ON si.name = c.sales_invoice
		WHERE {conds}
		ORDER BY c.creation DESC
		LIMIT %(limit)s
		""".format(conds=" AND ".join(conds)),
		params,
		as_dict=True,
	)
	for r in rows:
		r["si_summary"] = r.si_status or "—"

	return {
		"rows": rows,
		"total": len(rows),
		"release_limit": _RELEASE_LIMIT,
		"can_write": bool(set(TRIP_COMMAND_CENTER_WRITE_ROLES) & set(frappe.get_roles())),
	}


@frappe.whitelist(methods=["POST"])
def release_affiliate_commissions(names: list) -> dict:
	"""Lepaskan awal baris komisen affiliate terpilih: Pending/Invoiced →
	Approved dengan bendera released_early; baki cached affiliate
	dikira semula. Gate: System Manager / Tour Manager."""
	_require_write()
	names = [n for n in (names or []) if n]
	if not names:
		frappe.throw(_("Tiada baris dipilih."))
	if len(names) > _RELEASE_LIMIT:
		frappe.throw(_("Maksimum {0} baris setiap pelepasan.").format(_RELEASE_LIMIT))

	released, skipped = [], []
	affected = set()
	for name in names:
		row = frappe.db.get_value(
			"Affiliate Commission", name,
			["status", "is_reversal", "affiliate", "sales_order"],
			as_dict=True,
		)
		if not row:
			skipped.append({"commission": name, "reason": "not found"})
			continue
		if row.is_reversal:
			skipped.append({"commission": name, "reason": "baris reversal"})
			continue
		if row.status in ("Approved", "Paid"):
			skipped.append({"commission": name, "reason": f"status {row.status}"})
			continue
		if row.status == "Denied":
			skipped.append({"commission": name, "reason": "Denied"})
			continue
		frappe.db.set_value("Affiliate Commission", name,
			{"status": "Approved", "released_early": 1})
		if row.affiliate:
			affected.add(row.affiliate)
		released.append({"commission": name, "sales_order": row.sales_order,
			"from": row.status, "to": "Approved"})

	# Baki cached (total/commission/available per currency) dikira semula
	# supaya portal nampak pelepasan serta-merta (corak on_update payout).
	if affected:
		from travel_booking.api.affiliate.commission_sync import (
			update_affiliate_cached_totals,
		)
		for affiliate in sorted(affected):
			update_affiliate_cached_totals(affiliate)

	return {"released": released, "skipped": skipped}


# ══════════════════════════════════════════════
# DETAIL — profil + komisen + payout terkini
# ══════════════════════════════════════════════

@frappe.whitelist()
def affiliate_info(partner: str) -> dict:
	"""Maklumat PENUH satu affiliate untuk dialog detail halaman
	Affiliates: profil, komisen terkini (10) + payout terkini (5).

	`partner` menerima NAMA SALES PARTNER atau — untuk baris profil
	yatim (Pending Verification, tiada SP) — NAMA AFFILIATE PROFILE
	direct (kolum partner kosong). BACAAN sahaja."""
	_require_read()
	sp = None
	profile = None
	commissions = []
	payouts = []
	if frappe.db.exists("Sales Partner", partner):
		sp = frappe.db.get_value(
			"Sales Partner", partner,
			["name", "partner_name", "referral_code", "commission_rate",
			 "partner_type", "territory", "partner_website"],
			as_dict=True,
		)
		if _affiliate_app_installed():
			profile = frappe.db.get_value(
				"Affiliate Profile", {"sales_partner": partner},
				["name", "status", "user", "email_id", "phone", "full_name",
				 "referral_code", "commission_rate", "commission_base",
				 "default_currency", "payout_mode", "total_sales",
				 "total_commission", "available_balance"],
				as_dict=True,
			)
	elif _affiliate_app_installed() and frappe.db.exists("Affiliate Profile", partner):
		profile = frappe.db.get_value(
			"Affiliate Profile", partner,
			["name", "status", "user", "email_id", "phone", "full_name",
			 "referral_code", "commission_rate", "commission_base",
			 "default_currency", "payout_mode", "total_sales",
			 "total_commission", "available_balance"],
			as_dict=True,
		)
	else:
		frappe.throw(_("Sales Partner {0} not found.").format(partner))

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
	# tabBooking — ambil dari SO pertama registri booking. Profil yatim
	# (tiada SP) tiada attribution — kosongkan.
	bookings = []
	if sp:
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
			{"partner": sp.name},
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


# ══════════════════════════════════════════════
# DIREKTORI KOMISEN — senarai Affiliate Commission
# ══════════════════════════════════════════════

def _commission_filters(search: str, status: str, affiliate: str,
                        currency: str) -> tuple[str, dict]:
	"""WHERE bersama untuk list_commissions / COUNT — carian merentas
	ID komisen, profil (nama/email), Sales Partner, Booking dan SO."""
	conds = []
	params: dict = {}
	if (search or "").strip():
		params["search"] = "%{}%".format(search.strip())
		conds.append("""(c.name LIKE %(search)s
			OR IFNULL(ap.full_name, '') LIKE %(search)s
			OR IFNULL(ap.email_id, '') LIKE %(search)s
			OR IFNULL(sp.partner_name, '') LIKE %(search)s
			OR IFNULL(c.booking, '') LIKE %(search)s
			OR IFNULL(c.sales_order, '') LIKE %(search)s)""")
	if (status or "").strip():
		params["status"] = status.strip()
		conds.append("c.status = %(status)s")
	if (affiliate or "").strip():
		params["affiliate"] = affiliate.strip()
		conds.append("c.affiliate = %(affiliate)s")
	if (currency or "").strip():
		params["currency"] = currency.strip()
		conds.append("c.currency = %(currency)s")
	where = ("WHERE " + " AND ".join(conds)) if conds else ""
	return where, params


_COMMISSION_FROM = """
FROM `tabAffiliate Commission` c
LEFT JOIN `tabAffiliate Profile` ap ON ap.name = c.affiliate
LEFT JOIN `tabSales Partner` sp ON sp.name = ap.sales_partner
"""


@frappe.whitelist()
def list_commissions(search: str = "", status: str = "", affiliate: str = "",
                     currency: str = "", limit: int = 500) -> dict:
	"""Senarai SEMUA Affiliate Commission — halaman Affiliate Commissions
	(Travel Manager, Dec 2026): datatable (carian SERVER-SIDE; filter
	status/currency/affiliate; sort/pagination client-side tmDataTable).

	Status kekal auto-sync doc_events SO/SI/PE (commission_sync) —
	endpoint ini BACAAN sahaja; halaman membawa deep-link borang Desk
	dan tindakan Regenerate Payout (payout_batch, System Manager)."""
	_require_read()
	limit = max(1, min(cint(limit) or 500, 1000))

	where, params = _commission_filters(search, status, affiliate, currency)
	params["limit"] = limit

	rows = frappe.db.sql(
		"""
		SELECT
			c.name,
			c.affiliate,
			ap.full_name AS affiliate_name,
			ap.email_id,
			ap.sales_partner,
			sp.partner_name,
			c.sales_order,
			c.booking,
			c.currency,
			c.commission_amount,
			c.commission_rate,
			c.commission_base,
			c.status,
			c.is_reversal,
			c.reverses,
			c.creation,
			c.modified
		{_from}
		{where}
		ORDER BY c.creation DESC
		LIMIT %(limit)s
		""".format(_from=_COMMISSION_FROM, where=where),
		params,
		as_dict=True,
	)

	total = frappe.db.sql(
		"SELECT COUNT(*) AS c {_from} {where}".format(_from=_COMMISSION_FROM, where=where),
		params,
		as_dict=True,
	)[0].c
	by_status = {
		r.status: r.c
		for r in frappe.db.sql(
			"SELECT status, COUNT(*) AS c FROM `tabAffiliate Commission` "
			"GROUP BY status",
			as_dict=True,
		)
	}

	return {
		"rows": rows,
		"total": total,
		"truncated": total > len(rows),
		"by_status": {s: by_status.get(s, 0) for s in COMMISSION_STATUSES},
	}


# ══════════════════════════════════════════════
# DIREKTORI PAYOUT — senarai Affiliate Payout
# ══════════════════════════════════════════════

def _payout_filters(search: str, status: str, affiliate: str,
                    currency: str) -> tuple[str, dict]:
	"""WHERE bersama untuk list_payouts / COUNT — carian merentas
	ID/bill_no, profil (nama/email) dan Sales Partner."""
	conds = []
	params: dict = {}
	if (search or "").strip():
		params["search"] = "%{}%".format(search.strip())
		conds.append("""(p.name LIKE %(search)s
			OR IFNULL(p.bill_no, '') LIKE %(search)s
			OR IFNULL(ap.full_name, '') LIKE %(search)s
			OR IFNULL(ap.email_id, '') LIKE %(search)s
			OR IFNULL(sp.partner_name, '') LIKE %(search)s)""")
	if (status or "").strip():
		params["status"] = status.strip()
		conds.append("p.status = %(status)s")
	if (affiliate or "").strip():
		params["affiliate"] = affiliate.strip()
		conds.append("p.affiliate = %(affiliate)s")
	if (currency or "").strip():
		params["currency"] = currency.strip()
		conds.append("p.currency = %(currency)s")
	where = ("WHERE " + " AND ".join(conds)) if conds else ""
	return where, params


_PAYOUT_FROM = """
FROM `tabAffiliate Payout` p
LEFT JOIN `tabAffiliate Profile` ap ON ap.name = p.affiliate
LEFT JOIN `tabSales Partner` sp ON sp.name = ap.sales_partner
"""


@frappe.whitelist()
def list_payouts(search: str = "", status: str = "", affiliate: str = "",
                 currency: str = "", limit: int = 500) -> dict:
	"""Senarai SEMUA Affiliate Payout — halaman Affiliate Payouts
	(Travel Manager, Dec 2026): datatable (carian SERVER-SIDE; filter
	status/currency/affiliate; sort/pagination client-side tmDataTable).
	Setiap baris dibawa bilangan komisen dalam payout (child table)."""
	_require_read()
	limit = max(1, min(cint(limit) or 500, 1000))

	where, params = _payout_filters(search, status, affiliate, currency)
	params["limit"] = limit

	rows = frappe.db.sql(
		"""
		SELECT
			p.name,
			p.bill_no,
			p.affiliate,
			ap.full_name AS affiliate_name,
			ap.email_id,
			ap.sales_partner,
			sp.partner_name,
			p.status,
			p.source,
			p.payment_method,
			p.currency,
			p.amount,
			p.generated_date,
			p.period_start,
			p.period_end,
			(SELECT COUNT(*) FROM `tabAffiliate Payout Commission` pc
			 WHERE pc.parent = p.name AND pc.parenttype = 'Affiliate Payout'
			   AND pc.parentfield = 'commissions') AS commission_count,
			p.modified
		{_from}
		{where}
		ORDER BY p.generated_date DESC, p.creation DESC
		LIMIT %(limit)s
		""".format(_from=_PAYOUT_FROM, where=where),
		params,
		as_dict=True,
	)

	total = frappe.db.sql(
		"SELECT COUNT(*) AS c {_from} {where}".format(_from=_PAYOUT_FROM, where=where),
		params,
		as_dict=True,
	)[0].c
	by_status = {
		r.status: r.c
		for r in frappe.db.sql(
			"SELECT status, COUNT(*) AS c FROM `tabAffiliate Payout` GROUP BY status",
			as_dict=True,
		)
	}

	return {
		"rows": rows,
		"total": total,
		"truncated": total > len(rows),
		"by_status": {s: by_status.get(s, 0) for s in PAYOUT_STATUSES},
	}


# ══════════════════════════════════════════════
# TULIS — cipta affiliate & tanda payout paid
# ══════════════════════════════════════════════

@frappe.whitelist(methods=["POST"])
def create_affiliate(values: dict) -> dict:
	"""Cipta affiliate baharu dari dialog halaman Affiliates (Travel
	Manager, Dec 2026): User (role 'Affiliate') + Affiliate Profile dalam
	satu unit — corak registration.register_affiliate tanpa login.

	Status 'Verified' dilaksana dua save: insert "Pending Verification"
	dulu, kemudian flip → rantai AffiliateProfile.on_update berlaku
	(default commission rate dari Affiliate Settings, referral code,
	Sales Partner + sync) — insert terus 'Verified' TIDAK tercetus kerana
	_previous_status hanya ditrack untuk doc sedia ada.

	Gate: System Manager / Tour Manager."""
	_require_write()
	values = values or {}

	first_name = (values.get("first_name") or "").strip()
	last_name = (values.get("last_name") or "").strip()
	email = (values.get("email") or "").strip().lower()
	status = values.get("status") or "Pending Verification"
	if status not in ("Pending Verification", "Verified"):
		frappe.throw(_("Invalid status {0}.").format(status))
	if not first_name and not last_name:
		frappe.throw(_("First name or last name is required."))
	if not email:
		frappe.throw(_("Email is required."))
	if not validate_email_address(email):
		frappe.throw(_("Invalid email address {0}.").format(email))
	if frappe.db.exists("User", email):
		frappe.throw(_("An account with this email already exists."))
	if frappe.db.exists("Affiliate Profile", {"email_id": email}):
		frappe.throw(_("An Affiliate Profile with this email already exists."))

	# Role 'Affiliate' dihantar SEJAK INSERT — insert User tanpa role
	# mencetus msgprint "user has no roles enabled" pada respons HTTP
	# (kelihatan seperti ralat pada dialog walaupun penciptaan berjaya).
	user = frappe.get_doc({
		"doctype": "User",
		"email": email,
		"first_name": first_name or last_name,
		"last_name": last_name,
		"send_welcome_email": 0,
		"roles": [{"role": "Affiliate"}],
	})
	user.insert(ignore_permissions=True)

	try:
		profile = frappe.get_doc({
			"doctype": "Affiliate Profile",
			"user": user.name,
			"email_id": email,
			"full_name": " ".join(x for x in (first_name, last_name) if x),
			"phone": (values.get("phone") or "").strip() or None,
			"gender": (values.get("gender") or "").strip() or None,
			"default_currency": (values.get("default_currency") or "").strip() or None,
			"payout_mode": (values.get("payout_mode") or "").strip()
				or frappe.db.get_single_value("Affiliate Settings", "default_payout_mode")
				or "Manual Claim",
			"commission_rate": flt(values.get("commission_rate")) or 0,
			"status": "Pending Verification",
		})
		profile.insert(ignore_permissions=True)
		if status == "Verified":
			profile.status = "Verified"
			profile.save(ignore_permissions=True)
	except Exception:
		# Don't leave a half-created User behind with no matching
		# Affiliate Profile — clean it up so the admin can simply retry.
		frappe.delete_doc("User", user.name, ignore_permissions=True, force=True)
		raise

	return {
		"profile": profile.name,
		"user": user.name,
		"sales_partner": profile.sales_partner or None,
		"referral_code": profile.referral_code or None,
	}


@frappe.whitelist(methods=["POST"])
def payout_set_paid(payout_name: str) -> dict:
	"""Tanda payout telah dibayar dari halaman Affiliate Payouts —
	delegate ke payout_batch.mark_payout_paid (Affiliate Payout.on_update
	menanda setiap komisen child Paid + refresh cached totals). Gate:
	System Manager / Tour Manager."""
	_require_write()
	# Import dalam fungsi — elak circular import pada module load.
	from travel_booking.api.affiliate.payout_batch import mark_payout_paid

	return mark_payout_paid(payout_name)
