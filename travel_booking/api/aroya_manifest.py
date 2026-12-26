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
# PRINSIP CUTOVER: modul/doctype/page semuanya BARU + aditif. Rekod Rooming
# Aroya lama (tanpa `batch`) tidak disentuh; cabin_registry keutamakan baris
# ber-batch bila wujud.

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

# Header terbitan daripada no telefon traveller (Intl.Code & negara) —
# diekstrak ketika assignment dibuat.
_PHONE_DERIVED_HEADERS = ("Intl.Code", "Intl.Code Country")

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
	groups, categories = _group_rows(rows)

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
	}


def _load_batch(batch: str):
	name = frappe.db.exists(MANIFEST_BATCH, batch)
	if not name:
		frappe.throw(_("Manifest batch {0} not found.").format(batch), frappe.DoesNotExistError)
	return frappe.get_doc(MANIFEST_BATCH, name)


def _batch_meta(bdoc) -> dict:
	headers = json.loads(bdoc.column_order or "[]")
	kinds = json.loads(bdoc.column_kinds or "[]")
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


def _group_rows(rows: list) -> tuple:
	"""Baris terkurun ikut delegate (susunan upload kekal) + ringkasan kategori."""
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

	headers_fields = {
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
	hmap = _canonical_to_actual_map(json.loads(bdoc.column_order or "[]"))
	assigned = []
	for row, occ in zip(rows, occupants):
		raw = json.loads(row.raw_values or "{}")
		pristine = json.loads(row.pristine_values or "{}")
		updates = {"traveller_link": occ.name}

		# Intl.Code & Intl.Code Country — terbitan no telefon traveller
		phone_code, phone_country = _split_calling_code(occ.traveller_phone)
		for header in _PHONE_DERIVED_HEADERS:
			if header == "Intl.Code":
				derived = phone_code
			else:
				derived = phone_country
			raw[hmap.get(_norm_header_key(header), header)] = derived
			field = headers_fields.get(header)
			if field:
				updates[field] = derived

		for header, mirror in _TRAVELLER_SOURCE_FIELDS.items():
			value = getattr(occ, mirror, None)
			stored = "" if value in (None, "") else (
				value.isoformat() if isinstance(value, (datetime, date_obj)) else str(value))
			raw[hmap.get(_norm_header_key(header), header)] = stored
			field = headers_fields.get(header)
			if field:
				updates[field] = _parse_date(stored) if field == "birthdate" else stored
		frappe.db.set_value(MANIFEST_ROW, row.name, {
			**updates,
			"raw_values": json.dumps(raw, ensure_ascii=False),
			"pristine_values": json.dumps(pristine, ensure_ascii=False),
		})
		assigned.append({"row": row.name, "reservation": occ.name,
			"guest": occ.traveller_full_name or ""})
		frappe.db.set_value("Booking Reservation", occ.name, {
			"delegate_no": (rows[0].delegrate_no or "").strip(),
			# Guest # manifest → aroya_guest_no pada reservation (rujukan)
			"aroya_guest_no": _as_int(row.guest_no),
		})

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
			frappe.db.set_value("Booking Reservation", reservation,
				{"delegate_no": None, "aroya_guest_no": 0})  # lajur Int NOT NULL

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

	# Lepaskan delegate_no + aroya_guest_no reservation yang ditulis batch ini
	rows = _batch_rows(batch)
	for r in rows:
		if r.traveller_link:
			current = frappe.db.get_value("Booking Reservation", r.traveller_link, "delegate_no")
			if (current or "").strip() == (r.delegrate_no or "").strip():
				frappe.db.set_value("Booking Reservation", r.traveller_link,
					{"delegate_no": None, "aroya_guest_no": 0})  # lajur Int NOT NULL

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
