# travel_booking/api/traveller_admin.py
# API DIREKTORI TRAVELLER (Travel Manager > Booking Management > Traveller)
# — STAF SAHAJA.
#
# [Nov 2026] Direktori SEMUA profil traveller (doctype Traveller) untuk
# admin: senarai datatable (carian SERVER-SIDE — profil dibina dari
# portal /traveller & booking flow, jumlah auto-bertambah), penapis
# status/kewarganegaraan/kategori umur, agregat booking (bilangan +
# booking terkini melalui Booking Reservation.traveller).
#
# [v10.1] PENULISAN (arahan pemilik — page traveller kini boleh cipta &
# sunting profil tanpa borang doctype):
#   • get_traveller      — profil PENUH + booking berpaut (modal/page).
#   • create_traveller   — cipta profil (name = ic_number, autoname doctype).
#   • save_traveller     — simpan medan tersenarai (doc.save penuh).
#   • delete_traveller   — padam (manager sahaja; ditolak bila booking
#                          berpaut).
#   Gerbang: bacaan = 4 role desk; cipta/simpan = Tour Operator / Tour
#   Manager / System Manager; padam = Tour Manager / System Manager.
#
# DOKTRIN (selari customer_admin.py):
#   • Bacaan = 4 role desk (TRIP_COMMAND_CENTER_ROLES) — profil traveller
#     membawa PII (emel, telefon, IC, pasport); tiada akses guest.
#   • Agregat SATU panggilan per kumpulan (bukan N+1); cap 1000 + `total`
#     utk amaran pemotongan (corak get_customers_directory /
#     get_dates_directory).

import frappe
from frappe import _
from frappe.utils import cint

from travel_booking.api.trip_command_center import (
	TRIP_COMMAND_CENTER_ROLES,
	_check_command_center_roles,
)

# Penulis profil: operator/manager; Pemadam: pengurusan sahaja.
_TRAVELLER_WRITE_ROLES = {"System Manager", "Tour Manager", "Tour Operator"}
_TRAVELLER_DELETE_ROLES = {"System Manager", "Tour Manager"}

# Medan profil yang boleh disunting dari page Travel Manager (doktrin:
# medan sistem — name/creation/modified/age — TIDAK boleh; status
# editorial di-gate berasingan kepada pengurusan).
_EDITABLE_TRAVELLER_FIELDS = [
	"title", "first_name", "last_name", "gender", "date_of_birth",
	"ic_number", "passport_no", "passport_expiry", "nationality",
	"email", "phone",
	"emergency_contact_name", "emergency_contact_phone",
	"emergency_contact_relationship",
	"address_line1", "city", "postcode", "state", "country",
	"dietary_requirements", "medical_conditions", "wheelchair_assistant",
	"passport_image", "visa_photo",
]


def _require_traveller_admin():
	_check_command_center_roles(TRIP_COMMAND_CENTER_ROLES, "Traveller Directory")


def _require_traveller_write():
	_require_traveller_admin()
	if not (_TRAVELLER_WRITE_ROLES & set(frappe.get_roles())):
		frappe.throw(_("Only Tour Operator / Tour Manager / System Manager "
			"can create or edit traveller profiles."), frappe.PermissionError)


def _require_traveller_delete():
	_require_traveller_admin()
	if not (_TRAVELLER_DELETE_ROLES & set(frappe.get_roles())):
		frappe.throw(_("Only Tour Manager / System Manager can delete a "
			"traveller profile."), frappe.PermissionError)


def _require_traveller_status_gate():
	if not (_TRAVELLER_DELETE_ROLES & set(frappe.get_roles())):
		frappe.throw(_("Changing the traveller status requires Tour Manager "
			"/ System Manager."), frappe.PermissionError)


@frappe.whitelist()
def get_travellers_directory(search: str = "", status: str = "",
							 nationality: str = "", age_category: str = "",
							 limit: int = 1000) -> dict:
	"""Direktori SEMUA profil traveller — halaman Traveller (sub-menu
	Booking Management, Nov 2026): datatable (carian SERVER-SIDE + penapis;
	sort/pagination/column-toggle client-side tmDataTable).

	Carian mencari nama/nama dokumen/IC/pasport/emel/telefon — jumlah
	profil auto-bertambah dari portal, jadi carian mesti di server
	(corak get_customers_directory). Cap 1000 baris + `total` utk amaran
	pemotongan.

	Agregat sekali panggilan per kumpulan (bukan N+1):
	  • bilangan booking + booking terkini (Booking Reservation.traveller —
	    DISTINCT booking; reservation Cancelled turut dikira — profil
	    tetap dipaut, selari semantik direktori customer).
	"""
	_require_traveller_admin()
	limit = max(1, min(cint(limit) or 1000, 1000))

	# Kondisi digabung dengan AND — JANGAN letak kondisi "OR" tanpa
	# kurungan (precedence AND > OR memecahkan penapis carian).
	conds = []
	params = {"limit": limit}
	if search:
		params["search"] = "%{}%".format((search or "").strip())
		conds.append("""(
			t.name LIKE %(search)s
			OR t.full_name LIKE %(search)s
			OR t.first_name LIKE %(search)s
			OR t.last_name LIKE %(search)s
			OR t.ic_number LIKE %(search)s
			OR t.passport_no LIKE %(search)s
			OR t.email LIKE %(search)s
			OR t.phone LIKE %(search)s
		)""")
	if status:
		params["status"] = status
		conds.append("t.status = %(status)s")
	if nationality:
		params["nationality"] = nationality
		conds.append("t.nationality = %(nationality)s")
	if age_category:
		params["age_category"] = age_category
		conds.append("t.age_category = %(age_category)s")
	where = " AND ".join(conds) or "1=1"

	travellers = frappe.db.sql(f"""
		SELECT t.name, t.full_name, t.first_name, t.last_name,
		       t.title, t.ic_number, t.passport_no, t.passport_expiry,
		       t.passport_image, t.visa_photo,
		       t.nationality, t.gender, t.date_of_birth, t.age,
		       t.age_category, t.email, t.phone, t.status, t.creation,
		       t.emergency_contact_name, t.emergency_contact_phone,
		       t.emergency_contact_relationship,
		       t.wheelchair_assistant, t.dietary_requirements,
		       t.medical_conditions, t.medicine_treatment,
		       t.address_line1, t.city, t.postcode, t.state, t.country
		FROM `tabTraveller` t
		WHERE {where}
		ORDER BY t.creation DESC
		LIMIT %(limit)s
	""", params, as_dict=True)

	names = [t.name for t in travellers] or ["__none__"]
	total = frappe.db.sql(f"""
		SELECT COUNT(*) FROM `tabTraveller` t WHERE {where}
	""", params)[0][0]

	# Bilangan booking + booking terkini per traveller.
	bk_agg = {}
	for r in frappe.db.sql("""
		SELECT br.traveller AS traveller,
		       COUNT(DISTINCT br.booking) AS bookings,
		       MAX(b.creation) AS last_booking
		FROM `tabBooking Reservation` br
		INNER JOIN `tabBooking` b ON b.name = br.booking
		WHERE br.traveller IN %(names)s
		GROUP BY br.traveller
	""", {"names": names}, as_dict=True):
		bk_agg[r.traveller] = r

	for t in travellers:
		b = bk_agg.get(t.name)
		t["bookings"] = cint(b.bookings) if b else 0
		t["last_booking"] = str(b.last_booking) if b and b.last_booking else None

	return {"travellers": travellers, "total": cint(total)}


@frappe.whitelist()
def get_traveller(name: str) -> dict:
	"""Profil PENUH SATU traveller (modal maklumat + halaman suntingan,
	v10.1): semua medan dokumen + booking berpaut (20 terkini)."""
	_require_traveller_admin()
	if not frappe.db.exists("Traveller", name):
		frappe.throw(_("Traveller not found."), frappe.DoesNotExistError)

	doc = frappe.get_doc("Traveller", name)
	fields = [
		"name", "status", "title", "first_name", "last_name", "full_name",
		"ic_number", "gender", "date_of_birth", "age", "age_category",
		"passport_no", "passport_expiry", "passport_image", "nationality",
		"email", "phone",
		"emergency_contact_name", "emergency_contact_phone",
		"emergency_contact_relationship",
		"address_line1", "city", "postcode", "state", "country",
		"dietary_requirements", "medical_conditions", "wheelchair_assistant",
		"visa_photo", "creation", "modified",
	]
	traveller = {f: doc.get(f) for f in fields}

	bookings = frappe.db.sql("""
		SELECT b.name, b.booking_number, b.trip_title, b.departure_date,
		       b.status, b.payment_status
		FROM `tabBooking` b
		WHERE b.name IN (
			SELECT booking FROM `tabBooking Reservation` WHERE traveller = %(name)s
		)
		ORDER BY b.creation DESC
		LIMIT 20
	""", {"name": name}, as_dict=True)

	return {"traveller": traveller, "bookings": bookings}


@frappe.whitelist()
def get_traveller_trip_history(traveller: str) -> dict:
	"""Sejarah perjalanan SATU traveller (tab Trip Reservation modal
	profil direktori traveller, [Dec 2026]): SEMUA Booking Reservation
	berpaut + ringkasan doctype Booking (trip, tarikh berangkat/pulang,
	status booking/reservasi/pembayaran) — diisih tarikh berangkat
	paling hampir dahulu. Reservation Cancelled turut dipapar (masih
	sejarah perjalanan). Bacaan = 4 role desk (profil membawa PII)."""
	_require_traveller_admin()
	if not frappe.db.exists("Traveller", traveller):
		frappe.throw(_("Traveller not found."), frappe.DoesNotExistError)

	trips = frappe.db.sql("""
		SELECT br.name AS reservation, br.status AS reservation_status,
		       br.pax_type,
		       b.name AS booking, b.booking_number, b.trip_title,
		       b.departure_date, b.return_date,
		       b.status AS booking_status, b.payment_status
		FROM `tabBooking Reservation` br
		INNER JOIN `tabBooking` b ON b.name = br.booking
		WHERE br.traveller = %(traveller)s
		ORDER BY b.departure_date DESC, b.creation DESC
	""", {"traveller": traveller}, as_dict=True)

	return {"trips": trips}


@frappe.whitelist()
def create_traveller(values: dict) -> dict:
	"""Cipta profil traveller (v10.1 — butang + New Traveller): medan wajib
	first_name / last_name / ic_number (name = ic_number, autoname doctype —
	IC mesti unik). Doc.insert() penuh — validasi & hook doctype berjalan."""
	_require_traveller_write()
	values = values or {}
	for req in ("first_name", "last_name", "ic_number"):
		if not str(values.get(req) or "").strip():
			frappe.throw(_("{0} is required.").format(req.replace("_", " ").title()))

	ic = str(values.get("ic_number")).strip()
	dup = frappe.db.exists("Traveller", ic)
	if dup:
		frappe.throw(_("A traveller with this IC Number already exists: {0}").format(dup))

	doc = frappe.new_doc("Traveller")
	for f in _EDITABLE_TRAVELLER_FIELDS:
		if f == "status":
			continue
		if values.get(f) not in (None, ""):
			doc.set(f, values.get(f))
	if not doc.get("full_name"):
		doc.full_name = " ".join(x for x in (doc.first_name, doc.last_name) if x)
	doc.insert(ignore_permissions=True)
	return {"name": doc.name, "full_name": doc.full_name}


@frappe.whitelist()
def save_traveller(name: str, values: dict) -> dict:
	"""Simpan medan tersenarai SATU traveller (v10.1 — halaman suntingan):
	doc.save() penuh — validasi & hook doctype berjalan. Status editorial
	berubah hanya dengan Tour Manager / System Manager."""
	_require_traveller_write()
	if not frappe.db.exists("Traveller", name):
		frappe.throw(_("Traveller not found."), frappe.DoesNotExistError)

	doc = frappe.get_doc("Traveller", name)
	values = values or {}
	for f in _EDITABLE_TRAVELLER_FIELDS:
		if f not in values:
			continue
		if f == "status":
			if values.get("status") and values.get("status") != doc.status:
				_require_traveller_status_gate()
				doc.set("status", values.get("status"))
			continue
		doc.set(f, values.get(f))
	doc.save(ignore_permissions=True)
	return {"name": doc.name, "modified": str(doc.modified)}


@frappe.whitelist()
def delete_traveller(name: str) -> dict:
	"""Padam SATU traveller (v10.1 — pengurusan sahaja): DITOLAK bila
	Booking Reservation masih berpaut (pengguna diarah reassign dahulu)."""
	_require_traveller_delete()
	if not frappe.db.exists("Traveller", name):
		frappe.throw(_("Traveller not found."), frappe.DoesNotExistError)

	linked = frappe.db.count("Booking Reservation", {"traveller": name})
	if linked:
		frappe.throw(_("{0} booking reservation(s) still link to this "
			"traveller — reassign them before deleting.").format(linked))

	frappe.delete_doc("Traveller", name, ignore_permissions=True)
	return {"deleted": name}
