# travel_booking/api/b2b_admin.py
#
# API DIREKTORI B2B (Travel Manager > Individuals > Customers B2B) —
# STAF SAHAJA.
#
# [Dec 2026] Direktori SEMUA Travel B2B Partner untuk halaman Customers
# B2B: senarai datatable (carian server-side + penapis status), jumlah
# pengguna (child Travel B2B Partner User), diskaun lalai + diskaun
# pakej. Suntingan ringkas in-page (nama/kontak/diskaun lalai); skop
# penuh partner (users/discounts) kekal di borang doctype standard.
#
# DOKTRIN (selari customer_admin.py):
#   • Bacaan = 4 role desk (TRIP_COMMAND_CENTER_ROLES); TULIS =
#     Tour Manager / System Manager sahaja (corak _MANAGER_ONLY —
#     diskaun & status partner ialah struktur harga B2B).
#   • Mutasi SENTIASA doc.save() penuh — validate + hooks mesti fire.
#   • Permukaan B2B per-customer (detail customer, tm_customer.js) kekal
#     sedia ada — endpoint ini direktori aras-partner.

import frappe
from frappe import _
from frappe.utils import cint, flt

from travel_booking.api.trip_command_center import (
	TRIP_COMMAND_CENTER_ROLES,
	_check_command_center_roles,
)

B2B_STATUSES = ("Active", "Disabled")
_MANAGER_ONLY = {"System Manager", "Tour Manager"}
# Medan senarai putih suntingan in-page (users/package_discounts diurus
# borang standard — deep-link dari halaman).
B2B_FIELDS = ("partner_name", "status", "contact_email",
              "default_discount_percent")


def _require_read():
	_check_command_center_roles(TRIP_COMMAND_CENTER_ROLES, "B2B Directory")


def _require_write():
	_check_command_center_roles(sorted(_MANAGER_ONLY), "B2B change")


# ══════════════════════════════════════════════
# DIREKTORI — senarai semua partner B2B
# ══════════════════════════════════════════════

@frappe.whitelist()
def get_b2b_partners(search: str = "", status: str = "",
                     limit: int = 500) -> dict:
	"""Direktori SEMUA Travel B2B Partner — halaman Customers B2B
	(Travel Manager, Dec 2026): datatable (carian SERVER-SIDE + penapis
	status; sort/pagination client-side tmDataTable).

	Carian: nama partner, customer, email kontak. Setiap baris dibawa
	jumlah pengguna portal (child user) + bilangan diskaun pakej +
	kewangan ringkas customer induk (outstanding SO — bila ada customer).
	"""
	_require_read()
	limit = max(1, min(cint(limit) or 500, 1000))

	conds = []
	params: dict = {"limit": limit}
	if (search or "").strip():
		params["search"] = "%{}%".format(search.strip())
		conds.append("""(p.name LIKE %(search)s
			OR IFNULL(p.partner_name, '') LIKE %(search)s
			OR IFNULL(p.customer, '') LIKE %(search)s
			OR IFNULL(p.contact_email, '') LIKE %(search)s)""")
	if (status or "").strip():
		params["status"] = status.strip()
		conds.append("p.status = %(status)s")
	where = ("WHERE " + " AND ".join(conds)) if conds else ""

	rows = frappe.db.sql(
		"""
		SELECT
			p.name,
			p.partner_name,
			p.status,
			p.customer,
			p.contact_email,
			p.default_discount_percent,
			(SELECT COUNT(*) FROM `tabTravel B2B Partner User` u
			 WHERE u.parent = p.name AND u.parenttype = 'Travel B2B Partner'
			   AND u.parentfield = 'users') AS user_count,
			(SELECT COUNT(*) FROM `tabTravel B2B Package Discount` d
			 WHERE d.parent = p.name AND d.parenttype = 'Travel B2B Partner'
			   AND d.parentfield = 'package_discounts') AS package_discount_count,
			(SELECT COUNT(*) FROM `tabBooking` b
			 WHERE b.customer = p.customer) AS booking_count,
			p.modified
		FROM `tabTravel B2B Partner` p
		{where}
		ORDER BY p.modified DESC
		LIMIT %(limit)s
		""".format(where=where),
		params,
		as_dict=True,
	)

	# Status Customer induk (nama paparan) — sekali panggilan.
	if rows:
		custs = list({r.customer for r in rows if r.customer})
		cust_names = {}
		if custs:
			cust_names = {
				r.name: r.customer_name
				for r in frappe.db.sql(
					"SELECT name, customer_name FROM `tabCustomer` "
					"WHERE name IN %(c)s",
					{"c": custs},
					as_dict=True,
				)
			}
		for r in rows:
			r["customer_name"] = cust_names.get(r.customer, "")

	total = frappe.db.sql(
		"SELECT COUNT(*) AS c FROM `tabTravel B2B Partner` p {where}".format(where=where),
		params,
		as_dict=True,
	)[0].c
	by_status = {
		r.status: r.c
		for r in frappe.db.sql(
			"SELECT status, COUNT(*) AS c FROM `tabTravel B2B Partner` "
			"GROUP BY status",
			as_dict=True,
		)
	}

	# Pilihan Billing Customer utk dialog + New Partner (Select, bukan
	# Link: DocPerm Customer ERPNext tiada role custom Tour Manager/
	# Operator — corak komen customer_groups tm_customer.js).
	customer_options = frappe.db.get_all(
		"Customer",
		filters={"disabled": 0},
		fields=["name", "customer_name"],
		order_by="modified DESC",
		limit=100,
	)

	return {
		"rows": rows,
		"total": total,
		"truncated": total > len(rows),
		"by_status": {s: by_status.get(s, 0) for s in B2B_STATUSES},
		"customer_options": customer_options,
	}


# ══════════════════════════════════════════════
# CIPTA / PADAM — partner (CRUD penuh direktori)
# ══════════════════════════════════════════════

@frappe.whitelist(methods=["POST"])
def create_b2b_partner(values: dict) -> dict:
	"""Cipta Travel B2B Partner baharu daripada dialog halaman Customers
	B2B. Wajib partner_name + customer (Billing Customer); pilihan
	contact_email / default_discount_percent / status.

	Cipta = takrifan struktur harga B2B — manager-gated sama seperti
	save_b2b_partner. doc.insert() penuh (naming series B2BP.YY.###) —
	validasi & hooks doctype berjalan."""
	_require_write()
	values = values or {}
	partner_name = str(values.get("partner_name") or "").strip()
	if not partner_name:
		frappe.throw(_("Partner Name is required."))
	customer = str(values.get("customer") or "").strip()
	if not customer or not frappe.db.exists("Customer", customer):
		frappe.throw(_("Billing Customer {0} not found.").format(customer or ""))

	status = str(values.get("status") or "Active").strip()
	if status not in B2B_STATUSES:
		frappe.throw(_("Invalid status {0}.").format(status))

	doc = frappe.new_doc("Travel B2B Partner")
	doc.partner_name = partner_name
	doc.customer = customer
	doc.status = status
	doc.default_discount_percent = flt(values.get("default_discount_percent") or 0)
	contact_email = str(values.get("contact_email") or "").strip()
	if contact_email:
		if not frappe.utils.validate_email_address(contact_email):
			frappe.throw(_("Please enter a valid email address."))
		doc.contact_email = contact_email
	doc.flags.ignore_permissions = True
	doc.insert()
	return {"name": doc.name, "partner_name": doc.partner_name,
		"status": doc.status}


@frappe.whitelist(methods=["POST"])
def delete_b2b_partner(name: str) -> dict:
	"""Padam SATU Travel B2B Partner (pengurusan sahaja). Child partner
	users & package discounts terpadam sekali dengan dokumen; Customer
	billing TIDAK terjejas."""
	_require_write()
	if not name or not frappe.db.exists("Travel B2B Partner", name):
		frappe.throw(_("Travel B2B Partner {0} not found.").format(name or ""),
			frappe.DoesNotExistError)
	frappe.delete_doc("Travel B2B Partner", name, ignore_permissions=True)
	return {"deleted": name}


# ══════════════════════════════════════════════
# SUNTINGAN RINGKAS in-page
# ══════════════════════════════════════════════

@frappe.whitelist(methods=["POST"])
def save_b2b_partner(name: str, values: dict) -> dict:
	"""Kemaskini medan ringkas partner (nama/status/kontak/diskaun lalai)
	daripada dialog halaman B2B. Medan senarai putih sahaja; doc.save()
	penuh. Gate: Tour Manager / System Manager."""
	_require_write()
	if not name or not frappe.db.exists("Travel B2B Partner", name):
		frappe.throw(_("Travel B2B Partner {0} not found.").format(name))
	values = values or {}
	doc = frappe.get_doc("Travel B2B Partner", name)
	for f in B2B_FIELDS:
		if f in values:
			v = values[f]
			if isinstance(v, str):
				doc.set(f, v.strip())
			else:
				doc.set(f, v)
	doc.save()
	return {"name": doc.name, "status": doc.status}
