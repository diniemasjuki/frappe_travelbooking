# travel_booking/api/trip_manager.py
# Trip Manager — API untuk Desk Page /app/trip-manager.
#
# [Cutover F5] Pengurusan berpusat pada doctype Trip sahaja — Travel Date
# & Package Offer diurus melalui package_admin / trip_command_center.
# PRINSIP PENTING: semua tulisan melalui
# frappe.get_doc + insert()/save() — JANGAN frappe.db.set_value —
# supaya validate() controller kekal berfungsi (auto-slug route, dsb.).
#
# Field set_only_once (trip_organizer, ...) hanya dihantar semasa CREATE —
# selepas itu Frappe freeze nilai lama (sama macam behaviour Desk form).

import frappe
from frappe import _
from frappe.utils import flt

MANAGER_ROLES = ("Tour Manager", "Tour Operator")
MANAGED_DOCTYPES = ("Trip",)

TRIP_FIELDS = (
	"trip_name",
	"status",
	"published",
	"is_a_cruise_trip",
	"route",
	"trip_image",
	"description",
)


def _require_manager() -> str:
	"""Gate role untuk SEMUA endpoint di fail ini. Page Desk dah
	ada roles dalam Page JSON (Tour Manager/Operator) — check ni
	defence-in-depth untuk panggilan API terus."""
	user = frappe.session.user
	if not user or user == "Guest":
		frappe.throw(_("Please log in to continue."), frappe.AuthenticationError)
	if not set(frappe.get_roles()) & set(MANAGER_ROLES):
		frappe.throw(
			_("Only Tour Manager / Tour Operator can access Trip Manager."),
			frappe.PermissionError,
		)
	return user


@frappe.whitelist()
def get_managed_trips(status: str = "", q: str = "") -> list[dict]:
	"""Senarai Trip untuk sidebar + kiraan tarikh (Travel Date per Trip).
	Raw SQL — role dah di-gate di atas."""
	_require_manager()
	conds, params = [], {"status": status, "q": f"%{q}%"}
	if status:
		conds.append("t.status = %(status)s")
	if q:
		conds.append("(t.trip_name LIKE %(q)s OR t.name LIKE %(q)s)")
	where = ("WHERE " + " AND ".join(conds)) if conds else ""

	return frappe.db.sql(
		f"""
		SELECT
			t.name, t.trip_name, t.trip_organizer, t.status, t.published,
			t.is_a_cruise_trip, t.trip_image, t.route, t.modified,
			(SELECT COUNT(*) FROM `tabTravel Date` td
				WHERE td.trip = t.name) AS date_count
		FROM `tabTrip` t
		{where}
		ORDER BY t.modified DESC
		""",
		params,
		as_dict=True,
	)


@frappe.whitelist()
def get_trip_bundle(trip: str) -> dict:
	"""Satu call = semua data editor untuk satu Trip: dokumen Trip + ituinerari
	+ lookup lists. [Cutover F5] bacaan tarikh (Travel Date) & pakej telah
	dipindah — tarikh/offer diurus melalui package_admin &
	trip_command_center. Frontend reload bundle ini selepas setiap save
	supaya paparan sentiasa konsisten dengan nilai server."""
	_require_manager()
	if not frappe.db.exists("Trip", trip):
		frappe.throw(_("Trip {0} not found.").format(trip))

	trip_doc = frappe.get_doc("Trip", trip)
	# [v76] Trip Cruise Schedule.trip_link dibuang — schedule milik trip
	# kini melalui Travel Date.cruise_schedule.
	sched_names = [s for s in frappe.get_all(
		"Travel Date", filters={"trip": trip}, pluck="cruise_schedule") if s]

	return {
		"trip": {
			"name": trip_doc.name,
			"trip_name": trip_doc.trip_name,
			"trip_organizer": trip_doc.trip_organizer,
			"status": trip_doc.status,
			"published": trip_doc.published,
			"is_a_cruise_trip": trip_doc.is_a_cruise_trip,
			"route": trip_doc.route,
			"trip_image": trip_doc.trip_image,
			"description": trip_doc.description,
			# [v77] child destination_list (Trip Destination Point Select)
			# dibuang — destinasi kini daripada Trip Itinerary.destination_point.
			"destinations": list(dict.fromkeys(
				row.destination_point for row in (trip_doc.itinerary or [])
				if row.destination_point)),
			"itinerary": [
				{
					"day": row.day,
					"day_title": row.day_title,
					"destination_point": row.destination_point,
					"meals": row.meals,
					"day_image": row.day_image,
					"description": row.description,
				}
				for row in (trip_doc.itinerary or [])
			],
			"modified": trip_doc.modified,
		},
		"lookups": {
			"organizers": frappe.get_all(
				"Trip Organizer", fields=("name", "org_name"), order_by="org_name"
			),
			"destinations": frappe.get_all(
				"Trip Destination Point",
				fields=("name", "destination_name"),
				order_by="destination_name",
			),
			"airports": frappe.get_all(
				"Flight Airport",
				filters={"enable": 1},
				fields=("name", "airport_name", "airport_code", "currency"),
				order_by="airport_name",
			),
			"currencies": frappe.get_all(
				"Currency", fields=("name", "currency_name"), order_by="name"
			),
			"price_categories": frappe.get_all(
				"Trip Price Category",
				fields=("name", "category_name", "category_group", "gred",
					"category_code"),
				order_by="category_name",
			),
			"cruise_schedules": (frappe.get_all(
				"Trip Cruise Schedule",
				filters={"name": ["in", sched_names]},
				fields=("name", "schedule_code", "ship_name", "ship_code",
					"sail_start", "sail_end", "total_days",
					"port_start", "port_end", "trip_code"),
				order_by="sail_start",
			) if sched_names else []),
		},
	}


@frappe.whitelist()
def room_categories(is_a_cruise: int = None, price_category: str = None) -> list:
	"""Senarai kategori rooming (Trip Price Category) untuk wizard Trip Baharu.
	Ditapis ikut price_category (Cruise/Tour/Hotel/Transport/Meal/Flight);
	param lama `is_a_cruise` (1/0) dipetakan ke Cruise/Tour untuk
	keserasian pemanggil sedia ada. Option_code paksi 'cabin' dalam Travel
	Package = category_code (atau docname jika kod kosong) — selari dengan
	peta jambatan offer_factory (cabin:CODE)."""
	_require_manager()
	filters = {}
	if price_category:
		filters["price_category"] = price_category
	elif is_a_cruise is not None:
		filters["price_category"] = "Cruise" if is_a_cruise else "Tour"
	return frappe.get_all(
		"Trip Price Category",
		filters=filters,
		fields=["name", "category_code", "category_group", "capacity",
			"max_capacity", "gred"],
		order_by="gred desc, name",
	)


@frappe.whitelist()
def room_category_info(code: str = None, name: str = None) -> dict:
	"""Maklumat PENUH satu kategori rooming (Trip Price Category) — untuk
	modal info pada kad Rooming Categories (Travel Date view). Carian ikut
	category_code dahulu (kunci kanonik v47), fallback nama kategori."""
	_require_manager()
	code = (code or "").strip()
	name = (name or "").strip()
	if not code and not name:
		frappe.throw(_("Code or name is required."))
	fields = ["name", "category_name", "category_code", "category_group",
			  "capacity", "max_capacity", "gred", "description",
			  "read_more_url", "youtube_url"]
	cat = None
	if code:
		cat = frappe.db.get_value("Trip Price Category",
								  {"category_code": code}, fields, as_dict=True)
	if not cat and name:
		cat = frappe.db.get_value("Trip Price Category",
								  {"name": name}, fields, as_dict=True)
	if not cat:
		# Rekod ringkas (kategori tiada dalam master — jangan pecahkan UI).
		return {"category_name": name or code, "category_code": code or ""}
	return cat


# Medan master Trip Price Category yang BOLEH dikemaskini melalui modal
# edit Rooming Type (Travel Manager) — senarai putih; medan lain (cth.
# price_category, room_profile) diurus di luar modal ini.
ROOM_CATEGORY_FIELDS = (
	"category_name", "category_code", "category_group",
	"capacity", "max_capacity", "gred", "description",
	"read_more_url", "youtube_url",
)


@frappe.whitelist(methods=["POST"])
def save_room_category(name: str, values: dict) -> dict:
	"""Kemaskini master Trip Price Category daripada modal info Rooming
	Type (kad Room Categories, Travel Manager). Medan senarai putih
	sahaja (ROOM_CATEGORY_FIELDS). Gate: Tour Manager sahaja — write
	doctype; Tour Operator baca sahaja, System Manager tiada peranan
	dalam senarai kebenaran doctype. doc.save() laksana validate + hooks."""
	frappe.only_for("Tour Manager")
	if not name or not frappe.db.exists("Trip Price Category", name):
		frappe.throw(_("Trip Price Category {0} not found").format(name))
	values = values or {}
	doc = frappe.get_doc("Trip Price Category", name)
	for f in ROOM_CATEGORY_FIELDS:
		if f in values:
			doc.set(f, values[f])
	doc.save()
	return {
		"name": doc.name,
		"category_name": doc.category_name,
		"category_code": doc.category_code,
	}


@frappe.whitelist()
def save_trip(payload: dict) -> dict:
	"""Create/update Trip. Create perlu trip_organizer (set_only_once).
	Route kosong → controller jana semula slug trips/<nama>."""
	_require_manager()
	payload = payload or {}

	if payload.get("name"):
		doc = frappe.get_doc("Trip", payload["name"])
		for f in TRIP_FIELDS:
			if f in payload:
				doc.set(f, payload[f])
	else:
		if not payload.get("trip_organizer"):
			frappe.throw(_("Trip Organizer is required for new Trip."))
		doc = frappe.get_doc(
			{
				"doctype": "Trip",
				"naming_series": "TRIP.YY.##",
				"trip_organizer": payload["trip_organizer"],
				**{f: payload.get(f) for f in TRIP_FIELDS},
			}
		)

	# destination_list: replace penuh — senarai nama destinasi
	doc.set(
		"destination_list",
		[
			{"select_destination_point": d}
			for d in (payload.get("destinations") or [])
			if d
		],
	)

	# itinerary: replace penuh — baris child table day-by-day.
	# [FIX Nov 2026] segment mesti ikut — dahulunya tergugur, menyebabkan
	# setiap save reset senyap Pre/Post-Cruise kepada default "Cruise".
	doc.set(
		"itinerary",
		[
			{
				"day": row.get("day"),
				"segment": row.get("segment"),
				"day_title": row.get("day_title"),
				"destination_point": row.get("destination_point"),
				"meals": row.get("meals"),
				"day_image": row.get("day_image"),
				"description": row.get("description"),
			}
			for row in (payload.get("itinerary") or [])
			if row
		],
	)

	if doc.is_new():
		doc.insert()
	else:
		doc.save()

	return {"name": doc.name, "route": doc.route, "published": doc.published}


# [BUANG cutover F5] save_group_date & save_package — doctype Trip Group
# Date dan Trip Package telah DIPADAM. Pengurusan tarikh kini melalui
# Travel Date / Package Offer (package_admin.py, trip_command_center.py).


@frappe.whitelist()
def delete_doc(doctype: str, name: str) -> dict:
	"""Delete Trip. frappe.delete_doc enforce permission delete (Tour
	Operator TIADA delete — dia akan dapat error) + link-integrity check
	(cth Travel Date / booking yang masih merujuk trip)."""
	_require_manager()
	if doctype not in MANAGED_DOCTYPES:
		frappe.throw(_("Deleting {0} is not allowed here.").format(doctype), frappe.PermissionError)

	frappe.delete_doc(doctype, name)
	return {"ok": True}


# ── TRIP WEBSITE CONTENT (Travel Manager — view website, Nov 2026) ──
# Urus kandungan tab Website doctype Trip TANPA akses terus borang Trip
# (elak pengguna menyentuh medan operasi: status, organizer, components,
# itinerary master dll). Skop = medan kandungan web + 5 child table
# kandungan + galeri (rekod File dilampir pada Trip).

WEBSITE_FIELDS = (
	"title",
	"route",
	# [Nov 2026] status trip — boleh dikemas kini dari kad CONTENT halaman
	# Website (row 2) tanpa akses borang Trip.
	"status",
	"published",
	"trip_image",
	"video_url",
	"description",
	"featured_trip",
	# [BUANG Nov 2026] itinerary_title / itinerary_caption — medan SEO
	# dipermudahkan (auto-fill) dan label laman web guna fallback template.
	"meta_title",
	"meta_description",
	"meta_image",
	"meta_noindex",
)

# child table → kolum yang dibenarkan disimpan (whitelist tegas).
# [Nov 2026] segment dibuang daripada doctype Trip Itinerary.
WEBSITE_CHILD_FIELDS = {
	# [FIX Nov 2026] day_image ditambah — dahulunya tergugur pada
	# round-trip (get_trip_website tak hantar → save_trip_website replace
	# penuh → imej hari hilang senyap setiap kali Website tab disimpan).
	"itinerary": ("day", "day_title", "destination_point",
		"meals", "day_image", "description"),
	"highlights": ("highlight",),
	"features": ("included", "feature"),
	"faqs": ("question", "answer"),
	"facilities": ("facility", "icon"),
}

_IMAGE_EXTS = (".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg", ".avif")


def _trip_gallery(trip: str) -> list:
	"""Fail imej PUBLIC yang dilampir pada Trip (galeri web) — sumber sama
	dengan field Attachment Gallery di Desk; fail private tidak dihantar
	(URL /private/files/ perlu auth)."""
	files = frappe.get_all(
		"File",
		filters={
			"attached_to_doctype": "Trip",
			"attached_to_name": trip,
			"is_folder": 0,
			"is_private": 0,
		},
		fields=["name", "file_url"],
		order_by="creation asc",
		limit_page_length=0,
	)
	return [
		{"file_name": f.name, "file_url": f.file_url}
		for f in files
		if f.file_url and f.file_url.lower().endswith(_IMAGE_EXTS)
	]


@frappe.whitelist()
def get_trip_website(trip: str) -> dict:
	"""Baca penuh kandungan website satu Trip untuk halaman manage."""
	_require_manager()
	if not frappe.db.exists("Trip", trip):
		frappe.throw(_("Trip {0} not found.").format(trip))

	doc = frappe.get_doc("Trip", trip)
	out = {"trip": trip, "trip_name": doc.trip_name,
		"published": doc.published}
	for f in WEBSITE_FIELDS:
		out[f] = doc.get(f)
	out["gallery"] = _trip_gallery(trip)
	for key in WEBSITE_CHILD_FIELDS:
		out[key] = [
			{k: r.get(k) for k in WEBSITE_CHILD_FIELDS[key]}
			for r in (doc.get(key) or [])
		]
	return out


@frappe.whitelist()
def save_trip_website(payload: dict) -> dict:
	"""Simpan kandungan website Trip (scalar + child tables + kekal
	galeri — galeri diurus melalui upload/remove endpoint berasingan).
	Semua tulisan melalui doc.save() supaya validate() controller kekal
	berjalan (cth. auto-slug route bila kosong)."""
	_require_manager()
	payload = payload or {}
	trip = payload.get("trip")
	if not trip or not frappe.db.exists("Trip", trip):
		frappe.throw(_("Trip {0} not found.").format(trip))

	doc = frappe.get_doc("Trip", trip)
	for f in WEBSITE_FIELDS:
		if f in payload:
			# Checkbox HTML menghantar "0"/"1" — normalisasikan ke bool.
			doc.set(f, payload[f] in (1, "1", True) if f in ("published", "featured_trip", "meta_noindex") else payload[f])

	for key, cols in WEBSITE_CHILD_FIELDS.items():
		if key in payload:
			rows = []
			for r in (payload.get(key) or []):
				row = {}
				for c in cols:
					v = r.get(c)
					if c == "day" and v not in (None, ""):
						v = int(flt(v))
					elif c == "included":
						v = 1 if v in (1, "1", True) else 0
					row[c] = v
				rows.append(row)
			doc.set(key, rows)

	doc.save()
	return {"ok": True, "route": doc.route}


@frappe.whitelist()
def remove_trip_gallery_file(trip: str, file_name: str) -> dict:
	"""Buang SATU fail imej daripada galeri Trip — hanya rekod File yang
	benar-benar dilampir pada trip itu (defence: user tak boleh padam fail
	lain dengan menyebut nama sewenangnya)."""
	_require_manager()
	if not frappe.db.exists("Trip", trip):
		frappe.throw(_("Trip {0} not found.").format(trip))
	f = frappe.db.get_value(
		"File", file_name,
		["name", "attached_to_doctype", "attached_to_name", "file_url", "owner"],
		as_dict=True,
	)
	if not f or f.attached_to_doctype != "Trip" or f.attached_to_name != trip:
		frappe.throw(_("File is not attached to this trip."), frappe.PermissionError)
	# Pemilik fail ATAU manager sahaja boleh buang.
	if f.owner != frappe.session.user and "Tour Manager" not in frappe.get_roles():
		frappe.throw(_("Only the file owner or a Tour Manager can remove this file."),
			frappe.PermissionError)
	frappe.delete_doc("File", f.name, ignore_permissions=True)
	return {"ok": True, "gallery": _trip_gallery(trip)}


@frappe.whitelist()
def get_faq_templates() -> list:
	"""Senarai FAQ template master (Trip FAQ Template — diurus di Desk)
	untuk butang "📋 Dari Template" kad FAQ halaman Website. Endpoint
	gated manager; bacaan melalui get_all (master content, bukan doc
	user-specific)."""
	_require_manager()
	return frappe.get_all(
		"Trip FAQ Template",
		filters={"question": ("is", "set")},
		fields=["question", "answer", "topic"],
		order_by="topic asc, creation asc",
		limit_page_length=0,
	)
