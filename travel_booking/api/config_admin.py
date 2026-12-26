# travel_booking/api/config_admin.py
#
# API KONFIGURASI (Travel Manager > Configuration) — STAF SAHAJA.
#
# [Dec 2026] Satu pintu untuk seksyen Configuration menu baharu:
#   • Definitions (senarai putih master):
#       - Manage Flight Airlines    (Flight Airline)
#       - Manage Flight Airports    (Flight Airport)
#       - Manage Trip Destinations  (Trip Destination Point)
#       - (+ Trip Organizer — disunting di App Setting)
#     (Manage Price Category TIDAK di sini — CRUD penuh sedia ada di
#     api/trip_manager.py room_categories / save_room_category.)
#   • App Setting — Travel Settings (single) medan senarai putih
#     + senarai Trip Organizer.
#   • Website Setting — Travel Website (single) medan senarai putih
#     (tab Common/footer/social/chat + label ringkas).
#
# DOKTRIN (selari customer_admin.py):
#   • Bacaan = 4 role desk (TRIP_COMMAND_CENTER_ROLES); TULIS =
#     Tour Manager / System Manager sahaja (corak _MANAGER_ONLY —
#     definitions/settings ialah struktur harga & konfigurasi global).
#   • Senarai putih medan KETAT — medan luar senarai DIBUANG senyap.
#   • Mutasi SENTIASA doc.save() penuh — validate + hooks mesti fire.
#   • Medan Attach Image DIKECUALIKAN (logo/gambar diurus borang
#     standard) — dialog in-page hanya medan teks/pilihan/check.

import frappe
from frappe import _
from frappe.utils import cint

from travel_booking.api.trip_command_center import (
	TRIP_COMMAND_CENTER_ROLES,
	_check_command_center_roles,
)

_MANAGER_ONLY = {"System Manager", "Tour Manager"}

# ── Senarai putih DEFINITIONS ──────────────────────────────────
# (doctype → medan yang boleh dicipta/disunting + medan carian &
# paparan; autoname ikut doctype — kod dulu, cth Flight Airline
# autoname field:airline_code).
MASTERS = {
	"Flight Airline": {
		"fields": ("airline_code", "airline_name",
		           "airline_country_origin", "enabled"),
		"int_fields": (),
		"check_fields": ("enabled",),
	},
	"Flight Airport": {
		"fields": ("airport_code", "airport_name", "airport_city",
		           "airport_country", "currency", "enable"),
		"int_fields": (),
		"check_fields": ("enable",),
	},
	"Trip Destination Point": {
		"fields": ("destination_name", "destination_name_view",
		           "destination_country", "destination_description"),
		"int_fields": (),
		"check_fields": (),
	},
	"Trip Organizer": {
		"fields": ("org_name", "org_series", "website", "is_a_cruise_line"),
		"int_fields": (),
		"check_fields": ("is_a_cruise_line",),
	},
	# Trip Price Category (menu "Manage Price Category") — CRUD di sini
	# SATU laluan dengan definitions lain (trip_manager.room_categories
	# kekal untuk wizard Trip; save_room_category sedia ada tak diusik).
	"Trip Price Category": {
		"fields": ("category_name", "category_code", "category_group",
		           "price_category", "capacity", "max_capacity",
		           "description"),
		"int_fields": ("capacity", "max_capacity"),
		"check_fields": (),
	},
}

# ── Senarai putih SETTINGS ─────────────────────────────────────
TRAVEL_SETTINGS_FIELDS = (
	# Deposit & pembayaran
	"default_deposit_percent", "default_final_payment_days",
	"payment_term_note", "online_payment_min_amount",
	"manual_transfer_cashback_enabled", "manual_transfer_cashback_percent",
	"cashback_discount_account",
	# OTP & keselamatan
	"otp_expiry_minutes", "email_verified_session_minutes",
	# Automasi booking
	"pending_abandoned_days", "max_cabins_per_booking",
	"hold_expiry_hours", "enable_payment_reminders",
	"auto_generate_proforma_invoice",
	# Referral
	"default_referral_discount_percent",
	# Pax mata wang lalai
	"default_currency",
)
# Jadual anak yang DIPAPAR baca-sahaja (diurus melalui borang standard /
# seed install): on_behalf_roles, manual_payment_methods,
# price_category_labels, currency_accounts.
TRAVEL_SETTINGS_TABLES = (
	"on_behalf_roles", "manual_payment_methods",
	"price_category_labels", "currency_accounts",
)

TRAVEL_WEBSITE_FIELDS = (
	# Footer & sosial (tab Common)
	"footer_tagline", "support_email", "copyright_text",
	"social_facebook", "social_instagram", "social_whatsapp",
	# Chat widget
	"enable_chat_widget", "chat_widget_title", "chat_widget_subtitle",
	"chat_widget_success_message",
	# Paparan & mata wang geo
	"date_display_format", "geo_currency_enabled",
	# Label cruise ringkas (CMS penuh kekal per-trip di seksyen Website)
	"default_cruise_category", "cruise_nav_cta_label", "cruise_nav_cta_url",
	"cruise_hero_tag", "cruise_hero_title", "cruise_hero_intro",
)


def _require_read():
	_check_command_center_roles(TRIP_COMMAND_CENTER_ROLES, "Configuration")


def _require_write():
	_check_command_center_roles(
		sorted(_MANAGER_ONLY), "Configuration change")


def _master_conf(master: str) -> dict:
	if master not in MASTERS:
		frappe.throw(_("Unknown master {0}.").format(master),
		             frappe.PermissionError)
	return MASTERS[master]


# ══════════════════════════════════════════════
# DEFINITIONS — master generik ber-senarai putih
# ══════════════════════════════════════════════

@frappe.whitelist()
def list_master(master: str, search: str = "", limit: int = 500) -> dict:
	"""Senarai satu master definitions (Flight Airline / Flight Airport /
	Trip Destination Point / Trip Organizer) — carian server-side,
	cap 500 + total (jumlah kecil; tiada pagination server diperlukan)."""
	_require_read()
	conf = _master_conf(master)
	limit = max(1, min(cint(limit) or 500, 500))

	conds = []
	params: dict = {"limit": limit}
	if (search or "").strip():
		params["search"] = "%{}%".format(search.strip())
		# Carian merentas SEMUA medan Data/Link dalam senarai putih.
		name_conds = " OR ".join(
			"IFNULL({0}, '') LIKE %(search)s".format(f)
			for f in conf["fields"]
			if f not in conf["check_fields"]
		)
		conds.append("({0})".format(name_conds))
	where = ("WHERE " + " AND ".join(conds)) if conds else ""

	rows = frappe.db.sql(
		"""
		SELECT name, {fields}
		FROM `tab{master}`
		{where}
		ORDER BY name asc
		LIMIT %(limit)s
		""".format(
			fields=", ".join("IFNULL({0}, '') AS {0}".format(f)
			                 for f in conf["fields"]),
			master=master, where=where,
		),
		params,
		as_dict=True,
	)
	total = frappe.db.sql(
		"SELECT COUNT(*) AS c FROM `tab{master}` {where}".format(
			master=master, where=where),
		params,
		as_dict=True,
	)[0].c

	return {
		"rows": rows,
		"total": total,
		"truncated": total > len(rows),
		"fields": list(conf["fields"]),
	}


@frappe.whitelist(methods=["POST"])
def save_master(master: str, name: str = "", values: dict = None) -> dict:
	"""Cipta (name kosong) ATAU kemaskini satu rekod master definitions.
	Medan luar senarai putih dibuang senyap; doc.save() penuh supaya
	validate + hooks dijalankan. Gate: Tour Manager / System Manager."""
	_require_write()
	conf = _master_conf(master)
	values = values or {}

	if name:
		if not frappe.db.exists(master, name):
			frappe.throw(_("{0} {1} not found.").format(master, name))
		doc = frappe.get_doc(master, name)
	else:
		doc = frappe.new_doc(master)

	for f in conf["fields"]:
		if f in values:
			if f in conf["check_fields"]:
				doc.set(f, cint(values[f]))
			elif f in conf["int_fields"]:
				doc.set(f, cint(values[f]))
			else:
				doc.set(f, (values[f] or "").strip() if isinstance(
					values[f], str) else values[f])
	doc.save()
	return {"name": doc.name}


@frappe.whitelist(methods=["POST"])
def delete_master(master: str, name: str) -> dict:
	"""Padam satu rekod definitions (dengan semakan rujukan link —
	Frappe menolak padam rekod yang dirujuk; errornya diteruskan)."""
	_require_write()
	_master_conf(master)
	if not name or not frappe.db.exists(master, name):
		frappe.throw(_("{0} {1} not found.").format(master, name))
	frappe.delete_doc(master, name)
	return {"deleted": name}


# Doctype rujukan dibenarkan untuk calon medan Link dialog definitions
# (negara/mata wang standard — bukan doctype perniagaan app ini).
LINK_OPTION_DOCTYPES = {"Country", "Currency"}


@frappe.whitelist()
def link_options(doctype: str) -> list:
	"""Calon nilai medan Link dialog definitions (Country / Currency
	sahaja — senarai putih ketat; doktrin page: tiada akses doctype
	terus daripada JS)."""
	_require_read()
	doctype = (doctype or "").strip()
	if doctype not in LINK_OPTION_DOCTYPES:
		frappe.throw(_("Unknown link doctype {0}.").format(doctype),
		             frappe.PermissionError)
	return [r.name for r in frappe.get_all(
		doctype, fields=["name"], order_by="name asc",
		limit_page_length=500,
	)]


# ══════════════════════════════════════════════
# APP SETTING — Travel Settings + Trip Organizer
# ══════════════════════════════════════════════

# Medan paparan per jadual anak (baca-sahaja — selari kolum halaman
# App Setting dalam tm_settings.js).
SETTINGS_TABLE_FIELDS = {
	"on_behalf_roles": ("role", "booking_channel", "access_level",
	                    "access_scope"),
	"manual_payment_methods": ("mode_of_payment", "display_label", "enabled"),
	"price_category_labels": ("price_key", "display_label", "is_active"),
	"currency_accounts": ("currency", "company", "selling_price_list"),
}


@frappe.whitelist()
def get_app_settings() -> dict:
	"""Travel Settings (single) — medan senarai putih + jadual anak
	baca-sahaja (on_behalf_roles, manual_payment_methods, price_category
	labels, currency accounts) + senarai Trip Organizer."""
	_require_read()
	doc = frappe.get_single("Travel Settings")
	out = {f: doc.get(f) for f in TRAVEL_SETTINGS_FIELDS}
	# Jadual anak → baris dict medan terpilih SAHAJA (objek Document anak
	# tidak boleh disiri JSON terus).
	out["tables"] = {
		t: [{f: row.get(f) for f in SETTINGS_TABLE_FIELDS[t]}
		    for row in (doc.get(t) or [])]
		for t in TRAVEL_SETTINGS_TABLES
	}
	out["organizers"] = frappe.get_all(
		"Trip Organizer",
		fields=["name", "org_name", "org_series", "website", "is_a_cruise_line"],
		order_by="org_name asc",
	)
	return out


@frappe.whitelist(methods=["POST"])
def save_app_settings(values: dict) -> dict:
	"""Kemaskini Travel Settings (single) — medan senarai putih sahaja.
	doc.save() penuh; pembaca Travel Settings (currency_axis,
	manage_trip_booking) membaca live daripada DB — tiada cache khusus
	yang perlu di-flush."""
	_require_write()
	values = values or {}
	doc = frappe.get_single("Travel Settings")
	for f in TRAVEL_SETTINGS_FIELDS:
		if f in values:
			doc.set(f, values[f])
	doc.save()
	return {"saved": True}


# ══════════════════════════════════════════════
# WEBSITE SETTING — Travel Website (single)
# ══════════════════════════════════════════════

@frappe.whitelist()
def get_website_settings() -> dict:
	"""Travel Website (single) — medan senarai putih (tab Common/footer/
	sosial/chat/paparan + label cruise ringkas). CMS penuh kandungan
	website per-trip kekal di seksyen Trip > Website sedia ada."""
	_require_read()
	doc = frappe.get_single("Travel Website")
	return {f: doc.get(f) for f in TRAVEL_WEBSITE_FIELDS}


@frappe.whitelist(methods=["POST"])
def save_website_settings(values: dict) -> dict:
	"""Kemaskini Travel Website (single) — medan senarai putih sahaja.
	doc.save() penuh + flush cache website (get_website_settings cache
	10 minit dalam trip_command_center)."""
	_require_write()
	values = values or {}
	doc = frappe.get_single("Travel Website")
	for f in TRAVEL_WEBSITE_FIELDS:
		if f in values:
			if f in ("enable_chat_widget", "geo_currency_enabled"):
				doc.set(f, cint(values[f]))
			else:
				doc.set(f, values[f])
	doc.save()
	# Cache trip_command_center.get_website_settings (kunci _CACHE_KEY,
	# TTL 10 minit) — buang supaya laman web nampak nilai baharu serta-merta.
	frappe.cache.delete_value("tcc_website_settings")
	return {"saved": True}
