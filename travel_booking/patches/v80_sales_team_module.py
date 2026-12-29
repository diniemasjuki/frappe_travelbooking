# travel_booking/patches/v80_sales_team_module.py
"""[v80 — Dis 2026] Modul Sales Team (jentera jualan sales person).

Materialisasi nilai lalai Sales Team Settings ke pangkalan data. Frappe
memulangkan lalai medan untuk Single doctype yang belum pernah disimpan,
jadi pembacaan runtime adalah betul walaupun baris kosong — tetapi baris
yang kosong mengelirukan laporan / SQL mentah dan menyukarkan admin melihat
nilai sebenar pada borang. Patch ini menulis setiap nilai yang masih kosong
SAHAJA (tidak menindih pilihan admin) dan menyimpan dokumen.

Medan custom Sales Person (custom_paying_company, custom_payout_currency)
datangnya daripada sales_team/custom/sales_person.json melalui
sync_customizations semasa migrate — ia berjalan SEBELUM patch
post_model_sync, jadi tidak perlu dicipta semula di sini.

Idempoten: selamat dijalankan berulang kali.
"""

import frappe

DEFAULTS = {
	"evaluation_currency": "MYR",
	"default_base_rate": 2,
	"approve_commission_on_si_status": "Paid",
	"clawback_on_cancel": 1,
	"fx_max_age_days": 45,
}


def execute() -> None:
	stored = frappe.db.get_singles_dict("Sales Team Settings")
	doc = frappe.get_single("Sales Team Settings")
	changed = False
	for fieldname, value in DEFAULTS.items():
		# "0" ialah nilai sah untuk Check/Int — hanya ganti kosong/NULL.
		if (stored.get(fieldname) or "").strip() == "":
			doc.set(fieldname, value)
			changed = True
	# HQ company — ikut paksi currency app (Travel Settings → Multi Currency
	# Account): syarikat yang mengeluarkan SO bagi mata wang penilaian.
	if (stored.get("hq_company") or "").strip() == "" and doc.evaluation_currency:
		try:
			axis = frappe.get_all(
				"Travel Currency Account",
				filters={"parent": "Travel Settings", "currency": doc.evaluation_currency},
				fields=["company"],
				limit=1,
			)
		except Exception:
			axis = []
		if axis and axis[0].company and frappe.db.exists("Company", axis[0].company):
			doc.hq_company = axis[0].company
			changed = True

	if changed:
		doc.save(ignore_permissions=True)
