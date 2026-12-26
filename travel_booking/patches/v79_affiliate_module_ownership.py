# Copyright (c) 2026, WargaPrihatin and Contributors
# See license.txt

"""[v79] Migrasi pemilikan module Affiliate daripada app "affiliate" ke
travel_booking (Fasa 1, Dec 2026).

Semua 7 doctype Affiliate (Profile, Commission, Commission Invoice,
Currency Balance, Payout, Payout Commission, Settings) KEKAL nama dan
nilai module="Affiliate" — jadi jadual DB dan Link tidak berubah. Yang
berubah hanyalah PEMILIKAN Module Def "Affiliate": app_name daripada
"affiliate" kepada "travel_booking", supaya sync doctype/hook Frappe
membaca fail daripada apps/travel_booking/travel_booking/affiliate/.

Fail doctype/API/portal telah dialih ke travel_booking; hooks app
"affiliate" dilumpuhkan (lihat README app tersebut). Idempotent: hanya
bertindak bila Module Def masih menunjuk kepada app lama."""

import frappe


def execute():
	module_def = frappe.db.exists("Module Def", "Affiliate")
	if not module_def:
		# Site baharu tanpa sejarah app "affiliate" — after_install
		# travel_booking menyediakan segalanya daripada kosong.
		return

	current_app = frappe.db.get_value("Module Def", "Affiliate", "app_name")
	if current_app == "travel_booking":
		return

	frappe.db.set_value("Module Def", "Affiliate", "app_name", "travel_booking")
	frappe.clear_cache(doctype="DocType")

	# Custom Sales Partner perms (custom_perms) kini sync daripada fail
	# travel_booking/affiliate/custom/sales_partner.json — sync SEKARANG
	# (migrate memanggil sync_customizations SEBELUM patches; tanpa ni
	# ia hanya sync pada migrate berikutnya).
	from frappe.modules.utils import sync_customizations
	sync_customizations("travel_booking")
