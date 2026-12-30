# travel_booking/api/aroya_manifest.py
#
# BOOKING MANIFEST — urus manifest pelayaran Aroya ikut batch.
#
# Fail Excel manifest Aroya (cth "01-Group-Delegates-5869_16JAN2027_Rarecation.xlsx")
# yang diupload = 1 batch (doctype Aroya Manifest Batch). Setiap baris manifest
# = 1 individu (doctype Rooming Aroya, terlink melalui medan `batch`). Delegate #
# yang sama = 1 bilik; Stateroom # boleh "GTY" (guarantee — bilik fizikal
# keputusan Aroya kemudian).
#
# Aliran:
#   upload_manifest()       — parse xlsx → batch + baris; kolum tiada sumber
#                             info reservation ditanya default masa upload.
#   get_batches/get_batch() — senarai batch + butiran digroup ikut delegate.
#   search_reservations()   — bilik (room_key) calon untuk satu delegate,
#                             filter tarikh pelayaran + kategori + carian
#                             nama/IC/passport; tetamu ikut guest_sequence.
#   assign_room()           — padankan baris delegate (urutan upload) dengan
#                             tetamu bilik (urutan guest_sequence); tulis
#                             delegate_no + aroya_guest_no (Guest # manifest)
#                             balik ke reservation. Mismatch bilik vs baris →
#                             sekat.
#   release_room()          — lepaskan assignment, pulang nilai asal upload.
#   auto_assign_preview() / auto_assign() — cadangan + laksana bila jumlah
#                             bilik matched == bilangan delegate per kategori.
#   export_manifest()       — bina semula xlsx: susunan kolum & baris asal,
#                             tarikh dd/mm/yyyy.
#   update_row_value()      — "update listing" kolum milik manifest.
#   remove_batch()          — buang batch + baris (guard bila ada assignment).
#
# PROSES 2 — CABIN LIST (Excel yang Aroya balas dengan Stateroom # + Delegate #
# baharu): 
#   cabin_list_preview()    — parse + padankan baris Excel ↔ baris manifest
#                             (first name + last name + birth date + kategori),
#                             pulang preview perubahan per baris (tiada tulisan).
#   cabin_list_apply()      — laksana preview yang sama + tulis-balik ke Booking
#                             Reservation (hanya delegate_no + stateroom_no
#                             sahaja — aroya_guest_no tidak disentuh) +
#                             semakan semula + laporan.
#                             Baris Excel "extra" (tiada padanan) mengisi baris
#                             manifest KOSONG / dilampir sebagai baris baharu dan
#                             ditanda not_in_reservation.
#   refresh_from_reservations() — "Sync from Reservation": garap semula
#                             kolum bersumber reservation (nama, lahir,
#                             kontak…) untuk baris yang terpaut, ikut nilai
#                             Booking Reservation yang terkini.
# PROSES 3 — export_group_manifest(): borang semakan "Group Manifest".
#
# PRINSIP CUTOVER: modul/doctype/page semuanya BARU + aditif. Rekod Rooming
# Aroya lama (tanpa `batch`) tidak disentuh; cabin_registry keutamakan baris
# ber-batch bila wujud. Medan skema baharu (not_in_reservation, cabin_list_*)
# diakses melalui has_field supaya selamat kalau backend dah reload tetapi
# site belum di-migrate.

import base64
import io
import json
import re
from datetime import date as date_obj, datetime

import frappe
from frappe import _

from travel_booking.api.booking_hub import _require_booking_manager

MANIFEST_BATCH = "Aroya Manifest Batch"
MANIFEST_ROW = "Rooming Aroya"

# Header manifest Aroya → (fieldname Rooming Aroya, kind, sumber).
# kind:   int | text | bool | date  — untuk coercion nilai mentah ↔ eksport.
# source: key             — struktur batch (delegate/guest), tidak boleh edit
#         static          — nilai upload dikekalkan (voyage/kategori/stateroom/
#                           country of birth — biarkan kosong)
#         traveller       — auto-isi masa assign daripada mirror reservation
#         static_default  — default tetap diisi masa upload (cth Language=ENGLISH)
MANIFEST_COLUMNS = [
	{"header": "Voyage #",             "fieldname": "voyage_no",            "kind": "int",  "source": "static"},
	{"header": "Stateroom Category",   "fieldname": "stateroom_category",   "kind": "text", "source": "static"},
	{"header": "Stateroom #",          "fieldname": "stateroom_no",         "kind": "text", "source": "static"},
	{"header": "Delegate #",           "fieldname": "delegrate_no",         "kind": "int",  "source": "key"},
	{"header": "Guest #",              "fieldname": "guest_no",             "kind": "int",  "source": "key"},
	{"header": "Reservation Contact",  "fieldname": "reservation_contact",  "kind": "bool", "source": "static_default"},
	{"header": "Last Name",            "fieldname": "last_name",            "kind": "text", "source": "traveller"},
	{"header": "First Name",           "fieldname": "first_name",           "kind": "text", "source": "traveller"},
	{"header": "Gender",               "fieldname": "gender",               "kind": "text", "source": "traveller"},
	{"header": "Birth Date",           "fieldname": "birthdate",            "kind": "date", "source": "traveller"},
	{"header": "Residency",            "fieldname": "residency",            "kind": "text", "source": "traveller"},
	{"header": "Email",                "fieldname": "email",                "kind": "text", "source": "traveller"},
	{"header": "Intl.Code",            "fieldname": "int_code",             "kind": "text", "source": "traveller"},
	{"header": "Intl.Code Country",    "fieldname": "intcode_country",      "kind": "text", "source": "traveller"},
	{"header": "Telephone",            "fieldname": "telephone",            "kind": "text", "source": "traveller"},
	{"header": "Language",             "fieldname": "language",             "kind": "text", "source": "static_default"},
	{"header": "Country of Birth",     "fieldname": "country_of_birth",     "kind": "text", "source": "static"},
	{"header": "City",                 "fieldname": "city",                 "kind": "text", "source": "traveller"},
	{"header": "State",                "fieldname": "state",                "kind": "text", "source": "traveller"},
	{"header": "Localized First Name", "fieldname": "localized_first_name", "kind": "text", "source": "traveller"},
	{"header": "Localized Last Name",  "fieldname": "localized_last_name",  "kind": "text", "source": "traveller"},
	{"header": "SMS Can Contact",      "fieldname": "sms_can_contact",      "kind": "bool", "source": "static_default"},
]

# ── CABIN LIST (proses 2) ─────────────────────────────────────────────
# Kolum MILIK AROYA — sentiasa dikemaskini daripada cabin list (nilai Excel
# bukan-kosong menang, sel kosong tidak memadam nilai sedia ada). Kolum lain
# (bersumber reservation / default tetap / Country of Birth) hanya dikemaskini
# bila operator tandakan "apply_details" dalam preview — cth bandar & telefon
# dalam fail Aroya bukan salinan tepat data reservation.
# Kunci canonical (bentuk _norm_header_key — casefold, tanpa '*').
_CABIN_ALWAYS_KEYS = frozenset((
	"stateroom #", "delegate #", "guest #", "stateroom category", "voyage #"))

# Kolum yang MESTI ada dalam fail cabin list.
_CABIN_REQUIRED_HEADERS = ("First Name", "Last Name", "Birth Date",
	"Stateroom Category", "Stateroom #", "Delegate #", "Guest #")

# Kolum voyage-level di luar MANIFEST_COLUMNS yang ada medan sendiri pada
# Rooming Aroya / batch → (fieldname, kind).
_VOYAGE_COLUMN_FIELDS = {
	"Ship": ("ship", "text"),
	"Package Type": ("package_type", "text"),
	"Sail Date From": ("sail_date_from", "date"),
	"Sail Date To": ("sail_date_to", "date"),
}

# Label "Stateroom #" yang bermaksud bilik fizikal BELUM ditetapkan.
_PLACEHOLDER_CABINS = ("gty",)

# Borang semakan "Group Manifest" (proses 3) — format Aroya/Versonix.
GROUP_MANIFEST_TITLE = "Group Manifest"
GROUP_MANIFEST_SUBTITLE = "to be added only if the goup is not logged on Versonix/Otalio"
GROUP_MANIFEST_HEADERS = ["#", "Name", "Last Name", "DOB", "Nat.", "Cabin Nr.", "Passport Nr."]

# Default tetap (source=static_default) — diisi masa upload pada sel kosong.
# TIADA lagi kolum default_prompt: wizard langkah "Default Values for Empty
# Columns" telah dimansuhkan — semua kolum bersumber reservation/default tetap.
STATIC_COLUMN_DEFAULTS = {
	"Language": "ENGLISH",
	"Reservation Contact": "FALSE",
	"SMS Can Contact": "FALSE",
}


def _norm_header_key(header) -> str:
	"""Kunci padanan header: buang '*' & ruang berlebihan, casefold."""
	return re.sub(r"\s+", " ", str(header or "").replace("*", "")).strip().casefold()


def _canonical_to_actual_map(headers: list) -> dict:
	"""Peta header canonical MANIFEST_COLUMNS → label asal fail yang
	DIUPLOAD ("Last Name" → "Last Name*"). Label asal digunakan pada
	raw_values & column_order supaya eksport 100% sama dengan upload."""
	hmap = {}
	for h in headers:
		defn = _COLUMN_INDEX.get(_norm_header_key(h))
		hmap[_norm_header_key(defn["header"]) if defn else _norm_header_key(h)] = h
	return hmap


def _raw_get(raw: dict, hmap: dict, header: str) -> str:
	"""Baca nilai raw_values mengikut header canonical."""
	return raw.get(hmap.get(_norm_header_key(header), header)) or ""


# header → {"fieldname", "kind", "source"}, dinormalkan (buang "*", casefold)
_COLUMN_INDEX = {
	_norm: defn
	for defn in MANIFEST_COLUMNS
	for _norm in [_norm_header_key(defn["header"])]
}

# Sumber assign: header → medan mirror Booking Reservation
_TRAVELLER_SOURCE_FIELDS = {
	"Last Name": "traveller_last_name",
	"First Name": "traveller_first_name",
	"Gender": "traveller_gender",
	"Birth Date": "traveller_datebirth",
	"Residency": "traveller_nationality",
	"Email": "traveller_email",
	"Telephone": "traveller_phone",
	"City": "traveller_city",
	"State": "traveller_state",
	"Localized First Name": "traveller_first_name",
	"Localized Last Name": "traveller_last_name",
}

# Header kolum bersumber reservation → medan Rooming Aroya. Masa assign DAN
# "Sync from Reservation" menulis kolum ini daripada nilai reservation terkini.
_RESERVATION_ROW_FIELDS = {
	"Last Name": "last_name",
	"First Name": "first_name",
	"Gender": "gender",
	"Birth Date": "birthdate",
	"Residency": "residency",
	"Email": "email",
	"Telephone": "telephone",
	"City": "city",
	"State": "state",
	"Localized First Name": "localized_first_name",
	"Localized Last Name": "localized_last_name",
	"Intl.Code": "int_code",
	"Intl.Code Country": "intcode_country",
}

# No. passport diambil daripada reservation bila manifest ada kolum passport —
# tetapi BUKAN kolum passport yang lain (expiry, tempat keluar, gambar…).
_PASSPORT_EXCLUDED = ("expir", "issue", "place", "country", "img", "image", "gambar", "scan", "attachment")


def _is_passport_number_header(label: str) -> bool:
	""""Passport", "Passport No", "Passport Nr." → ya; "Passport Expiry" → tidak."""
	key = _norm_header_key(label)
	return key.startswith("passport") and not any(t in key for t in _PASSPORT_EXCLUDED)


def _reservation_column_values(occ, hmap: dict) -> tuple:
	"""Satu Booking Reservation (occ = baris mirror traveller) → nilai kolum
	bersumber reservation: (fieldname → nilai storan, label storan → nilai).
	Satu-satunya derivation untuk kolum ini — dipakai _assign_one dan
	refresh_from_reservations supaya kedua-dua aliran serupa."""
	phone_code, phone_country = _split_calling_code(occ.traveller_phone)
	field_values, raw_values = {}, {}
	for header, field in _RESERVATION_ROW_FIELDS.items():
		if header == "Intl.Code":
			stored = phone_code
		elif header == "Intl.Code Country":
			stored = phone_country
		else:
			value = getattr(occ, _TRAVELLER_SOURCE_FIELDS[header], None)
			stored = "" if value in (None, "") else (
				value.isoformat() if isinstance(value, (datetime, date_obj)) else str(value))
		field_values[field] = stored
		raw_values[hmap.get(_norm_header_key(header), header)] = stored
	return field_values, raw_values


# Panggilan antarabangsa → nama negara (longest-prefix match).
_CALLING_CODES = {
	"1": "United States", "7": "Russia",
	"20": "Egypt", "27": "South Africa", "30": "Greece", "31": "Netherlands",
	"32": "Belgium", "33": "France", "34": "Spain", "36": "Hungary",
	"39": "Italy", "40": "Romania", "41": "Switzerland", "43": "Austria",
	"44": "United Kingdom", "45": "Denmark", "46": "Sweden", "47": "Norway",
	"48": "Poland", "49": "Germany", "51": "Peru", "52": "Mexico",
	"53": "Cuba", "54": "Argentina", "55": "Brazil", "56": "Chile",
	"57": "Colombia", "60": "Malaysia", "61": "Australia", "62": "Indonesia",
	"63": "Philippines", "64": "New Zealand", "65": "Singapore",
	"66": "Thailand", "81": "Japan", "82": "South Korea", "84": "Vietnam",
	"86": "China", "90": "Turkey", "91": "India", "92": "Pakistan",
	"94": "Sri Lanka", "95": "Myanmar", "98": "Iran",
	"670": "Timor-Leste", "673": "Brunei",
	"211": "South Sudan", "212": "Morocco", "213": "Algeria", "216": "Tunisia",
	"218": "Libya", "220": "Gambia", "221": "Senegal", "223": "Mali",
	"224": "Guinea", "225": "Ivory Coast", "226": "Burkina Faso",
	"227": "Niger", "228": "Togo", "229": "Benin", "230": "Mauritius",
	"231": "Liberia", "232": "Sierra Leone", "233": "Ghana", "234": "Nigeria",
	"235": "Chad", "236": "Central African Republic", "237": "Cameroon",
	"238": "Cape Verde", "239": "Sao Tome", "240": "Equatorial Guinea",
	"241": "Gabon", "242": "Congo", "243": "DR Congo", "244": "Angola",
	"245": "Guinea-Bissau", "248": "Seychelles", "249": "Sudan",
	"250": "Rwanda", "251": "Ethiopia", "252": "Somalia", "253": "Djibouti",
	"254": "Kenya", "255": "Tanzania", "256": "Uganda", "257": "Burundi",
	"258": "Mozambique", "260": "Zambia", "261": "Madagascar",
	"263": "Zimbabwe", "264": "Namibia", "265": "Malawi", "266": "Lesotho",
	"267": "Botswana", "268": "Eswatini", "269": "Comoros", "350": "Gibraltar",
	"351": "Portugal", "352": "Luxembourg", "353": "Ireland", "354": "Iceland",
	"355": "Albania", "356": "Malta", "357": "Cyprus", "358": "Finland",
	"359": "Bulgaria", "370": "Lithuania", "371": "Latvia", "372": "Estonia",
	"373": "Moldova", "380": "Ukraine", "385": "Croatia", "386": "Slovenia",
	"420": "Czech Republic", "421": "Slovakia", "852": "Hong Kong",
	"853": "Macau", "855": "Cambodia", "856": "Laos", "880": "Bangladesh",
	"886": "Taiwan", "960": "Maldives", "961": "Lebanon", "962": "Jordan",
	"963": "Syria", "964": "Iraq", "965": "Kuwait", "966": "Saudi Arabia",
	"967": "Yemen", "968": "Oman", "971": "UAE", "972": "Israel",
	"973": "Bahrain", "974": "Qatar", "975": "Bhutan", "976": "Mongolia",
	"977": "Nepal",
}


def _split_calling_code(phone) -> tuple:
	"""No telefon traveller → (kod panggilan, nama negara).
	"+60121234567" → ("60", "Malaysia"). Nombor tempatan (bermula 0) → kosong."""
	digits = re.sub(r"\D", "", str(phone or ""))
	if not digits:
		return "", ""
	if digits.startswith("00"):
		digits = digits[2:]  # prefix antarabangsa 00
	elif digits.startswith("0"):
		return "", ""  # nombor tempatan tanpa kod negara
	for length in (3, 2, 1):
		prefix = digits[:length]
		if len(digits) > length and prefix in _CALLING_CODES:
			return prefix, _CALLING_CODES[prefix]
	return "", ""

_GROUP_BY_BATCH_ORDER_BY = "row_index asc"


# ══════════════════════════════════════════════
# UPLOAD
# ══════════════════════════════════════════════

@frappe.whitelist()
def upload_manifest(filedata: str = None, filename: str = None,
					cruise_schedule: str = None, defaults: "dict | str" = None,
					batch_title: str = None) -> dict:
	"""Upload fail Excel manifest Aroya → 1 batch + baris Rooming Aroya.

	Langkah wizard "Default Values for Empty Columns" TELAH DIMANSUHKAN —
	semua kolum kini bersumber reservation (auto-isi masa assign), default
	tetap (Language=ENGLISH, Reservation/SMS Contact=FALSE) atau nilai upload
	asal. Arg `defaults` dikekalkan demi keserasian klien lama tetapi diabaikan.

	Return {ok, batch, total_rows, unknown_headers} bila berjaya."""
	_require_booking_manager()
	filedata = filedata or ""
	filename = filename or ""
	if not filedata or not filename:
		frappe.throw(_("Please attach a manifest Excel file."))

	schedule = _load_schedule(cruise_schedule)
	content = _decode_upload(filedata)
	sheet_name, header_row_index, headers, kinds, raw_rows = _parse_workbook(content)
	hmap = _canonical_to_actual_map(headers)

	unknown_headers = [h for h in headers if _norm_header_key(h) not in _COLUMN_INDEX]
	if not raw_rows:
		frappe.throw(_("No data rows found in the manifest file."))

	group_no = _parse_group_no(filename)
	batch = frappe.get_doc({
		"doctype": MANIFEST_BATCH,
		"batch_title": (batch_title or "").strip() or filename.rsplit(".", 1)[0][:140],
		"status": "In Progress",
		"cruise_schedule": schedule.name,
		"sail_date_from": schedule.sail_start,
		"sail_date_to": schedule.sail_end,
		"voyage_no": _first_value(raw_rows, hmap, "Voyage #") or "1",
		"ship": schedule.ship_code or "AC01",
		"package_type": "AC01",
		"original_filename": filename,
		"aroya_group_no": group_no or "",
		"sheet_name": sheet_name,
		"header_row_index": header_row_index,
		"column_order": json.dumps(headers, ensure_ascii=False),
		"column_kinds": json.dumps(kinds, ensure_ascii=False),
		"upload_defaults": json.dumps(defaults, ensure_ascii=False),
		"total_rows": 0,
		"assigned_rows": 0,
	}).insert(ignore_permissions=True)

	for idx, row in enumerate(raw_rows, 1):
		_insert_manifest_row(batch, schedule, idx, row, hmap)

	_attach_file(batch.name, filename, content)
	_refresh_batch_counters(batch.name)
	frappe.db.commit()

	return {
		"ok": True,
		"batch": batch.name,
		"total_rows": len(raw_rows),
		"unknown_headers": unknown_headers,
	}


def _decode_upload(filedata: str) -> bytes:
	"""Data-URI / base64 → bytes (prefix data-URI xlsx > 70 aksara)."""
	payload = filedata.split(",", 1)[1] if filedata.startswith("data:") else filedata
	try:
		return base64.b64decode(payload)
	except Exception:
		frappe.throw(_("Invalid file data — could not decode the upload."), title=_("Upload Failed"))


def _load_schedule(cruise_schedule: str | None):
	"""Batch wajib berpaut ke Trip Cruise Schedule (sumber tarikh pelayaran)."""
	if not cruise_schedule:
		frappe.throw(_("Please select the Cruise Schedule for this manifest batch."))
	name = frappe.db.exists("Trip Cruise Schedule", cruise_schedule)
	if not name:
		frappe.throw(_("Cruise Schedule {0} not found.").format(cruise_schedule))
	return frappe.db.get_value(
		"Trip Cruise Schedule", name,
		["name", "sail_start", "sail_end", "ship_code", "schedule_code"],
		as_dict=True)


def _parse_workbook(content: bytes) -> tuple:
	"""xlsx bytes → (sheet_name, header_row_index, headers, kinds, rows).

	Kolum dikenali melalui MANIFEST_COLUMNS (padanan longgar — buang '*',
	case-insensitive). Kolum asing kekal dipelihara untuk eksport (kind=text).
	Baris kosong ditinggalkan."""
	from openpyxl import load_workbook

	wb = load_workbook(filename=io.BytesIO(content), data_only=True, read_only=True)
	ws = wb.active
	all_rows = [[cell for cell in row] for row in ws.iter_rows()]
	wb.close()

	header_row_index = _detect_header_row(all_rows)
	if header_row_index is None:
		frappe.throw(_("Could not detect a header row in the manifest file."))

	headers, kinds = [], []
	seen = set()
	for cell in all_rows[header_row_index]:
		label = "" if cell.value is None else str(cell.value).strip()
		if not label:
			continue
		base = _norm_header_key(label)
		if base in seen:
			continue  # kolum duplikat — pertama diambil
		seen.add(base)
		defn = _COLUMN_INDEX.get(base)
		# Label ASAL dipelihara (cth "Last Name*") — eksport mesti 100% sama
		headers.append(label)
		kinds.append(defn["kind"] if defn else "text")

	raw_rows = []
	for row in all_rows[header_row_index + 1:]:
		values = {}
		empty = True
		for pos, cell in enumerate(row[:len(headers)]):
			header = headers[pos]
			values[header] = _store_cell(cell.value, kinds[pos])
			if (values[header] or "").strip():
				empty = False
		# kolum selepas kolum terakhir yang berlabel — abaikan
		if not empty:
			raw_rows.append(values)

	return ws.title, header_row_index + 1, headers, kinds, raw_rows


def _detect_header_row(all_rows) -> int | None:
	"""Baris header = baris awal (≤10) pertama dengan ≥5 sel berteks."""
	for idx, row in enumerate(all_rows[:10]):
		text_cells = sum(
			1 for cell in row
			if isinstance(cell.value, str) and cell.value.strip())
		if text_cells >= 5:
			return idx
	return None


def _store_cell(value, kind: str) -> str:
	"""Nilai cell Excel → string storan (supaya eksport boleh dibina semula)."""
	if value is None:
		return ""
	if isinstance(value, bool):
		return "TRUE" if value else "FALSE"
	if isinstance(value, (int, float)):
		if isinstance(value, float) and value.is_integer():
			return str(int(value))
		return str(value)
	if isinstance(value, datetime):
		return value.date().isoformat()
	if isinstance(value, date_obj):
		return value.isoformat()
	return str(value).strip()


def _first_value(raw_rows: list, hmap: dict, header: str) -> str:
	actual = hmap.get(_norm_header_key(header), header)
	for row in raw_rows:
		if (row.get(actual) or "").strip():
			return row[actual].strip()
	return ""


def _parse_group_no(filename: str) -> str | None:
	match = re.search(r"Group-Delegates-(\d+)", filename, re.IGNORECASE) or \
		re.search(r"Group[-_ ]?(\d+)", filename, re.IGNORECASE)
	return match.group(1) if match else None


def _insert_manifest_row(batch, schedule, idx: int, row: dict,
						 hmap: dict) -> None:
	"""Satu baris manifest → dokumen Rooming Aroya (fields + raw_values).
	Kunci raw = LABEL ASAL fail (cth "Last Name*")."""
	raw = dict(row)
	# Sel kosong kolum static_default diisi nilai tetap (cth Language=ENGLISH).
	for col in MANIFEST_COLUMNS:
		actual = hmap.get(_norm_header_key(col["header"]), col["header"])
		if col["source"] == "static_default" and not (raw.get(actual) or "").strip():
			raw[actual] = STATIC_COLUMN_DEFAULTS.get(col["header"], "")

	doc = frappe.get_doc({
		"doctype": MANIFEST_ROW,
		"batch": batch.name,
		"row_index": idx,
		"cruise_schedule": schedule.name,
		"sail_date_from": schedule.sail_start,
		"sail_date_to": schedule.sail_end,
		"voyage_no": _raw_get(raw, hmap, "Voyage #") or "1",
		"stateroom_category": _raw_get(raw, hmap, "Stateroom Category"),
		"stateroom_no": _raw_get(raw, hmap, "Stateroom #"),
		"delegrate_no": _raw_get(raw, hmap, "Delegate #"),
		"guest_no": _raw_get(raw, hmap, "Guest #"),
		"reservation_contact": _raw_get(raw, hmap, "Reservation Contact"),
		"last_name": _raw_get(raw, hmap, "Last Name"),
		"first_name": _raw_get(raw, hmap, "First Name"),
		"gender": _raw_get(raw, hmap, "Gender"),
		"birthdate": _parse_date(_raw_get(raw, hmap, "Birth Date")),
		"residency": _raw_get(raw, hmap, "Residency"),
		"email": _raw_get(raw, hmap, "Email"),
		"int_code": _raw_get(raw, hmap, "Intl.Code"),
		"intcode_country": _raw_get(raw, hmap, "Intl.Code Country"),
		"telephone": _raw_get(raw, hmap, "Telephone"),
		"language": _raw_get(raw, hmap, "Language"),
		"country_of_birth": _raw_get(raw, hmap, "Country of Birth"),
		"city": _raw_get(raw, hmap, "City"),
		"state": _raw_get(raw, hmap, "State"),
		"localized_first_name": _raw_get(raw, hmap, "Localized First Name"),
		"localized_last_name": _raw_get(raw, hmap, "Localized Last Name"),
		"sms_can_contact": _raw_get(raw, hmap, "SMS Can Contact"),
		"ship": batch.ship or "AC01",
		"package_type": batch.package_type or "AC01",
		"raw_values": json.dumps(raw, ensure_ascii=False, sort_keys=False),
		"pristine_values": json.dumps(raw, ensure_ascii=False, sort_keys=False),
	}).insert(ignore_permissions=True)
	return doc


def _parse_date(value):
	"""String tarikh (ISO) → objek tarikh Frappe, atau None."""
	value = (value or "").strip()
	if not value:
		return None
	try:
		return frappe.utils.getdate(value)
	except Exception:
		return None


def _attach_file(batch_name: str, filename: str, content: bytes) -> None:
	frappe.get_doc({
		"doctype": "File",
		"file_name": filename,
		"attached_to_doctype": MANIFEST_BATCH,
		"attached_to_name": batch_name,
		"is_private": 1,
		"content": content,
	}).insert(ignore_permissions=True)


# ══════════════════════════════════════════════
# READ — senarai batch & butiran
# ══════════════════════════════════════════════

@frappe.whitelist()
def get_batches() -> dict:
	"""Semua batch (baru dulu) + progress assignment."""
	_require_booking_manager()
	rows = frappe.get_all(
		MANIFEST_BATCH,
		fields=["name", "batch_title", "status", "cruise_schedule",
			"sail_date_from", "sail_date_to", "aroya_group_no",
			"original_filename", "total_rows", "assigned_rows", "modified"],
		order_by="modified desc",
		limit_page_length=0,
	)
	schedule_labels = {
		s["name"]: s["schedule_code"]
		for s in frappe.get_all("Trip Cruise Schedule",
			fields=["name", "schedule_code"], limit_page_length=0)
	}
	for r in rows:
		r["schedule_label"] = schedule_labels.get(r.cruise_schedule, r.cruise_schedule)
	return {"batches": rows}


@frappe.whitelist()
def get_batch(batch: str) -> dict:
	"""Butiran batch: meta + baris digroup ikut delegate (urutan upload)
	+ ringkasan kategori (delegate/baris/assigned)."""
	_require_booking_manager()
	bdoc = _load_batch(batch)
	rows = _batch_rows(batch)
	groups, categories = _group_rows(rows, _rows_not_in_reservation(batch))

	traveller_names = {}
	linked = [r.traveller_link for r in rows if r.traveller_link]
	if linked:
		traveller_names = {
			r["name"]: r["traveller_full_name"]
			for r in frappe.get_all("Booking Reservation",
				filters={"name": ["in", linked]},
				fields=["name", "traveller_full_name"],
				limit_page_length=0)
		}

	return {
		"batch": _batch_meta(bdoc),
		"delegates": groups,
		"categories": categories,
		"traveller_names": traveller_names,
		# Flag keupayaan — klien hanya papar UI cabin list / group manifest bila
		# backend yang melayan request dah ada endpoint berkenaan.
		"capabilities": {"cabin_list": True, "group_manifest": True, "reservation_sync": True},
	}


def _rows_not_in_reservation(batch: str) -> set:
	"""Nama baris manifest yang ditanda "not in booking reservation" oleh
	cabin list (medan skema baharu — set kosong bila belum di-migrate)."""
	if not frappe.get_meta(MANIFEST_ROW).has_field("not_in_reservation"):
		return set()
	return set(frappe.get_all(
		MANIFEST_ROW,
		filters={"batch": batch, "not_in_reservation": 1},
		pluck="name", limit_page_length=0))


def _load_batch(batch: str):
	name = frappe.db.exists(MANIFEST_BATCH, batch)
	if not name:
		frappe.throw(_("Manifest batch {0} not found.").format(batch), frappe.DoesNotExistError)
	return frappe.get_doc(MANIFEST_BATCH, name)


def _batch_meta(bdoc) -> dict:
	headers = json.loads(bdoc.column_order or "[]")
	kinds = json.loads(bdoc.column_kinds or "[]")
	# Ringkasan cabin list terakhir (proses 2) — medan skema baharu, getattr
	# supaya selamat sebelum migrate.
	cabin_list = None
	if getattr(bdoc, "cabin_list_updated_on", None):
		try:
			report = json.loads(bdoc.cabin_list_report or "{}")
		except Exception:
			report = {}
		cabin_list = {
			"filename": bdoc.cabin_list_filename or "",
			"updated_on": bdoc.cabin_list_updated_on,
			"summary": report.get("summary") or {},
		}
	return {
		"name": bdoc.name,
		"batch_title": bdoc.batch_title,
		"status": bdoc.status,
		"cruise_schedule": bdoc.cruise_schedule,
		"sail_date_from": bdoc.sail_date_from,
		"sail_date_to": bdoc.sail_date_to,
		"voyage_no": bdoc.voyage_no,
		"ship": bdoc.ship,
		"aroya_group_no": bdoc.aroya_group_no,
		"original_filename": bdoc.original_filename,
		"manifest_file": bdoc.manifest_file,
		"total_rows": bdoc.total_rows or 0,
		"assigned_rows": bdoc.assigned_rows or 0,
		"headers": headers,
		"kinds": kinds,
		"cabin_list": cabin_list,
	}


def _batch_rows(batch: str) -> list:
	return frappe.get_all(
		MANIFEST_ROW,
		filters={"batch": batch},
		fields=["name", "row_index", "delegrate_no", "guest_no",
			"stateroom_category", "stateroom_no", "voyage_no",
			"first_name", "last_name", "gender", "birthdate",
			"traveller_link", "raw_values", "pristine_values"],
		order_by=_GROUP_BY_BATCH_ORDER_BY,
		limit_page_length=0,
	)


def _delegate_key(value) -> str:
	"""Kunci group delegate — nombor dinormalkan ("01" == "1")."""
	value = (value or "").strip()
	if re.fullmatch(r"\d+", value):
		return str(int(value))
	return value.casefold()


def _group_rows(rows: list, not_in_reservation: set = None) -> tuple:
	"""Baris terkurun ikut delegate (susunan upload kekal) + ringkasan kategori.

	`not_in_reservation` — set nama baris yang ditanda cabin list sebagai tiada
	Booking Reservation (ditanda "not in booking reservation" pada UI)."""
	not_in_reservation = not_in_reservation or set()
	groups: dict = {}
	for r in rows:
		key = _delegate_key(r.delegrate_no) or "?"
		group = groups.setdefault(key, {
			"delegate_no": (r.delegrate_no or "").strip(),
			"category": (r.stateroom_category or "").strip(),
			"stateroom_no": (r.stateroom_no or "").strip(),
			"rows": [],
		})
		group["rows"].append(r)

	group_list = []
	category_summary: dict = {}
	for key, g in groups.items():
		assigned = sum(1 for r in g["rows"] if r.traveller_link)
		group_list.append({
			"delegate_no": g["delegate_no"],
			"category": g["category"],
			"stateroom_no": g["stateroom_no"],
			"row_count": len(g["rows"]),
			"assigned_count": assigned,
			"rows": [{
				"name": r.name,
				"row_index": r.row_index,
				"guest_no": (r.guest_no or "").strip(),
				"first_name": r.first_name or "",
				"last_name": r.last_name or "",
				"gender": r.gender or "",
				"birthdate": r.birthdate,
				"traveller_link": r.traveller_link or "",
				"assigned": bool(r.traveller_link),
				"not_in_reservation": r.name in not_in_reservation,
			} for r in g["rows"]],
		})

		csummary = category_summary.setdefault(g["category"] or "?", {
			"category": g["category"], "delegates": 0, "rows": 0, "assigned_rows": 0})
		csummary["delegates"] += 1
		csummary["rows"] += len(g["rows"])
		csummary["assigned_rows"] += assigned

	return group_list, sorted(category_summary.values(), key=lambda c: c["category"] or "")


# ══════════════════════════════════════════════
# SEARCH — bilik calon untuk delegate
# ══════════════════════════════════════════════

@frappe.whitelist()
def search_reservations(batch: str, delegate_no: str, term: str = None) -> dict:
	"""Bilik Booking Reservation calon untuk delegate manifest ini.

	Filter: schedule = batch.cruise_schedule; bilik yang mana-mana occupant
	dah ada delegate_no DIBUANG (assignment unik); carian nama/IC/passport
	(mirror traveller); kategori bilik mesti padan kategori delegate
	(tepat → substring dua hala, corak cabin_registry._resolve_category).
	Tetamu setiap bilik diurut ikut guest_sequence."""
	_require_booking_manager()
	bdoc = _load_batch(batch)
	if not bdoc.cruise_schedule:
		frappe.throw(_("Batch has no Cruise Schedule linked."))

	schedule = bdoc.cruise_schedule
	occupants = _schedule_occupants(schedule)
	delegate = _delegate_group(batch, delegate_no)
	if not delegate:
		frappe.throw(_("Delegate {0} not found in this batch.").format(delegate_no))

	required_category, categories = _require_category(delegate["category"], schedule)
	assigned_rooms = _assigned_room_keys(occupants)

	tokens = [t.strip().casefold() for t in (term or "").split() if t.strip()]
	rooms = {}
	for occ in occupants:
		key = _room_key(occ)
		rooms.setdefault(key, []).append(occ)

	results = []
	for key, members in rooms.items():
		if key in assigned_rooms:
			continue
		category = (members[0].room_category or "").strip()
		if required_category and category != required_category:
			continue
		if tokens and not any(
				_token_match(tok, m) for tok in tokens for m in members):
			continue
		results.append({
			"room_key": key,
			"booking": members[0].booking,
			"booking_number": members[0].booking_number or members[0].booking,
			"category": category,
			"category_exact": category.casefold() == (delegate["category"] or "").casefold(),
			"size": len(members),
			"guests": [_guest_payload(m) for m in members],
		})

	results.sort(key=lambda r: (r["booking_number"] or "", r["room_key"]))
	return {
		"delegate": delegate,
		"required_category": required_category,
		"schedule_categories": categories,
		"rooms": results,
	}


def _schedule_occupants(schedule: str) -> list:
	"""Semua reservation aktif (bukan Cancelled) satu schedule."""
	return frappe.get_all(
		"Booking Reservation",
		filters={"trip_cruise_schedule": schedule, "status": ["!=", "Cancelled"]},
		fields=["name", "booking", "booking_number", "room_id", "cabin_no",
			"guest_sequence", "room_category", "delegate_no", "stateroom_no",
			"traveller", "traveller_full_name", "traveller_first_name",
			"traveller_last_name", "traveller_ic",
			"traveller_passportno", "traveller_gender", "traveller_datebirth",
			"traveller_email", "traveller_phone", "traveller_nationality",
			"traveller_city", "traveller_state", "pax_type"],
		order_by="guest_sequence asc, name asc",
		limit_page_length=0,
	)


def _room_key(occ) -> str:
	"""Identiti bilik — corak _ROOM_KEY manage_trip_booking."""
	if occ.room_id and occ.room_id.strip():
		return occ.room_id.strip()
	return f"{occ.booking}-Room_{occ.cabin_no if occ.cabin_no is not None else 0}"


def _assigned_room_keys(occupants: list) -> set:
	"""Bilik yang TIDAK boleh dipilih dalam listing/ auto-assign:
	mana-mana occupant dah ada delegate_no (diassign melalui manifest)
	ATAU stateroom_no terisi (diassign melalui aliran stateroom fizikal
	booking_hub) — bilik itu dikira milik tetamu lain."""
	keys = set()
	for occ in occupants:
		if (occ.delegate_no or "").strip() or (occ.stateroom_no or "").strip():
			keys.add(_room_key(occ))
	return keys


def _token_match(token: str, occ) -> bool:
	for value in (occ.traveller_full_name, occ.traveller_ic,
			occ.traveller_passportno, occ.name):
		if value and token in str(value).casefold():
			return True
	return False


def _guest_payload(occ) -> dict:
	return {
		"reservation": occ.name,
		"guest_sequence": occ.guest_sequence,
		"name": occ.traveller_full_name or "",
		"ic": occ.traveller_ic or "",
		"passport": occ.traveller_passportno or "",
		"gender": occ.traveller_gender or "",
		"birthdate": occ.traveller_datebirth,
		"pax_type": occ.pax_type or "",
	}


def _delegate_group(batch: str, delegate_no: str) -> dict | None:
	"""Ringkasan satu delegate (kategori, bilangan baris, status assign)."""
	key = _delegate_key(delegate_no)
	rows = [r for r in _batch_rows(batch) if _delegate_key(r.delegrate_no) == key]
	if not rows:
		return None
	assigned = sum(1 for r in rows if r.traveller_link)
	return {
		"delegate_no": (rows[0].delegrate_no or "").strip(),
		"category": (rows[0].stateroom_category or "").strip(),
		"stateroom_no": (rows[0].stateroom_no or "").strip(),
		"row_count": len(rows),
		"assigned_count": assigned,
		"row_names": [r.name for r in rows],
	}


def _require_category(manifest_category: str, schedule: str) -> tuple:
	"""Docname Trip Price Category yang sepadan dengan kategori manifest
	delegate (cth kod Aroya "BC" → "Balcony Cabin").

	Rantai resolusi:
	1. `category_code` Trip Price Category == kod manifest (case-insensitive;
	   keutamaan is_a_cruise) — berfungsi walaupun schedule tiada cabin_rates.
	2. Nama kategori (docname) == kategori manifest.
	3. Kategori dalam cabin_rates schedule (padanan tepat → substring dua
	   hala, reuse _resolve_category cabin_registry).
	Tiap-tap gagal → (None, kandidat)."""
	coded = frappe.get_all("Trip Price Category",
		fields=["name", "category_code", "is_a_cruise"], limit_page_length=0)
	coded_names = sorted({c.name for c in coded})

	if manifest_category and manifest_category.strip():
		mc = manifest_category.strip().casefold()
		matches = [c for c in coded
			if c.category_code and c.category_code.strip().casefold() == mc]
		if matches:
			cruise = [c for c in matches if c.is_a_cruise]
			best = sorted(cruise or matches, key=lambda c: c.name)[0]
			return best.name, coded_names
		by_name = [c for c in coded if c.name.strip().casefold() == mc]
		if by_name:
			return sorted(by_name, key=lambda c: c.name)[0].name, coded_names

	categories = [
		r.pricing_for_class for r in frappe.get_all(
			"Trip Package Price",
			filters={"parent": schedule, "parenttype": "Trip Cruise Schedule"},
			fields=["pricing_for_class"],
			order_by="idx",
			limit_page_length=0,
		) if r.pricing_for_class
	]
	from travel_booking.api.cabin_registry import _resolve_category
	return _resolve_category(manifest_category, categories), (categories or coded_names)


# ══════════════════════════════════════════════
# ASSIGN / RELEASE
# ══════════════════════════════════════════════

@frappe.whitelist()
def assign_room(batch: str, delegate_no: str, reservation: str) -> dict:
	"""Assign bilik (roommates reservation, urutan guest_sequence) kepada
	delegate manifest (baris urutan upload).

	- Semua occupant bilik mesti BELUM diassign (delegate_no kosong).
	- Bilangan tetamu bilik mesti == bilangan baris delegate — mismatch
	  DISEKAT dengan error jelas (polisi: tiada isi separa).
	- Tulis-balik: delegate_no + aroya_guest_no (Guest # manifest) pada
	  setiap reservation bilik. Urutan padanan tetap ikut guest_sequence."""
	_require_booking_manager()
	result = _assign_one(batch, delegate_no, reservation)
	frappe.db.commit()
	return result


def _assign_one(batch: str, delegate_no: str, reservation: str) -> dict:
	bdoc = _load_batch(batch)
	if not bdoc.cruise_schedule:
		frappe.throw(_("Batch has no Cruise Schedule linked."))

	rows = _delegate_rows(batch, delegate_no)
	if not rows:
		frappe.throw(_("Delegate {0} not found in this batch.").format(delegate_no))
	if any(r.traveller_link for r in rows):
		frappe.throw(_("Delegate {0} is already assigned — release it first.").format(delegate_no),
			title=_("Already Assigned"))

	anchor = frappe.db.get_value(
		"Booking Reservation", reservation,
		["name", "booking", "room_id", "cabin_no", "trip_cruise_schedule",
			"status", "delegate_no"],
		as_dict=True)
	if not anchor:
		frappe.throw(_("Booking Reservation {0} not found.").format(reservation))
	if anchor.trip_cruise_schedule != bdoc.cruise_schedule:
		frappe.throw(_("Reservation {0} belongs to a different sailing.").format(reservation),
			title=_("Sailing Mismatch"))

	occupants = [
		occ for occ in _schedule_occupants(bdoc.cruise_schedule)
		if _room_key(occ) == _room_key(anchor)
	]
	if not occupants:
		frappe.throw(_("Reservation {0} has no active roommates.").format(reservation))

	for occ in occupants:
		if (occ.delegate_no or "").strip():
			frappe.throw(
				_("Guest {0} ({1}) is already assigned to delegate {2}.")
				.format(occ.name, occ.traveller_full_name or "-", occ.delegate_no.strip()),
				title=_("Already Assigned"),
			)
		if (occ.stateroom_no or "").strip():
			frappe.throw(
				_("Guest {0} ({1}) already has stateroom {2} assigned via cabin assignment.")
				.format(occ.name, occ.traveller_full_name or "-", occ.stateroom_no.strip()),
				title=_("Already Assigned"),
			)
	if len(occupants) != len(rows):
		frappe.throw(
			_("Room size mismatch: delegate {0} has {1} manifest row(s) but the room has {2} guest(s). Adjust before assigning.")
			.format(delegate_no, len(rows), len(occupants)),
			title=_("Room Size Mismatch"),
		)

	# Intl.Code & Intl.Code Country — terbitan no telefon traveller
	hmap = _canonical_to_actual_map(json.loads(bdoc.column_order or "[]"))
	stateroom = _real_cabin(rows[0].stateroom_no)
	has_flag = frappe.get_meta(MANIFEST_ROW).has_field("not_in_reservation")
	assigned = []
	for row, occ in zip(rows, occupants):
		raw = json.loads(row.raw_values or "{}")
		pristine = json.loads(row.pristine_values or "{}")
		updates = {"traveller_link": occ.name}
		if has_flag:
			# Baris yang dahulu "not in booking reservation" kini berpaut.
			updates["not_in_reservation"] = 0

		# Kulum bersumber reservation (nama, tarikh lahir, kontak…) — helper
		# yang sama dipakai "Sync from Reservation".
		values, raw_values = _reservation_column_values(occ, hmap)
		raw.update(raw_values)
		updates.update({
			field: _parse_date(stored) if field == "birthdate" else stored
			for field, stored in values.items()
		})
		frappe.db.set_value(MANIFEST_ROW, row.name, {
			**updates,
			"raw_values": json.dumps(raw, ensure_ascii=False),
			"pristine_values": json.dumps(pristine, ensure_ascii=False),
		})
		assigned.append({"row": row.name, "reservation": occ.name,
			"guest": occ.traveller_full_name or ""})
		res_updates = {
			"delegate_no": (rows[0].delegrate_no or "").strip(),
			# Guest # manifest → aroya_guest_no pada reservation (rujukan);
			# lajur Int NOT NULL → 0 bila kosong
			"aroya_guest_no": _as_int(row.guest_no) or 0,
		}
		if stateroom:
			# Baris dah ada kabin sebenar (cabin list) → reservation mengikut
			res_updates["stateroom_no"] = stateroom
		frappe.db.set_value("Booking Reservation", occ.name, res_updates)

	_refresh_batch_counters(batch)
	return {
		"ok": True,
		"delegate_no": (rows[0].delegrate_no or "").strip(),
		"assigned": assigned,
	}


def _delegate_rows(batch: str, delegate_no: str) -> list:
	"""Baris manifest satu delegate, urutan upload (row_index)."""
	rows = _batch_rows(batch)
	key = _delegate_key(delegate_no)
	return [r for r in rows if _delegate_key(r.delegrate_no) == key]


@frappe.whitelist()
def release_room(batch: str, delegate_no: str) -> dict:
	"""Lepaskan assignment delegate: pulang nilai asal upload pada baris
	(kolum bersumber traveller) + kosongkan delegate_no reservation."""
	_require_booking_manager()
	rows = _delegate_rows(batch, delegate_no)
	linked = [r for r in rows if r.traveller_link]
	if not linked:
		frappe.throw(_("Delegate {0} has no assignment to release.").format(delegate_no))

	delegate_value = (linked[0].delegrate_no or "").strip()
	cabin_value = (linked[0].stateroom_no or "").strip()
	hmap = _canonical_to_actual_map(json.loads(
		frappe.db.get_value(MANIFEST_BATCH, batch, "column_order") or "[]"))
	released = []
	for row in linked:
		raw = json.loads(row.raw_values or "{}")
		pristine = json.loads(row.pristine_values or "{}")
		updates = {"traveller_link": None}
		for header, field in {
			"Last Name": "last_name", "First Name": "first_name",
			"Gender": "gender", "Birth Date": "birthdate",
			"Residency": "residency", "Email": "email",
			"Telephone": "telephone", "City": "city", "State": "state",
			"Localized First Name": "localized_first_name",
			"Localized Last Name": "localized_last_name",
			"Intl.Code": "int_code", "Intl.Code Country": "intcode_country",
		}.items():
			actual = hmap.get(_norm_header_key(header), header)
			raw[actual] = pristine.get(actual, "")
			updates[field] = _parse_date(raw[actual]) if field == "birthdate" else raw[actual]
		frappe.db.set_value(MANIFEST_ROW, row.name, {
			**updates,
			"raw_values": json.dumps(raw, ensure_ascii=False),
		})
		released.append(row.traveller_link)

	for reservation in set(released):
		current = frappe.db.get_value("Booking Reservation", reservation, "delegate_no")
		if (current or "").strip() == delegate_value:
			updates = {"delegate_no": None, "aroya_guest_no": 0}  # lajur Int NOT NULL
			# Kabin sebenar yang ditulis cabin list batch ini → kosongkan juga
			# (elak reservation tertekak "already has stateroom … assigned").
			cabin = _real_cabin(cabin_value)
			if cabin and (frappe.db.get_value(
					"Booking Reservation", reservation, "stateroom_no") or "").strip() == cabin:
				updates["stateroom_no"] = None
			frappe.db.set_value("Booking Reservation", reservation, updates)

	_refresh_batch_counters(batch)
	frappe.db.commit()
	return {"ok": True, "delegate_no": delegate_value, "released": released}


# ══════════════════════════════════════════════
# AUTO-ASSIGN
# ══════════════════════════════════════════════

@frappe.whitelist()
def auto_assign_preview(batch: str) -> dict:
	"""Cadangan auto-assign per kategori: delegate unassigned ↔ bilik unassigned
	(urutan delegate no ↔ booking/cabin, tetamu ikut guest_sequence).
	Separa dibenarkan — `eligible` bermaksud ADA sekurang-kurangnya satu
	pasangan berjaya dipadankan; yang gagal dilaporkan dalam `issues` dan
	akan dilangkau semasa execute."""
	_require_booking_manager()
	return _auto_assign_plan(batch)


def _auto_assign_plan(batch: str) -> dict:
	"""Cadangan auto-assign ikut 3 langkah:
	1. Gumpulkan booking reservation & baris manifest mengikut kod kategori
	   (room_category / stateroom_category melalui _require_category).
	2. Bagi setiap kod kategori, gumpulkan & susun delegate dan bilik mengikut
	   jumlah baris (saiz bilik).
	3. Semak jumlah delegate room manifest vs bilik reservation bagi setiap
	   kod kategori — papar hasil (count_match) + cadangan pasangan.
	Separa assign dibenarkan: hanya pasangan yang berjaya dipadankan
	dilaksanakan; yang gagal dilaporkan dalam `issues` dan dilangkau."""
	bdoc = _load_batch(batch)
	if not bdoc.cruise_schedule:
		frappe.throw(_("Batch has no Cruise Schedule linked."))

	rows = _batch_rows(batch)
	groups, _cat_summary = _group_rows(rows)
	delegates_all = [g for g in groups if g["assigned_count"] == 0]
	occupants = _schedule_occupants(bdoc.cruise_schedule)

	# ── LANGKAH 1: gumpulkan ikut kod kategori ──
	del_by_cat: dict = {}
	for g in sorted(delegates_all, key=lambda d: _delegate_sort_key(d["delegate_no"])):
		required, _cands = _require_category(g["category"], bdoc.cruise_schedule)
		key = required or f"__unresolved__::{g['category']}"
		entry = del_by_cat.setdefault(key, {
			"required": required, "code": g["category"], "delegates": []})
		entry["delegates"].append(g)

	assigned_rooms = _assigned_room_keys(occupants)
	room_by_cat: dict = {}
	room_payloads: dict = {}
	for occ in occupants:
		key = _room_key(occ)
		if key in assigned_rooms:
			continue
		cat = (occ.room_category or "").strip()
		# SET unik — satu kunci bilik sekali sahaja (bukan sekali per occupant)
		room_by_cat.setdefault(cat, set()).add(key)
		room_payloads.setdefault(key, {
			"room_key": key,
			"booking_number": occ.booking_number or occ.booking,
			"category": cat,
			"size": 0,
			"guests": [],
		})
		room_payloads[key]["size"] += 1
		room_payloads[key]["guests"].append(_guest_payload(occ))
	for key in room_payloads:
		room_payloads[key]["guests"].sort(
			key=lambda g: (g["guest_sequence"] if g["guest_sequence"] is not None else 0,))
	for cat in room_by_cat:
		room_by_cat[cat] = sorted(room_by_cat[cat], key=lambda k: (
			room_payloads[k]["booking_number"] or "", k))

	# ── LANGKAH 2 & 3: per kod kategori — gumpulkan ikut saiz, semak kiraan ──
	categories_result = []
	pairs, issues, unmatched_rooms = [], [], []
	paired_room_keys = set()

	for key, entry in sorted(del_by_cat.items(),
			key=lambda kv: (kv[1]["required"] is None, kv[1]["code"] or "")):
		required, code = entry["required"], entry["code"]
		delegates = entry["delegates"]
		room_keys = room_by_cat.get(required, []) if required else []

		# Gumpulkan ikut saiz, susun saiz menaik
		def size_groups(items, size_of, order_of):
			grouped: dict = {}
			for item in items:
				grouped.setdefault(size_of(item), []).append(item)
			return {s: sorted(v, key=order_of) for s, v in grouped.items()}

		del_sizes = size_groups(delegates,
			lambda d: d["row_count"], lambda d: _delegate_sort_key(d["delegate_no"]))
		room_sizes = size_groups(room_keys,
			lambda k: room_payloads[k]["size"],
			lambda k: (room_payloads[k]["booking_number"] or "", k))

		by_size, cat_pairs = [], []
		for size in sorted(set(del_sizes) | set(room_sizes)):
			ds = del_sizes.get(size, [])
			rs = room_sizes.get(size, [])
			n = min(len(ds), len(rs))
			for i in range(n):
				room = room_payloads[rs[i]]
				paired_room_keys.add(rs[i])
				cat_pairs.append({
					"delegate_no": ds[i]["delegate_no"],
					"category": code,
					"resolved_category": required,
					"rows": ds[i]["row_count"],
					"room": room,
				})
			by_size.append({
				"size": size,
				"delegates": len(ds),
				"rooms": len(rs),
				"pairs": n,
				"match": len(ds) == len(rs),
			})
			for d in ds[n:]:
				issues.append({
					"type": "no_room",
					"delegate_no": d["delegate_no"],
					"category": code,
					"message": _("Delegate {0} (category {1}) needs {2} row(s) — no unassigned room of that size in category {3}.")
						.format(d["delegate_no"], code, size, required or code),
				})
			for rk in rs[n:]:
				unmatched_rooms.append(room_payloads[rk])

		categories_result.append({
			"manifest_code": code,
			"category": required,
			"delegates_total": len(delegates),
			"rooms_total": len(room_keys),
			"count_match": len(delegates) == len(room_keys),
			"by_size": by_size,
			"pairs_count": len(cat_pairs),
		})
		pairs.extend(cat_pairs)

	# Bilik kategori yang tiada delegate langsung → tidak dipadankan
	for cat, keys in room_by_cat.items():
		for rk in keys:
			if rk not in paired_room_keys and room_payloads[rk] not in unmatched_rooms:
				unmatched_rooms.append(room_payloads[rk])

	# Separa assign dibenarkan: semua pasangan yang berjaya dipadankan
	# boleh dilaksanakan; delegate/ bilik yang gagal dipadankan dilangkau.
	eligible = bool(pairs)
	return {
		"eligible": eligible,
		"categories": categories_result,
		"pairs": pairs,
		"issues": issues,
		"unmatched_rooms": unmatched_rooms,
		"delegates_pending": len(delegates_all),
		"summary": {
			"delegates_unassigned": len(delegates_all),
			"rooms_unassigned": len(room_payloads),
			"pairs_proposed": len(pairs),
			"delegates_skipped": len(delegates_all) - len(pairs),
			"categories_total": len(categories_result),
			"categories_matched": sum(1 for c in categories_result if c["count_match"]),
		},
	}


def _delegate_sort_key(value):
	try:
		return (0, int(value))
	except (TypeError, ValueError):
		return (1, str(value or ""))


def _as_int(value):
	"""String nombor (cth Guest # manifest) → int, atau None."""
	try:
		return int(str(value).strip())
	except (TypeError, ValueError):
		return None


@frappe.whitelist()
def auto_assign(batch: str) -> dict:
	"""Laksana auto-assign SEPARA — laksana semua pasangan yang berjaya
	dipadankan (semakan semula sebelum laksana); delegate/bilik yang gagal
	dipadankan dilangkau. Setiap pasangan melalui _assign_one yang sama."""
	_require_booking_manager()
	plan = _auto_assign_plan(batch)
	if not plan["pairs"]:
		frappe.throw(
			_("Auto-assign found no matchable delegate/room pairs: {0}").format(
				"; ".join(i["message"] for i in plan["issues"]) or
				_("no unassigned rooms available")),
			title=_("Auto-Assign Blocked"),
		)
	for pair in plan["pairs"]:
		_assign_one(batch, pair["delegate_no"], pair["room"]["guests"][0]["reservation"])
	frappe.db.commit()
	return {
		"ok": True,
		"assigned_delegates": len(plan["pairs"]),
		"assigned_rows": sum(p["rows"] for p in plan["pairs"]),
		"skipped_delegates": plan["summary"]["delegates_skipped"],
	}


# ══════════════════════════════════════════════
# EXPORT — bina semula xlsx ikut susunan asal
# ══════════════════════════════════════════════

@frappe.whitelist()
def export_manifest(batch: str):
	"""Download xlsx manifest: susunan kolum & baris SAMA seperti upload,
	tarikh dd/mm/yyyy, kolum tak tersumber menggunakan nilai tersimpan."""
	_require_booking_manager()
	from frappe.utils.xlsxutils import make_xlsx

	bdoc = _load_batch(batch)
	headers = json.loads(bdoc.column_order or "[]")
	kinds = json.loads(bdoc.column_kinds or "[]")
	rows = _batch_rows(batch)

	data = [list(headers)]
	for r in rows:
		raw = json.loads(r.raw_values or "{}")
		data.append([_export_cell(raw.get(h, ""), k) for h, k in zip(headers, kinds)])

	sheet = bdoc.sheet_name or "Sheet0"
	out = make_xlsx(data, sheet)
	base = (bdoc.original_filename or bdoc.name).rsplit(".", 1)[0]
	frappe.local.response.update({
		"type": "download",
		"filename": f"{base}-filled.xlsx",
		"filecontent": out.getvalue() if out else b"",
	})


def _export_cell(stored: str, kind: str):
	"""String storan → nilai Excel (nombor jadi nombor, bool jadi bool,
	tarikh jadi dd/mm/yyyy supaya format eksport menepati kehendak Aroya)."""
	stored = "" if stored is None else str(stored)
	if not stored:
		return ""
	if kind == "int" and re.fullmatch(r"-?\d+", stored):
		return int(stored)
	if kind == "bool":
		folded = stored.strip().casefold()
		if folded in ("true", "1", "yes"):
			return True
		if folded in ("false", "0", "no"):
			return False
		return stored
	if kind == "date":
		try:
			return frappe.utils.getdate(stored).strftime("%d/%m/%Y")
		except Exception:
			return stored
	return stored


@frappe.whitelist()
def refresh_from_reservations(batch: str) -> dict:
	""""Sync from Reservation" — garap semula maklumat TERKINI daripada
	Booking Reservation untuk semua baris manifest yang terpaut: nama, jantina,
	tarikh lahir, residency, emel, telefon, bandar, negeri, localized name,
	Intl.Code (+ no passport jika manifest ada kolum passport).

	Kolum milik Aroya (Delegate #, Stateroom #, kategori) dan reservation
	TIDAK diubah. Pulang laporan baris yang berubah + medan yang berubah."""
	_require_booking_manager()
	frappe.db.get_value(MANIFEST_BATCH, batch, "name", for_update=True)
	bdoc = _load_batch(batch)
	rows = _batch_rows(batch)
	linked = [r.traveller_link for r in rows if r.traveller_link]
	if not linked:
		frappe.throw(_("No manifest row in this batch is linked to a Booking Reservation yet."),
			title=_("Nothing to Sync"))
	res_info = {
		x["name"]: x for x in frappe.get_all(
			"Booking Reservation", filters={"name": ["in", linked]},
			fields=["name", "status", "traveller_passportno"]
				+ sorted(set(_TRAVELLER_SOURCE_FIELDS.values())),
			limit_page_length=0)
	}
	column_order = json.loads(bdoc.column_order or "[]")
	hmap = _canonical_to_actual_map(column_order)
	passport_label = next((h for h in column_order if _is_passport_number_header(h)), None)

	changed, skipped, warnings = [], 0, []
	for r in rows:
		if not r.traveller_link:
			skipped += 1  # baris crew / belum assign — tiada reservation untuk disegerak
			continue
		info = res_info.get(r.traveller_link)
		if not info:
			warnings.append(_("Row {0}: linked Booking Reservation {1} no longer exists.")
				.format(r.row_index, r.traveller_link))
			continue
		raw = json.loads(r.raw_values or "{}")
		values, raw_values = _reservation_column_values(info, hmap)
		if passport_label:
			raw_values[passport_label] = (info.traveller_passportno or "").strip()
		different = [label for label, value in raw_values.items()
			if (raw.get(label, "") or "") != value]
		if not different:
			continue
		raw.update(raw_values)
		frappe.db.set_value(MANIFEST_ROW, r.name, {
			**{field: _parse_date(stored) if field == "birthdate" else stored
				for field, stored in values.items()},
			"raw_values": json.dumps(raw, ensure_ascii=False),
		})
		changed.append({
			"row_index": r.row_index,
			"name": " ".join(x for x in (values["first_name"], values["last_name"]) if x),
			"reservation": r.traveller_link,
			"fields": different,
		})
		if info.status == "Cancelled":
			warnings.append(_("Row {0}: {1} is linked to a cancelled Booking Reservation.")
				.format(r.row_index, r.traveller_link))
	frappe.db.commit()
	return {
		"ok": True, "batch": batch,
		"rows_linked": len(linked), "rows_changed": len(changed),
		"rows_without_reservation": skipped,
		"changed": changed, "warnings": warnings,
	}


@frappe.whitelist()
def export_group_manifest(batch: str):
	"""PROSES 3 — download borang semakan "Group Manifest" (format Aroya/
	Versonix): #, Name, Last Name, DOB, Nat., Cabin Nr., Passport Nr.

	Satu baris per tetamu manifest (urutan baris batch; baris tanpa nama
	ditinggalkan). Nat. = Residency manifest; Passport Nr. daripada Booking
	Reservation yang terpaut (kolum "Passport…" dalam manifest diutamakan
	bila ada)."""
	_require_booking_manager()
	from openpyxl import Workbook
	from openpyxl.styles import Border, Font, Side
	from openpyxl.utils import get_column_letter

	bdoc = _load_batch(batch)
	rows = _batch_rows(batch)
	column_order = json.loads(bdoc.column_order or "[]")
	hmap = _canonical_to_actual_map(column_order)
	passport_header = next((h for h in column_order if _is_passport_number_header(h)), None)

	linked = [r.traveller_link for r in rows if r.traveller_link]
	res_info = {
		x["name"]: x for x in frappe.get_all(
			"Booking Reservation", filters={"name": ["in", linked]},
			fields=["name", "traveller_passportno", "traveller_nationality"],
			limit_page_length=0)
	} if linked else {}

	data = []
	for r in rows:
		first, last = (r.first_name or "").strip(), (r.last_name or "").strip()
		if not first and not last:
			continue
		raw = json.loads(r.raw_values or "{}")
		info = res_info.get(r.traveller_link) if r.traveller_link else None
		passport = ((raw.get(passport_header) or "").strip() if passport_header else "") \
			or ((info.traveller_passportno or "").strip() if info else "")
		nationality = _raw_get(raw, hmap, "Residency").strip() \
			or ((info.traveller_nationality or "").strip() if info else "")
		data.append([
			first, last,
			r.birthdate.strftime("%d/%m/%Y") if r.birthdate else "",
			nationality,
			(r.stateroom_no or "").strip(),
			passport,
		])

	wb = Workbook()
	ws = wb.active
	ws.title = GROUP_MANIFEST_TITLE
	thin = Side(style="thin", color="FF000000")
	border = Border(left=thin, right=thin, top=thin, bottom=thin)
	ws["A1"] = GROUP_MANIFEST_TITLE
	ws["A1"].font = Font(bold=True, underline="single", size=12)
	ws["A2"] = GROUP_MANIFEST_SUBTITLE
	ws["A2"].font = Font(italic=True, size=10)
	header_row = 4
	for col, title in enumerate(GROUP_MANIFEST_HEADERS, 1):
		ws.cell(row=header_row, column=col, value=title).border = border
	# Tiada tetamu → borang kosong (7 baris bernombor, ikut templat)
	body = data or [[""] * 6 for _ in range(7)]
	for i, values in enumerate(body, 1):
		for col, value in enumerate([i] + values, 1):
			ws.cell(row=header_row + i, column=col, value=value).border = border
	for col, width in enumerate((4, 32, 36, 14, 8, 12, 18), 1):
		ws.column_dimensions[get_column_letter(col)].width = width

	out = io.BytesIO()
	wb.save(out)
	base = re.sub(r"[^\w\- ]+", "", (bdoc.batch_title or bdoc.original_filename or bdoc.name)
		.rsplit(".", 1)[0]).strip() or bdoc.name
	frappe.local.response.update({
		"type": "download",
		"filename": f"{base}-group-manifest.xlsx",
		"filecontent": out.getvalue(),
	})


# ══════════════════════════════════════════════
# CABIN LIST — proses 2: Excel balasan Aroya (Stateroom # + Delegate # baharu)
# ══════════════════════════════════════════════

@frappe.whitelist()
def cabin_list_preview(batch: str, filedata: str, filename: str = None,
		force_match: str = None) -> dict:
	"""Preview padanan cabin list ↔ baris manifest — TIADA tulisan.

	`force_match` — JSON {excel_row: nama baris manifest} bagi konflik nama
	yang admin pengesahkan "orang yang sama" (checkbox dalam preview).

	Return {summary, new_columns, rows[], conflicts[], warnings[], missing_from_excel[]}."""
	_require_booking_manager()
	return _cabin_payload(_cabin_plan(batch, filedata, filename, force_match))


@frappe.whitelist()
def cabin_list_apply(batch: str, filedata: str, filename: str = None,
		apply_details: int = 0, force_match: str = None) -> dict:
	"""Laksana cabin list — plan dikira SEMULA daripada fail yang sama (bukan
	dari cache preview), tulis balik ke Booking Reservation (delegate_no +
	stateroom_no sahaja), semak semula, simpan laporan pada batch.
	Semua-atau-tiada: semakan semula gagal → throw → request di-rollback
	oleh framework."""
	_require_booking_manager()
	# Kunci baris batch — serialize import serentak
	frappe.db.get_value(MANIFEST_BATCH, batch, "name", for_update=True)
	plan = _cabin_plan(batch, filedata, filename, force_match)
	report = _cabin_apply(plan, apply_details=bool(int(apply_details or 0)))
	frappe.db.commit()
	return report


def _cabin_plan(batch: str, filedata: str, filename: str, force_match=None) -> dict:
	"""Padankan baris cabin list ↔ baris manifest. Struktur DALAMAN (mengandungi
	nilai mentah + objek baris untuk apply); klien terima _cabin_payload().

	Padanan 2 tahap (satu-satu, ikut urutan fail):
	  1. first name + last name + birth date + stateroom category (tepat);
	  2. first name + last name + birth date sahaja — kategori berubah
	     (dilaporkan sebagai amaran "category changed").
	  3. (manual) first name + last name sahaja bila ADMIN pengesahkan "orang
	     yang sama" melalui `force_match` — maklumat yang berbeza dianggap
	     data lapuk/tersilap, bukan orang lain. Traveller details baris
	     manifest TIDAK ditindih (kulum milik Aroya sahaja).
	Baris Excel tanpa padanan = "extra" → mengisi baris manifest KOSONG
	(nama kosong) mengikut kumpulan delegate; lebihan → baris BAHARU.
	Keduanya ditanda not_in_reservation (tiada Booking Reservation)."""
	filename = (filename or "").strip() or "cabin-list.xlsx"
	if not (filedata or "").strip():
		frappe.throw(_("Please attach the cabin list Excel file."))
	bdoc = _load_batch(batch)
	content = _decode_upload(filedata)
	sheet_name, header_row_index, headers, kinds, raw_rows = _parse_workbook(content)
	if not raw_rows:
		frappe.throw(_("No data rows found in the cabin list file."))

	excel_keys = [_norm_header_key(h) for h in headers]
	missing = [h for h in _CABIN_REQUIRED_HEADERS if _norm_header_key(h) not in excel_keys]
	if missing:
		frappe.throw(_("Cabin list is missing required column(s): {0}").format(", ".join(missing)),
			title=_("Cabin List Format"))

	# ── Kolum: kolum sedia ada mengekalkan label tersimpan; kolum BAHARU
	#    mengikut label & kedudukan fail cabin list; kolum lama yang tiada
	#    dalam fail dikekalkan di hujung (nilai tidak hilang). ──
	old_headers = json.loads(bdoc.column_order or "[]")
	old_kinds = json.loads(bdoc.column_kinds or "[]")
	old_kind_by_label = dict(zip(old_headers, old_kinds))
	old_key_to_label = {}
	for h in old_headers:
		defn = _COLUMN_INDEX.get(_norm_header_key(h))
		old_key_to_label[_norm_header_key(defn["header"]) if defn else _norm_header_key(h)] = h
	new_labels = [h for h in headers if _excel_key(h) not in old_key_to_label]
	inferred = _infer_column_kinds(content, header_row_index, new_labels)

	column_order, column_kinds, excel_columns, new_columns = [], [], [], []
	for label in headers:
		key = _excel_key(label)
		if key in old_key_to_label:
			target = old_key_to_label[key]
			kind = old_kind_by_label.get(target, "text")
		else:
			target, kind = label, inferred.get(label, "text")
			if label not in new_columns:
				new_columns.append(label)
		if target in column_order:
			continue  # lajur duplikat (canonical sama) — pertama diambil
		column_order.append(target)
		column_kinds.append(kind)
		excel_columns.append((label, target))
	for h in old_headers:
		if h not in column_order:
			column_order.append(h)
			column_kinds.append(old_kind_by_label.get(h, "text"))
	hmap = _canonical_to_actual_map(column_order)

	# ── Baris Excel → nilai storan (kunci = label storan) + kunci padanan ──
	entries = []
	for i, raw in enumerate(raw_rows):
		stored = {}
		for label, target in excel_columns:
			value = raw.get(label, "") or ""
			if value or target not in stored:
				stored[target] = value
		first = _norm_key_text(_raw_get(stored, hmap, "First Name"))
		last = _norm_key_text(_raw_get(stored, hmap, "Last Name"))
		dob = _norm_date(_raw_get(stored, hmap, "Birth Date"))
		category = _norm_key_text(_raw_get(stored, hmap, "Stateroom Category"))
		entries.append({
			"excel_row": header_row_index + 1 + i,
			"stored": stored,
			"first_name": (_raw_get(stored, hmap, "First Name")).strip(),
			"last_name": (_raw_get(stored, hmap, "Last Name")).strip(),
			"birthdate": dob,
			"category": (_raw_get(stored, hmap, "Stateroom Category")).strip(),
			"delegate_no": (_raw_get(stored, hmap, "Delegate #")).strip(),
			"guest_no": (_raw_get(stored, hmap, "Guest #")).strip(),
			"stateroom_no": (_raw_get(stored, hmap, "Stateroom #")).strip(),
			"key3": (first, last, dob),
			"key4": (first, last, dob, category),
			"status": "new_row",
			"row": None, "fill_row": None,
		})

	# ── Padanan terhadap baris manifest ──
	rows = _batch_rows(batch)
	used, by_key3, by_key4, empty_rows = set(), {}, {}, []
	for r in rows:
		if _row_is_empty(r):
			empty_rows.append(r)
			continue
		k3 = (_norm_key_text(r.first_name), _norm_key_text(r.last_name), _norm_date(r.birthdate))
		by_key3.setdefault(k3, []).append(r)
		by_key4.setdefault(k3 + (_norm_key_text(r.stateroom_category),), []).append(r)

	for e in entries:
		for key, bucket in (("key4", by_key4), ("key3", by_key3)):
			free = [r for r in bucket.get(e[key], []) if r.name not in used]
			if free:
				e["row"], e["status"] = free[0], ("matched" if key == "key4" else "category_changed")
				used.add(free[0].name)
				break
	extras = [e for e in entries if e["status"] == "new_row"]
	# Konflik nama (nama serupa, tarikh lahir berbeza) — dengan pengesahan
	# manual admin (`force_match`) baris tersebut dipadankan juga.
	conflicts, force_warnings = _name_conflicts(extras, rows, used, force_match)
	# Konflik yang BELUM disahkan "orang yang sama" = orang lain → baris BAHARU
	# yang berasingan (TIDAK mengisi slot kosong cth slot crew).
	unresolved = {c["excel_row"] for c in conflicts if not c["forced"]}
	extras = [e for e in entries if e["status"] == "new_row" and e["excel_row"] not in unresolved]
	_fill_empty_rows(extras, empty_rows)

	# ── Info reservation (satu query) ──
	linked_names = [r.traveller_link for r in rows if r.traveller_link]
	res_info = {
		x["name"]: x for x in frappe.get_all(
			"Booking Reservation",
			filters={"name": ["in", linked_names]},
			fields=["name", "status", "delegate_no", "stateroom_no",
				"traveller_full_name", "booking_number"],
			limit_page_length=0)
	} if linked_names else {}

	kind_by_label = dict(zip(column_order, column_kinds))
	key_by_label = {label: _excel_key(label) for label in column_order}
	for e in entries:
		_evaluate_entry(e, kind_by_label, key_by_label, res_info)

	# ── Amaran ──
	warnings = force_warnings + _cabin_warnings(entries, bdoc, hmap)
	missing_from_excel = [{
		"row_index": r.row_index, "name": " ".join(x for x in (r.first_name, r.last_name) if x),
		"delegate_no": (r.delegrate_no or "").strip(), "stateroom_no": (r.stateroom_no or "").strip(),
	} for r in rows if not _row_is_empty(r) and r.name not in used]

	cabin_changes = sum(len(e["cabin_changes"]) for e in entries)
	detail_changes = sum(len(e["detail_changes"]) for e in entries)
	not_in = [e for e in entries if e["in_reservation"] is False]
	plan = {
		"batch": batch,
		"filename": filename,
		"content": content,
		"sheet": sheet_name,
		"column_order": column_order,
		"column_kinds": column_kinds,
		"old_column_order": old_headers,
		"new_columns": new_columns,
		"ship": _first_value([e["stored"] for e in entries], hmap, "Ship"),
		"package_type": _first_value([e["stored"] for e in entries], hmap, "Package Type"),
		"entries": entries,
		"warnings": warnings,
		"conflicts": conflicts,
		"missing_from_excel": missing_from_excel,
		"summary": {
			"excel_rows": len(entries),
			"rows_matched": sum(1 for e in entries if e["status"] == "matched"),
			"category_changed": sum(1 for e in entries if e["status"] == "category_changed"),
			"forced_matches": sum(1 for e in entries if e["status"] == "forced_match"),
			"rows_filled_empty": sum(1 for e in entries if e["status"] == "filled_empty"),
			"rows_added": sum(1 for e in entries if e["status"] == "new_row"),
			"rows_with_cabin_changes": sum(1 for e in entries if e["cabin_changes"]),
			"cabin_changes": cabin_changes,
			"detail_changes": detail_changes,
			"reservations_to_update": sum(1 for e in entries if e["in_reservation"] and not e["reservation_skipped"] and e["reservation_changed"]),
			"reservations_skipped": sum(1 for e in entries if e["in_reservation"] and e["reservation_skipped"]),
			"rows_not_in_reservation": len(not_in),
			"manifest_rows_not_in_excel": len(missing_from_excel),
			"name_conflicts": len(conflicts),
			"new_columns_count": len(new_columns),
		},
	}
	return plan


def _name_conflicts(extras: list, rows: list, used: set, force_match=None) -> tuple:
	"""Konflik nama: baris Excel "extra" yang ada baris manifest NAMA SERUPA
	(first + last) tetapi tidak terpadan — tarikh lahir berbeza. Boleh jadi
	orang lain, atau maklumat lapuk/tersilap. Pulang (senarai konflik untuk
	klien, amaran).

	`force_match` = {excel_row: nama baris manifest} yang admin tick dalam
	preview ("orang yang sama") → baris Excel itu dipadankan manual ke baris
	manifest berkenaan (status "forced_match"); hanya konflik yang tersenarai
	diterima."""
	by_name = {}
	for r in rows:
		if not _row_is_empty(r):
			by_name.setdefault(
				(_norm_key_text(r.first_name), _norm_key_text(r.last_name)), []).append(r)
	conflicts, lookup = [], {}
	for e in extras:
		if not e["key3"][0] and not e["key3"][1]:
			continue
		candidates = [r for r in by_name.get(e["key3"][:2], []) if r.name not in used]
		if not candidates:
			continue
		excel_dob, name = _display_date(e["birthdate"]), " ".join(
			x for x in (e["first_name"], e["last_name"]) if x)
		for r in candidates[:5]:  # maksimum 5 calon bagi satu baris Excel
			manifest_dob = _display_date(r.birthdate)
			differences = []
			if _norm_date(e["birthdate"]) != _norm_date(r.birthdate):
				differences.append({"header": _("Birth Date"), "excel": excel_dob, "manifest": manifest_dob})
			if _norm_key_text(e["category"]) != _norm_key_text(r.stateroom_category):
				differences.append({"header": _("Stateroom Category"), "excel": e["category"], "manifest": r.stateroom_category or ""})
			lookup[(e["excel_row"], r.name)] = (e, r)
			conflicts.append({
				"excel_row": e["excel_row"], "row": r.name, "row_index": r.row_index,
				"name": name,
				"excel_birthdate": excel_dob, "manifest_birthdate": manifest_dob,
				"differences": differences,
				"forced": False,
				"message": _("Row {0}: {1} was NOT matched — manifest row {2} has the same name but a different {3} (Excel {4}, manifest {5}). Tick 'same person' to match them; otherwise it will be added as a NEW row without a reservation.")
					.format(e["excel_row"], name, r.row_index,
						" / ".join(d["header"] for d in differences) or _("detail"),
						" / ".join(d["excel"] or "—" for d in differences),
						" / ".join(d["manifest"] or "—" for d in differences)),
			})

	warnings = []
	if force_match:
		if isinstance(force_match, str):
			try:
				force_match = json.loads(force_match or "{}")
			except Exception:
				force_match = {}
		for key, row_name in (force_match or {}).items():
			conf = next((c for c in conflicts
				if str(c["excel_row"]) == str(key) and c["row"] == row_name and not c["forced"]), None)
			if not conf:
				warnings.append(_("Manual match for Excel row {0} was ignored — it is not a name conflict.").format(key))
				continue
			if conf["row"] in used:
				warnings.append(_("Manual match for Excel row {0} was ignored — manifest row {1} is already matched to another Excel row.")
					.format(key, conf["row_index"]))
				continue
			e, r = lookup[(conf["excel_row"], conf["row"])]
			e["row"], e["status"] = r, "forced_match"
			used.add(r.name)
			conf["forced"] = True
	return conflicts, warnings


def _display_date(value) -> str:
	"""Tarikh → dd/mm/yyyy untuk mesej; kosong bila tiada."""
	parsed = _parse_date(_norm_date(value)) if value else None
	return parsed.strftime("%d/%m/%Y") if parsed else ""


def _excel_key(label: str) -> str:
	"""Label lajur fail → kunci canonical (label tanpa '*' / casefold)."""
	defn = _COLUMN_INDEX.get(_norm_header_key(label))
	return _norm_header_key(defn["header"]) if defn else _norm_header_key(label)


def _infer_column_kinds(content: bytes, header_row_index: int, labels: list) -> dict:
	"""Aka kind (int|date|bool|text) lajur BAHARU daripada jenis sel sebenar —
	nombor jadi nombor, tarikh jadi tarikh; teks nombor (cth no. passport
	ber-pinggul 0) kekal teks."""
	from openpyxl import load_workbook

	if not labels:
		return {}
	wb = load_workbook(filename=io.BytesIO(content), data_only=True, read_only=True)
	try:
		ws = wb.active
		positions = {}
		for row in ws.iter_rows(min_row=header_row_index, max_row=header_row_index):
			for pos, cell in enumerate(row):
				text = "" if cell.value is None else str(cell.value).strip()
				if text in labels and text not in positions.values():
					positions[pos] = text
		values = {label: [] for label in labels}
		for row in ws.iter_rows(min_row=header_row_index + 1):
			for pos, label in positions.items():
				if pos < len(row) and row[pos].value not in (None, ""):
					values[label].append(row[pos].value)
	finally:
		wb.close()
	return {label: _kind_of(values[label]) for label in labels}


def _kind_of(values: list) -> str:
	"""Senarai nilai sel → kind storan/eksport."""
	non_empty = [v for v in values if v not in (None, "")]
	if not non_empty:
		return "text"
	if all(isinstance(v, bool) for v in non_empty):
		return "bool"
	if all(isinstance(v, (int, float)) and not isinstance(v, bool) for v in non_empty):
		return "int" if all(float(v).is_integer() for v in non_empty) else "text"
	if all(isinstance(v, (datetime, date_obj)) for v in non_empty):
		return "date"
	return "text"


# Header Aroya (kunci canonical) → kunci nilai muktamad satu baris
_FINAL_KEYS = {
	_norm_header_key("Delegate #"): "delegate_no",
	_norm_header_key("Guest #"): "guest_no",
	_norm_header_key("Stateroom #"): "stateroom_no",
	_norm_header_key("Stateroom Category"): "category",
}


def _cabin_always_apply(header_key: str) -> bool:
	"""Kolum MILIK AROYA → sentiasa dikemaskini (bukan-kosong menang)."""
	if header_key in _CABIN_ALWAYS_KEYS:
		return True
	defn = _COLUMN_INDEX.get(header_key)
	if not defn:
		return True  # kolum yang tidak dikenalpasti (cth Special Request)
	return not (defn["source"] in ("traveller", "static_default")
		or defn["header"] == "Country of Birth")


def _norm_key_text(value) -> str:
	"""Teks kunci padanan: casefold, tanda bukan-huruf/digit jadi ruang, runkup."""
	return re.sub(r"\s+", " ", re.sub(r"[^\w]+", " ", str(value or "").casefold())).strip()


def _norm_date(value) -> str:
	"""Tarikh (date/datetime/string) → ISO yyyy-mm-dd untuk perbandingan.
	String ikut format Malaysia (hari-dulu): 18/06/1953 → 1953-06-18."""
	if value in (None, ""):
		return ""
	if isinstance(value, datetime):
		return value.date().isoformat()
	if isinstance(value, date_obj):
		return value.isoformat()
	text = str(value).strip()
	for fmt in ("%Y-%m-%d", "%d/%m/%Y", "%d-%m-%Y", "%d.%m.%Y", "%Y/%m/%d",
			"%d %b %Y", "%d %B %Y"):
		try:
			return datetime.strptime(text, fmt).date().isoformat()
		except ValueError:
			continue
	parsed = _parse_date(text)
	return parsed.isoformat() if parsed else text.casefold()


def _as_bool(value):
	folded = (value or "").strip().casefold()
	if folded in ("true", "1", "yes"):
		return True
	if folded in ("false", "0", "no"):
		return False
	return None


def _same_cell(old: str, new: str, kind: str) -> bool:
	"""Nilai storan lama ↔ baharu sama? (int "01"=="1", bool "FALSE"=="False",
	tarikh format berbeza)."""
	old, new = (old or "").strip(), (new or "").strip()
	if old == new:
		return True
	if kind == "int":
		a, b = _as_int(old), _as_int(new)
		return a is not None and a == b
	if kind == "bool":
		a, b = _as_bool(old), _as_bool(new)
		return a is not None and a == b
	if kind == "date":
		return bool(_norm_date(old)) and _norm_date(old) == _norm_date(new)
	return False


def _real_cabin(value) -> str:
	"""Stateroom # yang merupakan kabin SEBENAR (bukan kosong / GTY)."""
	value = (value or "").strip()
	return "" if value.casefold() in _PLACEHOLDER_CABINS else value


def _row_is_empty(r) -> bool:
	"""Baris manifest tanpa nama & tanpa reservation (cth slot yang Aroya
	tinggalkan kosong untuk crew)."""
	return not (r.first_name or "").strip() and not (r.last_name or "").strip() and not r.traveller_link


def _fill_empty_rows(extras: list, empty_rows: list) -> None:
	"""Baris Excel "extra" (tiada padanan nama) → baris manifest KOSONG.
	Extra digroup ikut delegate baharu, baris kosong ikut delegate lama;
	kumpulan SAIZ SAMA dipadankan dahulu, jika tiada → kumpulan kosong
	paling besar yang muat, jika tiada lagi → merentas kumpulan ikut
	row_index. Extra yang melebihi baris kosong kekal "new_row"."""
	if not extras or not empty_rows:
		return
	empty_groups = []
	for r in empty_rows:
		key = _delegate_key(r.delegrate_no)
		if empty_groups and empty_groups[-1]["key"] == key:
			empty_groups[-1]["rows"].append(r)
		else:
			empty_groups.append({"key": key, "rows": [r]})
	extra_groups = []
	for e in extras:
		key = _delegate_key(e["delegate_no"])
		if extra_groups and extra_groups[-1]["key"] == key:
			extra_groups[-1]["extras"].append(e)
		else:
			extra_groups.append({"key": key, "extras": [e]})

	for grp in extra_groups:
		queue = grp["extras"]
		same = [g for g in empty_groups if len(g["rows"]) == len(queue)]
		if same:
			for r, e in zip(same[0]["rows"], queue):
				e["fill_row"] = r
			empty_groups.remove(same[0])
			continue
		fits = [g for g in empty_groups if len(g["rows"]) >= len(queue)]
		if fits:
			best = max(fits, key=lambda g: len(g["rows"]))
			for r, e in zip(best["rows"], queue):
				e["fill_row"] = r
			best["rows"] = best["rows"][len(queue):]
			if not best["rows"]:
				empty_groups.remove(best)
			continue
		# Muat merentas kumpulan — ikut urutan row_index
		flat = [r for g in empty_groups for r in g["rows"]]
		for r, e in zip(flat, queue):
			e["fill_row"] = r
		used = {r.name for r in flat[:len(queue)]}
		for g in empty_groups:
			g["rows"] = [r for r in g["rows"] if r.name not in used]
		empty_groups = [g for g in empty_groups if g["rows"]]


def _evaluate_entry(e: dict, kind_by_label: dict, key_by_label: dict, res_info: dict) -> None:
	"""Satu baris Excel yang dipadankan → perubahan sel + nilai muktamad +
	impak reservation. Dikira penuh di peringkat plan supaya preview tepat
	sama dengan apa yang apply tulis."""
	r = e.get("fill_row") or e["row"]
	filling = e["fill_row"] is not None or r is None
	if e["fill_row"] is not None:
		e["status"] = "filled_empty"
	raw = json.loads(r.raw_values or "{}") if r is not None else {}
	old = {
		"delegate_no": (r.delegrate_no or "").strip() if r is not None else "",
		"guest_no": (r.guest_no or "").strip() if r is not None else "",
		"stateroom_no": (r.stateroom_no or "").strip() if r is not None else "",
		"category": (r.stateroom_category or "").strip() if r is not None else "",
	}
	e["old"] = old
	e["row_index"] = r.row_index if r is not None else None

	e["cabin_changes"], e["detail_changes"] = [], []
	final = dict(old)
	for label, new in e["stored"].items():
		if not new:
			continue  # sel kosong TIDAK memadam nilai sedia ada
		current = (raw.get(label, "") or "").strip()
		key = key_by_label.get(label, _norm_header_key(label))
		if _same_cell(current, new, kind_by_label.get(label, "text")):
			continue
		change = {"header": label, "old": current, "new": new}
		if filling or _cabin_always_apply(key):
			e["cabin_changes"].append(change)
			if key in _FINAL_KEYS:
				final[_FINAL_KEYS[key]] = new
		else:
			e["detail_changes"].append(change)
	e["final"] = final

	link = (r.traveller_link or "") if r is not None else ""
	info = res_info.get(link) if link else None
	e["reservation"] = link if info else ""
	e["reservation_name"] = (info.traveller_full_name or "") if info else ""
	e["reservation_booking"] = (info.booking_number or "") if info else ""
	e["reservation_skipped"] = ""
	if not info:
		e["in_reservation"] = False
		e["reason"] = ("new_row" if r is None
			else "empty_row_filled" if filling else "unlinked")
		e["reservation_changed"] = False
		return
	e["in_reservation"] = True
	if info.status == "Cancelled":
		e["reservation_skipped"] = info.status
		e["reservation_changed"] = False
		return
	# Tulis-balik ke reservation: HANYA delegate_no + stateroom_no sahaja
	# (aroya_guest_no kekal seperti yang ditulis masa assign).
	expected = {"delegate_no": final["delegate_no"]}
	e["current_cabin"] = (info.stateroom_no or "").strip()
	if _real_cabin(final["stateroom_no"]):
		expected["stateroom_no"] = _real_cabin(final["stateroom_no"])
	elif _real_cabin(old["stateroom_no"]) and e["current_cabin"] == old["stateroom_no"]:
		expected["stateroom_no"] = ""  # kabin ditarik balik (GTY/kosong) → kosongkan
	else:
		expected["stateroom_no"] = e["current_cabin"]  # kekal
	e["expected"] = expected
	e["reservation_changed"] = (
		(info.delegate_no or "").strip() != expected["delegate_no"]
		or e["current_cabin"] != expected["stateroom_no"])


def _cabin_warnings(entries: list, bdoc, hmap: dict) -> list:
	"""Amaran semakan cabin list (MAKLUMAT — bukan penghalang)."""
	warnings = []
	for e in entries:
		if e["status"] == "category_changed":
			warnings.append(_("Row {0}: {1} {2} matched by name + birth date but the category changed {3} → {4}.")
				.format(e["excel_row"], e["first_name"], e["last_name"], e["old"]["category"] or "—", e["category"] or "—"))

	pending = [e for e in entries if not _real_cabin(e["stateroom_no"]) or not e["delegate_no"]]
	if pending:
		warnings.append(_("{0} row(s) have no confirmed Stateroom # (blank/GTY) or no Delegate # — existing values are kept for those cells.")
			.format(len(pending)))

	by_delegate, by_cabin = {}, {}
	for e in entries:
		cabin = _real_cabin(e["stateroom_no"])
		if cabin and e["delegate_no"]:
			by_delegate.setdefault(e["delegate_no"], set()).add(cabin)
			by_cabin.setdefault(cabin, set()).add(e["delegate_no"])
	for delegate, cabins in by_delegate.items():
		if len(cabins) > 1:
			warnings.append(_("Delegate # {0} appears with more than one Stateroom #: {1}.")
				.format(delegate, ", ".join(sorted(cabins))))
	for cabin, delegates in by_cabin.items():
		if len(delegates) > 1:
			warnings.append(_("Stateroom # {0} appears with more than one Delegate #: {1}.")
				.format(cabin, ", ".join(sorted(delegates))))

	# Kabin yang sudah dipakai reservation LAIN pada pelayaran ini
	cabins = sorted({_real_cabin(e["final"]["stateroom_no"]) for e in entries} - {""})
	linked = [e["reservation"] for e in entries if e["reservation"]]
	if cabins and bdoc.cruise_schedule:
		others = frappe.get_all(
			"Booking Reservation",
			filters={"trip_cruise_schedule": bdoc.cruise_schedule,
				"stateroom_no": ["in", cabins], "status": ["!=", "Cancelled"],
				"name": ["not in", linked] if linked else ["is", "set"]},
			fields=["name", "stateroom_no", "traveller_full_name", "booking_number"],
			limit_page_length=0)
		for o in others:
			warnings.append(_("Stateroom # {0} is already assigned to {1} ({2}) outside this manifest batch.")
				.format(o.stateroom_no, o.traveller_full_name or o.name, o.booking_number or "-"))

	sail = _first_value([e["stored"] for e in entries], hmap, "Sail Date From")
	if sail and bdoc.sail_date_from and _norm_date(sail) != _norm_date(bdoc.sail_date_from):
		warnings.append(_("Cabin list sail date {0} differs from the batch sail date {1}.")
			.format(sail, bdoc.sail_date_from))
	return warnings


def _cabin_payload(plan: dict) -> dict:
	"""Plan dalaman → JSON untuk klien (tanpa nilai mentah/objek baris)."""
	keys = ("excel_row", "first_name", "last_name", "birthdate", "category",
		"delegate_no", "guest_no", "stateroom_no", "status", "row_index", "old",
		"reservation", "reservation_name", "reservation_booking",
		"reservation_skipped", "reservation_changed", "in_reservation",
		"cabin_changes", "detail_changes")
	rows = []
	for e in plan["entries"]:
		row = {k: e.get(k) for k in keys}
		target = e.get("fill_row") or e.get("row")
		row["row"] = target.name if target is not None else ""
		rows.append(row)
	return {**{k: v for k, v in plan.items() if k not in ("entries", "content")}, "rows": rows}


def _cabin_apply(plan: dict, apply_details: bool) -> dict:
	"""Laksana plan (dalam transaction request) → tulis baris manifest +
	reservation → semak semula → simpan laporan + fail pada batch."""
	bdoc = _load_batch(plan["batch"])
	row_meta = frappe.get_meta(MANIFEST_ROW)
	batch_meta = frappe.get_meta(MANIFEST_BATCH)
	has_flag = row_meta.has_field("not_in_reservation")

	# 1) Kolum batch — kolum baharu & susunan ikut fail cabin list
	batch_updates = {}
	if plan["column_order"] != plan["old_column_order"]:
		batch_updates["column_order"] = json.dumps(plan["column_order"], ensure_ascii=False)
		batch_updates["column_kinds"] = json.dumps(plan["column_kinds"], ensure_ascii=False)
	for field in ("ship", "package_type"):
		if plan.get(field):
			batch_updates[field] = plan[field]
			setattr(bdoc, field, plan[field])
	if batch_updates:
		frappe.db.set_value(MANIFEST_BATCH, bdoc.name, batch_updates)

	hmap = _canonical_to_actual_map(plan["column_order"])
	date_fields = {"birthdate", "sail_date_from", "sail_date_to"}
	spec_by_key = {_norm_header_key(c["header"]): c["fieldname"] for c in MANIFEST_COLUMNS}
	spec_by_key.update({_norm_header_key(h): v[0] for h, v in _VOYAGE_COLUMN_FIELDS.items()})
	field_of = {hmap.get(k): v for k, v in spec_by_key.items() if hmap.get(k)}

	rows = _batch_rows(plan["batch"])
	schedule = _load_schedule(bdoc.cruise_schedule)
	next_index = max((r.row_index for r in rows), default=0) + 1
	rows_updated = reservations_updated = 0
	not_in, skipped, new_cabins = [], [], set()

	for e in plan["entries"]:
		changes = e["cabin_changes"] + (e["detail_changes"] if apply_details else [])
		target = e.get("fill_row") or e["row"]
		if target is not None:
			raw = json.loads(target.raw_values or "{}")
			updates = {}
			for ch in changes:
				raw[ch["header"]] = ch["new"]
				field = field_of.get(ch["header"])
				if field:
					updates[field] = _parse_date(ch["new"]) if field in date_fields else ch["new"]
			if changes:
				updates["raw_values"] = json.dumps(raw, ensure_ascii=False)
			if e["status"] == "filled_empty":
				# Sumber bukan-kosong pertama → baseline "nilai asal" baris ini
				updates["pristine_values"] = json.dumps(raw, ensure_ascii=False)
			if has_flag and not e["in_reservation"]:
				updates["not_in_reservation"] = 1
			if updates:
				frappe.db.set_value(MANIFEST_ROW, target.name, updates)
				rows_updated += bool(changes)
			row_name, row_index = target.name, target.row_index
		else:
			# Baris BAHARU (extra melebihi baris kosong) — dilampir di hujung
			doc = _insert_manifest_row(bdoc, schedule, next_index, e["stored"], hmap)
			next_index += 1
			extra = {}
			for header, (field, _kind) in _VOYAGE_COLUMN_FIELDS.items():
				value = (e["stored"].get(hmap.get(_norm_header_key(header))) or "").strip()
				if value:
					extra[field] = _parse_date(value) if field in date_fields else value
			if has_flag:
				extra["not_in_reservation"] = 1
			if extra:
				frappe.db.set_value(MANIFEST_ROW, doc.name, extra)
			rows_updated += 1
			row_name, row_index = doc.name, next_index - 1
		e["_applied_row"] = row_name

		cabin = _real_cabin(e["final"]["stateroom_no"])
		if cabin:
			new_cabins.add(cabin)
		if not e["in_reservation"]:
			not_in.append({
				"row": row_name, "row_index": row_index, "excel_row": e["excel_row"],
				"name": " ".join(x for x in (e["first_name"], e["last_name"]) if x) or "(no name)",
				"delegate_no": e["final"]["delegate_no"], "stateroom_no": e["final"]["stateroom_no"],
				"reason": e["reason"],
			})
			continue
		if e["reservation_skipped"]:
			skipped.append({"row": row_name, "reservation": e["reservation"],
				"name": e["reservation_name"], "status": e["reservation_skipped"]})
			continue
		if e["reservation_changed"]:
			expected = e["expected"]
			updates = {"delegate_no": expected["delegate_no"]}
			if e["current_cabin"] != expected["stateroom_no"]:
				updates["stateroom_no"] = expected["stateroom_no"] or None
			frappe.db.set_value("Booking Reservation", e["reservation"], updates)
			reservations_updated += 1

	_refresh_batch_counters(plan["batch"])
	if new_cabins and bdoc.cruise_schedule:
		from travel_booking.api.cabin_registry import refresh_cabin_status
		for cabin in sorted(new_cabins):
			refresh_cabin_status(bdoc.cruise_schedule, cabin)

	# 2) Semakan semula — baca semula terus dari DB (bypass cache); gagal → throw
	#    → framework rollback request (semua-atau-tiada).
	mismatches = _cabin_verify(plan, apply_details)
	if mismatches:
		frappe.throw(_("Cabin list re-check FAILED — nothing was saved. {0} mismatch(es); first: {1}")
			.format(len(mismatches), mismatches[0]["message"]), title=_("Cabin List Verification"))

	# 3) Laporan + fail asli disimpan pada batch
	now = frappe.utils.now_datetime()
	report = {
		"ok": True,
		"batch": plan["batch"],
		"filename": plan["filename"],
		"sheet": plan["sheet"],
		"applied_on": now.isoformat(),
		"applied_by": frappe.utils.get_fullname() or "",
		"detail_changes_applied": bool(apply_details),
		"summary": {
			**plan["summary"],
			"rows_updated": rows_updated,
			"reservations_updated": reservations_updated,
			"verified_rows": len(plan["entries"]),
			"verified_reservations": sum(
				1 for e in plan["entries"] if e["in_reservation"] and not e["reservation_skipped"]),
			"verification_ok": True,
		},
		"new_columns": plan["new_columns"],
		"not_in_reservation": not_in,
		"skipped_reservations": skipped,
		"conflicts": plan["conflicts"],
		"warnings": plan["warnings"],
	}
	_attach_file(bdoc.name, plan["filename"], plan["content"])
	if batch_meta.has_field("cabin_list_report"):
		frappe.db.set_value(MANIFEST_BATCH, bdoc.name, {
			"cabin_list_filename": plan["filename"][:140],
			"cabin_list_updated_on": now,
			"cabin_list_report": json.dumps(report, ensure_ascii=False),
		}, update_modified=True)
	return report


def _cabin_verify(plan: dict, apply_details: bool) -> list:
	"""Semakan semula selepas apply: setiap perubahan yang sepatutnya ditulis
	benar-benar ada pada baris manifest (raw_values + medan utama), dan setiap
	reservation terpaut mencerminkan baris tersebut. Pulang senarai mismatch
	(kosong = lulus)."""
	db_rows = {
		r["name"]: r for r in frappe.db.sql(
			"select name, delegrate_no, guest_no, stateroom_no, stateroom_category,"
			" first_name, last_name, birthdate, raw_values from `tabRooming Aroya`"
			" where batch=%s", plan["batch"], as_dict=1)}
	res_names = [e["reservation"] for e in plan["entries"] if e["in_reservation"]]
	db_res = {
		r["name"]: r for r in frappe.db.sql(
			"select name, delegate_no, stateroom_no from `tabBooking Reservation`"
			" where name in %s", (tuple(res_names),), as_dict=1)} if res_names else {}

	mismatches = []
	for e in plan["entries"]:
		label = _("Excel row {0} ({1} {2})").format(
			e["excel_row"], e["first_name"] or "-", e["last_name"] or "-")
		r = db_rows.get(e.get("_applied_row"))
		if not r:
			mismatches.append({"row": e.get("_applied_row"), "message": _("{0}: manifest row not found.").format(label)})
			continue
		raw = json.loads(r.raw_values or "{}")
		for ch in e["cabin_changes"] + (e["detail_changes"] if apply_details else []):
			if (raw.get(ch["header"], "") or "") != ch["new"]:
				mismatches.append({"row": r["name"], "message": _("{0}: column {1} expected {2}, stored {3}.").format(
					label, ch["header"], ch["new"], raw.get(ch["header"], ""))})
		stored = {
			"delegate_no": (r["delegrate_no"] or "").strip(),
			"guest_no": (r["guest_no"] or "").strip(),
			"stateroom_no": (r["stateroom_no"] or "").strip(),
			"category": (r["stateroom_category"] or "").strip(),
		}
		for key, expected in e["final"].items():
			if stored[key] != expected:
				mismatches.append({"row": r["name"], "message": _("{0}: {1} expected {2}, stored {3}.").format(
					label, key, expected, stored[key])})
		if not e["in_reservation"] or e["reservation_skipped"]:
			continue
		res = db_res.get(e["reservation"])
		if not res:
			mismatches.append({"row": r["name"], "message": _("{0}: reservation {1} not found.").format(label, e["reservation"])})
			continue
		expected = e["expected"]
		actual = {
			"delegate_no": (res["delegate_no"] or "").strip(),
			"stateroom_no": (res["stateroom_no"] or "").strip(),
		}
		if actual != expected:
			mismatches.append({"row": r["name"], "message": _("{0}: reservation {1} expected {2}, stored {3}.").format(
				label, e["reservation"], expected, actual)})
	return mismatches


# ══════════════════════════════════════════════
# UPDATE LISTING / REMOVE
# ══════════════════════════════════════════════

@frappe.whitelist()
def update_row_value(batch: str, row: str, fieldname: str, value: str) -> dict:
	""""Update listing" — edit kolum milik manifest (bukan Delegate #/Guest #).
	raw_values dikemaskini supaya eksport kekal tepat."""
	_require_booking_manager()
	bdoc = _load_batch(batch)
	hmap = _canonical_to_actual_map(json.loads(bdoc.column_order or "[]"))
	defn = next((c for c in MANIFEST_COLUMNS if c["fieldname"] == fieldname), None)
	if not defn or defn["source"] == "key":
		frappe.throw(_("Field {0} is not editable.").format(fieldname))

	name = frappe.db.get_value(MANIFEST_ROW, {"batch": batch, "name": row}, "name")
	if not name:
		frappe.throw(_("Manifest row {0} not found.").format(row))

	stored = _store_cell(value, defn["kind"])
	raw_values = frappe.db.get_value(MANIFEST_ROW, {"batch": batch, "name": row}, "raw_values")
	raw = json.loads(raw_values or "{}")
	raw[hmap.get(_norm_header_key(defn["header"]), defn["header"])] = stored
	updates = {"raw_values": json.dumps(raw, ensure_ascii=False)}
	if defn["fieldname"] == "birthdate":
		updates["birthdate"] = _parse_date(stored)
	else:
		updates[defn["fieldname"]] = stored
	frappe.db.set_value(MANIFEST_ROW, name, updates)
	frappe.db.commit()
	return {"ok": True, "row": name, "header": defn["header"], "value": stored}


@frappe.whitelist()
def remove_batch(batch: str, force: int = 0) -> dict:
	"""Buang batch + semua barisnya (dan fail attachment). Bila masih ada
	baris assigned, mesti force=1 (UI meminta pengesahan dahulu)."""
	_require_booking_manager()
	bdoc = _load_batch(batch)
	assigned = frappe.db.count(MANIFEST_ROW, {"batch": batch,
		"traveller_link": ["is", "set"]})
	if assigned and not force:
		return {"needs_confirm": True, "assigned_rows": assigned}

	# Lepaskan delegate_no + aroya_guest_no (+ stateroom_no cabin list) reservation
	# yang ditulis batch ini
	rows = _batch_rows(batch)
	for r in rows:
		if r.traveller_link:
			current = frappe.db.get_value("Booking Reservation", r.traveller_link, "delegate_no")
			if (current or "").strip() != (r.delegrate_no or "").strip():
				continue  # reservation dah dipindah ke delegate/batch lain
			updates = {"delegate_no": None, "aroya_guest_no": 0}  # lajur Int NOT NULL
			cabin = _real_cabin(r.stateroom_no)
			if cabin and (frappe.db.get_value(
					"Booking Reservation", r.traveller_link, "stateroom_no") or "").strip() == cabin:
				updates["stateroom_no"] = None
			frappe.db.set_value("Booking Reservation", r.traveller_link, updates)

	for r in rows:
		frappe.delete_doc(MANIFEST_ROW, r.name, ignore_permissions=True)
	for file in frappe.get_all("File",
			filters={"attached_to_doctype": MANIFEST_BATCH, "attached_to_name": batch},
			pluck="name", limit_page_length=0):
		frappe.delete_doc("File", file, ignore_permissions=True)
	frappe.delete_doc(MANIFEST_BATCH, batch, ignore_permissions=True)
	frappe.db.commit()
	return {"ok": True, "batch": batch}


# ══════════════════════════════════════════════
# HELPERS
# ══════════════════════════════════════════════

def _refresh_batch_counters(batch: str) -> None:
	total = frappe.db.count(MANIFEST_ROW, {"batch": batch})
	assigned = frappe.db.count(MANIFEST_ROW, {"batch": batch,
		"traveller_link": ["is", "set"]})
	status = "Completed" if total and assigned == total else "In Progress"
	frappe.db.set_value(MANIFEST_BATCH, batch,
		{"total_rows": total, "assigned_rows": assigned, "status": status},
		update_modified=True)
