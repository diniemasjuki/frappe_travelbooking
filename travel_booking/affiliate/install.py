# travel_booking/affiliate/install.py
"""
Provisioning install untuk module Affiliate (dipindah daripada app
"affiliate", Dec 2026 - v79).

after_install menyediakan Role "Affiliate" yang aliran pendaftaran
self-service (api.affiliate.registration.register_affiliate) dan laluan
cipta profil portal (_create_profile_for_current_user) tetapkan kepada
setiap pengguna affiliate baharu.

Role dirujuk ikut NAMA di kedua-dua laluan kod tetapi tidak dicipta di
mana-mana lain - tiada fixtures, tiada entry role_permissions, dan jadual
Role tidak mengandungi baris sedemikian. Tanpa provision ini, pendaftaran
pertama di site baharu melempar "Could not find Row #1: Role: Affiliate"
dalam User.save() dan rollback seluruh pendaftaran.

desk_access sengaja 0: affiliate berinteraksi EXCLUSIF melalui portal web
/affiliate, bukan Desk. Kaedah API yang mereka panggil digate
@frappe.whitelist() (sesi login), bukan desk_access - jadi ini tidak
mengehadkan portal; ia hanya menyembunyikan Desk UI daripada akaun mereka.

Idempotent: dijalankan semula pada site yang sudah ada role (cth. dipanggil
manual via bench execute) ialah no-op dan tidak menindih suntingan admin
ke atas role.
"""
import frappe

AFFILIATE_ROLE = "Affiliate"


def after_install(app=None):
	if frappe.db.exists("Role", AFFILIATE_ROLE):
		return

	role = frappe.get_doc(
		{
			"doctype": "Role",
			"role_name": AFFILIATE_ROLE,
			"enabled": 1,
			"desk_access": 0,
		}
	)
	role.insert(ignore_permissions=True)
